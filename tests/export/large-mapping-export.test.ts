/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webcrypto, createHash } from 'node:crypto';
import type { App } from 'obsidian';
import { exportFolderAsOscal } from '../../src/export/oscal-mapping-collection';
import { exportFolderAsSssomTsv } from '../../src/export/sssom-exporter';
import { exportFolderAsStrmTsv } from '../../src/export/strm-tsv-exporter';
import { MAPPING_TABLE_FORMAT, serializeMappingTable, type MappingTableRow } from '../../src/mappings/mapping-table';

const size = 10_000;
const hash = (s: string) => `sha256-${createHash('sha256').update(s).digest('hex')}`;

function fixture(form: 'notes' | 'table', catalogs = false) {
	const rows: MappingTableRow[] = Array.from({ length: size }, (_, i) => ({
		row_id: String(i).padStart(5, '0'), subject_id: `demo-a:c-${i}`, predicate_id: 'is_equivalent_to', object_id: `demo-b:c-${i}`,
		mapping_justification: 'Synthetic\t"quoted"\r\njustification',
	}));
	const id = 'iset-demo12';
	const provenance = { import_set: { id, scheme: 'endpoint-v1', mapping_form: form } };
	// Independent oracle for the exact sorted UTF-8 lines in the Tier 1 contract.
	const claims = rows.map(r => `${r.subject_id}\t${r.predicate_id}\t${r.object_id}\t`);
	const record = { kind: 'mapping-set', id_origin: 'declared', mapping_set_id: 'urn:example:synthetic', assertion_count: size,
		membership_digest: hash([...claims].sort().join('\n')),
		content_digest: hash(claims.map((line, i) => `${line}\t${rows[i].mapping_justification}\t\t`).sort().join('\n')) };
	const notes = new Map<string, Record<string, unknown>>();
	const files = new Map<string, string>();
	if (form === 'notes') {
		for (const [i, row] of rows.entries()) notes.set(`Maps/${size - i}.md`, { ...row, kind: 'crosswalk-edge', curie: `edge:${i}`, _crosswalker: provenance });
		// A moved release record must still be found outside the exported folder.
		notes.set('Releases/record.md', { ...record, _crosswalker: provenance });
	} else {
		files.set('Maps/set.mapping-table.tsv', serializeMappingTable({ crosswalker_format: MAPPING_TABLE_FORMAT, crosswalker_provenance: provenance, mapping_set: record }, rows));
	}
	if (catalogs) {
		for (const name of ['source', 'target', 'bindings']) {
			const doc = JSON.parse(readFileSync(resolve(__dirname, `../fixtures/oscal-1.2.3/${name}.json`), 'utf8'));
			if (doc.catalog) doc.catalog.groups = [{ id: 'group', title: 'Synthetic controls', controls: rows.map((_, i) => ({ id: `c-${i}`, title: `Control ${i}` })) }];
			files.set(`${name}.json`, JSON.stringify(doc));
		}
	}
	const counts = { listings: 0, metadata: 0, reads: 0 };
	const app = {
		vault: {
			readBinary: async ({ path }: { path: string }) => { counts.reads++; return new TextEncoder().encode(files.get(path)!).buffer; },
			getFileByPath: (path: string) => files.has(path) ? { path } : null,
			getFiles: () => { counts.listings++; return [...notes.keys(), ...files.keys()].map(path => ({ path })); },
			read: async ({ path }: { path: string }) => { counts.reads++; return files.get(path)!; },
		},
		metadataCache: { getFileCache: ({ path }: { path: string }) => { counts.metadata++; return { frontmatter: notes.get(path) }; } },
	} as unknown as App;
	return { app, counts, record };
}

const MIN_HEARTBEATS = 20;
const MAX_MEDIAN_GAP_MS = 30;
const MAX_P95_GAP_MS = 60;
const MAX_SINGLE_GAP_MS = process.env.CI ? 250 : 200;

function percentile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return 0;
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
	return sorted[index];
}

async function measure<T>(run: () => Promise<T>) {
	const start = performance.now();
	let previous = start, beats = 0;
	const gaps: number[] = [];
	const beat = () => {
		const now = performance.now();
		gaps.push(now - previous);
		previous = now;
	};
	const timer = setInterval(() => { beats++; beat(); }, 5);
	try {
		const result = await run();
		beat(); // Include a blocking final serialization even if no timer gets to fire afterward.
		const sorted = [...gaps].sort((a, b) => a - b);
		return {
			result,
			beats,
			median: percentile(sorted, 0.5),
			p95: percentile(sorted, 0.95),
			longest: sorted[sorted.length - 1] ?? 0,
			elapsed: previous - start,
		};
	} finally { clearInterval(timer); }
}

function expectBoundedHostStalls(
	label: string,
	stats: { elapsed: number; beats: number; median: number; p95: number; longest: number },
) {
	console.info(
		`${label}: elapsed ${stats.elapsed.toFixed(1)} ms, median ${stats.median.toFixed(1)} ms, p95 ${stats.p95.toFixed(1)} ms, max ${stats.longest.toFixed(1)} ms (${stats.beats} beats)`,
	);
	expect(stats.beats).toBeGreaterThanOrEqual(MIN_HEARTBEATS);
	expect(stats.median).toBeLessThan(MAX_MEDIAN_GAP_MS);
	expect(stats.p95).toBeLessThan(MAX_P95_GAP_MS);
	expect(stats.longest).toBeLessThan(MAX_SINGLE_GAP_MS);
}

it.each([['SSSOM', exportFolderAsSssomTsv], ['STRM', exportFolderAsStrmTsv]] as const)(
	'%s: 10,000 recorded mappings have identical export bytes and bounded host stalls', async (format, run) => {
		let expected: string | undefined;
		for (const form of ['notes', 'table'] as const) {
			const { app, counts, record } = fixture(form);
			const stats = await measure(() => run(app, 'Maps'));
			const { result } = stats;
			expect(result.skipped).toEqual([]);
			expect(result.rowCount).toBe(size);
			expect(result.release_record).toBe('recorded'); // recomputed from the emitted rows
			if ('record' in result) expect(result.record?.membership_digest).toBe(record.membership_digest);
			if (expected === undefined) expected = result.tsv;
			else expect(result.tsv).toBe(expected);
			expect(counts).toEqual({ listings: 1, metadata: form === 'notes' ? size + 1 : 0, reads: form === 'notes' ? 0 : 1 });
			expectBoundedHostStalls(`${format} ${form}`, stats);
		}
	}, 30_000,
);

it('OSCAL: 10,000 mappings resolve from catalogs with identical bytes and bounded host stalls', async () => {
	if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
	let expected: string | undefined;
	for (const form of ['notes', 'table'] as const) {
		const { app, counts } = fixture(form, true);
		const stats = await measure(() => exportFolderAsOscal(app, 'Maps', 'bindings.json'));
		const { result } = stats;
		expect(result.rowCount).toBe(size);
		expect(JSON.parse(result.json)['mapping-collection'].mappings[0].maps).toHaveLength(size);
		if (expected === undefined) expected = result.json;
		else expect(result.json).toBe(expected);
		expect(counts).toEqual({ listings: 1, metadata: form === 'notes' ? size + 1 : 0, reads: form === 'notes' ? 3 : 4 });
		expectBoundedHostStalls(`OSCAL ${form}`, stats);
	}
}, 30_000);
