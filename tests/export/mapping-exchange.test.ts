/** @jest-environment node */
// A release is not a vault import set. Use fresh vaults, the real folder readers
// and an independently pinned pair of files, not one exporter as the other's oracle.
import * as fs from 'node:fs';
import { join } from 'node:path';
import type { App } from 'obsidian';
import { createFsApp } from '../../cli/fs-app';
import { runCli } from '../../cli/crosswalker';
import { captureIo, REPO, tempDir } from '../cli/helpers';
import { discoverImportSets } from '../../src/generation/import-set';
import { importSssom } from '../../src/import/sssom-importer';
import { runImportStrm } from '../../src/import/strm-importer';
import { observedParticipants, readMappingSet, type MappingSetRecord } from '../../src/mappings/mapping-set';
import { parseMappingTable, serializeMappingTable } from '../../src/mappings/mapping-table';
import { exportFolderAsSssomTsv } from '../../src/export/sssom-exporter';
import { runFolderTypedTableExport } from '../../src/export/run-folder-typed-table-export';
import { readVaultTree } from '../../src/export/vault-reader';

const root = tempDir('release-proof');
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const read = (path: string) => fs.readFileSync(path, 'utf8');
const fixture = (suffix: string) => read(join(REPO, 'tests/fixtures/mapping-exchange', `common.${suffix}`));
const S = { tsv: fixture('sssom.tsv') };
const T = { tsv: fixture('typed-mappings.tsv'), release: fixture('typed-mappings.mapping-set.json') };
const { format, typed_table, kind, ...expected } = JSON.parse(T.release);
const partial = 'Exported 3 of 4 recorded mappings. The release record describes the whole set.';
const fewer = 'The file holds 3 mappings; its release file says 4. The record now matches the file.';
const changed = "The file's 4 mappings differ from what its release file describes. The record now matches the file.";

type Form = 'notes' | 'table';
type File = { tsv: string; release?: string };
function vault() {
	const dir = fs.mkdtempSync(join(root, 'vault-'));
	return { dir, app: createFsApp(dir) as unknown as App };
}
type Vault = ReturnType<typeof vault>;

async function snapshot({ app }: Vault) {
	const sets = await discoverImportSets(app);
	expect(sets).toHaveLength(1);
	const record = await readMappingSet(app, sets[0]);
	if (!record) throw new Error('Missing mapping set record');
	const { importSetId, ...release } = record;
	const tree = await readVaultTree(app, 'Maps');
	expect(tree.skipped).toEqual([]);
	const rows = tree.crosswalkEdges.sort((a, b) => a.subject_id.localeCompare(b.subject_id));
	return { release, importSetId, rows };
}

async function receive(file: File, mappingForm: Form, target = vault(), id?: string) {
	const options = { outputFolder: 'Maps', mappingForm, importSet: id ? { id } : 'new-set-qualified' as const, runTier2Projection: false };
	const result = 'release' in file
		? await runImportStrm(target.app, file.tsv, file.release, null, null, options)
		: await importSssom(target.app, file.tsv, null, null, options);
	expect(result.parse.errors).toEqual([]);
	expect(result.generation?.errors).toEqual([]);
	expect(result.generation?.success).toBe(true);
	const state = await snapshot(target);
	expect(state.importSetId).toBe(result.generation!.importSetId);
	return { ...target, ...state, result };
}

async function typed({ app, dir }: Vault) {
	const notice = await runFolderTypedTableExport({ app, folder: app.vault.getFolderByPath('Maps')!, confirmReplace: async () => true });
	expect(notice.status).toBe('written');
	return { tsv: read(join(dir, notice.destinationPath)), release: read(join(dir, notice.release_file!)), notice };
}
const sssom = ({ app }: Vault) => exportFolderAsSssomTsv(app, 'Maps');

