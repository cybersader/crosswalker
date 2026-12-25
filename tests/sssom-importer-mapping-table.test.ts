/**
 * Slice 3 Part A of the mapping table form (2026-09-30): the SSSOM importer's
 * table branch. A set minted with `mappingForm: 'table'` is written as one
 * `*.mapping-table.tsv`, a refresh keeps its review columns by row id, and a
 * refresh that would change a set's form is refused.
 *
 * Synthetic data only: `demo-a:` / `demo-b:` ids.
 */
import type { App } from 'obsidian';
import { TFile, TFolder, parseYaml } from 'obsidian';
import { importSssom, nonCurieEndpointRefusal } from '../src/import/sssom-importer';
import { computeRecipeHash, computeRecipeDocumentDigest } from '../src/generation/hash';
import { normalizeRecipe } from '../src/import/recipe-document';
import { buildSyntheticRecipe } from '../src/import/sssom-importer';
import { readImportSetRecipe, vaultImportSetRecipeFiles } from '../src/import/import-set-recipes';
import { parseMappingTable, serializeMappingTable } from '../src/mappings/mapping-table';
import { readMappingTables } from '../src/mappings/mapping-table-reader';
import { parseRemovedReviews, removedReviewsPathFor } from '../src/mappings/removed-reviews';
import { discoverImportSets, resolveImportSet } from '../src/generation/import-set';

const FOLDER = '_crosswalker/mappings/demo-a-to-demo-b';
const TABLE = `${FOLDER}/demo-a-to-demo-b.mapping-table.tsv`;
const COMPANION = removedReviewsPathFor(TABLE);

function sssom(rows: string[]): string {
	return [
		'# mapping_set_id: "https://example.test/demo-map"',
		'# subject_source: "demo-a"',
		'# object_source: "demo-b"',
		'# mapping_provider: "Demo provider"',
		'# mapping_date: "2026-09-30"',
		'# license: "https://example.test/license"',
		'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence',
		...rows,
	].join('\n');
}

const ROW_1 = 'demo-a:X-1\tDemo one\tskos:exactMatch\tdemo-b:Y-1\tTarget one\tsemapv:ManualMappingCuration\t0.9';
const ROW_2 = 'demo-a:X-2\tDemo two\tskos:relatedMatch\tdemo-b:Y-2\tTarget two\tsemapv:ManualMappingCuration\t0.5';
const ROW_3 = 'demo-a:X-3\tDemo three\tskos:broadMatch\tdemo-b:Y-3\tTarget three\tsemapv:ManualMappingCuration\t0.7';
const ROW_4 = 'demo-a:X-4\tDemo four\tskos:narrowMatch\tdemo-b:Y-4\tTarget four\tsemapv:ManualMappingCuration\t0.8';

