/**
 * export-parity.test.ts — CLI vs plugin export parity tests:
 *   1. Zero-row exports do not write empty files or clobber prior outputs across csv, sssom, and strm.
 *   2. Stale `.mapping-set.json` companion files are removed when `cw export --format strm` exports a set without a release record.
 *   3. Recorded, recorded-partial, and derived release statuses are reported in CLI output (matching plugin notices).
 *   4. Saved recipes in `_crosswalker/import-recipes/` resolve identically on `cw export --format csv` and plugin export.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import Papa from 'papaparse';
import { parseExecutionRecord, sha256DigestBytes } from '../../src/audit/contracts';

import { runCli } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { exportFolderAsCsv } from '../../src/export/csv-exporter';
import { partialExportLine } from '../../src/export/exported-set-record';
import { releaseRecordLine } from '../../src/export/sssom-exporter';
import { releaseFilePathFor } from '../../src/export/strm-tsv-exporter';
import { obsidianRecipeLibraryFiles } from '../../src/import/recipe-library-modal';
import { recipeRunDigest } from '../../src/import/recipe-runs';
import { loadRecipeDocument } from '../../src/import/recipe-document';
import { saveToLibrary } from '../../src/import/recipe-library';
import { buildNoteContent } from '../../src/generation/generation-engine';
import type { CrosswalkerImportRecipe } from '../../src/types/generated/recipe';
import { captureIo, installByteFile, tempDir } from './helpers';

function exportsIn(vault: string) {
	const dir = path.join(vault, '_crosswalker/executions');
	return fs.readdirSync(dir).filter(name => name.endsWith('.json'))
		.map(name => {
			const parsed = parseExecutionRecord(fs.readFileSync(path.join(dir, name), 'utf8'));
			if (!parsed.ok) throw Error(parsed.errors.join('; '));
			return parsed.value;
		})
		.filter(record => record.operation === 'export');
}

installByteFile();

const SET_ID = 'https://example.test/mappings/demo-a-to-demo-b';
const LICENSE = 'https://creativecommons.org/publicdomain/zero/1.0/';

const FULL_SSSOM = [
	`# mapping_set_id: "${SET_ID}"`,
	'# mapping_set_version: "2026.1"',
	'# mapping_set_title: "Demo A to Demo B"',
	`# license: "${LICENSE}"`,
	'# subject_source: "demo-a"',
	'# object_source: "demo-b"',
	'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence\tpredicate_modifier',
	'demo-a:X-1\tskos:exactMatch\tdemo-b:Y-1\tsemapv:ManualMappingCuration\t0.9\t',
	'demo-a:X-2\tskos:relatedMatch\tdemo-b:Y-2\tsemapv:LexicalMatching\t0.5\t',
	'demo-a:X-3\tskos:broadMatch\tdemo-b:Y-3\tsemapv:ManualMappingCuration\t0.7\t',
].join('\n');

const NEGATED_SSSOM = [
	`# mapping_set_id: "${SET_ID}"`,
	`# license: "${LICENSE}"`,
	'# subject_source: "demo-a"',
	'# object_source: "demo-b"',
	'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence\tpredicate_modifier',
	'demo-a:X-1\tskos:exactMatch\tdemo-b:Y-1\tsemapv:ManualMappingCuration\t0.9\t',
	'demo-a:X-2\tskos:broadMatch\tdemo-b:Y-2\tsemapv:ManualMappingCuration\t0.7\tNOT',
].join('\n');

function writeTempFile(dir: string, name: string, content: string): string {
	const target = path.join(dir, name);
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content, 'utf8');
	return target;
}

describe('cw export — zero-row handling across all formats', () => {
	it.each(['csv', 'sssom', 'strm'] as const)(
		'format %s: does not create output files or parent directories on 0 exportable rows',
		async (format) => {
			const vault = tempDir(`zero-new-${format}`);
			writeTempFile(vault, 'Empty/plain.md', '# Just a regular note\n');
			const outDir = path.join(tempDir(`zero-out-${format}`), 'nested', 'dir');
			const out = path.join(outDir, format === 'csv' ? 'export.csv' : 'export.tsv');

			const res = captureIo();
			const code = await runCli(['export', '--vault', vault, '--folder', 'Empty', '--format', format, '--out', out], res.io);

			expect(code).toBe(1);
			expect(res.err.join('\n')).toContain(`Nothing to export from Empty as ${format}`);
			expect(fs.existsSync(out)).toBe(false);
			expect(fs.existsSync(outDir)).toBe(false);
			expect(exportsIn(vault)).toMatchObject([{ status: 'failed', outputs: { state: 'not_reached' }, errors: [{ code: `export.${format}.failed` }] }]);
			if (format === 'strm') {
				expect(fs.existsSync(releaseFilePathFor(out))).toBe(false);
			}
		},
	);

	it.each(['csv', 'sssom', 'strm'] as const)(
		'format %s: preserves prior output (and companion release file) on 0 exportable rows',
		async (format) => {
			const vault = tempDir(`zero-keep-${format}`);
			writeTempFile(vault, 'Empty/plain.md', '# Just a regular note\n');
			const outDir = tempDir(`zero-keep-out-${format}`);
			const out = path.join(outDir, format === 'csv' ? 'export.csv' : 'export.tsv');
			fs.writeFileSync(out, 'prior output bytes\n', 'utf8');
			const companion = releaseFilePathFor(out);
			if (format === 'strm') fs.writeFileSync(companion, '{"prior":true}\n', 'utf8');

			const res = captureIo();
			const code = await runCli(['export', '--vault', vault, '--folder', 'Empty', '--format', format, '--out', out], res.io);

			expect(code).toBe(1);
			expect(fs.readFileSync(out, 'utf8')).toBe('prior output bytes\n');
			if (format === 'strm') {
				expect(fs.readFileSync(companion, 'utf8')).toBe('{"prior":true}\n');
			}
		},
	);

	it('says why every note was skipped when a CSV export has nothing to write', async () => {
		const vault = tempDir('cw-csv-all-skipped-');
		fs.mkdirSync(path.join(vault, 'Docs'));
		fs.writeFileSync(path.join(vault, 'Docs/own.md'), '---\nowner: x\n---\ntext\n');
		const out = path.join(vault, 'docs.csv');
		const cap = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Docs', '--format', 'csv', '--out', out], cap.io)).toBe(1);
		expect(JSON.stringify(cap)).toContain('1 skipped (Docs/own.md): Crosswalker did not create this note.');
		expect(fs.existsSync(out)).toBe(false);
	});

	it('csv on a mappings-only folder exits 1 with guidance and writes nothing', async () => {
		const vault = tempDir('csv-on-mappings');
		const src = writeTempFile(tempDir('src'), 'demo.sssom.tsv', FULL_SSSOM);
		const imported = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Maps', '--deterministic'], imported.io)).toBe(0);

		const out = path.join(tempDir('csv-on-mappings-out'), 'nested', 'out.csv');
		const res = captureIo();
		const code = await runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'csv', '--out', out], res.io);

		expect(code).toBe(1);
		expect(res.err.join('\n')).toContain('holds 3 mappings and no concepts');
		expect(exportsIn(vault)[0].errors[0].message).toContain('holds 3 mappings and no concepts');
		expect(fs.existsSync(out)).toBe(false);
	});
});

describe('cw export — release record status and stale companion cleanup', () => {
	it('observes command-line output after rename and omits host paths from failure causes', async () => {
		const vault = tempDir('observed-exports');
		const src = writeTempFile(tempDir('src'), 'demo.sssom.tsv', FULL_SSSOM);
		expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Maps'], captureIo().io)).toBe(0);
		const dir = tempDir('output with spaces');
		const out = path.join(dir, 'output.tsv');
		const run = (file: string) => runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'sssom', '--out', file], captureIo().io);
		const rename = fs.renameSync;
		const spy = jest.spyOn(jest.requireActual<typeof fs>('node:fs'), 'renameSync').mockImplementation((from, to) => {
			rename(from, to);
			if (to === out) fs.appendFileSync(out, '!');
		});
		try { expect(await run(out)).toBe(1); } finally { spy.mockRestore(); }
		const actual = fs.readFileSync(out);
		expect(exportsIn(vault)[0]).toMatchObject({ status: 'partial', outputs: { items: [
			{ sha256: sha256DigestBytes(actual), byte_length: actual.length },
		] } });
		const folder = path.join(dir, 'folder.tsv');
		fs.mkdirSync(folder);
		expect(await run(folder)).toBe(1);
		const failed = exportsIn(vault).find(r => r.status === 'failed')!;
		expect(failed.errors[0].message).toContain('folder.tsv is not a file');
		expect(JSON.stringify(failed)).not.toContain(dir);
	});

	it('keeps a companion write refusal without leaking the destination directory', async () => {
		const vault = tempDir('companion-cause');
		const src = writeTempFile(tempDir('src'), 'demo.sssom.tsv', FULL_SSSOM);
		expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Maps'], captureIo().io)).toBe(0);
		const out = path.join(tempDir('private output'), 'draft files', 'review.tsv');
		fs.mkdirSync(releaseFilePathFor(out), { recursive: true });
		expect(await runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'strm', '--out', out], captureIo().io)).toBe(1);
		const message = exportsIn(vault)[0].errors[0].message;
		expect(message).toContain('review.mapping-set.json because that path is not a file');
		expect(message).not.toContain('draft files');
		expect(message).not.toContain('files/');
	});

	it('records duplicate release deletion on a filesystem refresh but not on the next refresh', async () => {
		const vault = tempDir('duplicate-release');
		const src = writeTempFile(tempDir('src'), 'demo.sssom.tsv', FULL_SSSOM);
		const run = async (set?: string) => {
			const dir = path.join(vault, '_crosswalker/executions');
			const before = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
			expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Maps', ...(set ? ['--set', set] : [])], captureIo().io)).toBe(0);
			const name = fs.readdirSync(dir).find(n => n.endsWith('.json') && !before.includes(n))!;
			const parsed = parseExecutionRecord(fs.readFileSync(path.join(dir, name), 'utf8'));
			if (!parsed.ok) throw Error(parsed.errors.join('; '));
			return parsed.value;
		};
		const first = await run();
		if (first.outputs.state !== 'recorded') throw Error('No release');
		const kept = first.outputs.items.find(i => i.kind === 'mapping-set')!.path;
		const duplicate = kept + '.copy.md';
		const bytes = fs.readFileSync(path.join(vault, kept));
		fs.writeFileSync(path.join(vault, duplicate), bytes);
		expect((await run(first.import_set_id)).outputs).toMatchObject({ items: [
			{ path: kept, kind: 'mapping-set', action: 'updated' },
			{ path: duplicate, kind: 'mapping-set', action: 'deleted', previous_sha256: sha256DigestBytes(bytes) },
		] });
		expect(fs.existsSync(path.join(vault, duplicate))).toBe(false);
		expect((await run(first.import_set_id)).outputs).toMatchObject({ items: [] });
	});

	it('reports recorded, recorded-partial, and derived status for sssom and strm, and removes stale strm companion files', async () => {
		const vault = tempDir('release-status');
		const src = writeTempFile(tempDir('src-full'), 'demo.sssom.tsv', FULL_SSSOM);
		expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Recorded', '--deterministic'], captureIo().io)).toBe(0);

		const outDir = tempDir('release-out');
		const sssomOut = path.join(outDir, 'crosswalk.sssom.tsv');
		const strmOut = path.join(outDir, 'typed.tsv');
		const strmCompanion = releaseFilePathFor(strmOut);

		// 1. Recorded full export: sssom & strm
		const sssomRec = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded', '--format', 'sssom', '--out', sssomOut], sssomRec.io)).toBe(0);
		expect(sssomRec.err).toEqual([]);
		expect(sssomRec.out).toContain(releaseRecordLine('recorded'));

		const strmRec = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded', '--format', 'strm', '--out', strmOut], strmRec.io)).toBe(0);
		expect(strmRec.err).toEqual([]);
		expect(strmRec.out.join('\n')).toContain('Release record: recorded.');
		expect(fs.existsSync(strmCompanion)).toBe(true);
		expect(JSON.parse(fs.readFileSync(strmCompanion, 'utf8')).mapping_set_id).toBe(SET_ID);

		const receipt = exportsIn(vault).find(r => r.outputs.state === 'recorded' && r.outputs.items[0].kind === 'sssom-tsv');
		expect(receipt?.mapping_set).toMatchObject({ mapping_set_id: SET_ID, mapping_set_version: '2026.1', membership_digest: expect.any(String), content_digest: expect.any(String) });
		const previous = sha256DigestBytes(fs.readFileSync(sssomOut));

		// 2. Recorded-partial export: move one mapping note into a subfolder and export only that subfolder
		const recordedDir = path.join(vault, 'Recorded');
		const edgeFiles = fs.readdirSync(recordedDir)
			.filter((name) => name.endsWith('.md') && /kind: crosswalk-edge/.test(fs.readFileSync(path.join(recordedDir, name), 'utf8')))
			.sort();
		expect(edgeFiles).toHaveLength(3);
		fs.mkdirSync(path.join(recordedDir, 'Sub'), { recursive: true });
		fs.renameSync(path.join(recordedDir, edgeFiles[0]), path.join(recordedDir, 'Sub', edgeFiles[0]));

		const sssomPartial = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded/Sub', '--format', 'sssom', '--out', sssomOut], sssomPartial.io)).toBe(0);
		expect(sssomPartial.out).toContain(partialExportLine(1, 3));

		const strmPartial = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded/Sub', '--format', 'strm', '--out', strmOut], strmPartial.io)).toBe(0);
		expect(strmPartial.out.join('\n')).toContain(partialExportLine(1, 3));
		expect(fs.existsSync(strmCompanion)).toBe(true);

		expect(exportsIn(vault)).toContainEqual(expect.objectContaining({ outputs: { state: 'recorded', items: [expect.objectContaining({
			kind: 'sssom-tsv', action: 'updated', previous_sha256: previous,
		})] } }));

		// 3. Derived export (no release record): remove the mapping-set note, then re-export to the SAME strmOut path.
		// The stale `.mapping-set.json` companion written above must be deleted.
		for (const name of fs.readdirSync(recordedDir)) {
			const full = path.join(recordedDir, name);
			if (name.endsWith('.md') && /kind: mapping-set/.test(fs.readFileSync(full, 'utf8'))) {
				fs.unlinkSync(full);
			}
		}

		const sssomDerived = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded', '--format', 'sssom', '--out', sssomOut], sssomDerived.io)).toBe(0);
		expect(sssomDerived.out).toContain(releaseRecordLine('derived'));
		// Without the release record, license is absent and must be warned (not fabricated).
		expect(sssomDerived.err.join('\n')).toContain('Omitted required license header');

		const strmDerived = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Recorded', '--format', 'strm', '--out', strmOut], strmDerived.io)).toBe(0);
		expect(strmDerived.out.join('\n')).toContain('Release record: derived from rows (no release record). No release file was written.');
		expect(strmDerived.out.join('\n')).toContain('Removed stale release file');
		expect(fs.existsSync(strmCompanion)).toBe(false);
	});

	it('reports recorded-partial on strm when explicit negation is skipped', async () => {
		const vault = tempDir('strm-negation');
		const src = writeTempFile(tempDir('src-neg'), 'neg.sssom.tsv', NEGATED_SSSOM);
		expect(await runCli(['import', '--vault', vault, '--source', src, '--destination', 'Maps', '--deterministic'], captureIo().io)).toBe(0);

		const out = path.join(tempDir('strm-neg-out'), 'typed.tsv');
		const res = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'strm', '--out', out], res.io)).toBe(0);
		expect(res.out.join('\n')).toContain('1 note skipped');
		expect(res.out.join('\n')).toContain(partialExportLine(1, 2));
		const [receipt] = exportsIn(vault);
		expect(receipt.mapping_set).toMatchObject({ mapping_set_id: SET_ID, assertion_count: 2 });
		expect(receipt.warnings).toContainEqual(expect.objectContaining({ code: 'export.note_skipped', path: expect.any(String), message: expect.stringMatching(/negation/i) }));
		expect(receipt.outputs).toMatchObject({ state: 'recorded', items: [
			{ path: 'typed.tsv', kind: 'strm-tsv', action: 'created', sha256: sha256DigestBytes(fs.readFileSync(out)), byte_length: fs.statSync(out).size },
			{ path: path.basename(releaseFilePathFor(out)), kind: 'mapping-set', action: 'created' },
		] });
		expect(JSON.stringify(receipt)).not.toContain(path.dirname(out));
		expect(fs.existsSync(releaseFilePathFor(out))).toBe(true);
	});
});

describe('cw export --format csv — saved recipe library parity', () => {
	const rawRecipe = {
		recipe: 'custom-saved-demo',
		source: {
			ontology: 'custom-demo',
			levels: ['family', 'control'],
		},
		target: {
			auto_heading: '{Name}',
			layout: [
				{ level: 'family', mechanism: 'folder', template: '{Family}' },
				{ level: 'control', mechanism: 'file', template: '{Code|fs-safe}.md' },
			],
			also_emit: {
				frontmatter: {
					managed: {
						code: '{Code}',
						owner: '{Owner}',
					},
				},
				body: [
					{ template: '{Summary}', position: 'section', heading: 'Summary', heading_depth: 2, format: 'text' },
				],
			},
		},
	} as unknown as CrosswalkerImportRecipe;

	it('resolves saved recipes from _crosswalker/import-recipes/ identically to the plugin', async () => {
		const vault = tempDir('saved-recipe-cli');
		const setupApp = createFsApp(vault);
		const loaded = loadRecipeDocument(rawRecipe, { origin: 'bundled' });
		expect(loaded.ok).toBe(true);
		if (!loaded.ok) throw new Error('expected valid recipe');
		// Save ONLY in the vault's recipe library (no kept copy in _crosswalker/import-sets/).
		const saved = await saveToLibrary(obsidianRecipeLibraryFiles(setupApp as never), loaded.document, {
			name: 'Custom Saved Demo',
			mode: 'new',
		});
		expect(saved.ok).toBe(true);
		if (!saved.ok) throw new Error('expected recipe save to succeed');
		const digest = recipeRunDigest(saved.recipe);

		writeTempFile(
			vault,
			'Frameworks/Custom/Access/C-1.md',
			buildNoteContent(
				{
					curie: 'custom-demo:C-1',
					kind: 'concept',
					title: 'First Control',
					code: 'C-1',
					owner: 'Security Team',
					_crosswalker: {
						spec_version: '0.1',
						recipe: {
							id: saved.id,
							recipe_document_digest: digest,
						},
						import_set: { id: 'iset-saved1', scheme: 'endpoint-v1' },
					},
				},
				'<!-- crosswalker:body:start v=1 -->\n# First Control\n\n## Summary\n\nVerify access quarterly.\n<!-- crosswalker:body:end -->\n',
			),
		);

		const out = path.join(tempDir('saved-recipe-out'), 'custom.csv');
		const cliRes = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Frameworks/Custom', '--format', 'csv', '--out', out], cliRes.io)).toBe(0);
		expect(cliRes.err).toEqual([]);
		expect(cliRes.out.join('\n')).not.toContain('exported properties only');

		const cliCsv = fs.readFileSync(out, 'utf8');
		const app = createFsApp(vault);
		const pluginRes = await exportFolderAsCsv(app as never, 'Frameworks/Custom', {
			library: obsidianRecipeLibraryFiles(app as never),
		});
		expect(cliCsv).toBe(pluginRes.csv);

		const parsed = Papa.parse<Record<string, string>>(cliCsv, { header: true, skipEmptyLines: true });
		expect(parsed.meta.fields).toEqual(expect.arrayContaining(['Code', 'Name', 'Owner', 'Summary']));
		expect(parsed.data).toEqual([
			expect.objectContaining({
				Code: 'C-1',
				Name: 'First Control',
				Owner: 'Security Team',
				Summary: 'Verify access quarterly.',
			}),
		]);
	});

	it('clearly reports properties-only fallback when a referenced saved recipe is absent and no kept copy exists', async () => {
		const vault = tempDir('missing-recipe-cli');
		writeTempFile(
			vault,
			'Frameworks/Custom/C-1.md',
			buildNoteContent(
				{
					curie: 'custom-demo:C-1',
					kind: 'concept',
					title: 'First Control',
					owner: 'Security Team',
					_crosswalker: {
						spec_version: '0.1',
						recipe: {
							id: 'deleted-saved-recipe',
							recipe_document_digest: 'sha256-' + 'a'.repeat(64),
						},
						import_set: { id: 'iset-gone01', scheme: 'endpoint-v1' },
					},
				},
				'# First Control\n',
			),
		);

		const out = path.join(tempDir('missing-recipe-out'), 'custom.csv');
		const cliRes = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Frameworks/Custom', '--format', 'csv', '--out', out], cliRes.io)).toBe(0);
		expect(cliRes.out.join('\n')).toContain('exported properties only, recipe no longer in the library');
		expect(fs.existsSync(out)).toBe(true);
	});
});
