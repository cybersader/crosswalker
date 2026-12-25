/**
 * Issue #310: keep reviewed mapping table rows in a companion file on refresh
 * instead of deleting them, restore exact returning claims, and keep removed
 * rows out of every active consumer.
 *
 * Synthetic data only: `demo-a:` / `demo-b:` ids.
 */
import type { App } from 'obsidian';
import { TFile, TFolder, parseYaml } from 'obsidian';
import { importSssom } from '../src/import/sssom-importer';
import { parseMappingTable, serializeMappingTable } from '../src/mappings/mapping-table';
import { readMappingTables } from '../src/mappings/mapping-table-reader';
import {
	REMOVED_REVIEWS_FORMAT,
	REMOVED_REVIEWS_SUFFIX,
	parseRemovedReviews,
	removedReviewsPathFor,
} from '../src/mappings/removed-reviews';
import { computeMappingSetDigests, readMappingSet } from '../src/mappings/mapping-set';
import { discoverImportSets } from '../src/generation/import-set';
import { applyMigrations } from '../src/tier2/migrations';
import { projectFromTier1 } from '../src/tier2/projector';
import { readVaultTree } from '../src/export/vault-reader';
import { exportFolderAsSssomTsv } from '../src/export/sssom-exporter';
import { exportFolderAsStrmTsv } from '../src/export/strm-tsv-exporter';
import { ExportSnapshot } from '../src/export/export-snapshot';
import { mappingPivotSource } from '../src/views/mapping-pivot';
import { loadConnectionsSnapshot } from '../src/graph/connections-query';
import { MappingTablePickerModal } from '../src/views/mapping-table-picker';
import { TableReviewStore } from '../src/mappings/table-review-store';
import { classifyArtifact } from '../src/audit/package/classify-artifact';
import { utf8EncodeBytes } from '../src/audit/contracts';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite');

const FOLDER = '_crosswalker/mappings/demo-a-to-demo-b';
const TABLE = `${FOLDER}/demo-a-to-demo-b.mapping-table.tsv`;
const COMPANION = `${FOLDER}/demo-a-to-demo-b${REMOVED_REVIEWS_SUFFIX}`;

function sssom(rows: string[], extraHeader: string[] = []): string {
	return [
		'# mapping_set_id: "https://example.test/demo-map"',
		'# subject_source: "demo-a"',
		'# object_source: "demo-b"',
		'# mapping_provider: "Demo provider"',
		'# mapping_date: "2026-12-24"',
		'# license: "https://example.test/license"',
		...extraHeader,
		'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence',
		...rows,
	].join('\n');
}

const ROW_A1 = 'demo-a:A-1\tControl A1\tskos:exactMatch\tdemo-b:B-1\tTarget B1\tsemapv:ManualMappingCuration\t0.9';
const ROW_A01 = 'demo-a:A-01\tControl A1\tskos:exactMatch\tdemo-b:B-1\tTarget B1\tsemapv:ManualMappingCuration\t0.9';
const ROW_A2 = 'demo-a:A-2\tControl A2\tskos:relatedMatch\tdemo-b:B-2\tTarget B2\tsemapv:ManualMappingCuration\t0.5';
const ROW_A3 = 'demo-a:A-3\tControl A3\tskos:broadMatch\tdemo-b:B-3\tTarget B3\tsemapv:ManualMappingCuration\t0.7';
const ROW_A4 = 'demo-a:A-4\tControl A4\tskos:narrowMatch\tdemo-b:B-4\tTarget B4\tsemapv:ManualMappingCuration\t0.8';
const ROW_A5 = 'demo-a:A-5\tControl A5\tskos:closeMatch\tdemo-b:B-5\tTarget B5\tsemapv:ManualMappingCuration\t0.6';

interface VaultHooks {
	onCreate?: (path: string, content: string) => void;
	onModify?: (path: string, content: string) => void;
	onRead?: (path: string, content: string) => string;
}