/** A vault double with real TFile/TFolder handles and both file listings. */
function makeVault(): { app: App; written: Map<string, string>; folders: Set<string> } {
	const written = new Map<string, string>();
	const folders = new Set<string>();
	const fileOf = (path: string) => Object.assign(new TFile(path), { stat: { mtime: 0 }, extension: path.split('.').pop() });
	const frontmatterOf = (path: string) => {
		const match = (written.get(path) ?? '').match(/^---\n([\s\S]*?)\n---/);
		return match ? parseYaml(match[1]) : undefined;
	};
	const read = async (file: { path: string }) => {
		if (!written.has(file.path)) throw new Error('missing');
		return written.get(file.path)!;
	};
	const app = {
		vault: {
			getMarkdownFiles: () => [...written.keys()].filter((path) => path.endsWith('.md')).map(fileOf),
			getFiles: () => [...written.keys()].map(fileOf),
			getAbstractFileByPath: (path: string) => {
				if (written.has(path)) return fileOf(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			adapter: { exists: async (path: string) => written.has(path) || folders.has(path), read: async (path: string) => written.get(path)!, write: async (path: string, text: string) => { written.set(path, text); }, mkdir: async (path: string) => { folders.add(path); } },
			create: async (path: string, content: string) => {
				if (written.has(path)) throw new Error('File already exists.');
				written.set(path, content);
				return fileOf(path);
			},
			modify: async (file: { path: string }, content: string) => { written.set(file.path, content); },
			read,
			cachedRead: read,
			createFolder: async (path: string) => { folders.add(path); },
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => ({ frontmatter: frontmatterOf(file.path) }),
		},
		fileManager: {
			processFrontMatter: async () => { throw new Error('not used'); },
		},
	} as unknown as App;
	return { app, written, folders };
}

describe('review follows the claim, not its occurrence number', () => {
	const a = ROW_1;
	const b = a.replace('ManualMappingCuration', 'LexicalMatching');
	const c = a.replace('ManualMappingCuration', 'SemanticSimilarityMatching');
	const changed = b.replace('exactMatch', 'relatedMatch');
	const why = (line: string) => line.split('\t')[5];
	const status = (line: string) => line === a ? 'approved' : 'deprecated';
	const options = { runTier2Projection: false, importSet: 'new-set-qualified' as const };
	beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 10, 2, 12) }); });
	afterEach(() => { jest.useRealTimers(); });

	it.each([
		{ scenario: 'second row added', before: [a], after: [a, b], reviewed: [a], expected: ['approved', undefined] },
		{ scenario: 'second row removed', before: [a, b], after: [a], reviewed: [a], expected: ['approved'] },
		{ scenario: 'reviewed row removed', before: [a, b], after: [b], reviewed: [a], expected: [undefined] },
		{ scenario: 'one relationship changed', before: [a, b], after: [a, changed], reviewed: [a, b], expected: ['approved', 'proposed'] },
		{ scenario: 'rows reordered', before: [a, b], after: [b, a], reviewed: [a, b], expected: ['deprecated', 'approved'] },
		{ scenario: 'third row inserted', before: [a, b], after: [a, c, b], reviewed: [a, b], expected: ['approved', undefined, 'deprecated'] },
	])('$scenario', async ({ before, after, reviewed, expected }) => {
		// A notes set rejects the second occurrence. Exercise that boundary with
		// the actual source, then run each claim in isolation for the comparison.
		const repeated = after.length > 1 ? after : before;
		const notes = makeVault();
		const duplicate = await importSssom(notes.app, sssom(repeated), null, null, options);
		expect(duplicate.generation?.errors).toHaveLength(repeated.length - 1);
		expect(duplicate.generation?.errors[0].message).toContain('Duplicate identity');
		const decisions = new Map<string, string | undefined>();
		for (const key of new Set([...before, ...after].map(why))) {
			const { app, written } = makeVault();
			// A second, unrelated pair keeps a removal-only source nonempty.
			const source = (lines: string[]) => sssom([ROW_2, ...lines.filter(line => why(line) === key)]);
			const first = await importSssom(app, source(before), null, null, options);
			expect(first.generation?.errors).toEqual([]);
			const edge = () => app.vault.getMarkdownFiles().map(file => ({ file, fm: app.metadataCache.getFileCache(file)?.frontmatter }))
				.find(({ fm }) => fm?.mapping_justification === key && fm.subject_id === 'demo-a:X-1');
			const review = reviewed.find(line => why(line) === key);
			if (review) {
				const path = edge()!.file.path;
				written.set(path, written.get(path)!.replace(/^---\n/, `---\nreview_status: ${status(review)}\n`));
			}
			const result = await importSssom(app, source(after), null, null, { ...options, importSet: { id: first.generation!.importSetId! } });
			expect(result.generation?.errors).toEqual([]);
			const note = edge()!.fm!;
			if (after.some(line => why(line) === key)) decisions.set(key, note.review_status);
			else if (review) expect(note.review_status).toBe(status(review)); // orphan, not active
		}
		expect(after.map(line => decisions.get(why(line)))).toEqual(expected);

		const { app, written } = makeVault();
		const first = await importSssom(app, sssom(before), null, null, { ...options, mappingForm: 'table' });
		const { header, rows } = parseMappingTable(written.get(TABLE)!);
		const original = serializeMappingTable(header, rows.map(row => {
			const review = reviewed.find(line => why(line) === row.mapping_justification);
			return review ? { ...row, review_status: status(review), reviewer: why(review) } : row;
		}));
		const refresh = (source: string[]) => importSssom(app, sssom(source), null, null, {
			...options, mappingForm: 'table', importSet: { id: first.generation!.importSetId! },
		});
		const dropped = before.filter(line => !decisions.has(why(line)));
		const lost = dropped.filter(line => reviewed.includes(line)).length;
		let bytes: string | undefined;
		const lines = original.slice(0, -1).split('\n');
		const body = lines.splice(-rows.length);
		const reversed = [...lines, ...body.reverse(), ''].join('\n');
		const reversedSource = [...after].reverse();
		for (const [table, source] of [[original, after], [reversed, after], [original, reversedSource], [reversed, reversedSource]] as const) {
			written.set(TABLE, table);
			const result = await refresh(source);
			expect(result.generation?.errors).toEqual([]);
			expect(result).toMatchObject({ rowsDropped: dropped.length, reviewsDropped: 0, reviewsKept: lost, reviewCarried: reviewed.length - lost - Number(after.includes(changed)) });
			if (lost) {
				expect(result.summary[0]).toBe(
					`1 mapping you worked on is no longer in the source. Crosswalker kept it, with your reviews, notes and fields, in ${COMPANION}: demo-a:X-1 to demo-b:Y-1. If a control was renumbered, review the new mapping and copy anything you still need.`,
				);
				const kept = parseRemovedReviews(written.get(COMPANION)!, first.generation!.importSetId!, COMPANION);
				expect(kept.errors).toEqual([]);
				expect(kept.entries).toHaveLength(lost);
			}
			if (after.includes(changed)) expect(result.summary[0]).toContain('Reset 1 review');
			const saved = parseMappingTable(written.get(TABLE)!);
			expect(saved.rows).toHaveLength(after.length);
			for (const line of after) {
				const row = saved.rows.find(r => r.mapping_justification === why(line))!;
				expect(row.review_status).toBe(decisions.get(why(line)));
				expect(row.reviewer).toBe(reviewed.includes(line) ? why(line) : undefined);
				if (line === changed) expect(row.notes?.review_notes).toContain('Earlier decision: deprecated');
			}
			bytes ??= written.get(TABLE)!;
			expect(written.get(TABLE)).toBe(bytes);
			const again = await refresh(after);
			expect(again).toMatchObject({ rowsDropped: 0, reviewsDropped: 0, reviewsKept: 0 });
			expect(again.summary.join(' ')).not.toMatch(/reset/i);
			expect(written.get(TABLE)).toBe(bytes);
		}
	});
});

