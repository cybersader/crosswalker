/** @jest-environment node */
// A release is not a vault import set. Use fresh vaults, the real folder readers
// and an independently pinned pair of files, not one exporter as the other's oracle.
import * as fs from 'node:fs';
import { join } from 'node:path';
import { Notice, type App, type Command, type TFolder } from 'obsidian';
import CrosswalkerPlugin from '../../src/main';
import manifest from '../../manifest.json';
import { InMemoryExecutionStore } from '../../src/audit/execution';
import { exportFolderAsStrmTsv, releaseFilePathFor } from '../../src/export/strm-tsv-exporter';
import { createFsApp } from '../../cli/fs-app';
import { runCli } from '../../cli/crosswalker';
import { captureIo, REPO, tempDir } from '../cli/helpers';
import { discoverImportSets } from '../../src/generation/import-set';
import { importSssom } from '../../src/import/sssom-importer';
import { parseSssomTsv } from '../../src/import/sssom-parser';
import { runImportStrm, strmToSssomDocument } from '../../src/import/strm-importer';
import { observedParticipants, readMappingSet, type MappingSetRecord } from '../../src/mappings/mapping-set';
import { parseMappingTable, serializeMappingTable } from '../../src/mappings/mapping-table';
import { exportFolderAsSssomTsv } from '../../src/export/sssom-exporter';
import { runFolderTypedTableExport } from '../../src/export/run-folder-typed-table-export';
import { TIER1_EDGE_PREDICATE_IDS } from '../../src/validation/validator';
import { readVaultTree } from '../../src/export/vault-reader';

// Drive the registered export commands, not a reconstruction of their notices.
// Only the host UI and receipt destination are fake; each command writes its own file.
jest.mock('obsidian', () => ({
	...jest.requireActual('obsidian'), Notice: jest.fn(), requireApiVersion: () => true, AbstractInputSuggest: class {}, ItemView: class {}, Component: class {},
}));
jest.mock('../../src/export/folder-picker-modal', () => ({
	ExportFolderPickerModal: class {
		constructor(private app: App, private choose: (folder: TFolder) => void) {}
		open() { this.choose(this.app.vault.getFolderByPath('Maps')!); }
	},
}));
const plugin = new CrosswalkerPlugin({} as App, manifest);
const commands = new Map<string, Command>();
beforeAll(async () => {
	Object.assign(plugin, {
		app: { vault: { on: jest.fn() }, metadataCache: { on: jest.fn() }, workspace: { on: jest.fn(), onLayoutReady: jest.fn() } },
		manifest,
		loadData: async () => ({ enableSssomExport: true, lastSeenVersion: manifest.version }),
		registerExtensions: jest.fn(), registerBasesView: () => true,
		addCommand: (command: Command) => commands.set(command.id, command),
		addStatusBarItem: () => ({ addClass: jest.fn(), setAttr: jest.fn(), setText: jest.fn(), addEventListener: jest.fn() }),
		createVaultExecutionRecording: () => ({ store: new InMemoryExecutionStore() }),
	});
	await plugin.onload();
});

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

async function importFile(file: File, mappingForm: Form, target: Vault, id?: string) {
	const options = { outputFolder: 'Maps', mappingForm, importSet: id ? { id } : 'new-set-qualified' as const, runTier2Projection: false };
	return 'release' in file
		? await runImportStrm(target.app, file.tsv, file.release, null, null, options)
		: await importSssom(target.app, file.tsv, null, null, options);
}

async function receive(file: File, mappingForm: Form, target = vault(), id?: string) {
	const result = await importFile(file, mappingForm, target, id);
	expect(result.parse.errors).toEqual([]);
	expect(result.generation?.errors).toEqual([]);
	expect(result.generation?.success).toBe(true);
	const state = await snapshot(target);
	expect(state.importSetId).toBe(result.generation!.importSetId);
	return { ...target, ...state, result };
}

