/**
 * Slice 3 Part A of the mapping table form (2026-09-30): the table writer.
 *
 * Synthetic data only: `demo-a:` / `demo-b:` ids, `iset-demo12`.
 */
import type { App } from 'obsidian';
import { TFile, TFolder } from 'obsidian';
import {
	MAPPING_TABLE_FORMAT, assignMappingRowIds, parseMappingTable, serializeMappingTable,
	type MappingTableHeader, type MappingTableRow,
} from '../src/mappings/mapping-table';
import { mappingTablePath, mergeReviewColumns, writeMappingTable } from '../src/mappings/mapping-table-writer';

const header: MappingTableHeader = {
	crosswalker_format: MAPPING_TABLE_FORMAT,
	import_set: 'iset-demo12',
	mapping_set_id: 'demo-map',
	crosswalker_provenance: {
		spec_version: 'https://crosswalker.dev/spec/tier1.schema.json',
		source_ref: { file: 'demo-map' },
		produced_at: '2026-09-30T00:00:00.000Z',
		producer: { kind: 'plugin-engine', name: 'crosswalker-plugin', version: '0.0.0-test' },
		import_set: { id: 'iset-demo12', scheme: 'endpoint-v1', mapping_form: 'table' },
	},
};

function rows(): MappingTableRow[] {
	return assignMappingRowIds([
		{ subject_id: 'demo-a:X-1', predicate_id: 'is_equivalent_to', object_id: 'demo-b:Y-1', subject_label: 'New label', mapping_set_id: 'demo-map' },
		{ subject_id: 'demo-a:X-2', predicate_id: 'intersects_with', object_id: 'demo-b:Y-2', mapping_set_id: 'demo-map' },
	], 'demo-map');
}

describe('mappingTablePath', () => {
	it('slugs the framework pair into the stem', () => {
		expect(mappingTablePath('Maps/pair', 'Demo A', 'demo.b')).toBe('Maps/pair/demo-a-to-demo-b.mapping-table.tsv');
	});

	it('falls back to mappings when either framework is unknown', () => {
		expect(mappingTablePath('Maps', 'demo-a')).toBe('Maps/mappings.mapping-table.tsv');
		expect(mappingTablePath('Maps', undefined, 'demo-b')).toBe('Maps/mappings.mapping-table.tsv');
		expect(mappingTablePath('Maps', '  ', '  ')).toBe('Maps/mappings.mapping-table.tsv');
	});

	it('writes at the vault root when the folder is empty', () => {
		expect(mappingTablePath('', 'demo-a', 'demo-b')).toBe('demo-a-to-demo-b.mapping-table.tsv');
	});

	it('qualifies the stem with the import set id when asked', () => {
		expect(mappingTablePath('Maps/pair', 'demo-a', 'demo-b', 'iset-demo12')).toBe('Maps/pair/demo-a-to-demo-b.iset-demo12.mapping-table.tsv');
		expect(mappingTablePath('Maps', undefined, undefined, 'iset-demo12')).toBe('Maps/mappings.iset-demo12.mapping-table.tsv');
	});
});