// Test a single departure from the common fixture, never several digest changes at once.
function changeFirst(patch: Record<string, string>) {
	const lines = S.tsv.trimEnd().split('\n');
	const start = lines.findIndex(line => !line.startsWith('#'));
	const columns = lines[start].split('\t');
	const keys = [...new Set([...columns, ...Object.keys(patch)])];
	const rows = lines.slice(start + 1).map((line, i) => {
		const cells = line.split('\t');
		return keys.map(key => (i === 0 ? patch[key] : undefined) ?? cells[columns.indexOf(key)] ?? '').join('\t');
	});
	return { tsv: [...lines.slice(0, start), keys.join('\t'), ...rows].join('\n') + '\n' };
}

function compare(from: Omit<MappingSetRecord, 'importSetId'>, to: typeof from, delta: 'both' | 'content' | 'neither', removed = false) {
	const { membership_digest, content_digest, assertion_count, ...meta } = from;
	expect(to).toEqual({ ...meta, assertion_count: assertion_count - Number(removed),
		membership_digest: delta === 'both' ? expect.not.stringMatching(membership_digest) : membership_digest,
		content_digest: delta !== 'neither' ? expect.not.stringMatching(content_digest) : content_digest });
}

async function cliReport({ dir }: Vault, format: 'sssom' | 'strm') {
	const log = captureIo();
	const out = join(dir, 'output.tsv');
	expect(await runCli(['export', '--vault', dir, '--folder', 'Maps', '--format', format, '--out', out], log.io)).toBe(0);
	return [...log.out, ...log.err].join('\n').split(dir).join('<vault>');
}

// Known gaps (see “What survives a round trip”): only the missing notice
// is expected to fail. Setup, writes and checks of the actual values stay live.
// Remove .failing as each warning lands, not the underlying assertion.
const missingNotice = it.failing;
const local = {
	match_type: 'exact', creator_id: 'demo-a:author', mapping_date: '2026-12-12T00:00:00Z',
	comment: 'Source comment', custom_rating: 'gold', review_date: '2026-12-12',
};
const review = { review_status: 'approved', reviewer: 'demo-a:reviewer', review_notes: 'Checked scope' };

// Add the fields to real stored rows too: otherwise their loss on import alone
// could make an exporter look as though it was tested with a reviewed claim.
function annotate(first: Awaited<ReturnType<typeof receive>>) {
	if (first.result.tablePath) {
		const path = join(first.dir, first.result.tablePath);
		const { rows, header } = parseMappingTable(read(path));
		Object.assign(rows.find(row => row.subject_id === 'demo-a:X1')!, {
			review_status: review.review_status, reviewer: review.reviewer, notes: { review_notes: review.review_notes }, extra: local,
		});
		fs.writeFileSync(path, serializeMappingTable(header, rows));
	} else {
		const path = join(first.dir, first.rows[0].path);
		const yaml = Object.entries({ ...local, ...review }).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
		fs.writeFileSync(path, read(path).replace(/^---\n/, `---\n${yaml}\n`));
	}
}

const losses: Array<{
	name: string; patch: Record<string, string>; direct?: File; viaTyped: File;
	delta: 'both' | 'content' | 'neither'; notice: RegExp;
}> = [
	{ name: 'approximate', patch: { predicate_id: 'skos:closeMatch' }, viaTyped: changeFirst({ predicate_id: 'skos:relatedMatch' }),
		delta: 'both', notice: /approximate|close match|closeMatch/i },
	{ name: 'rounding', patch: { confidence: '0.85' }, viaTyped: changeFirst({ confidence: '0.9' }),
		delta: 'content', notice: /round|precision|tenths/i },
	{ name: 'labels', patch: { subject_label: 'Source', object_label: 'Target' }, viaTyped: S,
		delta: 'neither', notice: /labels?/i },
	{ name: 'row provider', patch: { mapping_provider: 'https://example.test/other' }, direct: S, viaTyped: S,
		delta: 'content', notice: /provider/i },
	{ name: 'row set id', patch: { mapping_set_id: 'urn:example:other' }, direct: S, viaTyped: S,
		delta: 'neither', notice: /mapping_set_id|row.*(set|release) id/i },
	{ name: 'original spelling', patch: { predicate_id: 'demo-a:touches' }, viaTyped: changeFirst({ predicate_id: 'skos:relatedMatch' }),
		delta: 'neither', notice: /predicate|original relationship|demo-a:touches/i },
	{ name: 'mixed prefixes', patch: { subject_id: 'another:X1', object_id: 'third:Y1' }, viaTyped: S,
		delta: 'both', notice: /prefix|endpoint|identifier/i },
];