async function typed({ app, dir }: Vault, record = false) {
	const notice = await runFolderTypedTableExport({
		app, folder: app.vault.getFolderByPath('Maps')!, confirmReplace: async () => true,
		executionRecording: record ? { store: new InMemoryExecutionStore() } : undefined,
	});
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

type Format = 'sssom' | 'strm';
type Observation = { report: string; rows: Awaited<ReturnType<typeof snapshot>>['rows'] };

// A named refusal is a valid outcome too. Keep the success assertions in the
// ordinary characterization tests, not in setup for the desired behavior.
async function observeImport(file: File, form: Form): Promise<Observation> {
	const target = vault();
	const { parse, generation, summary } = await importFile(file, form, target);
	// As in the modal, preview warnings come from the parser, not the internal
	// warnings appended later by importSssom while it normalizes predicates.
	const conversion = 'release' in file ? strmToSssomDocument(file.tsv,
		file.release === undefined ? undefined : { name: 'release file', text: file.release }) : undefined;
	const preview = conversion && !conversion.ok ? [conversion.message]
		: parseSssomTsv(conversion?.sssomTsv ?? file.tsv).warnings.slice(0, 10);
	const report = [...preview, ...parse.errors, ...summary, ...(generation?.errors ?? []).map(e => e.message)].join('\n');
	return { report, rows: generation?.success ? (await snapshot(target)).rows : [] };
}

async function cliExport({ dir }: Vault, format: Format) {
	const log = captureIo();
	const path = join(dir, `output-${format}.tsv`);
	const status = await runCli(['export', '--vault', dir, '--folder', 'Maps', '--format', format, '--out', path], log.io);
	return { status, path, report: [...log.out, ...log.err].join('\n').split(dir).join('<vault>') };
}

async function cliReport(source: Vault, format: Format) {
	const result = await cliExport(source, format);
	expect(result.status).toBe(0);
	return result.report;
}

async function pluginExport({ app, dir }: Vault, format: Format) {
	plugin.app = app;
	const typed = format === 'strm';
	const command = commands.get(typed ? 'export-folder-as-typed-mapping-table' : 'export-folder-as-crosswalk-mapping-file')!;
	const notice = new Promise<string>(resolve => jest.mocked(Notice).mockImplementationOnce(message => {
		resolve(String(message));
		return {} as Notice;
	}));
	if (typed) command.callback!();
	else expect(command.checkCallback!(false)).toBe(true);
	return { path: join(dir, typed ? 'Maps.export.typed-mappings.tsv' : 'Maps.export.tsv'), report: await notice };
}

// Inspect each surface's own bytes. Do not credit an exporter with a warning
// from a later import or with skip reasons only available in an audit record.
async function observeExport(source: Vault, form: Form, format: Format, cli: boolean, companion = true): Promise<Observation> {
	const { path, report } = await (cli ? cliExport : pluginExport)(source, format);
	if (!fs.existsSync(path)) return { report, rows: [] };
	const release = releaseFilePathFor(path);
	const file = format === 'strm' ? { tsv: read(path), release: companion && fs.existsSync(release) ? read(release) : undefined } : { tsv: read(path) };
	return { report, rows: (await observeImport(file, form)).rows };
}

// Only the final preservation-or-explanation check is inverted. A successful
// fix (including a specific refusal) makes Jest demand removal of .failing.
const knownLoss = it.failing;
function preservedOrNamed({ rows, report }: Observation, facts: Record<string, unknown>, notice: RegExp) {
	const preserved = rows.some(row => Object.entries(facts).every(([key, value]) =>
		(key === 'predicate_modifier' ? row.predicate_modifier : row.frontmatter[key]) === value));
	if (!preserved) expect(report).toMatch(notice);
}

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

// A source is imported once per check, independently of the tests that pin
// today's successful (but lossy) writes and refresh the original vault.
function checkExports(file: File, form: Form, formats: readonly Format[], checks: [Record<string, unknown>, RegExp][],
	options: { annotate?: boolean; companion?: boolean; fixed?: boolean } = {}) {
	const reports = new Map<string, Observation>();
	beforeAll(async () => {
		const first = await receive(file, form);
		if (options.annotate) annotate(first);
		for (const target of formats) {
			for (const cli of [false, true]) {
				const surface = `${cli ? 'cw' : 'plugin'} ${target}`;
				reports.set(surface, await observeExport(first, form, target, cli, options.companion));
			}
		}
	});
	for (const target of formats) {
		for (const surface of [`plugin ${target}`, `cw ${target}`]) {
			for (const [facts, pattern] of checks) {
				(options.fixed ? it : knownLoss)(`${surface} preserves or explains ${pattern}`, () => preservedOrNamed(reports.get(surface)!, facts, pattern));
			}
		}
	}
	// Keep failed writes and broken setup visible outside the inverted assertions.
	return () => {
		expect(reports.size).toBe(2 * formats.length);
		for (const { report, rows } of reports.values()) {
			expect(report).toContain('Exported');
			expect(rows.length).toBeGreaterThan(0);
		}
		return reports.values();
	};
}

const losses: Array<{
	name: string; patch: Record<string, string>; viaTyped: File;
	delta: 'both' | 'content' | 'neither'; notice: RegExp; stored?: Record<string, unknown>;
}> = [
	{ name: 'approximate', stored: { predicate_id: 'is_approximate_to' }, patch: { predicate_id: 'skos:closeMatch' }, viaTyped: changeFirst({ predicate_id: 'skos:relatedMatch' }),
		delta: 'both', notice: /approximate|close match|closeMatch/i },
	{ name: 'rounding', stored: { match_confidence: 0.85 }, patch: { confidence: '0.85' }, viaTyped: changeFirst({ confidence: '0.9' }),
		delta: 'content', notice: /round|precision|tenths/i },
	{ name: 'labels', patch: { subject_label: 'Source', object_label: 'Target' }, viaTyped: S,
		delta: 'neither', notice: /labels?/i },
	{ name: 'original spelling', stored: { sssom_predicate: 'demo-a:touches' }, patch: { predicate_id: 'demo-a:touches' }, viaTyped: changeFirst({ predicate_id: 'skos:relatedMatch' }),
		delta: 'neither', notice: /predicate|original relationship|demo-a:touches/i },
];

describe('source warnings', () => {
	let observed: Observation, status: number;
	beforeAll(async () => {
		const path = join(root, 'unrecognized.sssom.tsv');
		fs.writeFileSync(path, changeFirst({ predicate_id: 'demo-a:touches', ...local, ...review }).tsv);
		const { dir } = vault();
		const log = captureIo();
		status = await runCli(['import', '--source', path, '--vault', dir, '--destination', 'Maps'], log.io);
		// The CLI wrote through a separate filesystem index. Reopen for discovery.
		const rows = status === 0 ? (await snapshot({ dir, app: createFsApp(dir) as unknown as App })).rows : [];
		observed = { rows, report: [...log.out, ...log.err].join('\n') };
	});
	it('cw stores overlap without the custom column', () => {
		expect(status).toBe(0);
		expect(observed.rows[0].predicate_id).toBe('intersects_with');
		expect(observed.rows[0].frontmatter).not.toHaveProperty('custom_rating');
	});
	knownLoss('cw preserves or identifies the fallback predicate', () =>
		preservedOrNamed(observed, { predicate_id: 'demo-a:touches' }, /demo-a:touches|unknown (SSSOM )?predicate/i));
	knownLoss('cw preserves or names ignored columns', () => preservedOrNamed(observed, { custom_rating: 'gold' }, /custom_rating/i));
});

// Independent exchange contract: positive and negated rows, in that order.
// “Keep” for approximate in a typed table pins today's row inventory; its
// separate strict meaning assertion stays red under #259.
const keep = null;
const negation = /negation/i, lineage = /lineage|replacement/i;
const representable: Record<string, Record<Format, [RegExp | null, RegExp | null]>> = {
	is_equivalent_to: { sssom: [keep, keep], strm: [keep, negation] },
	is_broader_than: { sssom: [keep, keep], strm: [keep, negation] },
	is_narrower_than: { sssom: [keep, keep], strm: [keep, negation] },
	is_approximate_to: { sssom: [keep, keep], strm: [keep, negation] },
	intersects_with: { sssom: [keep, keep], strm: [keep, negation] },
	no_relationship: { sssom: [/not related/i, /double negative/i], strm: [keep, negation] },
	superseded_by: { sssom: [lineage, lineage], strm: [lineage, negation] },
	supersedes: { sssom: [lineage, lineage], strm: [lineage, negation] },
};

const noWrites = 'No files were written. Any earlier export at this location is unchanged and out of date.';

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
		const reason = negated ? /negation/i : /lineage/i;
		if (!negated) {
			expect(direct.skipped).toEqual([expect.objectContaining({ reason: expect.stringMatching(reason) })]);
			expect(await cliReport(first, 'sssom')).toContain(partial);
		}
		compare(first.release, (await receive(direct, form)).release, negated ? 'neither' : 'both', !negated);
		const raw = await exportFolderAsStrmTsv(first.app, 'Maps');
		expect(raw.skipped).toEqual([expect.objectContaining({ reason: expect.stringMatching(reason) })]);
		const out = await typed(first, true);
		expect(out.notice.executionRecord?.warnings).toContainEqual(expect.objectContaining({
			code: 'export.note_skipped', message: raw.skipped[0].reason,
		}));
		expect(out.notice.message).toContain('(1 note skipped)');
		expect(out.notice.releaseMessage).toContain(partial);
		expect(await cliReport(first, 'strm')).toContain(partial);
		expect(out.tsv).toBe(T.tsv.replace(/^demo-a\tX1\t.*\n/m, ''));
		const back = await receive(out, form);
		expect(back.result.summary).toContain(fewer);
		expect((await sssom(back)).tsv).toBe(omitted);
		compare(first.release, back.release, 'both', true);
	});

	it('attribution: row provider survives both crosswalk exports, re-import and refresh', async () => {
		const other = 'https://example.test/other';
		const first = await receive(changeFirst({ mapping_provider: other }), form);
		const providers = [other, expected.mapping_provider, expected.mapping_provider, expected.mapping_provider];
		for (const run of [pluginExport, cliExport]) {
			const { path } = await run(first, 'sssom');
			const file = { tsv: read(path) };
			// Inspect the actual cells, not our importer's fallback to the header.
			const [columns, ...rows] = file.tsv.trimEnd().split('\n').filter(line => !line.startsWith('#'));
			const index = columns.split('\t').indexOf('mapping_provider');
			expect(rows.map(row => row.split('\t')[index])).toEqual(providers);
			const back = await receive(file, form);
			expect(back.importSetId).not.toBe(first.importSetId);
			const refreshed = await receive(file, form, first, first.importSetId);
			for (const state of [back, refreshed]) {
				expect(state.release).toEqual(first.release);
				expect(state.rows.map(row => row.mapping_provider)).toEqual(providers);
			}
		}
	});

	it.each([
		{ format: 'strm', key: 'mapping_provider', value: 'https://example.test/other' },
		{ format: 'strm', key: 'mapping_set_id', value: 'urn:example:other' },
		{ format: 'sssom', key: 'mapping_set_id', value: 'urn:example:other' },
	] as const)('attribution: $format refuses conflicting $key before writing', async ({ format, key, value }) => {
		const first = await receive(changeFirst({ [key]: value }), form);
		expect(first.rows[0].frontmatter[key]).toBe(value);
		for (const run of [pluginExport, cliExport]) {
			const result = await run(first, format);
			if ('status' in result) expect(result.status).toBe(1);
			if (key === 'mapping_set_id') {
				expect(result.report).toMatch(/row.*set id.*separately/i);
				expect(result.report).not.toMatch(/use the crosswalk mapping file/i);
			} else expect(result.report).toMatch(/row.*provider.*crosswalk mapping file/i);
			expect(result.report).toContain(noWrites);
			expect(fs.existsSync(result.path)).toBe(false);
			expect(fs.existsSync(releaseFilePathFor(result.path))).toBe(false);
		}
	});

	describe.each(losses)('loss: $name', ({ patch, name, viaTyped, delta, notice, stored }) => {
		const file = changeFirst(patch);
		const facts = { subject_id: 'demo-a:X1', object_id: 'demo-b:Y1', ...(stored ?? patch) };
		const written = checkExports(file, form, ['strm'], [[facts, notice]]);
		it('checks both return files, the actual summary, both digests and same-release refresh', async () => {
			const first = await receive(file, form);
			written();
			const original = await sssom(first);
			const out = await typed(first);
			expect(first.rows[0].frontmatter).toMatchObject(facts);
			if (name === 'original spelling') {
				expect(first.rows[0].frontmatter).toMatchObject({ predicate_id: 'intersects_with', sssom_predicate: 'demo-a:touches' });
				expect(first.result.parse.warnings).toContain('Unknown SSSOM predicate "demo-a:touches"; normalized to STRM "intersects_with". Add a SKOS→STRM mapping if this is wrong.');
			}
			expect(original.tsv).toBe(file.tsv);
			compare(first.release, (await receive(original, form)).release, 'neither');
			expect(out.notice).toMatchObject({ skippedCount: 0, rowCount: 4, release_record: 'recorded' });
			expect(JSON.parse(out.release)).toMatchObject(first.release);
			const back = await receive(out, form);
			if (delta === 'neither') expect(back.result.summary).not.toContain(changed);
			else expect(back.result.summary).toContain(changed);
			compare(first.release, back.release, delta);
			const final = await sssom(back);
			expect(final.tsv).toBe(viaTyped.tsv);
			expect((await receive(final, form)).release).toEqual(back.release);
			const refresh = await receive(final, form, first, first.importSetId);
			expect(refresh.release).toEqual(back.release);
		});
	});

	it('mixed prefixes: refuses a typed export that would contradict the declared release', async () => {
		const file = changeFirst({ subject_id: 'another:X1', object_id: 'third:Y1' });
		const first = await receive(file, form);
		expect(observedParticipants(first.rows)).toEqual({ subjectPrefixes: ['another', 'demo-a'], objectPrefixes: ['demo-b', 'third'] });
		expect(first.rows[0].frontmatter).toMatchObject({ subject_id: 'another:X1', object_id: 'third:Y1' });
		const original = await sssom(first);
		expect(original.tsv).toBe(file.tsv);
		compare(first.release, (await receive(original, form)).release, 'neither');
		for (const run of [pluginExport, cliExport]) {
			const { report, path } = await run(first, 'strm');
			expect(report).toMatch(/another.*demo-a/);
			expect(report).toMatch(/third.*demo-b/);
			expect(report).toMatch(/split the set/i);
			expect(report).toContain(noWrites);
			expect(fs.existsSync(path)).toBe(false);
			expect(fs.existsSync(releaseFilePathFor(path))).toBe(false);
		}
		const refresh = await receive(original, form, first, first.importSetId);
		expect(refresh.release).toEqual(first.release);
	});

	it('a refused typed export leaves earlier table and release bytes untouched', async () => {
		const first = await receive(changeFirst({ subject_id: 'another:X1' }), form);
		for (const [run, name] of [[pluginExport, 'Maps.export.typed-mappings.tsv'], [cliExport, 'output-strm.tsv']] as const) {
			const path = join(first.dir, name);
			fs.writeFileSync(path, 'old table\r\n');
			fs.writeFileSync(releaseFilePathFor(path), 'old release\n');
			const result = await run(first, 'strm');
			expect(result.path).toBe(path);
			expect(read(path)).toBe('old table\r\n');
			expect(read(releaseFilePathFor(path))).toBe('old release\n');
			expect(result.report).toContain(noWrites);
		}
	});

	it.each(['https://csrc.nist.gov/pubs/sp/800/53/r5', 'nist-800-53-r5'])('document reference %s is not an endpoint prefix', async subject => {
		const file = { tsv: S.tsv.replaceAll('demo-a:', 'nist-800-53:').replaceAll('nist-800-53:X1', 'nist-800-53:AC-2')
			.replace('subject_source: "demo-a"', `subject_source: "${subject}"`).replace('object_source: "demo-b"', 'object_source: "demo-b-r2"') };
		const first = await receive(file, form);
		expect(first.release).toMatchObject({ subject_source: subject, object_source: 'demo-b-r2' });
		for (const run of [pluginExport, cliExport]) {
			const { report, path } = await run(first, 'strm');
			expect(report).not.toMatch(/split the set/i);
			const out = { tsv: read(path), release: read(releaseFilePathFor(path)) };
			expect(out.tsv).toContain('nist-800-53\tAC-2\tdemo-b\tY1');
			expect(JSON.parse(out.release)).toMatchObject(first.release);
			const back = await receive(out, form);
			expect(back.release).toEqual(first.release);
			expect(back.rows[0]).toMatchObject({ subject_id: 'nist-800-53:AC-2', object_id: 'demo-b:Y1' });
			expect((await sssom(back)).tsv).toBe((await sssom(first)).tsv);
		}
	});

	it('warns on both surfaces when a stale spelling would invert direction', async () => {
		const first = await receive(S, form);
		const path = join(first.dir, first.result.tablePath ?? first.rows[2].path);
		fs.writeFileSync(path, read(path).replace('skos:narrowMatch', 'skos:broadMatch'));
		for (const run of [pluginExport, cliExport]) {
			const result = await run(first, 'sssom');
			expect(result.report).toMatch(/original.*spelling.*no longer match/i);
			expect(read(result.path)).toBe(S.tsv);
			expect((await receive({ tsv: read(result.path) }, form)).release).toEqual(first.release);
		}
	});

	describe('typed prefixes', () => {
		const file = { ...T, tsv: T.tsv.replace('demo-a\tX1\tdemo-b\tY1', 'another\tX1\tthird\tY1') };
		let observed: Observation;
		beforeAll(async () => { observed = await observeImport(file, form); });
		it('refuses conflicting documents before writing a new set or refreshing an existing one', async () => {
			const target = vault();
			const message = 'The table and release file disagree. Focal document in row 1: “another” instead of “demo-a”. Reference document in row 1: “third” instead of “demo-b”. Correct the table or the release file, then import again.';
			expect(strmToSssomDocument(file.tsv, { name: 'release file', text: T.release })).toEqual({ ok: false, release_file: 'read', message });
			const refused = await importFile(file, form, target);
			expect(refused.generation).toMatchObject({ success: false, created: [], updated: [], errors: [{ message }] });
			expect(fs.readdirSync(target.dir)).toEqual([]);
			const state = await receive(T, form, target);
			const refresh = await importFile(file, form, state, state.importSetId);
			expect(refresh.generation).toMatchObject({ success: false, created: [], updated: [], errors: [{ message }] });
			expect((await snapshot(state)).release).toEqual(expected);
			expect((await typed(state)).tsv).toBe(T.tsv);
			expect((await typed(await receive(await sssom(state), form))).tsv).toBe(T.tsv);
		});
		it('preserves or names the conflicting documents', () => preservedOrNamed(observed,
			{ subject_id: 'another:X1', object_id: 'third:Y1' }, /another|third|prefix|conflicting documents|document columns/i));
		it('names every conflicting side, even for an invalid document or a prefix in the release prefix map', () => {
			const tsv = T.tsv.replace('demo-a\tX2', 'demo-b\tX2').replace('demo-b\tY3', 'Bad name\tY3').replace('demo-a\tX4', 'demo-b\tX4');
			const conversion = strmToSssomDocument(tsv, { name: 'release file', text: T.release });
			expect(conversion).toMatchObject({ ok: false, message: expect.stringContaining('Focal document in rows 2, 4: “demo-b” instead of “demo-a”.') });
			expect(conversion).toMatchObject({ message: expect.stringContaining('Reference document in row 3: “Bad name” instead of “demo-b”.') });
		});
		it('fills only blank documents and leaves undeclared sides free to mix prefixes', async () => {
			const blanks = T.tsv.replace('demo-a\tX1\tdemo-b\tY1', '\tX1\t\tY1');
			expect((await receive({ ...T, tsv: blanks }, form)).release).toEqual(expected);
			const release = JSON.stringify({ ...JSON.parse(T.release), object_source: undefined, object_source_version: undefined });
			const tsv = T.tsv.replace('demo-b\tY2', 'third\tY2');
			const state = await receive({ tsv, release }, form);
			expect(state.rows[1].object_id).toBe('third:Y2');
			expect(state.result.summary).toContain(changed);
			const out = await typed(state);
			expect(out.tsv).toBe(tsv);
			expect((await receive(out, form)).release).toEqual(state.release);
			const clash = strmToSssomDocument(tsv.replace('demo-a\tX3', 'other\tX3'), { name: 'release file', text: release });
			expect(clash).toMatchObject({ ok: false, message: expect.stringContaining('Focal document in row 3: “other” instead of “demo-a”.') });
		});
	});

	describe('typed prefixes without declarations', () => {
		const file = { tsv: 'subject_id\tpredicate_id\tobject_id\n' +
			'demo-a:X1\tskos:exactMatch\tdemo-b:Y1\nother:X2\tskos:broadMatch\tthird:Y2\n' };
		const pair = { subject_id: 'other:X2', object_id: 'third:Y2' };
		const warning = /prefix|rewrit|replac|document columns|wrong (subject|object)|other:X2|third:Y2/i;
		const written = checkExports(file, form, ['strm'], [[pair, /prefix|endpoint|identifier|document (column|pair)|other:X2|third:Y2/i]], { companion: false, fixed: true });
		it('preserves each pair with or without the release file on return', async () => {
			const first = await receive(file, form);
			expect(first.release.subject_source).toBeUndefined();
			expect(first.release.object_source).toBeUndefined();
			expect(first.rows).toMatchObject([{ subject_id: 'demo-a:X1', object_id: 'demo-b:Y1' }, pair]);
			const out = await typed(first);
			expect(out.tsv).toContain('\nother\tX2\tthird\tY2\tsubset of\t');
			expect(out.notice).toMatchObject({ skippedCount: 0, rowCount: 2, release_record: 'recorded' });
			expect(JSON.parse(out.release)).toMatchObject(first.release);
			const recorded = await receive(out, form);
			expect(recorded.release).toEqual({ ...first.release, id_origin: 'declared' });
			expect(recorded.rows[1]).toMatchObject(pair);
			expect(recorded.result.summary.join('\n')).not.toMatch(/differ from|release file says/i);
			const back = await receive({ tsv: out.tsv, release: undefined }, form);
			expect(back.rows[1]).toMatchObject(pair);
			for (const state of [first, back]) {
				expect(state.result.parse.warnings).toEqual([]);
				expect(state.result.summary.join('\n')).not.toMatch(warning);
			}
			expect(back.result.summary.join('\n')).not.toMatch(/differ from|release file says/i);
			for (const { report, rows } of written()) {
				expect(rows).toMatchObject([{}, pair]);
				expect(report).not.toMatch(warning);
			}
		});
	});

	// Derive the domain from the schema so a new predicate is automatically tested.
	// Every subject is unique: an unexpected, duplicated or moved claim must fail too.
	describe.each(['sssom', 'strm'] as const)('claim invariant: %s', target => {
		const claims = [...TIER1_EDGE_PREDICATE_IDS].flatMap((predicate_id, i) => [false, true].map(negated => ({
			subject_id: `${i % 2 ? 'other' : 'demo-a'}:X${i}${Number(negated)}`,
			object_id: `${i % 2 ? 'third' : 'demo-b'}:Y${i}${Number(negated)}`,
			predicate_id, predicate_modifier: negated ? 'NOT' : undefined,
		})));
		const file = { tsv: ['subject_id\tpredicate_id\tobject_id\tpredicate_modifier', ...claims.map(c =>
			[c.subject_id, c.predicate_id, c.object_id, c.predicate_modifier].join('\t'))].join('\n') + '\n' };
		const observations: Observation[] = [];
		let skipped: Map<string, string>;
		beforeAll(async () => {
			const first = await receive(file, form);
			expect(first.rows).toHaveLength(claims.length);
			for (const claim of claims) expect(first.rows.find(row => row.subject_id === claim.subject_id)).toMatchObject(claim);
			const raw = target === 'sssom' ? await sssom(first) : await exportFolderAsStrmTsv(first.app, 'Maps');
			expect(raw.release_record).toBe('recorded-partial');
			skipped = new Map(raw.skipped.map(skip => [first.rows.find(row => row.path === skip.path)!.subject_id, skip.reason]));
			expect(skipped.size).toBe(raw.skipped.length);
			for (const cli of [false, true]) observations.push(await observeExport(first, form, target, cli));
		});
		const skipReason = (claim: typeof claims[number]) => representable[claim.predicate_id][target][claim.predicate_modifier ? 1 : 0];
		it('returns exactly the independently expected surviving and skipped claims', () => {
			expect(Object.keys(representable).sort()).toEqual([...TIER1_EDGE_PREDICATE_IDS].sort());
			expect([...skipped.keys()].sort()).toEqual(claims.filter(skipReason).map(c => c.subject_id).sort());
			const expectedIds = claims.filter(c => !skipReason(c)).map(c => c.subject_id).sort();
			for (const { rows } of observations) expect(rows.map(row => row.subject_id).sort()).toEqual(expectedIds);
		});
		it('counts each omission separately with up to three example endpoint pairs', () => {
			for (const { report } of observations) {
				const lines = report.split('\n');
				const replacements = lines.find(line => /cannot describe replacements/.test(line))!;
				expect(replacements).toContain(target === 'sssom' ? '4 skipped' : '2 skipped');
				expect(replacements.match(/([\w-]+):X\d+ → ([\w-]+):Y\d+/g)).toHaveLength(target === 'sssom' ? 3 : 2);
				if (target === 'strm') {
					const denied = lines.find(line => /cannot express negation/.test(line))!;
					expect(denied).toContain('8 skipped');
					expect(denied.match(/ → /g)).toHaveLength(3);
					expect(denied).toMatch(/crosswalk mapping file.*equivalent.*broader.*narrower.*approximate.*overlapping/i);
				} else {
					for (const claim of claims.filter(c => c.predicate_id === 'no_relationship')) {
						const line = lines.find(text => text.includes(`1 skipped (${claim.subject_id} → ${claim.object_id})`));
						expect(line).toMatch(claim.predicate_modifier ? /double negative/ : /cannot state that two concepts are not related/);
					}
				}
			}
		});
		for (const claim of claims) {
			// #259: the typed table still changes a positive close match to overlap.
			const check = target === 'strm' && claim.predicate_id === 'is_approximate_to' && !claim.predicate_modifier ? knownLoss : it;
			check(`${claim.predicate_modifier ?? 'positive'} ${claim.predicate_id} survives or is skipped with a shown reason`, () => {
				for (const { rows, report } of observations) {
					const why = skipReason(claim);
					if (!why) {
						expect(rows.find(row => row.subject_id === claim.subject_id)).toMatchObject(claim);
						continue;
					}
					expect(skipped.get(claim.subject_id)).toMatch(why);
					expect(report).toMatch(why);
				}
			});
		}
	});

	describe('typed input', () => {
		const tsv = T.tsv.trimEnd().split('\n').map((line, i) => `${line}\t${i ? 'gold' : 'custom_rating'}`).join('\n');
		let observed: Observation;
		beforeAll(async () => { observed = await observeImport({ ...T, tsv }, form); });
		it('ignores columns outside the typed template even with a companion', async () => {
			const state = await receive({ ...T, tsv }, form);
			expect(state.rows[0].frontmatter).not.toHaveProperty('custom_rating');
			expect(state.release).toEqual(expected);
			expect((await typed(state)).tsv).toBe(T.tsv);
			expect((await sssom(state)).tsv).toBe(S.tsv);
		});
		knownLoss('preserves or names ignored columns', () => preservedOrNamed(observed, { custom_rating: 'gold' }, /custom_rating/i));
	});

	describe('local fields', () => {
		const file = changeFirst({ ...local, ...review });
		let observed: Observation;
		beforeAll(async () => { observed = await observeImport(file, form); });
		knownLoss('import preserves or names ignored source columns', () => preservedOrNamed(observed, { custom_rating: 'gold' }, /custom_rating/i));
		const { custom_rating, review_date, ...sourceFields } = local;
		const written = checkExports(S, form, ['strm', 'sssom'], [
			[{ ...review, review_date }, /review/i], [{ custom_rating }, /custom|extra|custom_rating/i],
			[sourceFields, /creator|match.type|comment|mapping.date/i],
		], { annotate: true });
		it('drops optional source columns on import and stored reviews and extras on both exports', async () => {
			const first = await receive(file, form);
			written();
			annotate(first);
			const direct = await sssom(first);
			const out = await typed(first);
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
	});

	describe('reason: negation', () => {
		const written = checkExports(changeFirst({ predicate_modifier: 'Not' }), form, ['strm'], [[
			{ subject_id: 'demo-a:X1', predicate_id: 'is_equivalent_to', object_id: 'demo-b:Y1', predicate_modifier: 'NOT' }, /negat|denied/i,
		]], { fixed: true });
		it('shows the negation reason, skipped count and partial release', () => {
			for (const { report } of written()) {
				expect(report).toContain('1 note skipped');
				expect(report).toContain(partial);
				expect(report).toMatch(/negat|denied/i);
			}
		});
	});
	describe('reason: lineage', () => {
		const written = checkExports(changeFirst({ predicate_id: 'superseded_by' }), form, ['strm', 'sssom'], [[
			{ subject_id: 'demo-a:X1', predicate_id: 'superseded_by', object_id: 'demo-b:Y1' }, /lineage|supersed|replacement/i,
		]], { fixed: true });
		it('shows the replacement reason, skipped count and partial release', () => {
			for (const { report } of written()) {
				expect(report).toContain('1 note skipped');
				expect(report).toContain(partial);
				expect(report).toMatch(/lineage|supersed|replacement/i);
			}
		});
	});

	describe.each(['', 'Not'])('reason: non-overlap from SSSOM, modifier "%s"', modifier => {
		const file = changeFirst({ predicate_id: 'no_relationship', predicate_modifier: modifier });
		const warning = modifier ? /double negative/i : /cannot state that two concepts are not related/i;
		const facts = { subject_id: 'demo-a:X1', predicate_id: 'no_relationship', object_id: 'demo-b:Y1',
			predicate_modifier: modifier ? 'NOT' : undefined };
		const written = checkExports(file, form, ['sssom'], [[facts, warning]], { fixed: true });
		it('omits the unsupported claim and explains why on each surface', async () => {
			const first = await receive(file, form);
			expect(first.rows[0]).toMatchObject(facts);
			expect(first.rows[0].frontmatter.sssom_predicate).toBeFalsy();
			const out = await sssom(first);
			expect(out).toMatchObject({ release_record: 'recorded-partial', skipped: [{ path: first.rows[0].path, reason: expect.stringMatching(warning) }], warnings: [],
				tsv: S.tsv.replace(/^demo-a:X1\t.*\n/m, '') });
			const back = await receive(out, form);
			expect(back.rows.map(row => row.subject_id)).toEqual(['demo-a:X2', 'demo-a:X3', 'demo-a:X4']);
			compare(first.release, back.release, 'both', true);
			for (const { report, rows } of written()) {
				expect(report).toMatch(warning);
				expect(report).toContain(partial);
				expect(rows.map(row => row.subject_id)).toEqual(back.rows.map(row => row.subject_id));
			}
			if (!modifier) {
				const table = await typed(first);
				expect(table.tsv).toBe(T.tsv.replace('\tequal\t', '\tnot related\t'));
				const viaTable = await receive(table, form);
				expect(viaTable.release).toEqual(first.release);
				expect((await sssom(viaTable)).tsv).toBe(out.tsv);
			}
		});
	});

	it('normalization: Equal silently becomes equal both directly and through SSSOM', async () => {
		const first = await receive({ ...T, tsv: T.tsv.replace('\tequal\t', '\tEqual\t') }, form);
		expect(first.release).toEqual(expected);
		expect([...first.result.parse.warnings, ...first.result.summary].join('\n')).not.toMatch(/case|capitaliz|normaliz|spelling/i);
		const direct = await sssom(first);
		expect(direct.tsv).toBe(S.tsv);
		expect(direct.warnings).toEqual([]);
		for (const state of [first, await receive(direct, form)]) {
			const out = await typed(state);
			expect(out.tsv).toBe(T.tsv);
			expect(JSON.parse(out.release)).toMatchObject(expected);
			expect(`${out.notice.message}\n${out.notice.releaseMessage}`).not.toMatch(/case|capitaliz|normaliz|spelling/i);
		}
	});

	it('normalization: plain stored predicates become SKOS, empty labels become ids', async () => {
		const first = await receive(changeFirst({ predicate_id: 'is_equivalent_to', subject_label: '', object_label: '' }), form);
		expect((await sssom(first)).tsv).toBe(S.tsv);
		expect((await typed(first)).tsv).toBe(T.tsv);
		expect(first.release).toEqual(expected);
	});

	it('not related: STRM preserves non-overlap and SSSOM skips it', async () => {
		const tsv = T.tsv.replace('\tequal\t', '\tnot related\t');
		const bare = await receive({ tsv, release: undefined }, form);
		expect(bare.rows[0].predicate_id).toBe('no_relationship');
		const table = await typed(bare);
		expect(table.tsv).toBe(tsv);
		const first = await receive(table, form);
		expect(first.result.summary).not.toContain(changed);
		expect(first.rows[0].predicate_id).toBe('no_relationship');
		expect((await typed(first)).tsv).toBe(tsv);
		const out = await sssom(first);
		expect(out).toMatchObject({ release_record: 'recorded-partial', skipped: [{ reason: expect.stringMatching(/not related/i) }] });
		expect(out.tsv).not.toContain('demo-a:X1');
		const back = await receive(out, form);
		expect(back.rows).toHaveLength(3);
		expect((await typed(back)).tsv).toBe(tsv.replace(/^demo-a\tX1\t.*\n/m, ''));
		compare(first.release, back.release, 'both', true);
	});

	it('explains a wholly unrepresentable set without writing an empty mapping file', async () => {
		const first = await receive({ tsv: 'subject_id\tpredicate_id\tobject_id\ndemo-a:X1\tno_relationship\tdemo-b:Y1\n' }, form);
		for (const run of [pluginExport, cliExport]) {
			const { report, path } = await run(first, 'sssom');
			expect(report).toMatch(/cannot state that two concepts are not related/i);
			expect(report).toMatch(/typed mapping table/i);
			expect(report).toContain(noWrites);
			expect(fs.existsSync(path)).toBe(false);
		}
	});
});

