/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { createFsApp } from '../../cli/fs-app';
import { runImportStrm } from '../../src/import/strm-importer';
import { readVaultTree } from '../../src/export/vault-reader';
import { REPO, tempDir } from './helpers';

const fixtures = join(REPO, 'tests/fixtures/mapping-exchange');
const root = tempDir('exchange');
const source = join(fixtures, 'common.sssom.tsv');
const table = join(root, 'common.typed-mappings.tsv');
const sidecar = join(root, 'common.typed-mappings.mapping-set.json');
const read = (path: string) => fs.readFileSync(path, 'utf8');

function cw(vault: string, verb: string, ...args: string[]) {
	const result = spawnSync('bun', ['--preload', './cli/preload.ts', 'cli/main.ts', verb, '--vault', vault, ...args], {
		cwd: REPO, encoding: 'utf8', timeout: 15_000,
	});
	if (result.error) throw result.error;
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const first = join(root, 'first');
const cliOnly = join(root, 'cli-only');
const viaPlugin = join(root, 'via-plugin');
const exportFile = (vault: string, format: string, out: string) => cw(vault, 'export', '--folder', 'Maps', '--format', format, '--out', out);

let imported: ReturnType<typeof cw>, exported: ReturnType<typeof cw>;
const cliOut = join(root, 'cli-only.sssom.tsv');

beforeAll(() => {
	for (const vault of [first, cliOnly, viaPlugin]) fs.mkdirSync(vault);
	expect(cw(first, 'import', '--source', source, '--destination', 'Maps')).toEqual({
		status: 0, stderr: '', stdout: expect.stringContaining('Imported common.sssom.tsv into Maps: 4 written. Set id: '),
	});
	expect(exportFile(first, 'strm', table)).toEqual({
		status: 0, stderr: '', stdout: `Exported 4 rows from Maps to ${table}.\nRelease record: recorded. Release file written to ${sidecar}.\n`,
	});
	expect(read(table)).toBe(read(join(fixtures, 'common.typed-mappings.tsv')));
	expect(JSON.parse(read(sidecar))).toEqual(JSON.parse(read(join(fixtures, 'common.typed-mappings.mapping-set.json'))));
	imported = cw(cliOnly, 'import', '--source', table, '--destination', 'Maps');
	exported = exportFile(cliOnly, 'sssom', cliOut);
}, 65_000);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

// The registered import-typed-mappings CLI gap. Keep the full acceptance test
// alongside the current refusal so a new dispatch must reconcile both.
it.failing('CLI: all four commands succeed and return the same release without a plugin step', () => {
	expect(imported).toEqual({ status: 0, stderr: '', stdout: expect.stringContaining('4 written') });
	expect(exported).toEqual({ status: 0, stderr: '', stdout: expect.stringContaining('Release record: recorded.') });
	expect(read(cliOut)).toBe(read(source));
});

it('CLI: a typed table takes the generic source route, not the mapping importer', async () => {
	expect(imported).toEqual({ status: 1, stdout: '', stderr: [1, 2, 3, 4].map(i =>
		`Row ${i}: Tier 1 validation failed for row ${i} (Maps/X${i}.md): (root): must have required property 'subject_id'; (root): must have required property 'predicate_id'; (root): must have required property 'object_id'; (root): must match "then" schema. Fix the source data or configuration, then run the import again.\n`,
	).join('') });
	const tree = await readVaultTree(createFsApp(cliOnly) as never, 'Maps');
	expect(tree.crosswalkEdges).toHaveLength(0);
	expect(fs.existsSync(cliOut)).toBe(false);
	expect(exported).toEqual({
		status: 1, stdout: '', stderr: 'Nothing to export from Maps as sssom. Check the folder holds mappings. No files were written. Any earlier export at this location is unchanged and out of date.\n',
	});
}, 35_000);

it('CLI: with the plugin importer for the STRM step, the final SSSOM is byte identical', async () => {
	const result = await runImportStrm(createFsApp(viaPlugin) as never, read(table), read(sidecar), null, null, {
		outputFolder: 'Maps', importSet: 'new', runTier2Projection: false,
	});
	expect(result).toMatchObject({ generation: { success: true, errors: [] }, release_file: 'read' });
	expect(result.release_warning).toBeUndefined();
	const out = join(root, 'via-plugin.sssom.tsv');
	expect(exportFile(viaPlugin, 'sssom', out)).toEqual({
		status: 0, stderr: '', stdout: `Exported 4 rows from Maps to ${out}.\nRelease record: recorded.\n`,
	});
	expect(read(out)).toBe(read(source));
}, 20_000);