describe('importSssom with mappingForm table', () => {
	it('refuses a zero-row refresh before writing and leaves the existing set intact', async () => {
		const { app, written } = makeVault();
		const options = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_1]), null, null, { ...options, importSet: 'new-set-qualified' });
		expect(first.generation?.errors).toEqual([]);
		const before = new Map(written);
		const result = await importSssom(app, sssom([]), null, null, {
			...options, importSet: { id: first.generation!.importSetId! },
		});
		expect(result.skipped).toBe('no-rows');
		expect(written).toEqual(before);
	});

	it.each([
		['owner', 'Publisher'],
		['crosswalker_extra', '"{""owner"":""Publisher""}"'],
	])('keeps custom fields, ignores source %s and keeps the reviewed removed row while dropping proposed-only', async (column, value) => {
		const { app, written } = makeVault();
		const options = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_1, ROW_2, ROW_3]), null, null, { ...options, importSet: 'new-set-qualified' });
		const before = parseMappingTable(written.get(TABLE)!);
		const extra = { owner: 'Local team', details: { flags: [false, 0, null] } };
		written.set(TABLE, serializeMappingTable(before.header, before.rows.map(row => {
			if (row.subject_id === 'demo-a:X-1') return { ...row, extra };
			return { ...row, review_status: row.subject_id === 'demo-a:X-2' ? 'approved' : 'proposed' };
		})));
		const source = sssom([`${ROW_1}\t${value}`]).replace('confidence\n', `confidence\t${column}\n`);
		const result = await importSssom(app, source, null, null, { ...options, importSet: { id: first.generation!.importSetId! } });
		expect(result.generation?.errors).toEqual([]);
		expect(parseMappingTable(written.get(TABLE)!).rows[0].extra).toEqual(extra);
		expect(result).toMatchObject({ rowsDropped: 2, reviewsDropped: 0, reviewsKept: 1, reviewCarried: 0, removedReviewsPath: COMPANION });
		expect(result.summary[0]).toBe(
			`1 mapping you worked on is no longer in the source. Crosswalker kept it, with your reviews, notes and fields, in ${COMPANION}: demo-a:X-2 to demo-b:Y-2. If a control was renumbered, review the new mapping and copy anything you still need.`,
		);
		expect(result.summary.join(' ')).not.toMatch(/custom value/i);
	});

	it('keeps both reviewed rows in the companion when only confidence distinguishes two claims and both values change', async () => {
		const { app, written } = makeVault();
		const options = { runTier2Projection: false, mappingForm: 'table' as const };
		const source = (...values: string[]) => sssom(values.map(value => ROW_1.replace('0.9', value)));
		const first = await importSssom(app, source('0.9', '0.8'), null, null, { ...options, importSet: 'new-set-qualified' });
		const { header, rows } = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(header, rows.map(row => ({
			...row, review_status: row.confidence === '0.9' ? 'approved' : 'deprecated', reviewer: 'Reviewer',
		}))));
		const result = await importSssom(app, source('0.7', '0.6'), null, null, { ...options, importSet: { id: first.generation!.importSetId! } });
		expect(result).toMatchObject({ rowsDropped: 2, reviewsDropped: 0, reviewsKept: 2, reviewCarried: 0, removedReviewsPath: COMPANION });
		expect(result.summary[0]).toBe(
			`2 mappings you worked on are no longer in the source. Crosswalker kept them, with your reviews, notes and fields, in ${COMPANION}: demo-a:X-1 to demo-b:Y-1, demo-a:X-1 to demo-b:Y-1. If a control was renumbered, review the new mapping and copy anything you still need.`,
		);
		const saved = parseMappingTable(written.get(TABLE)!).rows;
		expect(saved.map(row => row.confidence).sort()).toEqual(['0.6', '0.7']);
		expect(saved.every(row => !row.review_status && !row.reviewer && !row.notes)).toBe(true);
		const kept = parseRemovedReviews(written.get(COMPANION)!, first.generation!.importSetId!, COMPANION);
		expect(kept.entries).toHaveLength(2);
	});

	it('keeps two reviewed rows without guessing, regardless of source order', async () => {
		const { app, written } = makeVault();
		const options = { runTier2Projection: false, mappingForm: 'table' as const };
		const old = [ROW_1, ROW_1.replace('skos:exactMatch', 'skos:relatedMatch')];
		const first = await importSssom(app, sssom(old), null, null, { ...options, importSet: 'new-set-qualified' });
		const { header, rows } = parseMappingTable(written.get(TABLE)!);
		const reviewed = serializeMappingTable(header, rows.map(row => ({
			...row, review_status: row.predicate_id === 'is_equivalent_to' ? 'approved' : 'deprecated',
		})));
		const refresh = async (source: string[]) => {
			written.set(TABLE, reviewed);
			const result = await importSssom(app, sssom(source), null, null, { ...options, importSet: { id: first.generation!.importSetId! } });
			expect(result.generation?.errors).toEqual([]);
			expect(result).toMatchObject({ rowsDropped: 2, reviewsDropped: 0, reviewsKept: 2, reviewCarried: 0, removedReviewsPath: COMPANION });
			expect(result.summary[0]).toBe(
				`2 mappings you worked on are no longer in the source. Crosswalker kept them, with your reviews, notes and fields, in ${COMPANION}: demo-a:X-1 to demo-b:Y-1, demo-a:X-1 to demo-b:Y-1. If a control was renumbered, review the new mapping and copy anything you still need.`,
			);
			expect(result.summary.join(' ')).not.toMatch(/reset/i);
			const text = written.get(TABLE)!;
			expect(parseMappingTable(text).rows.every(row => !row.review_status && !row.notes)).toBe(true);
			return text;
		};
		const next = [ROW_1.replace('skos:exactMatch', 'skos:narrowMatch'), ROW_2, ROW_3, ROW_4];
		// Hold produced_at fixed so the comparison covers the whole table, header included.
		jest.useFakeTimers({ now: new Date(2026, 10, 2, 12) });
		try {
			const forward = await refresh(next);
			expect(await refresh([...next].reverse())).toBe(forward);
		} finally { jest.useRealTimers(); }
	});

	it('takes the plain completion path when only an unreviewed row disappears', async () => {
		const { app, written } = makeVault();
		// Resolve all endpoints, so no unrelated warning opens the results screen.
		for (const curie of ['demo-a:X-1', 'demo-a:X-2', 'demo-a:X-3', 'demo-b:Y-1', 'demo-b:Y-2', 'demo-b:Y-3']) {
			written.set(`${curie.split(':')[1]}.md`, `---\ncurie: ${curie}\n_crosswalker:\n  import_set:\n    id: iset-abcdef\n---\n`);
		}
		const options = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_1, ROW_2, ROW_3]), null, null, { ...options, importSet: 'new-set-qualified' });
		const result = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { ...options, importSet: { id: first.generation!.importSetId! } });
		expect(result).toMatchObject({
			generation: { success: true, errors: [] }, mappingForm: 'table', rowsWritten: 2,
			rowsDropped: 1, reviewsDropped: 0, summary: [],
		});
	});

	it('writes one mapping table, no notes, and a set discovery reports with its row count', async () => {
		const { app, written } = makeVault();
		const result = await importSssom(app, sssom([ROW_1, ROW_2, ROW_3]), null, null, {
			runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table',
		});
		expect(result.generation?.errors).toEqual([]);
		expect(result.generation?.success).toBe(true);
		expect(result.generation?.created).toEqual([]);
		expect(result.generation?.upToDate).toEqual([]);
		expect(result.mappingForm).toBe('table');
		expect(result.tablePath).toBe(TABLE);
		expect(result.rowsWritten).toBe(3);
		expect([...written.keys()].filter(path => path.endsWith('.mapping-table.tsv'))).toEqual([TABLE]);
		expect([...written.keys()].some((path) => path.endsWith('.md'))).toBe(false);

		const parsed = parseMappingTable(written.get(TABLE)!);
		expect(parsed.errors).toEqual([]);
		expect(parsed.rowErrors).toEqual([]);
		expect(parsed.provenance).toBe('valid');
		expect(parsed.rows).toHaveLength(3);
		// Parsing back and re-serializing reproduces the file byte for byte.
		expect(serializeMappingTable(parsed.header, parsed.rows)).toBe(written.get(TABLE));
		const exact = parsed.rows.find((row) => row.subject_id === 'demo-a:X-1')!;
		expect(exact).toMatchObject({
			predicate_id: 'is_equivalent_to', sssom_predicate: 'skos:exactMatch', object_id: 'demo-b:Y-1',
			confidence: '0.9', subject_label: 'Demo one', object_label: 'Target one',
			mapping_justification: 'semapv:ManualMappingCuration', mapping_provider: 'Demo provider',
			mapping_set_id: 'https://example.test/demo-map',
		});
		expect(exact.review_status).toBeUndefined();
		expect(parsed.rows.find((row) => row.subject_id === 'demo-a:X-3')!.predicate_id).toBe('is_narrower_than');

		const head = parsed.header;
		expect(head).toMatchObject({
			mapping_set_id: 'https://example.test/demo-map', mapping_provider: 'Demo provider', mapping_date: '2026-09-30',
			subject_source: 'demo-a', object_source: 'demo-b', license: 'https://example.test/license',
			source_framework: 'demo-a', target_framework: 'demo-b', tags: ['crosswalk/demo-a-to-demo-b'],
		});
		const block = head.crosswalker_provenance!;
		const importSet = block.import_set as Record<string, unknown>;
		expect(importSet.mapping_form).toBe('table');
		expect(importSet.id).toBe(result.generation?.importSetId);
		expect(head.import_set).toBe(importSet.id);
		expect(importSet.destination).toBe(FOLDER);
		const original = normalizeRecipe(buildSyntheticRecipe('demo-a', 'demo-b'));
		expect(block.recipe).toEqual({ id: original.recipe, hash: computeRecipeHash(original.target, original.source), recipe_document_digest: computeRecipeDocumentDigest(original) });
		expect(await readImportSetRecipe(vaultImportSetRecipeFiles(app)!, String(importSet.id), computeRecipeDocumentDigest(original))).toEqual(original);
		expect(block.concept_cid).toBeUndefined();
		expect(block.review_cid).toBeUndefined();
		expect(block.review_groups).toBeUndefined();

		const tables = await readMappingTables(app);
		expect(tables).toHaveLength(1);
		expect(tables[0].rows).toEqual(parsed.rows);
		const sets = await discoverImportSets(app);
		expect(sets).toHaveLength(1);
		expect(sets[0]).toMatchObject({ id: importSet.id, mapping_form: 'table', rowCount: 3, noteCount: 0, paths: [TABLE], root: FOLDER });
	});

	it('refreshes the table in place, carrying reviews by row id and dropping rows the source no longer has', async () => {
		const { app, written } = makeVault();
		const first = await importSssom(app, sssom([ROW_1, ROW_2, ROW_3]), null, null, {
			runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table',
		});
		const setId = first.generation!.importSetId!;

		// A reviewer edits one row in the file.
		const before = parseMappingTable(written.get(TABLE)!);
		const reviewed = before.rows.find((row) => row.subject_id === 'demo-a:X-1')!;
		const removed = before.rows.find((row) => row.subject_id === 'demo-a:X-3')!;
		written.set(TABLE, serializeMappingTable(before.header, before.rows.map((row) => row.row_id === reviewed.row_id
			? { ...row, review_status: 'approved', reviewer: 'reviewer-1', notes: { notes: 'Checked by hand.' } }
			: row)));

		const second = await importSssom(app, sssom([ROW_1, ROW_2, ROW_4]), null, null, {
			runTier2Projection: false, importSet: { id: setId }, outputFolder: FOLDER, overwriteMode: 'replace', mappingForm: 'table',
		});
		expect(second.generation?.success).toBe(true);
		expect(second.generation?.importSetId).toBe(setId);
		expect(second.tablePath).toBe(TABLE);
		expect(second.rowsWritten).toBe(3);
		// One row carried a review; the other matched row had none to carry.
		expect(second.reviewCarried).toBe(1);
		expect(second.rowsDropped).toBe(1);
		expect([...written.keys()].filter(path => path.endsWith('.mapping-table.tsv'))).toEqual([TABLE]);

		const after = parseMappingTable(written.get(TABLE)!);
		expect(after.header.crosswalker_provenance!.recipe).toEqual(before.header.crosswalker_provenance!.recipe);
		expect(after.errors).toEqual([]);
		expect(after.rows.map((row) => row.subject_id).sort()).toEqual(['demo-a:X-1', 'demo-a:X-2', 'demo-a:X-4']);
		expect(after.rows.find((row) => row.row_id === removed.row_id)).toBeUndefined();
		const kept = after.rows.find((row) => row.row_id === reviewed.row_id)!;
		expect(kept).toMatchObject({ review_status: 'approved', reviewer: 'reviewer-1', notes: { notes: 'Checked by hand.' } });
		expect(after.rows.find((row) => row.subject_id === 'demo-a:X-4')!.review_status).toBeUndefined();
		expect((after.header.crosswalker_provenance!.import_set as Record<string, unknown>)).toMatchObject({ id: setId, mapping_form: 'table' });
	});

	it('gives a second new set for the same pair a set-qualified table name, and discovery keeps them separate', async () => {
		const { app, written } = makeVault();
		const first = await importSssom(app, sssom([ROW_1]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		const original = written.get(TABLE);
		const second = await importSssom(app, sssom([ROW_2, ROW_3]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		expect(second.generation?.errors).toEqual([]);
		expect(second.generation?.success).toBe(true);
		const secondId = second.generation!.importSetId!;
		expect(secondId).not.toBe(first.generation!.importSetId);
		const qualified = `${FOLDER}/demo-a-to-demo-b.${secondId}.mapping-table.tsv`;
		expect(second.tablePath).toBe(qualified);
		expect(written.get(TABLE)).toBe(original);
		expect([...written.keys()].filter(path => path.endsWith('.mapping-table.tsv')).sort()).toEqual([TABLE, qualified].sort());

		const sets = await discoverImportSets(app);
		expect(sets).toHaveLength(2);
		const byId = new Map(sets.map((set) => [set.id, set]));
		expect(byId.get(first.generation!.importSetId!)).toMatchObject({ mapping_form: 'table', rowCount: 1, paths: [TABLE] });
		expect(byId.get(secondId)).toMatchObject({ mapping_form: 'table', rowCount: 2, paths: [qualified] });

		// A refresh of the second set rewrites its own qualified table, not the first.
		const refreshed = await importSssom(app, sssom([ROW_2]), null, null, {
			runTier2Projection: false, importSet: { id: secondId }, outputFolder: FOLDER, mappingForm: 'table',
		});
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.tablePath).toBe(qualified);
		expect(written.get(TABLE)).toBe(original);
	});

	it('refuses a new table set only when even the set-qualified path is taken', async () => {
		const { app, written } = makeVault();
		await importSssom(app, sssom([ROW_1]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		// Every qualified path the next mint could pick is already a stray file.
		const blocker = 'Unrelated content.';
		// Pin the mint so the next set's id, and so its qualified path, is known.
		const pinned = jest.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
			if (array) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(0);
			return array;
		});
		let refused: Awaited<ReturnType<typeof importSssom>> | undefined;
		try {
			const probe = await resolveImportSet(app, FOLDER, 'new-set-qualified');
			written.set(`${FOLDER}/demo-a-to-demo-b.${probe.id}.mapping-table.tsv`, blocker);
			refused = await importSssom(app, sssom([ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
			expect(refused.generation?.importSetId).toBe(probe.id);
		} finally {
			pinned.mockRestore();
		}
		expect(refused!.generation?.success).toBe(false);
		expect(refused!.generation?.errors[0].message).toMatch(/A file already exists at .*\.mapping-table\.tsv, so a new mapping table cannot be written there\. Rename or move that file, or choose a different folder, then run the import again\./);
		expect([...written.values()].filter((content) => content === blocker)).toHaveLength(1);
	});

	it('names the missing table when a table set is refreshed after its file was deleted', async () => {
		const { app, written } = makeVault();
		const table = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		const setId = table.generation!.importSetId!;
		written.delete(TABLE);

		const refused = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, {
			runTier2Projection: false, importSet: { id: setId }, outputFolder: FOLDER, mappingForm: 'table',
		});
		expect(refused.generation?.success).toBe(false);
		expect(refused.generation?.errors[0].message).toBe(`Import set ${setId} has no mapping table in the vault. Import the source as a new set instead.`);
		expect([...written.keys()].every(path => path.startsWith('_crosswalker/import-sets/'))).toBe(true);
	});

	it('refuses to refresh a table with unreadable rows and says how to fix it', async () => {
		const { app, written } = makeVault();
		const table = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		const setId = table.generation!.importSetId!;
		const parsed = parseMappingTable(written.get(TABLE)!);
		// A duplicated row id is a row Crosswalker cannot read.
		written.set(TABLE, serializeMappingTable(parsed.header, [...parsed.rows, parsed.rows[0]]));
		const snapshot = new Map(written);

		const refused = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, {
			runTier2Projection: false, importSet: { id: setId }, outputFolder: FOLDER, mappingForm: 'table',
		});
		expect(refused.generation?.success).toBe(false);
		const message = refused.generation!.errors[0].message;
		expect(message).toMatch(/^Mapping table .* has rows Crosswalker could not read, so refreshing it would lose their reviews\. Fix or remove those rows in the file, then run the import again\. Detail: Duplicate mapping table row_id/);
		expect(written).toEqual(snapshot);
	});

	it('refuses to refresh a notes-form set as a table', async () => {
		const { app, written } = makeVault();
		const notes = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified' });
		expect(notes.generation?.success).toBe(true);
		const setId = notes.generation!.importSetId!;
		const snapshot = new Map(written);

		const refused = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, {
			runTier2Projection: false, importSet: { id: setId }, outputFolder: FOLDER, mappingForm: 'table',
		});
		expect(refused.generation?.success).toBe(false);
		expect(refused.generation?.errors[0].message).toBe(`Import set ${setId} stores its mappings as notes. Convert the set instead of refreshing it as a table.`);
		expect(written).toEqual(snapshot);
	});

	it('refuses to refresh a table-form set as notes', async () => {
		const { app, written } = makeVault();
		const table = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		const setId = table.generation!.importSetId!;
		const snapshot = new Map(written);

		const refused = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, {
			runTier2Projection: false, importSet: { id: setId }, outputFolder: FOLDER,
		});
		expect(refused.mappingForm).toBe('notes');
		expect(refused.generation?.success).toBe(false);
		expect(refused.generation?.errors[0].message).toBe(`Import set ${setId} stores its mappings as a table. Convert the set instead of refreshing it as notes.`);
		expect(written).toEqual(snapshot);
	});

	it('refuses failed original retention without a successful table header', async () => {
		const { app, written } = makeVault();
		app.vault.adapter.write = async () => { throw new Error('synthetic failure'); };
		const result = await importSssom(app, sssom([ROW_1]), null, null, { runTier2Projection: false, mappingForm: 'table', importSet: 'new-set-qualified' });
		expect(result.generation?.success).toBe(false);
		expect(result.generation?.runRecipeKeepFailed).toBe(true);
		expect(result.generation?.errors[0].message).toMatch(/No table was written/);
		expect([...written.keys()].some(p => p.endsWith('.mapping-table.tsv'))).toBe(false);
	});

	it('reports retained-only partial storage when the subsequent table write fails', async () => {
		const { app, written } = makeVault();
		app.vault.create = async () => { throw new Error('synthetic failure'); };
		const result = await importSssom(app, sssom([ROW_1]), null, null, { runTier2Projection: false, mappingForm: 'table', importSet: 'new-set-qualified' });
		expect(result.generation?.success).toBe(false);
		expect(result.generation?.errors[0].message).toMatch(/original mapping recipe was saved, but the table write/);
		expect([...written.keys()].some(p => p.includes('/recipe-sha256-'))).toBe(true);
	});

	it('propagates selected original lineage through the actual generation engine adapter', async () => {
		const { mappingRecipeForGeneration } = await import('../src/mappings/mapping-recipe');
		const { generateFromRecipe } = await import('../src/generation/generation-engine');
		const { sssomEdgeCurie } = await import('../src/generation/crosswalk-identity');
		const { app, written } = makeVault();
		const original = normalizeRecipe(buildSyntheticRecipe('demo-a', 'demo-b'));
		const runtime = buildSyntheticRecipe('demo-a', 'demo-b');
		const provenanceRecipe = { id: original.recipe, hash: computeRecipeHash(runtime.target, runtime.source), recipe_document_digest: computeRecipeDocumentDigest(original) };
		const row = { subject_id: 'demo-a:X', object_id: 'demo-b:Y', predicate_id: 'is_equivalent_to', subject_label: 'Source', object_label: 'Target', mapping_justification: '', mapping_provider: '', mapping_set_id: 'demo', predicate_modifier: '', sssom_predicate: 'skos:exactMatch', edge_body: 'Synthetic body' };
		const result = await generateFromRecipe(app, { columns: Object.keys(row), rows: [row], rowCount: 1 }, runtime, {
			basePath: 'Adapter proof', importSet: 'new-set-qualified', overwriteMode: 'replace', createFolders: true,
			provenanceRecipe: mappingRecipeForGeneration({ original, provenanceRecipe, form: 'notes', paths: [] }),
			curieLocalPart: (record, _row, set) => sssomEdgeCurie(record, set), curiePrefix: 'sssom', strictValidation: true,
		});
		expect(result.errors).toEqual([]);
		expect(result.success).toBe(true);
		const note = [...written.values()].find(text => text.startsWith('---'))!;
		const fm = parseYaml(note.match(/^---\n([\s\S]*?)\n---/)![1]);
		expect(fm._crosswalker.recipe).toEqual(provenanceRecipe);
		expect([...written.keys()].some(path => path.includes('/recipe-'))).toBe(false);
	});

	it('runs the projection hook after a table write', async () => {
		const { app } = makeVault();
		(app as unknown as { metadataCache: Record<string, unknown> }).metadataCache.resolvedLinks = {};
		const projection = jest.fn(async () => ({ success: true }));
		const closure = jest.fn(async () => 0);
		const result = await importSssom(app, sssom([ROW_1]), projection, closure, { importSet: 'new-set-qualified', mappingForm: 'table' });
		expect(result.generation?.success).toBe(true);
		expect(projection).toHaveBeenCalledTimes(1);
		expect(closure).toHaveBeenCalledWith('demo-a', 'demo-b');
	});
});