describe('mergeReviewColumns', () => {
	const runStartedAt = new Date(2026, 10, 2, 23, 59).getTime();

	it('reserves exact matches before pairing a change and never guesses between multiple remaining claims', () => {
		const [base] = rows();
		const old = assignMappingRowIds([
			{ ...base, review_status: 'approved' },
			{ ...base, predicate_id: 'intersects_with', review_status: 'deprecated' },
		]);
		const changed = { ...base, predicate_id: 'is_broader_than' };
		const next = assignMappingRowIds([changed, base]);
		const merged = mergeReviewColumns(next, old, runStartedAt);
		expect(merged.rows[0].notes?.review_notes).toContain('Earlier decision: deprecated when the relationship was intersects_with.');
		expect(merged.rows[1].review_status).toBe('approved');
		expect(merged).toMatchObject({ carried: 1, dropped: 0 });
		const ambiguous = mergeReviewColumns([next[0]], old, runStartedAt);
		expect(ambiguous.rows[0]).toEqual(next[0]);
		expect(ambiguous).toMatchObject({ carried: 0, dropped: 2, reviewsDropped: 2 });
	});

	it('matches normalized evidence before changed confidence or labels, ignoring a reused ordinal', () => {
		const base = { ...rows()[0], mapping_justification: 'Manual', mapping_provider: 'Team A' };
		const old = assignMappingRowIds([
			{ ...base, confidence: '0.90', review_status: 'approved', extra: { owner: 'local' } },
			{ ...base, confidence: '0.5', review_status: 'deprecated' },
			{ ...base, mapping_provider: 'Team B', confidence: '0.5', review_status: 'in_review' },
		]);
		const next = assignMappingRowIds([
			{ ...base, confidence: '0.8' },
			{ ...base, confidence: '0.9', subject_label: 'Renamed' },
			{ ...base, mapping_provider: 'Team B', confidence: '0.8' },
			{ ...base, mapping_justification: 'Automatic', confidence: '0.5' },
		]);
		const result = mergeReviewColumns(next, old, runStartedAt);
		expect(result.rows.map(row => row.review_status)).toEqual(['deprecated', 'approved', 'in_review', undefined]);
		expect(result.rows[1].extra).toEqual({ owner: 'local' });
		expect(result.rows.map(row => row.row_id)).toEqual(next.map(row => row.row_id));
		expect(result).toMatchObject({ carried: 3, dropped: 0, reviewsDropped: 0 });
	});

	it('keeps a unique relationship when its justification changes alongside another relationship', () => {
		const [base] = rows();
		const old = assignMappingRowIds([
			{ ...base, mapping_justification: 'Manual', review_status: 'approved' },
			{ ...base, predicate_id: 'intersects_with', review_status: 'deprecated' },
		]);
		const next = assignMappingRowIds([
			{ ...base, mapping_justification: 'Updated' },
			{ ...base, predicate_id: 'is_broader_than' },
		]);
		const result = mergeReviewColumns(next, old, runStartedAt);
		expect(result.rows.map(row => row.review_status)).toEqual(['approved', 'proposed']);
		expect(result).toMatchObject({ carried: 1, dropped: 0, resets: { count: 1 } });
	});

	it('does not infer a match from reused ids when all justifications change', () => {
		const [base] = rows();
		const old = assignMappingRowIds(['a', 'b'].map(mapping_justification => ({ ...base, mapping_justification, review_status: 'approved' })));
		const next = assignMappingRowIds(['c', 'd'].map(mapping_justification => ({ ...base, mapping_justification })));
		expect(mergeReviewColumns(next, old, runStartedAt)).toMatchObject({ rows: next, carried: 0, dropped: 2, reviewsDropped: 2 });
	});

	it('reserves unchanged copies before id order when a label change renumbers the group', () => {
		const copy = (subject_label: string) => ({ ...rows()[0], subject_label, object_label: 'Target' });
		const old = assignMappingRowIds([{ ...copy('x'), review_status: 'approved' }, { ...copy('y'), review_status: 'rejected' }]);
		const next = assignMappingRowIds([copy('z'), copy('x')]);
		expect(next[0].row_id).toBe(old[0].row_id); // z now occupies x's address
		const merged = mergeReviewColumns(next, old, runStartedAt);
		expect(merged.rows.map(row => [row.subject_label, row.review_status])).toEqual([['z', 'rejected'], ['x', 'approved']]);
	});

	it('pairs equal populations of identical claims in id order only; a changed multiplicity is ambiguous', () => {
		const [base] = rows();
		const old = assignMappingRowIds([{ ...base, review_status: 'approved' }, { ...base, review_status: 'deprecated' }]);
		const same = assignMappingRowIds([base, base]);
		expect(mergeReviewColumns(same, [...old].reverse(), runStartedAt).rows).toEqual(old);
		const more = assignMappingRowIds([base, base, base]);
		const result = mergeReviewColumns(more, old, runStartedAt);
		expect(result).toMatchObject({ carried: 0, dropped: 2, reviewsDropped: 2 });
		expect(result.rows).toEqual(more);
	});

	it('keeps the direction, release and negation distinct when a sibling disappears', () => {
		const [base] = rows();
		const old = assignMappingRowIds([
			{ ...base, mapping_set_id: undefined, review_status: 'approved' },
			{ ...base, mapping_justification: 'Other' },
			{ ...base, predicate_modifier: 'NOT', review_status: 'deprecated' },
		], 'demo-map');
		const next = assignMappingRowIds([base, { ...base, mapping_set_id: 'other' },
			{ ...base, subject_id: base.object_id, object_id: base.subject_id }, { ...base, predicate_modifier: 'NOT' }]);
		const merged = mergeReviewColumns(next, old, runStartedAt, 'demo-map');
		expect(merged.rows.map(row => row.review_status)).toEqual(['approved', undefined, undefined, 'deprecated']);
		expect(merged).toMatchObject({ carried: 2, dropped: 1, reviewsDropped: 0 });
	});

	it('merges extras by key without overwriting local values', () => {
		const [row] = rows();
		const previous = { ...row, extra: { local: ['a'], priority: 0, flag: false } };
		const incoming = { ...row, extra: { fresh: 'new', priority: 3, flag: true } };
		const merged = mergeReviewColumns([incoming], [previous], runStartedAt);
		expect(merged.rows[0].extra).toEqual({ local: ['a'], priority: 0, flag: false, fresh: 'new' });
		expect(merged).toMatchObject({ reviewsDropped: 0, carried: 0 });
		expect(previous.extra).not.toHaveProperty('fresh');
	});

	it('carries review columns by row id, drops absent rows, and keeps managed columns from the new rows', () => {
		const next = rows();
		const existing: MappingTableRow[] = [
			{ ...next[0], subject_label: 'Old label', review_status: 'approved', reviewer: 'reviewer-1', notes: { notes: 'Checked.' } },
			{ row_id: 'm-0000000000000000', subject_id: 'demo-a:X-9', predicate_id: 'intersects_with', object_id: 'demo-b:Y-9', review_status: 'rejected' },
		];
		const merged = mergeReviewColumns(next, existing, runStartedAt);
		expect(merged.carried).toBe(1);
		expect(merged.dropped).toBe(1);
		expect(merged.rows).toHaveLength(2);
		const first = merged.rows.find((row) => row.row_id === next[0].row_id)!;
		expect(first.subject_label).toBe('New label');
		expect(first.review_status).toBe('approved');
		expect(first.reviewer).toBe('reviewer-1');
		expect(first.notes).toEqual({ notes: 'Checked.' });
		const second = merged.rows.find((row) => row.row_id === next[1].row_id)!;
		expect(second.review_status).toBeUndefined();
	});

	it('lets an existing row with no review clear a value the new row carried', () => {
		const next = rows().map((row) => ({ ...row, review_status: 'unreviewed' }));
		const merged = mergeReviewColumns(next, [{ ...next[0], review_status: undefined }], runStartedAt);
		expect(merged.rows[0].review_status).toBeUndefined();
		// A matched row with no review recorded carried nothing.
		expect(merged.carried).toBe(0);
		expect(merged.rows[1].review_status).toBe('unreviewed');
	});
});

