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

it('CLI: all four commands succeed and return the same release without a plugin step', () => {
	expect(imported).toEqual({ status: 0, stderr: '', stdout: expect.stringContaining('4 written') });
	expect(exported).toEqual({ status: 0, stderr: '', stdout: expect.stringContaining('Release record: recorded.') });
	expect(read(cliOut)).toBe(read(source));
});

it('CLI: a typed table with a plain .tsv filename and companion release file routes to the typed importer', () => {
	const plainTable = join(root, 'plain-export.tsv');
	const plainSidecar = join(root, 'plain-export.mapping-set.json');
	const plainVault = join(root, 'plain-vault');
	const plainOut = join(root, 'plain-out.sssom.tsv');
	fs.mkdirSync(plainVault);
	expect(exportFile(first, 'strm', plainTable)).toEqual({
		status: 0, stderr: '', stdout: `Exported 4 rows from Maps to ${plainTable}.\nRelease record: recorded. Release file written to ${plainSidecar}.\n`,
	});
	expect(cw(plainVault, 'import', '--source', plainTable, '--destination', 'Maps')).toEqual({
		status: 0, stderr: '', stdout: expect.stringContaining('4 written'),
	});
	expect(exportFile(plainVault, 'sssom', plainOut)).toEqual({
		status: 0, stderr: '', stdout: expect.stringContaining('Release record: recorded.'),
	});
	expect(read(plainOut)).toBe(read(source));
}, 35_000);

it('CLI: prints importer warnings, N/A strength counts, and ignored columns without keeping unknown columns', async () => {
	const warnVault = join(root, 'warn-vault');
	const naVault = join(root, 'na-vault');
	const badVault = join(root, 'bad-vault');
	for (const dir of [warnVault, naVault, badVault]) fs.mkdirSync(dir);

	const warnFile = join(root, 'warn.sssom.tsv');
	fs.writeFileSync(warnFile, [
		'subject_id\tpredicate_id\tobject_id\tmapping_justification\tcustom_rating',
		'demo-a:X-1\tdemo-a:touches\tdemo-b:Y-1\tsemapv:ManualMappingCuration\tgold',
	].join('\n') + '\n');
	const warnRun = cw(warnVault, 'import', '--source', warnFile, '--destination', 'Maps');
	expect(warnRun.status).toBe(0);
	expect(warnRun.stderr).toContain('warning: Crosswalker does not know the relationship "demo-a:touches", so it stored those mappings as an overlap ("intersects_with").');
	expect(warnRun.stdout).toContain('Ignored 1 column that Crosswalker does not import: custom_rating.');
	const warnTree = await readVaultTree(createFsApp(warnVault) as never, 'Maps');
	expect(warnTree.crosswalkEdges).toHaveLength(1);
	expect(warnTree.crosswalkEdges[0].frontmatter).not.toHaveProperty('custom_rating');

	const naFile = join(root, 'na-strength.typed-mappings.tsv');
	fs.writeFileSync(naFile, [
		'Focal Document\tFocal Document Element\tReference Document\tReference Document Element\tRelationship\tStrength of Relationship (Optional)\tRationale\textra_col',
		'demo-a\tX-1\tdemo-b\tY-1\tequal\t n/a \tNot peers.\tgold',
		'demo-a\tX-2\tdemo-b\tY-2\tsubset of\t8\tPartial.\tsilver',
	].join('\n') + '\n');
	const naRun = cw(naVault, 'import', '--source', naFile, '--destination', 'Maps');
	expect(naRun.status).toBe(0);
	expect(naRun.stderr).toBe('');
	expect(naRun.stdout).toContain('1 mapping row had strength N/A and was imported with no strength recorded.');
	expect(naRun.stdout).toContain('Ignored 1 column that Crosswalker does not import: extra_col.');
	const naTree = await readVaultTree(createFsApp(naVault) as never, 'Maps');
	expect(naTree.crosswalkEdges).toHaveLength(2);
	const x1 = naTree.crosswalkEdges.find((edge) => edge.subject_id === 'demo-a:X-1')!;
	const x2 = naTree.crosswalkEdges.find((edge) => edge.subject_id === 'demo-a:X-2')!;
	expect(x1.match_confidence).toBeUndefined();
	expect(x1.frontmatter).not.toHaveProperty('extra_col');
	expect(x2.match_confidence).toBe(0.8);

	const badFile = join(root, 'bad-strength.typed-mappings.tsv');
	fs.writeFileSync(badFile, [
		'Focal Document\tFocal Document Element\tReference Document\tReference Document Element\tRelationship\tStrength of Relationship (Optional)\tRationale',
		'demo-a\tX-1\tdemo-b\tY-1\tequal\t11\tOut of range.',
	].join('\n') + '\n');
	const badRun = cw(badVault, 'import', '--source', badFile, '--destination', 'Maps');
	expect(badRun.status).toBe(1);
	expect(badRun.stderr).toContain('1 mapping row has a strength that is not a whole number from 0 to 10 (row 1).');
	expect(badRun.stderr).not.toContain('Row -1:');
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
