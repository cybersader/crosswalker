/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { computeMappingSetDigests } from '../../src/mappings/mapping-set';
import { MAPPING_TABLE_FORMAT, serializeMappingTable } from '../../src/mappings/mapping-table';
import { REPO, tempDir } from './helpers';

// Unlike an in-process call to runCli, a fresh process has no Jest handles keeping it alive.
function cw(args: string[], mode = '', debug = false) {
	const extra = mode ? ['--preload', './tests/cli/process-fixture.mjs'] : [];
	const result = spawnSync('bun', [...extra, '--preload', './cli/preload.ts', 'cli/main.ts', ...args], {
		cwd: REPO, encoding: 'utf8', timeout: 15_000, env: { ...process.env, CW_TEST_PROCESS: mode, NODE_DEBUG: debug ? 'cw' : '' },
	});
	if (result.error) throw result.error;
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const root = tempDir('process');
const maps = join(root, 'mappings');
const concepts = join(root, 'concepts');
const count = 513;

beforeAll(() => {
	fs.mkdirSync(join(maps, 'Maps'), { recursive: true });
	const rows = Array.from({ length: count }, (_, i) => ({
		row_id: `r${i}`, subject_id: `demo-a:c-${i}`, predicate_id: 'is_equivalent_to', object_id: `demo-b:c-${i}`,
		mapping_justification: 'semapv:ManualMappingCuration',
	}));
	fs.writeFileSync(join(maps, 'Maps/set.mapping-table.tsv'), serializeMappingTable({
		crosswalker_format: MAPPING_TABLE_FORMAT,
		crosswalker_provenance: { import_set: { id: 'iset-demo12', scheme: 'endpoint-v1', mapping_form: 'table' } },
		mapping_set: { kind: 'mapping-set', id_origin: 'declared', mapping_set_id: 'urn:example:synthetic',
			license: 'https://creativecommons.org/publicdomain/zero/1.0/', ...computeMappingSetDigests(rows) },
	}, rows));
	for (const file of ['source.json', 'target.json', 'bindings.json']) {
		const doc = JSON.parse(fs.readFileSync(join(REPO, 'tests/fixtures/oscal-1.2.3', file), 'utf8'));
		if (doc.catalog) doc.catalog.groups = [{ id: 'group', title: 'Synthetic', controls: rows.map((_, i) => ({ id: `c-${i}`, title: `Control ${i}` })) }];
		fs.writeFileSync(join(maps, file), JSON.stringify(doc));
	}
	// CSV exports concepts, not mappings. Seed those through the same entry point.
	fs.mkdirSync(concepts);
	const source = join(root, 'controls.csv');
	fs.writeFileSync(source, ['id,name,family,family_name,parent,description',
		...rows.map((_, i) => `AC-${i + 1},Control ${i},AC,Access Control,,Synthetic`)].join('\n'));
	expect(cw(['import', '--vault', concepts, '--source', source, '--ontology', 'nist-mini', '--destination', 'Controls']))
		.toMatchObject({ status: 0, stdout: expect.stringContaining(`Imported ${count} rows`) });
}, 20_000);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

// A collection has no place for justifications, and says so.
const oscalLeavesOut = expect.stringMatching(new RegExp(`^warning: Not in this file: justifications on ${count} mappings\\. .*\\n$`));

it.each(['oscal', 'sssom', 'strm', 'csv'])('cw waits for every batch of %s exports', (format) => {
	for (const mode of ['', 'unref']) {
		const out = join(root, `export${mode}.${format}`);
		const args = ['export', '--vault', format === 'csv' ? concepts : maps, '--folder', format === 'csv' ? 'Controls' : 'Maps',
			'--format', format, '--out', out];
		if (format === 'oscal') args.push('--bindings', 'bindings.json');
		expect(cw(args, mode)).toEqual({ status: 0, stderr: format === 'oscal' ? oscalLeavesOut : '', stdout: expect.stringContaining(`Exported ${count} `) });
		const text = fs.readFileSync(out, 'utf8');
		if (format === 'oscal') expect(JSON.parse(text)['mapping-collection'].mappings[0].maps).toHaveLength(count);
		else expect(text.trim().split('\n').filter(line => !line.startsWith('#')).slice(1)).toHaveLength(count);
	}
}, 35_000);

it('cw fails if the command never settles', () => {
	expect(cw([], 'pending')).toEqual({ status: 1, stdout: '', stderr: expect.stringMatching(/did not finish.*try again/i) });
}, 20_000);

it('cw reports a rejected command and its cause without a runtime stack trace', () => {
	expect(cw([], 'reject')).toEqual({ status: 1, stdout: '', stderr: expect.stringMatching(/^Crosswalker stopped: fixture rejected.*try again\.\n$/) });
});

it.each(['missing', 'empty'])('cw refuses success when the STRM release file is %s', (mode) => {
	const out = join(root, `${mode}.tsv`);
	const result = cw(['export', '--vault', maps, '--folder', 'Maps', '--format', 'strm', '--out', out], mode);
	expect(result).toEqual({ status: 1, stdout: '', stderr: expect.stringContaining(join(root, `${mode}.mapping-set.json`)) });
});

it('cw refuses success if applying graph settings leaves no graph file', () => {
	const result = cw(['graph', 'configure', '--vault', concepts, '--apply'], 'graph');
	expect(result).toEqual({ status: 1, stdout: '', stderr: expect.stringContaining('graph.json') });
});

const oscal = (out: string) => ['export', '--vault', maps, '--folder', 'Maps', '--format', 'oscal', '--bindings', 'bindings.json', '--out', out];

it('keeps hashing after the recovery timer for an earlier stall expires', () => {
	const result = cw([], 'progress', true);
	expect(result).toEqual({ status: 0, stdout: 'Finished 80 batches\n', stderr: expect.stringContaining('Command still pending') });
});

it('preserves the last OSCAL export across stalled digests and interrupted writes', () => {
	const dir = join(root, 'last-good');
	fs.mkdirSync(dir);
	const out = join(dir, 'collection.json');
	const previous = 'Previous export\n';
	fs.writeFileSync(out, previous);
	for (const mode of ['stalled-digest', 'interrupted-write']) {
		const result = cw(oscal(out), mode);
		expect(result).toEqual({ status: 1, stdout: '', stderr: expect.stringContaining(mode === 'stalled-digest' ? 'did not finish' : out) });
		expect(fs.readFileSync(out, 'utf8')).toBe(previous);
		expect(fs.readdirSync(dir)).toEqual(['collection.json']);
	}
	expect(cw(oscal(out))).toMatchObject({ status: 0, stderr: oscalLeavesOut });
	expect(JSON.parse(fs.readFileSync(out, 'utf8'))['mapping-collection'].mappings[0].maps).toHaveLength(count);
	expect(fs.readdirSync(dir)).toEqual(['collection.json']);
}, 50_000);

it('copies an intentionally empty license file in a stack build', () => {
	const sources = join(root, 'sources');
	const file = 'Frameworks/license.txt';
	fs.mkdirSync(join(sources, 'Frameworks'), { recursive: true });
	fs.writeFileSync(join(sources, file), '');
	const stack = join(root, 'license.stack.json');
	fs.writeFileSync(stack, JSON.stringify({ stack: 'v0', id: 'empty-license', label: 'License', description: 'Synthetic license.',
		public: true, requires: [file], steps: [{ kind: 'license', id: 'terms', folder: 'Materials', file,
			publisher: 'Example', style: 'terms', url: 'https://example.org/terms' }] }));
	const vault = join(root, 'built');
	expect(cw(['stack', 'build', '--file', stack, '--sources-dir', sources, '--vault', vault])).toMatchObject({ status: 0, stderr: '' });
	expect(fs.readFileSync(join(vault, 'Materials/LICENSE.txt'), 'utf8')).toBe('');
});

it('exports multiple OSCAL batches without activating the recovery timer', () => {
	const out = join(root, 'real.json');
	const start = Date.now();
	expect(cw(oscal(out), '', true)).toEqual({ status: 0, stdout: expect.stringContaining(`Exported ${count} `), stderr: oscalLeavesOut });
	expect(Date.now() - start).toBeLessThan(10_000);
	expect(JSON.parse(fs.readFileSync(out, 'utf8'))['mapping-collection'].mappings[0].maps).toHaveLength(count);
}, 20_000);