function makeVault(hooks: VaultHooks = {}) {
	const written = new Map<string, string>();
	const folders = new Set<string>();
	const ops: string[] = [];
	const fileOf = (path: string) => Object.assign(new TFile(path), { stat: { mtime: 0 }, extension: path.split('.').pop() });
	const frontmatterOf = (path: string) => {
		const match = (written.get(path) ?? '').match(/^---\n([\s\S]*?)\n---/);
		return match ? parseYaml(match[1]) : undefined;
	};
	const read = async (file: { path: string }) => {
		if (!written.has(file.path)) throw new Error('missing');
		const content = written.get(file.path)!;
		return hooks.onRead ? hooks.onRead(file.path, content) : content;
	};
	const app = {
		vault: {
			getMarkdownFiles: () => [...written.keys()].filter((p) => p.endsWith('.md')).map(fileOf),
			getFiles: () => [...written.keys()].map(fileOf),
			getFileByPath: (path: string) => (written.has(path) ? fileOf(path) : null),
			getAbstractFileByPath: (path: string) => {
				if (written.has(path)) return fileOf(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			adapter: {
				exists: async (path: string) => written.has(path) || folders.has(path),
				read: async (path: string) => written.get(path)!,
				write: async (path: string, text: string) => { written.set(path, text); },
				mkdir: async (path: string) => { folders.add(path); },
			},
			create: async (path: string, content: string) => {
				ops.push(`create ${path}`);
				hooks.onCreate?.(path, content);
				if (written.has(path)) throw new Error('File already exists.');
				written.set(path, content);
				return fileOf(path);
			},
			modify: async (file: { path: string }, content: string) => {
				ops.push(`modify ${file.path}`);
				hooks.onModify?.(file.path, content);
				written.set(file.path, content);
			},
			read,
			cachedRead: read,
			readBinary: async (file: { path: string }) => utf8EncodeBytes(await read(file)).buffer,
			createFolder: async (path: string) => { folders.add(path); },
		},
		metadataCache: {
			resolvedLinks: {},
			getFileCache: (file: { path: string }) => (written.has(file.path) ? { frontmatter: frontmatterOf(file.path) } : null),
		},
		fileManager: {
			processFrontMatter: async () => { throw new Error('not used'); },
		},
	} as unknown as App;
	return { app, written, folders, ops };
}

function createTestDb() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		exec(input: string | { sql: string; bind?: Record<string, unknown>; rowMode?: 'array'; returnValue?: 'resultRows' }) {
			if (typeof input === 'string') {
				sqlite.exec(input);
				return;
			}
			const statement = sqlite.prepare(input.sql);
			if (input.rowMode === 'array') statement.setReturnArrays(true);
			const bind = input.bind ?? {};
			if (input.returnValue === 'resultRows') {
				return Object.keys(bind).length > 0 ? statement.all(bind) : statement.all();
			}
			if (Object.keys(bind).length > 0) statement.run(bind);
			else statement.run();
		},
		close() {
			sqlite.close();
		},
	};
}