describe('source warnings', () => {
	const log = captureIo();
	let report: string;
	beforeAll(async () => {
		const path = join(root, 'unrecognized.sssom.tsv');
		const file = changeFirst({ predicate_id: 'demo-a:touches', ...local, ...review });
		fs.writeFileSync(path, file.tsv);
		const target = vault();
		expect(await runCli(['import', '--source', path, '--vault', target.dir, '--destination', 'Maps'], log.io)).toBe(0);
		// The CLI wrote through a separate filesystem index. Reopen for discovery.
		const first = await snapshot({ dir: target.dir, app: createFsApp(target.dir) as unknown as App });
		expect(first.rows[0].predicate_id).toBe('intersects_with');
		expect(first.rows[0].frontmatter).not.toHaveProperty('custom_rating');
		report = [...log.out, ...log.err].join('\n');
	});
	missingNotice('cw identifies the fallback predicate', () => expect(report).toContain('Unknown SSSOM predicate "demo-a:touches"'));
	missingNotice('cw names ignored columns', () => expect(report).toContain('custom_rating'));
});

describe.each(['notes', 'table'] as const)('mapping exchange, %s', form => {
	it.each(['SS', 'STS', 'TT', 'TST'])('common %s: exact files, participants, release, digests and refresh', async path => {
		let file: File = path[0] === 'S' ? S : T;
		const original = await receive(file, form);
		let current = original;
		for (const step of path.slice(1)) {
			if (step === 'S') {
				file = await sssom(current);
				expect(file).toMatchObject({ tsv: S.tsv, skipped: [], warnings: [], release_record: 'recorded' });
			} else {
				const exported = await typed(current);
				expect(exported.tsv).toBe(T.tsv);
				expect(JSON.parse(exported.release)).toEqual({ format, typed_table: 'Maps.export.typed-mappings.tsv', kind, ...expected });
				expect(exported.notice).toMatchObject({ skippedCount: 0, release_record: 'recorded' });
				file = exported;
			}
			const next = await receive(file, form);
			expect(next.importSetId).not.toBe(current.importSetId);
			expect(next.rows[0].curie).not.toBe(current.rows[0].curie);
			for (const state of [current, next]) {
				expect(state.release).toEqual(expected);
				expect(state.rows).toHaveLength(4);
				expect(observedParticipants(state.rows)).toEqual({ subjectPrefixes: ['demo-a'], objectPrefixes: ['demo-b'] });
				expect(state.result.summary).not.toContain(changed);
				for (const row of state.rows) expect(row.frontmatter).toMatchObject({
					mapping_set_id: expected.mapping_set_id, mapping_provider: expected.mapping_provider,
					_crosswalker: { import_set: { id: state.importSetId }, source_ref: { file: expected.mapping_set_id } },
				});
			}
			current = next;
		}
		const refreshed = await receive(file, form, original, original.importSetId);
		expect(refreshed.importSetId).toBe(original.importSetId);
		expect(refreshed.release).toEqual(expected);
	});

	it('multiplicity: repeated pairs need table storage on every import', async () => {
		const repeated = S.tsv.replace('demo-a:X2\tskos:broadMatch\tdemo-b:Y2', 'demo-a:X1\tskos:broadMatch\tdemo-b:Y1')
			.replace('demo-a:X2\tdemo-b:Y2', 'demo-a:X1\tdemo-b:Y1');
		if (form === 'notes') {
			const result = await importSssom(vault().app, repeated, null, null, { mappingForm: form, importSet: 'new-set-qualified', runTier2Projection: false });
			expect(result.generation?.errors).toEqual([expect.objectContaining({ message: expect.stringContaining('Duplicate identity') })]);
			return;
		}
		const first = await receive({ tsv: repeated }, form);
		const back = await receive(await typed(first), form);
		expect(back.release).toEqual(first.release);
		expect(back.release.assertion_count).toBe(4);
		expect((await sssom(back)).tsv).toBe((await sssom(first)).tsv);
		expect(back.rows.filter(row => row.subject_id === 'demo-a:X1').map(row => row.predicate_id).sort())
			.toEqual(['is_equivalent_to', 'is_narrower_than']);
	});

	it('identity: a changed declared id or version refuses refresh without rewriting the release', async () => {
		const first = await receive(S, form);
		const out = await typed(first);
		for (const [id, version] of [['urn:example:different', '2026.1'], ['urn:example:exchange', '2026.2']]) {
			const modified = { ...JSON.parse(out.release), mapping_set_id: id, mapping_set_version: version };
			const result = await runImportStrm(first.app, out.tsv, JSON.stringify(modified), null, null, {
				mappingForm: form, importSet: { id: first.importSetId }, outputFolder: 'Maps', runTier2Projection: false,
			});
			expect(result.generation).toMatchObject({ success: false, errors: [{ message:
				`This file declares release ${id} version ${version}. This set holds release urn:example:exchange version 2026.1. Import it as a new set.` }] });
			expect((await snapshot(first)).release).toEqual(expected);
		}
	});

	it('identity: no companion mints an id; exporting it makes it declared on return', async () => {
		const fresh = await receive({ tsv: T.tsv, release: undefined }, form);
		expect(fresh.release).toEqual({ id_origin: 'minted', mapping_set_id: expect.stringMatching(/^urn:crosswalker:mapping-set:/),
			membership_digest: expected.membership_digest, content_digest: expect.not.stringMatching(expected.content_digest), assertion_count: 4 });
		const out = await typed(fresh);
		expect(JSON.parse(out.release).id_origin).toBe('minted');
		expect((await receive(out, form)).release).toEqual({ ...fresh.release, id_origin: 'declared' });
	});

	it.each(['Not', 'supersedes', 'superseded_by'])('omission: %s counts a missing claim, never a positive substitute', async predicate => {
		const negated = predicate === 'Not';
		const first = await receive(changeFirst(negated ? { predicate_modifier: 'NOT' } : { predicate_id: predicate }), form);
		const direct = await sssom(first);
		const omitted = S.tsv.replace(/^demo-a:X1\t.*\n/m, '');
		expect(direct.tsv).toBe(negated ? changeFirst({ predicate_modifier: 'Not' }).tsv : omitted);
		expect(direct.release_record).toBe(negated ? 'recorded' : 'recorded-partial');
		if (!negated) expect(await cliReport(first, 'sssom')).toContain(partial);
		compare(first.release, (await receive(direct, form)).release, negated ? 'neither' : 'both', !negated);
		const out = await typed(first);
		expect(out.notice.message).toContain('(1 note skipped)');
		expect(out.notice.releaseMessage).toContain(partial);
		expect(await cliReport(first, 'strm')).toContain(partial);
		expect(out.tsv).toBe(T.tsv.replace(/^demo-a\tX1\t.*\n/m, ''));
		const back = await receive(out, form);
		expect(back.result.summary).toContain(fewer);
		expect((await sssom(back)).tsv).toBe(omitted);
		compare(first.release, back.release, 'both', true);
	});

	describe.each(losses)('loss: $name', ({ patch, name, direct, viaTyped, delta, notice }) => {
		let typedReport: string, typedCli: string, sssomReport: string, sssomCli: string;
		let first: Awaited<ReturnType<typeof receive>>, out: Awaited<ReturnType<typeof typed>>;
		let original: Awaited<ReturnType<typeof sssom>>;
		beforeAll(async () => {
			first = await receive(changeFirst(patch), form);
			original = await sssom(first);
			out = await typed(first);
			typedReport = `${out.notice.message}\n${out.notice.releaseMessage}`;
			sssomReport = original.warnings.join('\n');
			typedCli = await cliReport(first, 'strm');
			sssomCli = await cliReport(first, 'sssom');
		});

		it('checks both return files, the actual summary, both digests and same-release refresh', async () => {
			if (direct) expect(first.rows[0].frontmatter).toMatchObject(patch);
			if (name === 'original spelling') {
				expect(first.rows[0].frontmatter).toMatchObject({ predicate_id: 'intersects_with', sssom_predicate: 'demo-a:touches' });
				expect(first.result.parse.warnings).toContain('Unknown SSSOM predicate "demo-a:touches"; normalized to STRM "intersects_with". Add a SKOS→STRM mapping if this is wrong.');
			}
			expect(original.tsv).toBe((direct ?? changeFirst(patch)).tsv);
			compare(first.release, (await receive(original, form)).release, direct ? delta : 'neither');
			expect(out.notice).toMatchObject({ skippedCount: 0, rowCount: 4, release_record: 'recorded' });
			expect(JSON.parse(out.release)).toMatchObject(first.release);
			const back = await receive(out, form);
			if (name === 'mixed prefixes') {
				expect(observedParticipants(first.rows)).toEqual({ subjectPrefixes: ['another', 'demo-a'], objectPrefixes: ['demo-b', 'third'] });
				expect(observedParticipants(back.rows)).toEqual({ subjectPrefixes: ['demo-a'], objectPrefixes: ['demo-b'] });
			}
			if (delta === 'neither') expect(back.result.summary).not.toContain(changed);
			else expect(back.result.summary).toContain(changed);
			compare(first.release, back.release, delta);
			const final = await sssom(back);
			expect(final.tsv).toBe(viaTyped.tsv);
			expect((await receive(final, form)).release).toEqual(back.release);
			const refresh = await receive(final, form, first, first.importSetId);
			expect(refresh.release).toEqual(back.release);
		});

		missingNotice('typed export tells the sender what changes', () => expect(typedReport).toMatch(notice));
		missingNotice('cw typed export tells the sender what changes', () => expect(typedCli).toMatch(notice));
		if (direct) {
			missingNotice('SSSOM export names the lost override', () => expect(sssomReport).toMatch(notice));
			missingNotice('cw SSSOM export names the lost override', () => expect(sssomCli).toMatch(notice));
		}
	});

	describe('typed prefixes', () => {
		let state: Awaited<ReturnType<typeof receive>>;
		beforeAll(async () => {
			const tsv = T.tsv.replace('demo-a\tX1\tdemo-b\tY1', 'another\tX1\tthird\tY1');
			state = await receive({ ...T, tsv }, form);
		});
		it('uses the release pair even when the table names different documents', async () => {
			expect(state.rows[0]).toMatchObject({ subject_id: 'demo-a:X1', object_id: 'demo-b:Y1' });
			expect(state.result.summary).not.toContain(changed);
			expect(state.release).toEqual(expected);
			expect((await typed(state)).tsv).toBe(T.tsv);
			expect((await typed(await receive(await sssom(state), form))).tsv).toBe(T.tsv);
		});
		missingNotice('names the conflicting documents', () => expect(state.result.summary.join('\n')).toMatch(/another|third/));
	});

	describe('typed input', () => {
		let state: Awaited<ReturnType<typeof receive>>;
		beforeAll(async () => {
			const tsv = T.tsv.trimEnd().split('\n').map((line, i) => `${line}\t${i ? 'gold' : 'custom_rating'}`).join('\n');
			state = await receive({ ...T, tsv }, form);
		});
		it('ignores columns outside the typed template even with a companion', async () => {
			expect(state.rows[0].frontmatter).not.toHaveProperty('custom_rating');
			expect(state.release).toEqual(expected);
			expect((await typed(state)).tsv).toBe(T.tsv);
			expect((await sssom(state)).tsv).toBe(S.tsv);
		});
		missingNotice('names ignored columns', () => expect([...state.result.parse.warnings, ...state.result.summary].join('\n')).toContain('custom_rating'));
	});

	describe('local fields', () => {
		let first: Awaited<ReturnType<typeof receive>>, direct: Awaited<ReturnType<typeof sssom>>, out: Awaited<ReturnType<typeof typed>>;
		let importReport: string, typedCli: string, sssomCli: string;
		beforeAll(async () => {
			first = await receive(changeFirst({ ...local, ...review }), form);
			importReport = [...first.result.parse.warnings, ...first.result.summary].join('\n');
			annotate(first);
			direct = await sssom(first);
			out = await typed(first);
			typedCli = await cliReport(first, 'strm');
			sssomCli = await cliReport(first, 'sssom');
		});
		it('drops optional source columns on import and stored reviews and extras on both exports', async () => {
			expect(first.result.parse.rows[0]).toMatchObject({ ...local, ...review });
			expect((await snapshot(first)).rows[0].frontmatter).toMatchObject({ ...local, ...review });
			expect(direct.tsv).toBe(S.tsv);
			expect(out.tsv).toBe(T.tsv);
			expect(JSON.parse(out.release)).toEqual({ format, typed_table: 'Maps.export.typed-mappings.tsv', kind, ...expected });
			for (const state of [first, await receive(direct, form), await receive(out, form)]) {
				expect(state.release).toEqual(expected);
				for (const key of Object.keys({ ...local, ...review })) expect(state.rows[0].frontmatter).not.toHaveProperty(key);
			}
		});
		missingNotice('import names the ignored source columns', () => expect(importReport).toContain('custom_rating'));
		for (const term of [/review/i, /custom|extra|custom_rating/i, /creator|match.type|comment|mapping.date/i]) {
			missingNotice(`SSSOM export warns about ${term}`, () => expect(direct.warnings.join('\n')).toMatch(term));
			missingNotice(`typed export warns about ${term}`, () => expect(`${out.notice.message}\n${out.notice.releaseMessage}`).toMatch(term));
			missingNotice(`cw SSSOM export warns about ${term}`, () => expect(sssomCli).toMatch(term));
			missingNotice(`cw typed export warns about ${term}`, () => expect(typedCli).toMatch(term));
		}
	});

	describe.each([
		{ name: 'negation', patch: { predicate_modifier: 'Not' }, warning: /negat|denied/i, formats: ['strm'] as const },
		{ name: 'lineage', patch: { predicate_id: 'superseded_by' }, warning: /lineage|supersed|replacement/i, formats: ['strm', 'sssom'] as const },
		{ name: 'non-overlap', patch: { predicate_id: 'no_relationship' }, warning: /no.relationship|not related|non.overlap/i, formats: ['sssom'] as const },
	])('reason: $name', ({ patch, warning, formats }) => {
		const messages = new Map<string, string>();
		beforeAll(async () => {
			const first = await receive(changeFirst(patch as Record<string, string>), form);
			const out = await typed(first);
			messages.set('strm', `${out.notice.message}\n${out.notice.releaseMessage}`);
			messages.set('sssom', (await sssom(first)).warnings.join('\n'));
			for (const target of formats) messages.set(`cw ${target}`, await cliReport(first, target));
		});
		for (const target of formats) {
			missingNotice(`${target} explains the change`, () => expect(messages.get(target)).toMatch(warning));
			missingNotice(`cw ${target} explains the change`, () => expect(messages.get(`cw ${target}`)).toMatch(warning));
		}
	});

	it('normalization: plain stored predicates become SKOS, empty labels become ids', async () => {
		const first = await receive(changeFirst({ predicate_id: 'is_equivalent_to', subject_label: '', object_label: '' }), form);
		expect((await sssom(first)).tsv).toBe(S.tsv);
		expect((await typed(first)).tsv).toBe(T.tsv);
		expect(first.release).toEqual(expected);
	});

	it('not related: STRM preserves non-overlap but SSSOM silently reverses its meaning', async () => {
		const tsv = T.tsv.replace('\tequal\t', '\tnot related\t');
		const first = await receive({ tsv, release: undefined }, form);
		expect(first.rows[0].predicate_id).toBe('no_relationship');
		expect((await typed(first)).tsv).toBe(tsv);
		const out = await sssom(first);
		expect(out.release_record).toBe('recorded');
		expect(out.tsv).toContain('demo-a:X1\tskos:relatedMatch\tdemo-b:Y1');
		const back = await receive(out, form);
		expect(back.rows[0].predicate_id).toBe('intersects_with');
		expect((await typed(back)).tsv).toBe(tsv.replace('not related', 'intersects with'));
		compare({ ...first.release, id_origin: 'declared' }, back.release, 'both');
	});
});