interface MockVault {
	app: App;
	files: Map<string, string>;
	folders: Set<string>;
	calls: string[];
}

function mockVault(options: { corruptRead?: boolean; seed?: Record<string, string>; folderAt?: string } = {}): MockVault {
	const files = new Map(Object.entries(options.seed ?? {}));
	const folders = new Set<string>(options.folderAt ? [options.folderAt] : []);
	const calls: string[] = [];
	const app = {
		vault: {
			getAbstractFileByPath: (path: string) => {
				if (files.has(path)) return new TFile(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			createFolder: async (path: string) => { calls.push(`mkdir ${path}`); folders.add(path); },
			create: async (path: string, content: string) => { calls.push(`create ${path}`); files.set(path, content); return new TFile(path); },
			modify: async (file: TFile, content: string) => { calls.push(`modify ${file.path}`); files.set(file.path, content); },
			read: async (file: TFile) => {
				const content = files.get(file.path) ?? '';
				return options.corruptRead ? content.slice(0, Math.floor(content.length / 2)) : content;
			},
		},
	} as unknown as App;
	return { app, files, folders, calls };
}

describe('writeMappingTable', () => {
	const path = 'Maps/pair/demo-a-to-demo-b.mapping-table.tsv';

	it('creates the folder and the file when none exists', async () => {
		const vault = mockVault();
		const outcome = await writeMappingTable(vault.app, { path, header, rows: rows() });
		expect(outcome.created).toBe(true);
		expect(vault.calls).toEqual(['mkdir Maps', 'mkdir Maps/pair', `create ${path}`]);
		const expected = serializeMappingTable(header, rows());
		expect(vault.files.get(path)).toBe(expected);
		expect(outcome.bytes).toBe(Buffer.byteLength(expected, 'utf8'));
	});

	it('keeps an existing table readable when the writer replaces every row with none', async () => {
		const vault = mockVault({ seed: { [path]: serializeMappingTable(header, rows()) } });
		vault.folders.add('Maps').add('Maps/pair');
		const merged = mergeReviewColumns([], rows(), Date.now(), header.mapping_set_id);
		expect(merged).toMatchObject({ rows: [], carried: 0, dropped: 2, reviewsDropped: 0 });
		const outcome = await writeMappingTable(vault.app, { path, header, rows: merged.rows });
		expect(outcome.created).toBe(false);
		expect(vault.calls).toEqual([`modify ${path}`]);
		expect(parseMappingTable(vault.files.get(path)!)).toEqual({
			header, rows: [], errors: [], rowErrors: [], warnings: [], provenance: 'valid',
		});
	});

	it('modifies an existing file in place', async () => {
		const vault = mockVault({ seed: { [path]: 'old' } });
		vault.folders.add('Maps').add('Maps/pair');
		const outcome = await writeMappingTable(vault.app, { path, header, rows: rows() });
		expect(outcome.created).toBe(false);
		expect(vault.calls).toEqual([`modify ${path}`]);
		expect(vault.files.get(path)).toBe(serializeMappingTable(header, rows()));
	});

	it('throws an actionable error when the read-back does not match', async () => {
		const vault = mockVault({ corruptRead: true });
		await expect(writeMappingTable(vault.app, { path, header, rows: rows() }))
			.rejects.toThrow(`Could not verify the mapping table after writing ${path}. Check the folder is writable and not synced by another tool, then run the import again.`);
	});

	it('refuses when a folder sits at the table path', async () => {
		const vault = mockVault({ folderAt: path });
		await expect(writeMappingTable(vault.app, { path, header, rows: rows() })).rejects.toThrow(/a folder already exists/);
		expect(vault.calls.some((call) => call.startsWith('create') || call.startsWith('modify'))).toBe(false);
	});
});