describe('removed-reviews companion file on mapping table refresh (#310)', () => {
	beforeEach(() => {
		jest.useFakeTimers({ now: new Date(2026, 11, 24, 12, 0, 0), doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick'] });
	});
	afterEach(() => {
		jest.useRealTimers();
	});

	it('derives the companion path from the table stem', () => {
		expect(removedReviewsPathFor(TABLE)).toBe(COMPANION);
		expect(removedReviewsPathFor(`${FOLDER}/demo-a-to-demo-b.iset-abc123.mapping-table.tsv`))
			.toBe(`${FOLDER}/demo-a-to-demo-b.iset-abc123.removed-reviews.tsv`);
	});

	it('keeps a renumbered control review in the companion file and leaves the new control unreviewed', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-1'
				? {
					...row,
					review_status: 'approved',
					reviewer: 'Alex',
					notes: { review_notes: 'Confirmed against policy.' },
					extra: { ticket: 'SEC-101' },
				}
				: row,
		)));

		// Publisher renumbers A-1 to A-01.
		const refreshed = await importSssom(app, sssom([ROW_A01, ROW_A2]), null, null, {
			...opts, importSet: { id: setId },
		});
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.rowsDropped).toBe(1);
		expect(refreshed.reviewsDropped).toBe(0);
		expect(refreshed.reviewsKept).toBe(1);
		expect(refreshed.removedReviewsPath).toBe(COMPANION);

		// New A-01 must NOT inherit A-1's approval.
		const after = parseMappingTable(written.get(TABLE)!);
		const newRow = after.rows.find((row) => row.subject_id === 'demo-a:A-01')!;
		expect(newRow.review_status).toBeUndefined();
		expect(newRow.reviewer).toBeUndefined();
		expect(newRow.notes).toBeUndefined();
		expect(newRow.extra).toBeUndefined();

		// Companion holds the old A-1 row with review work, date, release, and owning import set.
		const companionText = written.get(COMPANION);
		expect(companionText).toBeDefined();
		const companion = parseRemovedReviews(companionText!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.header.crosswalker_format).toBe(REMOVED_REVIEWS_FORMAT);
		expect(companion.header.import_set).toBe(setId);
		expect(companion.entries).toHaveLength(1);
		expect(companion.entries[0]).toMatchObject({
			subject_id: 'demo-a:A-1',
			predicate_id: 'is_equivalent_to',
			object_id: 'demo-b:B-1',
			mapping_justification: 'semapv:ManualMappingCuration',
			review_status: 'approved',
			reviewer: 'Alex',
			notes: { review_notes: 'Confirmed against policy.' },
			extra: { ticket: 'SEC-101' },
			removed_on: '2026-12-24',
			removed_from: 'https://example.test/demo-map',
		});

		// A spreadsheet may save the file with Windows line endings.
		expect(parseRemovedReviews(companionText!.replace(/\n/g, '\r\n'), setId, COMPANION)).toEqual(companion);

		// Message names count, example, file path, next step; no old warning, no em dash or middle dot.
		expect(refreshed.summary[0]).toBe(
			`1 mapping you worked on is no longer in the source. Crosswalker kept it, with your reviews, notes and fields, in ${COMPANION}: demo-a:A-1 to demo-b:B-1. If a control was renumbered, review the new mapping and copy anything you still need.`,
		);
		expect(refreshed.summary.join('\n')).not.toMatch(/Warning:|had a review decision|\u2014|·|•/);
	});

	it('keeps both reviewed rows on an ambiguous drop without guessing on incoming rows', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const source = (...scores: string[]) => sssom(scores.map((score) => ROW_A1.replace('0.9', score)));
		const first = await importSssom(app, source('0.9', '0.8'), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) => ({
			...row,
			review_status: row.confidence === '0.9' ? 'approved' : 'deprecated',
			reviewer: 'Reviewer',
		}))));

		const refreshed = await importSssom(app, source('0.7', '0.6'), null, null, { ...opts, importSet: { id: setId } });
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.rowsDropped).toBe(2);
		expect(refreshed.reviewsDropped).toBe(0);
		expect(refreshed.reviewsKept).toBe(2);
		expect(refreshed.summary[0]).toContain(`2 mappings you worked on are no longer in the source. Crosswalker kept them, with your reviews, notes and fields, in ${COMPANION}:`);

		const after = parseMappingTable(written.get(TABLE)!);
		expect(after.rows.every((row) => !row.review_status && !row.reviewer)).toBe(true);
		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries).toHaveLength(2);
		expect(companion.entries.map((entry) => [entry.confidence, entry.review_status]).sort()).toEqual([
			['0.8', 'deprecated'],
			['0.9', 'approved'],
		]);
	});

	it('keeps rows with custom fields only, and does not keep rows with proposed status only', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) => {
			if (row.subject_id === 'demo-a:A-2') return { ...row, extra: { owner: 'Security', priority: 0, active: false } };
			if (row.subject_id === 'demo-a:A-3') return { ...row, review_status: 'proposed' };
			return row;
		})));

		const refreshed = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.rowsDropped).toBe(2);
		expect(refreshed.reviewsDropped).toBe(0);
		expect(refreshed.reviewsKept).toBe(1);

		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries).toHaveLength(1);
		expect(companion.entries[0].subject_id).toBe('demo-a:A-2');
		expect(companion.entries[0].extra).toEqual({ owner: 'Security', priority: 0, active: false });
	});

	it('creates no companion file when only proposed-only rows leave', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'proposed' } : row,
		)));

		const refreshed = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.rowsDropped).toBe(1);
		expect(refreshed.reviewsDropped).toBe(0);
		expect(refreshed.reviewsKept).toBe(0);
		expect(written.has(COMPANION)).toBe(false);
		expect(refreshed.summary.join(' ')).not.toContain('no longer in the source');
		expect(refreshed.summary.join(' ')).not.toContain(REMOVED_REVIEWS_SUFFIX);
	});

	it('keeps rows with reviewer only or notes only (even when status is proposed)', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) => {
			if (row.subject_id === 'demo-a:A-2') return { ...row, reviewer: 'Alex' };
			if (row.subject_id === 'demo-a:A-3') return { ...row, review_status: 'proposed', notes: { review_notes: 'Needs check.' } };
			return row;
		})));

		const refreshed = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refreshed.generation?.success).toBe(true);
		expect(refreshed.reviewsKept).toBe(2);
		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries.map((e) => e.subject_id).sort()).toEqual(['demo-a:A-2', 'demo-a:A-3']);
	});

	it('does not restore when evidence changes or when multiple companion entries share the same content key', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2'
				? { ...row, review_status: 'approved', reviewer: 'Alex' }
				: row.subject_id === 'demo-a:A-3'
					? { ...row, review_status: 'approved', reviewer: 'First' }
					: row,
		)));

		// Drop A-2 and A-3.
		await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });

		// Return A-2 with changed confidence (0.5 -> 0.8): strict content level must NOT restore.
		const a2DiffConf = ROW_A2.replace('\t0.5', '\t0.8');
		const diffConfResult = await importSssom(app, sssom([ROW_A1, a2DiffConf]), null, null, { ...opts, importSet: { id: setId } });
		expect(diffConfResult.reviewsRestored).toBe(0);
		expect(parseMappingTable(written.get(TABLE)!).rows.find((r) => r.subject_id === 'demo-a:A-2')!.review_status).toBeUndefined();

		// Duplicate A-3 entry in companion with a different reviewer (two entries sharing same content key).
		const comp = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		const a3Entry = comp.entries.find((e) => e.subject_id === 'demo-a:A-3')!;
		const lines = written.get(COMPANION)!.trimEnd().split('\n');
		const a3Line = lines.find((line) => line.includes('demo-a:A-3'))!;
		written.set(COMPANION, `${lines.join('\n')}\n${a3Line.replace('\tFirst\t', '\tSecond\t')}\n`);
		expect(parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION).entries.filter((e) => e.row_id === a3Entry.row_id)).toHaveLength(2);

		// Returning A-3 with two ambiguous companion entries must NOT restore either.
		const ambiguousReturn = await importSssom(app, sssom([ROW_A1, ROW_A3]), null, null, { ...opts, importSet: { id: setId } });
		expect(ambiguousReturn.generation?.success).toBe(true);
		expect(ambiguousReturn.reviewsRestored).toBe(0);
		expect(parseMappingTable(written.get(TABLE)!).rows.find((r) => r.subject_id === 'demo-a:A-3')!.review_status).toBeUndefined();
	});

	it('appends on a second refresh without losing earlier entries and caps summary examples at three', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3, ROW_A4, ROW_A5]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) => ({
			...row, review_status: 'approved', reviewer: 'Alex',
		}))));

		// First refresh drops A-5.
		const r1 = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3, ROW_A4]), null, null, { ...opts, importSet: { id: setId } });
		expect(r1.reviewsKept).toBe(1);

		// Second refresh on the next day drops A-1, A-2, A-3, A-4 (4 reviewed rows -> 3 examples + "and 1 more").
		jest.setSystemTime(new Date(2026, 11, 25, 12, 0, 0));
		const r2 = await importSssom(app, sssom([ROW_A01]), null, null, { ...opts, importSet: { id: setId } });
		expect(r2.generation?.success).toBe(true);
		expect(r2.reviewsKept).toBe(4);
		expect(r2.summary[0]).toContain('4 mappings you worked on are no longer in the source.');
		expect(r2.summary[0]).toContain('and 1 more.');

		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries).toHaveLength(5);
		expect(companion.entries[0]).toMatchObject({ subject_id: 'demo-a:A-5', removed_on: '2026-12-24' });
		expect(companion.entries.slice(1).map((e) => e.subject_id).sort()).toEqual([
			'demo-a:A-1', 'demo-a:A-2', 'demo-a:A-3', 'demo-a:A-4',
		]);
		expect(companion.entries.slice(1).every((e) => e.removed_on === '2026-12-25')).toBe(true);
	});

	it('running the same refresh twice with no change keeps companion byte-identical with no duplicates', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved', reviewer: 'Alex' } : row,
		)));

		const r1 = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(r1.reviewsKept).toBe(1);
		const companionAfterR1 = written.get(COMPANION)!;

		const r2 = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(r2.generation?.success).toBe(true);
		expect(r2.rowsDropped).toBe(0);
		expect(r2.reviewsKept).toBe(0);
		expect(written.get(COMPANION)).toBe(companionAfterR1);
		expect(r2.summary.join(' ')).not.toContain('no longer in the source');
	});

	it('restores a returning row with exact claim and evidence, pruning companion only after table write, and never restores changed relationships or ids', async () => {
		const { app, written, ops } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2, ROW_A3]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) => {
			if (row.subject_id === 'demo-a:A-2') {
				return {
					...row,
					review_status: 'approved',
					reviewer: 'Alex',
					notes: { review_notes: 'Keep me on return.' },
					extra: { ticket: 'SEC-202' },
				};
			}
			if (row.subject_id === 'demo-a:A-3') {
				return { ...row, review_status: 'approved', reviewer: 'Morgan' };
			}
			return row;
		})));

		// Drop A-2 and A-3.
		const drop = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(drop.reviewsKept).toBe(2);

		// A-2 returns identically; A-3 returns with a DIFFERENT relationship (exactMatch instead of broadMatch).
		ops.length = 0;
		const rowA3Changed = ROW_A3.replace('skos:broadMatch', 'skos:exactMatch');
		const returned = await importSssom(app, sssom([ROW_A1, ROW_A2, rowA3Changed]), null, null, { ...opts, importSet: { id: setId } });
		expect(returned.generation?.success).toBe(true);
		expect(returned.reviewsRestored).toBe(1);
		expect(returned.summary.join('\n')).toContain('1 mapping you worked on is in the source again, unchanged. Crosswalker restored your earlier review, notes and fields.');

		// Order proof: table write happened BEFORE companion prune.
		const tableModifyIdx = ops.indexOf(`modify ${TABLE}`);
		const companionModifyIdx = ops.indexOf(`modify ${COMPANION}`);
		expect(tableModifyIdx).toBeGreaterThanOrEqual(0);
		expect(companionModifyIdx).toBeGreaterThan(tableModifyIdx);

		const after = parseMappingTable(written.get(TABLE)!);
		const a2 = after.rows.find((row) => row.subject_id === 'demo-a:A-2')!;
		expect(a2).toMatchObject({
			review_status: 'approved',
			reviewer: 'Alex',
			notes: { review_notes: 'Keep me on return.' },
			extra: { ticket: 'SEC-202' },
		});
		// Changed relationship for A-3 must NEVER get the old approval.
		const a3 = after.rows.find((row) => row.subject_id === 'demo-a:A-3')!;
		expect(a3.review_status).toBeUndefined();
		expect(a3.reviewer).toBeUndefined();

		// Companion no longer holds A-2, still holds the old A-3 broadMatch entry.
		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries).toHaveLength(1);
		expect(companion.entries[0]).toMatchObject({
			subject_id: 'demo-a:A-3',
			predicate_id: 'is_narrower_than',
			review_status: 'approved',
		});
	});

	it('preserves notes with tabs, newlines, and quotes through drop and return', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const trickyNote = 'Line one\nLine two\twith a tab\n"Quoted" value\tand more';
		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2'
				? {
					...row,
					review_status: 'in_review',
					reviewer: 'Sam\tLead',
					notes: { review_notes: trickyNote, extra_notes: 'Second\tnote\nline' },
					extra: { comment: 'a\tb\nc' },
				}
				: row,
		)));

		const dropped = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(dropped.generation?.success).toBe(true);
		const companion = parseRemovedReviews(written.get(COMPANION)!, setId, COMPANION);
		expect(companion.errors).toEqual([]);
		expect(companion.entries[0].notes).toEqual({ review_notes: trickyNote, extra_notes: 'Second\tnote\nline' });
		expect(companion.entries[0].reviewer).toBe('Sam\tLead');
		expect(companion.entries[0].extra).toEqual({ comment: 'a\tb\nc' });

		const restored = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: { id: setId } });
		expect(restored.generation?.success).toBe(true);
		const after = parseMappingTable(written.get(TABLE)!);
		const a2 = after.rows.find((row) => row.subject_id === 'demo-a:A-2')!;
		expect(a2.notes).toEqual({ review_notes: trickyNote, extra_notes: 'Second\tnote\nline' });
		expect(a2.reviewer).toBe('Sam\tLead');
		expect(a2.extra).toEqual({ comment: 'a\tb\nc' });
	});

	it('leaves the mapping table byte-identical when writing or verifying the companion file fails', async () => {
		// Case 1: write throws.
		const failWrite = makeVault({
			onCreate: (path) => {
				if (path === COMPANION) throw new Error('disk full');
			},
		});
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(failWrite.app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;
		const parsed = parseMappingTable(failWrite.written.get(TABLE)!);
		const reviewedTable = serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved' } : row,
		));
		failWrite.written.set(TABLE, reviewedTable);

		const refusedWrite = await importSssom(failWrite.app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refusedWrite.generation?.success).toBe(false);
		expect(refusedWrite.generation?.errors[0].message).toMatch(/removed reviews|companion|disk full/i);
		expect(failWrite.written.get(TABLE)).toBe(reviewedTable);

		// Case 2: read-back verification mismatch on companion.
		const failVerify = makeVault({
			onRead: (path, content) => (path === COMPANION ? content.slice(0, Math.floor(content.length / 2)) : content),
		});
		const first2 = await importSssom(failVerify.app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId2 = first2.generation!.importSetId!;
		const parsed2 = parseMappingTable(failVerify.written.get(TABLE)!);
		const reviewedTable2 = serializeMappingTable(parsed2.header, parsed2.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved' } : row,
		));
		failVerify.written.set(TABLE, reviewedTable2);

		const refusedVerify = await importSssom(failVerify.app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId2 } });
		expect(refusedVerify.generation?.success).toBe(false);
		expect(refusedVerify.generation?.errors[0].message).toMatch(/verify/i);
		expect(failVerify.written.get(TABLE)).toBe(reviewedTable2);
	});

	it('stops and leaves the mapping table byte-identical when the companion file is damaged', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;
		const parsed = parseMappingTable(written.get(TABLE)!);
		const reviewedTable = serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved' } : row,
		));
		written.set(TABLE, reviewedTable);
		written.set(COMPANION, `# crosswalker_format: "${REMOVED_REVIEWS_FORMAT}"\n# import_set: "${setId}"\nnot a valid tsv header\n`);

		const refused = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refused.generation?.success).toBe(false);
		expect(refused.generation?.errors[0].message).toContain(COMPANION);
		expect(written.get(TABLE)).toBe(reviewedTable);
	});

	it('stops and leaves the mapping table byte-identical when the companion file belongs to another set', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;
		const parsed = parseMappingTable(written.get(TABLE)!);
		const reviewedTable = serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved' } : row,
		));
		written.set(TABLE, reviewedTable);
		// Same path, valid format, but owned by a different import set.
		written.set(COMPANION, [
			`# crosswalker_format: "${REMOVED_REVIEWS_FORMAT}"`,
			'# import_set: "iset-other9"',
			'row_id\tsubject_id\tpredicate_id\tobject_id\tsssom_predicate\tpredicate_modifier\tmapping_justification\tconfidence\tsubject_label\tobject_label\tsubject_note\tobject_note\tmapping_provider\tmapping_set_id\treview_status\treviewer\tcrosswalker_notes\tcrosswalker_extra\tremoved_on\tremoved_from',
			'',
		].join('\n'));

		const refused = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refused.generation?.success).toBe(false);
		expect(refused.generation?.errors[0].message).toContain('iset-other9');
		expect(refused.generation?.errors[0].message).toContain(setId);
		expect(written.get(TABLE)).toBe(reviewedTable);
	});

	it('keeps companion rows out of counts, digests, exports, queries, graph, review view, and package classification', async () => {
		const { app, written } = makeVault();
		const opts = { runTier2Projection: false, mappingForm: 'table' as const };
		const first = await importSssom(app, sssom([ROW_A1, ROW_A2]), null, null, { ...opts, importSet: 'new-set-qualified' });
		const setId = first.generation!.importSetId!;

		const parsed = parseMappingTable(written.get(TABLE)!);
		written.set(TABLE, serializeMappingTable(parsed.header, parsed.rows.map((row) =>
			row.subject_id === 'demo-a:A-2' ? { ...row, review_status: 'approved', reviewer: 'Alex' } : row,
		)));

		const refreshed = await importSssom(app, sssom([ROW_A1]), null, null, { ...opts, importSet: { id: setId } });
		expect(refreshed.generation?.success).toBe(true);
		expect(written.has(COMPANION)).toBe(true);

		// 1. Counts & discovery
		const tables = await readMappingTables(app);
		expect(tables.map((t) => t.path)).toEqual([TABLE]);
		const sets = await discoverImportSets(app);
		expect(sets).toHaveLength(1);
		expect(sets[0]).toMatchObject({ id: setId, rowCount: 1, paths: [TABLE] });

		// 2. Digests & release record
		const release = await readMappingSet(app, sets[0]);
		expect(release).toBeDefined();
		expect(release!.assertion_count).toBe(1);
		const liveRows = parseMappingTable(written.get(TABLE)!).rows;
		const expectedDigests = computeMappingSetDigests(liveRows);
		expect(release!.membership_digest).toBe(expectedDigests.membership_digest);
		expect(release!.content_digest).toBe(expectedDigests.content_digest);

		// 3. Exports (vault reader, SSSOM, STRM, ExportSnapshot)
		const tree = await readVaultTree(app, FOLDER);
		expect(tree.crosswalkEdges).toHaveLength(1);
		expect(tree.crosswalkEdges[0].subject_id).toBe('demo-a:A-1');
		expect(tree.skipped).toEqual([]);
		const sssomExport = await exportFolderAsSssomTsv(app, FOLDER);
		expect(sssomExport.rowCount).toBe(1);
		expect(sssomExport.tsv).not.toContain('demo-a:A-2');
		const strmExport = await exportFolderAsStrmTsv(app, FOLDER);
		expect(strmExport.rowCount).toBe(1);
		expect(strmExport.tsv).not.toContain('A-2');
		const snapshot = new ExportSnapshot(app);
		expect((await snapshot.tables(FOLDER)).map((t) => t.path)).toEqual([TABLE]);

		// 4. Queries (Tier 2 SQLite projector + mappingPivotSource matrix and details)
		const db = createTestDb();
		try {
			await applyMigrations(db);
			const projected = await projectFromTier1(app, db, { projectionMode: 'full' });
			expect(projected.success).toBe(true);
			expect(projected.counts.mappings).toBe(1);
			expect(projected.counts.mapping_tables).toBe(1);
			const rows = db.exec({
				sql: 'SELECT subject_id FROM mappings',
				rowMode: 'array',
				returnValue: 'resultRows',
			}) as unknown[][];
			expect(rows).toEqual([['demo-a:A-1']]);
		} finally {
			db.close();
		}
		const pivotMatrix = await mappingPivotSource(app, { set: setId, threshold: 0 }, [], () => true);
		expect(pivotMatrix.entries).toEqual([{ subject_id: 'demo-a:A-1', object_id: 'demo-b:B-1' }]);
		const pivotDetails = await mappingPivotSource(app, { set: setId, details: true, expectedNotes: 0 }, [], () => true);
		expect(pivotDetails.entries).toHaveLength(1);
		expect(pivotDetails.entries[0].subject_id).toBe('demo-a:A-1');

		// 5. Graph / Connections snapshot
		const connections = await loadConnectionsSnapshot(app);
		expect(connections.coverage.assertionsRead).toBe(1);
		expect(connections.tree.crosswalkEdges).toHaveLength(1);
		expect(connections.tree.crosswalkEdges[0].subject_id).toBe('demo-a:A-1');

		// 6. Review view (picker & TableReviewStore)
		const picker = new MappingTablePickerModal(app, () => {});
		expect(picker.getItems().map((f) => f.path)).toEqual([TABLE]);
		const store = new TableReviewStore(app, {
			project: async () => {},
			markers: async () => ({ markers: [], unusable: [] }),
		}, TABLE);
		const loaded = await store.load();
		expect(loaded.table.rows).toHaveLength(1);
		expect(loaded.table.rows[0].subject_id).toBe('demo-a:A-1');

		// 7. Package artifact classifier
		const classified = classifyArtifact(COMPANION, utf8EncodeBytes(written.get(COMPANION)!), parseYaml);
		expect(classified.role).not.toBe('mapping-table');
		expect(classified.role).toBe('asset');
	});
});
