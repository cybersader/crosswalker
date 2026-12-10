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

async function measure<T>(run: () => Promise<T>) {
	const start = performance.now();
	let previous = start, longest = 0, beats = 0;
	const beat = () => { const now = performance.now(); longest = Math.max(longest, now - previous); previous = now; };
	const timer = setInterval(() => { beats++; beat(); }, 5);
	try {
		const result = await run();
		beat(); // Include a blocking final serialization even if no timer gets to fire afterward.
		return { result, longest, beats, elapsed: previous - start };
	} finally { clearInterval(timer); }
}

it.each([['SSSOM', exportFolderAsSssomTsv], ['STRM', exportFolderAsStrmTsv]] as const)(
	'%s: 10,000 recorded mappings have identical export bytes and bounded host stalls', async (format, run) => {
		let expected: string | undefined;
		for (const form of ['notes', 'table'] as const) {
			const { app, counts, record } = fixture(form);
			const { result, elapsed, beats, longest } = await measure(() => run(app, 'Maps'));
			expect(result.skipped).toEqual([]);
			expect(result.rowCount).toBe(size);
			expect(result.release_record).toBe('recorded'); // recomputed from the emitted rows
			if ('record' in result) expect(result.record?.membership_digest).toBe(record.membership_digest);
			if (expected === undefined) expected = result.tsv;
			else expect(result.tsv).toBe(expected);
			expect(counts).toEqual({ listings: 1, metadata: form === 'notes' ? size + 1 : 0, reads: form === 'notes' ? 0 : 1 });
			console.info(`${format} ${form}: elapsed ${elapsed.toFixed(1)} ms, longest heartbeat gap ${longest.toFixed(1)} ms (${beats} beats)`);
			expect(beats).toBeGreaterThan(10);
			expect(longest).toBeLessThan(100);
		}
	}, 30_000,
);

it('OSCAL: 10,000 mappings resolve from catalogs with identical bytes and bounded host stalls', async () => {
	if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
	let expected: string | undefined;
	for (const form of ['notes', 'table'] as const) {
		const { app, counts } = fixture(form, true);
		const { result, elapsed, beats, longest } = await measure(() => exportFolderAsOscal(app, 'Maps', 'bindings.json'));
		expect(result.rowCount).toBe(size);
		expect(JSON.parse(result.json)['mapping-collection'].mappings[0].maps).toHaveLength(size);
		if (expected === undefined) expected = result.json;
		else expect(result.json).toBe(expected);
		expect(counts).toEqual({ listings: 1, metadata: form === 'notes' ? size + 1 : 0, reads: form === 'notes' ? 3 : 4 });
		console.info(`OSCAL ${form}: elapsed ${elapsed.toFixed(1)} ms, longest heartbeat gap ${longest.toFixed(1)} ms (${beats} beats)`);
		expect(beats).toBeGreaterThan(10);
		expect(longest).toBeLessThan(100);
	}
}, 30_000);