describe('resolveImportSet mapping form proposal', () => {
	it('pins table on a mint, stamps nothing for notes, and never changes an existing set', async () => {
		const { app } = makeVault();
		expect((await resolveImportSet(app, 'Maps', 'new', undefined, undefined, 'table')).mapping_form).toBe('table');
		expect((await resolveImportSet(app, 'Maps', 'new-set-qualified', undefined, undefined, 'table')).mapping_form).toBe('table');
		expect('mapping_form' in await resolveImportSet(app, 'Maps', 'new', undefined, undefined, 'notes')).toBe(false);
		expect('mapping_form' in await resolveImportSet(app, 'Maps', 'new')).toBe(false);

		const notes = await importSssom(app, sssom([ROW_1]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified' });
		const setId = notes.generation!.importSetId!;
		const refreshed = await resolveImportSet(app, FOLDER, { id: setId }, undefined, undefined, 'table');
		expect(refreshed.id).toBe(setId);
		expect('mapping_form' in refreshed).toBe(false);
	});
});

describe('importSssom refuses endpoint ids that are not curies, early and by row', () => {
	const SHAPE = 'lowercase prefix:local part, letters, digits, . _ - ( ) /';
	// One bad row among good ones: a subject id with a space in it.
	const BAD_ROW = 'demo-a:X 2\tDemo two\tskos:relatedMatch\tdemo-b:Y-2\tTarget two\tsemapv:ManualMappingCuration\t0.5';
	const expected = `1 mapping row cannot be imported. Row 2: subject id "demo-a:X 2" is not a curie (${SHAPE}). `
		+ 'Fix the source, or map the column to an id that follows that shape, then import again.';

	it.each(['notes', 'table'] as const)('writes nothing and names the row, in the %s form', async (mappingForm) => {
		const { app, written, folders } = makeVault();
		const result = await importSssom(app, sssom([ROW_1, BAD_ROW, ROW_3]), null, null, {
			runTier2Projection: false, importSet: 'new-set-qualified', mappingForm,
		});
		expect(result.generation?.success).toBe(false);
		expect(result.generation?.errors).toEqual([{ row: -1, message: expected }]);
		expect(result.skipped).toBeUndefined();
		expect(result.unresolved).toEqual([]);
		expect(written.size).toBe(0);
		expect(folders.size).toBe(0);
	});

	it('refuses a refresh the same way, leaving the existing set byte-identical', async () => {
		const { app, written } = makeVault();
		const first = await importSssom(app, sssom([ROW_1, ROW_2]), null, null, { runTier2Projection: false, importSet: 'new-set-qualified', mappingForm: 'table' });
		expect(first.generation?.success).toBe(true);
		const snapshot = new Map(written);
		const refused = await importSssom(app, sssom([ROW_1, BAD_ROW]), null, null, {
			runTier2Projection: false, importSet: { id: first.generation!.importSetId! }, outputFolder: FOLDER, mappingForm: 'table',
		});
		expect(refused.generation?.errors[0].message).toBe(expected);
		expect(written).toEqual(snapshot);
	});

	it('names the row count and the first three offending values, both endpoints checked', () => {
		const message = nonCurieEndpointRefusal([
			{ subject_id: 'demo-a:X-1', object_id: 'demo-b:Y-1' },
			{ subject_id: 'Demo-A:X-2', object_id: 'demo-b:Y-2' },
			{ subject_id: 'demo-a:X-3', object_id: 'no colon' },
			{ subject_id: 'demo-a X-4', object_id: 'demo-b:Y 4' },
		]);
		expect(message).toBe(
			`3 mapping rows cannot be imported. Row 2: subject id "Demo-A:X-2" is not a curie (${SHAPE}). `
			+ `Row 3: object id "no colon" is not a curie (${SHAPE}). `
			+ `Row 4: subject id "demo-a X-4" is not a curie (${SHAPE}). And 1 more. `
			+ 'Fix the source, or map the column to an id that follows that shape, then import again.',
		);
		expect(message).not.toContain('\u2014');
	});

	it('accepts every shape the Tier 1 curie pattern admits', () => {
		expect(nonCurieEndpointRefusal([
			{ subject_id: 'demo-a:X-1', object_id: 'demo_b:Y.1(a)/2' },
			{ subject_id: 'd:x', object_id: 'demo-b:Y_1' },
		])).toBeNull();
	});
});