it('refreshing a legacy table ignores mapping_source for identity and keeps local review work', async () => {
	// Older imports ignored mapping_source, so their stored rows match S exactly.
	const legacy = await receive(S, 'table');
	annotate(legacy);
	const file = changeFirst({ mapping_source: 'demo-a:original' });
	const refreshed = await receive(file, 'table', legacy, legacy.importSetId);
	expect(refreshed.result).toMatchObject({ rowsDropped: 0, reviewsDropped: 0, reviewCarried: 1 });
	expect(refreshed.rows[0].frontmatter).toMatchObject({ ...review, ...local, mapping_set_id: expected.mapping_set_id });
	expect((await sssom(refreshed)).tsv).toBe(S.tsv);
});

it('carries the bundled NIST conversion credit into both export formats', async () => {
	const tsv = read(join(REPO, 'recipes/import/crosswalks/nist-csf-2-to-nist-800-53.sssom.tsv'));
	const parsed = parseSssomTsv(tsv);
	expect(parsed.warnings).toEqual([]);
	expect(parsed.header.comment).toContain('6f613405d915187b878196851a9792687b4f67f8c2aa7f31c86802bcd632bded');
	expect(parsed.header.mapping_date).toBe('2026-06-03');
	const state = await receive({ tsv }, 'table');
	const attribution = {
		mapping_set_version: '1.0.0', subject_source_version: '2.0', object_source_version: '5.1.1',
		mapping_set_title: expect.stringContaining('SP-800-53-Rev-5-to-Cybersecurity-Framework-v2.0'),
		mapping_provider: 'https://www.nist.gov/', license: 'https://www.nist.gov/open/license',
		mapping_set_description: expect.stringMatching(/National Institute of Standards and Technology.*referenceId=131.*2026-06-03.*skos:relatedMatch.*2026-07-05/),
	};
	expect(state.release).toMatchObject({ ...attribution, assertion_count: 740 });
	const exported = parseSssomTsv((await sssom(state)).tsv);
	expect(exported.header).toMatchObject(attribution);
	expect(exported.rows).toHaveLength(740);
	expect(JSON.parse((await typed(state)).release)).toMatchObject(attribution);
}, 30000);
