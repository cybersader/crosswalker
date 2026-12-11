/** @jest-environment node */
/**
 * End-to-end byte-level CLI vs browser/UI parity for all UI-supported v0 stack
 * steps (`note`, `set-fields`, `license`, `query`, `start-here`, `graph`),
 * plugin-data-free runtime discovery (outside-the-plugin invariant), and
 * zero-write failure modes.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { unzipSync } from 'fflate';
import { load } from 'js-yaml';
import { runCli, validateVault } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { discoverInstalledFrameworks } from '../../src/discovery/installed-frameworks';
import { discoverImportSets } from '../../src/generation/import-set';
import { demoGraphJson } from '../../src/graph/demo-graph';
import { graphColorGroups } from '../../src/graph/graph-colors';
import { planGraphConfiguration, readGraphDocument } from '../../src/graph/graph-configuration';
import {
	buildStackDownload,
	resolveStackInputs,
	type InputChoices,
	type StackInputFile,
} from '../../src/import/stack/stack-browser-build';
import { serializeStackFieldsYaml } from '../../src/import/stack/stack-note-text';
import {
	planStackBuild,
	type StackFile,
} from '../../src/import/stack/stack-file-contract';
import { scanQueries } from '../../src/views/query-scanner';
import { captureIo, tempDir } from './helpers';

const ALPHA_LICENSE = 'Alpha Public License v1.0\nRedistribution permitted for synthetic tests.\n';
const BETA_LICENSE = 'Beta Public License v2.0\nDistinct terms for duplicate-basename disambiguation.\n';
const DELTA_TERMS = 'Delta Open Terms v1.0\nOptional terms file supplied in a distinct folder.\n';

/** Read every file under `root` (including `.obsidian/`), keyed by vault-relative POSIX path. */
function readAllFiles(root: string): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else out.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
		}
	};
	walk(root);
	return out;
}

/** Extract a ZIP Blob produced by `buildStackDownload` into vault-relative byte buffers. */
async function unpackVaultZip(blob: Blob, stackId: string): Promise<Map<string, Buffer>> {
	const raw = unzipSync(new Uint8Array(await blob.arrayBuffer()));
	const prefix = `Vault-${stackId}/`;
	const out = new Map<string, Buffer>();
	for (const [entryPath, bytes] of Object.entries(raw)) {
		expect(entryPath.startsWith(prefix)).toBe(true);
		out.set(entryPath.slice(prefix.length), Buffer.from(bytes));
	}
	return out;
}

/** Build an in-memory `StackInputFile` lookup backed by a real sources folder on disk. */
function diskLookup(sourcesDir: string, rootPrefix: string): (vaultPath: string) => StackInputFile | undefined {
	return (vaultPath: string) => {
		const prefix = rootPrefix ? `${rootPrefix}/` : '';
		if (prefix && !vaultPath.startsWith(prefix)) return undefined;
		const rel = prefix ? vaultPath.slice(prefix.length) : vaultPath;
		const full = path.join(sourcesDir, rel);
		if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return undefined;
		return {
			path: vaultPath,
			available: () => fs.statSync(full, { throwIfNoEntry: false })?.isFile() ?? false,
			text: () => Promise.resolve(fs.readFileSync(full, 'utf8')),
		};
	};
}

function writeSourceFiles(sourcesDir: string, files: Record<string, string>): void {
	for (const [rel, content] of Object.entries(files)) {
		const full = path.join(sourcesDir, rel);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content, 'utf8');
	}
}

/**
 * Synthetic v0 stack covering every currently UI-supported step kind:
 * `note` (with YAML edge cases, empty frontmatter, Tier 1 managed concept note,
 * and canonical v2 saved-query index), `set-fields`, `license` (wrapped-md with
 * duplicate basenames in distinct folders, plus terms optional missing and
 * optional present with duplicate basenames), `query`, `start-here`, and `graph`.
 */
function syntheticParityStack(): StackFile {
	return {
		stack: 'v0',
		id: 'synthetic-ui-cli-parity',
		label: 'Synthetic UI/CLI Parity Stack',
		description: 'Synthetic v0 stack covering all browser-supported step kinds and YAML edge cases.',
		public: true,
		requires: [
			'Frameworks/alpha/LICENSE.txt',
			'Frameworks/beta/LICENSE.txt',
		],
		guard: { emptyOrMarker: 'Start here.md' },
		steps: [
			{
				kind: 'note',
				id: 'edge-cases-note',
				path: 'Notes/Edge cases.md',
				frontmatter: {
					z_first: 'key order stays as written',
					a_second: 'colon: inside value',
					colon_url: 'https://example.org:8443/catalog:v1',
					curie: 'synth:EDGE-01',
					dollar_special: '$& $$ $\' $` $1 #not-a-comment @at %pct',
					wikilink: '[[Catalog/SYN-1]]',
					quotes: 'say "hello" and \'goodbye\'',
					bool_true: true,
					bool_false: false,
					str_true: 'true',
					str_yes: 'yes',
					num_int: 42,
					num_float: 0.75,
					str_num: '042',
					null_val: null,
					str_null: 'null',
					tags: ['alpha', 'beta: gamma', 'yes', 'true', '[[Start here]]'],
					empty_list: [],
					mixed_list: [1, true, false, null, 'x: y'],
					nested: {
						z_nested: 'last alphabetically',
						a_nested: 'first: alphabetically',
						flags: [true, false],
					},
					multiline_strip: 'Line one\nLine two: detail\nLine three',
					multiline_keep: 'First line\nSecond line\n',
				},
				body: 'Synthetic body with $& and [[Catalog/SYN-1]].',
			},
			{
				kind: 'note',
				id: 'empty-frontmatter-note',
				path: 'Notes/Empty frontmatter.md',
				frontmatter: {},
				body: 'Starts with empty frontmatter before set-fields.',
			},
			{
				kind: 'note',
				id: 'managed-concept-note',
				path: 'Catalog/SYN-1.md',
				frontmatter: {
					curie: 'synth:SYN-1',
					title: 'Synthetic Control One',
					aliases: ['SYN-1'],
					tags: ['framework/synth/core'],
					_crosswalker: {
						spec_version: 'https://crosswalker.dev/spec/tier1.schema.json',
						source_ref: {
							file: 'synthetic-stack',
							curie: 'synth:SYN-1',
							source_hash: 'sha256-0000000000000000000000000000000000000000000000000000000000000001',
						},
						produced_at: '2026-12-10T00:00:00.000Z',
						producer: {
							kind: 'external-cli',
							name: 'synthetic-stack',
							version: '0.1.0',
						},
						import_set: {
							id: 'iset-synth1',
							scheme: 'endpoint-v1',
						},
						recipe: {
							id: 'synthetic-recipe',
							hash: 'sha256-0000000000000000000000000000000000000000000000000000000000000002',
						},
					},
				},
				body: '# Synthetic Control One\n\nIdentity-discovered note outside Frameworks/.',
			},
			{
				kind: 'set-fields',
				id: 'prepend-review-fields',
				folder: 'Notes',
				files: ['Edge cases.md', 'Empty frontmatter.md'],
				fields: {
					review_status: 'pending: check',
					dollar_pattern: '$&',
					reviewed: false,
					review_tags: ['v0', 'yes', 'a: b'],
					review_note: 'Line A\nLine B',
				},
			},
			{
				kind: 'license',
				id: 'alpha-license',
				folder: 'Materials/Alpha',
				publisher: 'Alpha Synthetic Org',
				url: 'https://example.org/alpha/license',
				file: 'Frameworks/alpha/LICENSE.txt',
				style: 'wrapped-md',
				name: 'Alpha Synthetic',
				shortName: 'Alpha',
				license: 'Alpha Public License v1.0',
			},
			{
				kind: 'license',
				id: 'beta-license',
				folder: 'Materials/Beta',
				publisher: 'Beta Synthetic Org',
				url: 'https://example.org/beta/license',
				file: 'Frameworks/beta/LICENSE.txt',
				style: 'wrapped-md',
				name: 'Beta Synthetic',
				shortName: 'Beta',
				license: 'Beta Public License v2.0',
			},
			{
				kind: 'license',
				id: 'gamma-missing-optional-terms',
				folder: 'Materials/Gamma',
				publisher: 'Gamma Synthetic Org',
				url: 'https://example.org/gamma/terms',
				file: 'Frameworks/gamma/TERMS.txt',
				style: 'terms',
			},
			{
				kind: 'license',
				id: 'delta-present-optional-terms',
				folder: 'Materials/Delta',
				publisher: 'Delta Synthetic Org',
				url: 'https://example.org/delta/terms',
				file: 'Frameworks/delta/TERMS.txt',
				style: 'terms',
			},
			{
				kind: 'query',
				id: 'saved-query-view',
				path: '_crosswalker/queries/synthetic-density/view.base',
				template: 'crosswalk-density-by-framework',
				params: {},
			},
			{
				kind: 'note',
				id: 'saved-query-index',
				path: '_crosswalker/queries/synthetic-density/index.md',
				frontmatter: {
					crosswalker_query: {
						query_id: 'q-2026-12-10-a1b2c3d4',
						slug: 'synthetic-density',
						recipe: 'crosswalk-density-by-framework',
						shape: 'table',
						params: {},
						view_file: '_crosswalker/queries/synthetic-density/view.base',
						generated_at: '2026-12-10T00:00:00.000Z',
						schema_version: 2,
					},
				},
				body: '![[_crosswalker/queries/synthetic-density/view.base]]',
			},
			{
				kind: 'query',
				id: 'standalone-hierarchy-query',
				path: 'Queries/Hierarchy.base',
				template: 'skos-hierarchy-narrower',
				params: {},
			},
			{
				kind: 'start-here',
				id: 'start-here',
				path: 'Start here.md',
				lines: [
					'# Synthetic Stack',
					'',
					'## Frameworks',
					'{{frameworks}}',
					'',
					'## Mappings',
					'{{mappings}}',
					'',
					'## Graph colors',
					'{{graph-colors}}',
					'',
				],
			},
			{
				kind: 'graph',
				id: 'graph-config',
				path: '.obsidian/graph.json',
			},
		],
	};
}

describe('CLI vs browser/UI byte-level stack parity and runtime discovery', () => {
	let workDir: string;

	beforeEach(() => {
		workDir = tempDir('stack-ui-parity');
	});

	afterEach(() => {
		fs.rmSync(workDir, { recursive: true, force: true });
	});

	it('produces exact file-set equality and byte-for-byte identical files across cw stack build and browser stack download', async () => {
		const stack = syntheticParityStack();
		const stackPath = path.join(workDir, 'synthetic-parity.stack.json');
		const sourcesDir = path.join(workDir, 'sources');
		const cliVault = path.join(workDir, 'cli-vault');

		fs.writeFileSync(stackPath, `${JSON.stringify(stack, null, 2)}\n`, 'utf8');
		writeSourceFiles(sourcesDir, {
			'Frameworks/alpha/LICENSE.txt': ALPHA_LICENSE,
			'Frameworks/beta/LICENSE.txt': BETA_LICENSE,
			// Frameworks/gamma/TERMS.txt intentionally omitted (missing optional terms input).
			'Frameworks/delta/TERMS.txt': DELTA_TERMS,
		});

		// (a) CLI build via `cw stack build`
		const cliRun = captureIo();
		const code = await runCli(
			['stack', 'build', '--file', stackPath, '--vault', cliVault, '--sources-dir', sourcesDir],
			cliRun.io,
		);
		expect({ code, err: cliRun.err }).toEqual({ code: 0, err: [] });
		expect(cliRun.out.join('\n')).toContain('Checked 1 Crosswalker notes');
		expect(cliRun.out.join('\n')).toContain('all valid');

		// (b) Browser stack download via `stack-browser-build.ts` (using default aligned YAML serializer)
		const choices: InputChoices = { folders: { sources: 'SourcesRoot' }, files: new Map() };
		const blob = await buildStackDownload(
			planStackBuild(stack),
			choices,
			diskLookup(sourcesDir, 'SourcesRoot'),
			new AbortController().signal,
		);
		const uiFiles = await unpackVaultZip(blob, stack.id);
		const cliFiles = readAllFiles(cliVault);

		// 1. Exact file-set equality (including .obsidian/graph.json, Start here.md, licenses, Queries/*.base)
		const cliPaths = [...cliFiles.keys()].sort();
		const uiPaths = [...uiFiles.keys()].sort();
		expect(uiPaths).toEqual(cliPaths);
		expect(uiPaths).toEqual([
			'.obsidian/graph.json',
			'Catalog/SYN-1.md',
			'Materials/Alpha/LICENSE.md',
			'Materials/Alpha/LICENSE.txt',
			'Materials/Beta/LICENSE.md',
			'Materials/Beta/LICENSE.txt',
			'Materials/Delta/LICENSE.md',
			'Materials/Delta/LICENSE.txt',
			'Materials/Gamma/LICENSE.md',
			'Notes/Edge cases.md',
			'Notes/Empty frontmatter.md',
			'Queries/Hierarchy.base',
			'Start here.md',
			'_crosswalker/queries/synthetic-density/index.md',
			'_crosswalker/queries/synthetic-density/view.base',
		]);

		// 2. Byte-for-byte equality for EVERY file
		for (const relPath of cliPaths) {
			const cliBuf = cliFiles.get(relPath)!;
			const uiBuf = uiFiles.get(relPath)!;
			expect({ path: relPath, equal: Buffer.compare(cliBuf, uiBuf) === 0, uiText: uiBuf.toString('utf8') })
				.toEqual({ path: relPath, equal: true, uiText: cliBuf.toString('utf8') });
		}

		// 3. Explicit assertions on key artifacts, duplicate-basename separation, missing optional input, and YAML round-trip
		expect(uiFiles.get('.obsidian/graph.json')!.toString('utf8')).toBe(demoGraphJson([]));
		expect(uiFiles.get('Start here.md')!.toString('utf8')).toContain('# Synthetic Stack');
		expect(uiFiles.get('Start here.md')!.toString('utf8')).toContain('## Graph colors\n- **');
		expect(uiFiles.get('Queries/Hierarchy.base')!.toString('utf8')).toContain('views:');
		expect(uiFiles.get('Materials/Alpha/LICENSE.txt')!.toString('utf8')).toBe(ALPHA_LICENSE);
		expect(uiFiles.get('Materials/Beta/LICENSE.txt')!.toString('utf8')).toBe(BETA_LICENSE);
		expect(uiFiles.has('Materials/Gamma/LICENSE.txt')).toBe(false);
		expect(uiFiles.get('Materials/Gamma/LICENSE.md')!.toString('utf8')).toBe(
			'Gamma Synthetic Org\n\n[Official terms](https://example.org/gamma/terms)\n',
		);
		expect(uiFiles.get('Materials/Delta/LICENSE.txt')!.toString('utf8')).toBe(DELTA_TERMS);
		expect(uiFiles.get('Materials/Delta/LICENSE.md')!.toString('utf8')).toContain('Delta Open Terms v1.0');

		// Verify YAML edge cases parse back with exact types, key order, and multiline fidelity
		const edgeText = uiFiles.get('Notes/Edge cases.md')!.toString('utf8');
		const edgeMatch = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/.exec(edgeText);
		expect(edgeMatch).not.toBeNull();
		const parsedEdge = load(edgeMatch![1]) as Record<string, unknown>;
		expect(Object.keys(parsedEdge).slice(0, 7)).toEqual([
			'review_status',
			'dollar_pattern',
			'reviewed',
			'review_tags',
			'review_note',
			'z_first',
			'a_second',
		]);
		expect(parsedEdge).toMatchObject({
			review_status: 'pending: check',
			dollar_pattern: '$&',
			reviewed: false,
			review_tags: ['v0', 'yes', 'a: b'],
			review_note: 'Line A\nLine B',
			z_first: 'key order stays as written',
			a_second: 'colon: inside value',
			colon_url: 'https://example.org:8443/catalog:v1',
			dollar_special: '$& $$ $\' $` $1 #not-a-comment @at %pct',
			wikilink: '[[Catalog/SYN-1]]',
			quotes: 'say "hello" and \'goodbye\'',
			bool_true: true,
			bool_false: false,
			str_true: 'true',
			str_yes: 'yes',
			num_int: 42,
			num_float: 0.75,
			str_num: '042',
			null_val: null,
			str_null: 'null',
			tags: ['alpha', 'beta: gamma', 'yes', 'true', '[[Start here]]'],
			empty_list: [],
			mixed_list: [1, true, false, null, 'x: y'],
			nested: { z_nested: 'last alphabetically', a_nested: 'first: alphabetically', flags: [true, false] },
			multiline_strip: 'Line one\nLine two: detail\nLine three',
			multiline_keep: 'First line\nSecond line\n',
		});
		expect(Object.keys(parsedEdge.nested as Record<string, unknown>)).toEqual(['z_nested', 'a_nested', 'flags']);

		// Empty frontmatter note patched by set-fields stays valid YAML
		const emptyPatchedText = uiFiles.get('Notes/Empty frontmatter.md')!.toString('utf8');
		const emptyMatch = /^---\n([\s\S]*?)\n---\n\n/.exec(emptyPatchedText);
		expect(emptyMatch).not.toBeNull();
		expect(load(emptyMatch![1])).toEqual({
			review_status: 'pending: check',
			dollar_pattern: '$&',
			reviewed: false,
			review_tags: ['v0', 'yes', 'a: b'],
			review_note: 'Line A\nLine B',
		});
	});

	it('enforces public-source rules consistently in both CLI and browser stack builds with zero writes', async () => {
		const restrictedStack: StackFile = {
			stack: 'v0',
			id: 'public-guard-check',
			label: 'Public Guard Check',
			description: 'Synthetic public stack testing restricted source rejection.',
			public: true,
			requires: [],
			steps: [
				{
					kind: 'license',
					id: 'terms',
					folder: 'Materials',
					publisher: 'Example',
					url: 'https://example.org/terms',
					file: 'Frameworks/example/TERMS.txt',
					style: 'terms',
				},
			],
		};

		// Browser: explicit restricted device file or restricted folder name fails before download
		const downloadSink = jest.fn();
		const badChoices: InputChoices = {
			folders: {},
			files: new Map([['Frameworks/example/TERMS.txt', [{ path: 'ISO-27001.txt', available: () => true, text: () => Promise.resolve('x') }]]]),
		};
		await expect(
			buildStackDownload(planStackBuild(restrictedStack), badChoices, () => undefined, new AbortController().signal).then(downloadSink),
		).rejects.toThrow(/licensed content/i);
		expect(downloadSink).not.toHaveBeenCalled();

		// CLI: public source symlink pointing to restricted path fails before creating output vault
		const sourcesDir = path.join(workDir, 'restricted-sources');
		const cliVault = path.join(workDir, 'restricted-vault');
		const stackPath = path.join(workDir, 'restricted.stack.json');
		writeSourceFiles(sourcesDir, { 'Frameworks/_licensed/terms.txt': 'Restricted.' });
		fs.mkdirSync(path.join(sourcesDir, 'Frameworks/example'), { recursive: true });
		fs.symlinkSync('../_licensed/terms.txt', path.join(sourcesDir, 'Frameworks/example/TERMS.txt'));
		fs.writeFileSync(stackPath, JSON.stringify(restrictedStack), 'utf8');

		const cliRun = captureIo();
		const code = await runCli(
			['stack', 'build', '--file', stackPath, '--vault', cliVault, '--sources-dir', sourcesDir],
			cliRun.io,
		);
		expect(code).toBe(1);
		expect(cliRun.err.join('\n')).toMatch(/licensed content|public source/i);
		expect(fs.existsSync(cliVault)).toBe(false);
	});

	it('discovers notes, import sets, saved queries, and graph setup purely from note identities with zero plugin data.json', async () => {
		const stack = syntheticParityStack();
		const sourcesDir = path.join(workDir, 'sources');
		writeSourceFiles(sourcesDir, {
			'Frameworks/alpha/LICENSE.txt': ALPHA_LICENSE,
			'Frameworks/beta/LICENSE.txt': BETA_LICENSE,
			'Frameworks/delta/TERMS.txt': DELTA_TERMS,
		});

		const blob = await buildStackDownload(
			planStackBuild(stack),
			{ folders: { sources: 'SourcesRoot' }, files: new Map() },
			diskLookup(sourcesDir, 'SourcesRoot'),
			new AbortController().signal,
		);
		const unpacked = await unpackVaultZip(blob, stack.id);
		const extractedVault = path.join(workDir, 'extracted-vault');
		for (const [relPath, bytes] of unpacked) {
			const dest = path.join(extractedVault, relPath);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.writeFileSync(dest, bytes);
		}

		// Outside-the-plugin invariant: zero plugin data.json, zero wizard history, zero stackRuns
		expect(fs.existsSync(path.join(extractedVault, '.obsidian/plugins'))).toBe(false);
		expect(fs.existsSync(path.join(extractedVault, '.obsidian/plugins/crosswalker/data.json'))).toBe(false);

		const app = createFsApp(extractedVault);

		// 1. Framework discovery purely from frontmatter identity (note lives in Catalog/, not Frameworks/)
		const frameworks = discoverInstalledFrameworks(app as never);
		expect(frameworks.state).toBe('ready');
		if (frameworks.state === 'ready') {
			expect(frameworks.frameworks).toHaveLength(1);
			expect(frameworks.frameworks[0]).toMatchObject({
				id: 'synth',
				noteCount: 1,
				recipeId: 'synthetic-recipe',
			});
		}

		// 2. Import-set discovery purely from _crosswalker.import_set.id
		const sets = await discoverImportSets(app as never);
		expect(sets).toHaveLength(1);
		expect(sets[0]).toMatchObject({ id: 'iset-synth1', noteCount: 1 });

		// 3. Schema validation succeeds with zero failures
		const validation = await validateVault(app);
		expect(validation.checked).toBe(1);
		expect(validation.failures).toEqual([]);

		// 4. Saved query discovery purely from canonical query index frontmatter + view file
		const queries = await scanQueries(app as never);
		expect(queries).toHaveLength(1);
		expect(queries[0]).toMatchObject({
			slug: 'synthetic-density',
			queryId: 'q-2026-12-10-a1b2c3d4',
			recipe: 'crosswalk-density-by-framework',
			shape: 'table',
			viewFile: '_crosswalker/queries/synthetic-density/view.base',
			indexFile: '_crosswalker/queries/synthetic-density/index.md',
		});
		const viewFile = app.vault.getFileByPath(queries[0].viewFile);
		expect(viewFile).not.toBeNull();
		expect(await app.vault.read(viewFile!)).toContain('views:');
		const standaloneQuery = app.vault.getFileByPath('Queries/Hierarchy.base');
		expect(standaloneQuery).not.toBeNull();
		expect(await app.vault.read(standaloneQuery!)).toContain('views:');

		// 5. Graph setup discovery works with .obsidian/graph.json present and data.json completely absent
		const graphDoc = await readGraphDocument(app.vault.adapter, '.obsidian/graph.json');
		expect(graphDoc.raw).not.toBeNull();
		expect(graphDoc.value).toEqual(JSON.parse(demoGraphJson([])));

		const groups = graphColorGroups([{ name: 'Synthetic', prefix: 'synth' }]);
		const graphPlan = await planGraphConfiguration(app.vault.adapter, '.obsidian', groups, 'colors');
		expect(graphPlan.data.raw).toBeNull();
		expect(graphPlan.preview.generatedColorGroups).toBeGreaterThan(0);
		expect(graphPlan.preview.searchPreserved).toBe(true);
		expect(JSON.stringify(graphPlan.merge.options)).toContain('synth:');

		// 6. CLI `cw frameworks --json` discovers the same framework purely from note identities
		const fwCli = captureIo();
		expect(await runCli(['frameworks', '--vault', extractedVault, '--json'], fwCli.io)).toBe(0);
		expect(fwCli.err).toEqual([]);
		expect(JSON.parse(fwCli.out.join('\n'))).toEqual([
			expect.objectContaining({ id: 'synth', noteCount: 1, folder: 'Catalog', recipeId: 'synthetic-recipe' }),
		]);
	});

	it('fails with zero writes and actionable errors on duplicate-basename omission, missing required input, conflicting bindings, and cancellation', async () => {
		const stack = syntheticParityStack();
		const plan = planStackBuild(stack);
		const sourcesDir = path.join(workDir, 'incomplete-sources');
		const stackPath = path.join(workDir, 'incomplete.stack.json');
		const cliVault = path.join(workDir, 'should-not-exist');

		// Supply Frameworks/alpha/LICENSE.txt ONLY; omit Frameworks/beta/LICENSE.txt (same basename!)
		writeSourceFiles(sourcesDir, { 'Frameworks/alpha/LICENSE.txt': ALPHA_LICENSE });
		fs.writeFileSync(stackPath, JSON.stringify(stack), 'utf8');

		const downloadSink = jest.fn();

		// 1. Duplicate-basename disambiguation + missing required input: neither CLI nor UI substitutes alpha/LICENSE.txt for beta/LICENSE.txt
		const browserLookup = diskLookup(sourcesDir, 'SourcesRoot');
		const folderChoices: InputChoices = { folders: { sources: 'SourcesRoot' }, files: new Map() };
		const rows = resolveStackInputs(plan, folderChoices, browserLookup);
		expect(rows.find((r) => r.input.path === 'Frameworks/alpha/LICENSE.txt')?.file?.path).toBe('SourcesRoot/Frameworks/alpha/LICENSE.txt');
		expect(rows.find((r) => r.input.path === 'Frameworks/beta/LICENSE.txt')?.problem).toMatch(/Choose a file or its root folder/);

		await expect(
			buildStackDownload(plan, folderChoices, browserLookup, new AbortController().signal).then(downloadSink),
		).rejects.toThrow(/Frameworks\/beta\/LICENSE\.txt/);

		const cliRun = captureIo();
		expect(await runCli(['stack', 'build', '--file', stackPath, '--vault', cliVault, '--sources-dir', sourcesDir], cliRun.io)).toBe(1);
		expect(cliRun.err.join('\n')).toMatch(/Missing fixture Frameworks\/beta\/LICENSE\.txt/);
		expect(fs.existsSync(cliVault)).toBe(false);

		// 2. Conflicting bindings (multiple files bound to one input row) and stale/unavailable file binding
		const conflictingChoices: InputChoices = {
			folders: { sources: 'SourcesRoot' },
			files: new Map([
				['Frameworks/beta/LICENSE.txt', [
					{ path: 'a/LICENSE.txt', available: () => true, text: () => Promise.resolve('a') },
					{ path: 'b/LICENSE.txt', available: () => true, text: () => Promise.resolve('b') },
				]],
			]),
		};
		await expect(
			buildStackDownload(plan, conflictingChoices, browserLookup, new AbortController().signal).then(downloadSink),
		).rejects.toThrow(/Frameworks\/beta\/LICENSE\.txt: Choose just one file for this input/);

		const staleChoices: InputChoices = {
			folders: { sources: 'SourcesRoot' },
			files: new Map([
				['Frameworks/beta/LICENSE.txt', [
					{ path: 'moved/LICENSE.txt', available: () => false, text: () => Promise.resolve('stale') },
				]],
			]),
		};
		await expect(
			buildStackDownload(plan, staleChoices, browserLookup, new AbortController().signal).then(downloadSink),
		).rejects.toThrow(/moved or is unavailable/);

		// 3. Conflicting output paths (case-insensitive collision)
		const collidingStack: StackFile = {
			stack: 'v0',
			id: 'collision-test',
			label: 'Collision Test',
			description: 'Conflicting output note paths.',
			public: true,
			requires: [],
			steps: [
				{ kind: 'note', id: 'first', path: 'Notes/Same.md', frontmatter: { title: 'First' }, body: 'A' },
				{ kind: 'note', id: 'second', path: 'Notes/same.md', frontmatter: { title: 'Second' }, body: 'B' },
			],
		};
		await expect(
			buildStackDownload(planStackBuild(collidingStack), { folders: {}, files: new Map() }, () => undefined, new AbortController().signal).then(downloadSink),
		).rejects.toThrow(/Output paths conflict/);

		// 4. Cancellation (pre-aborted and mid-build abort)
		const preAborted = new AbortController();
		preAborted.abort();
		const spyLookup = jest.fn(browserLookup);
		await expect(
			buildStackDownload(plan, folderChoices, spyLookup, preAborted.signal).then(downloadSink),
		).rejects.toThrow(/Build cancelled\. Nothing was downloaded\./);
		expect(spyLookup).not.toHaveBeenCalled();

		const midAbort = new AbortController();
		const abortingChoices: InputChoices = {
			folders: { sources: 'SourcesRoot' },
			files: new Map([
				['Frameworks/beta/LICENSE.txt', [{
					path: 'beta/LICENSE.txt',
					available: () => true,
					text: () => {
						midAbort.abort();
						return Promise.resolve(BETA_LICENSE);
					},
				}]],
			]),
		};
		await expect(
			buildStackDownload(plan, abortingChoices, browserLookup, midAbort.signal).then(downloadSink),
		).rejects.toThrow(/Build cancelled\. Nothing was downloaded\./);

		// Zero downloads / zero writes across every failure mode
		expect(downloadSink).not.toHaveBeenCalled();
		expect(fs.existsSync(cliVault)).toBe(false);
	});

	it('round-trips every YAML edge case deterministically through serializeStackFieldsYaml and js-yaml load', () => {
		const fields = {
			z_order: 'first',
			a_order: 'second',
			'key with spaces': 'spaced',
			'key:colon': 'colon-key',
			yes: 'reserved-key',
			'': 'empty-key',
			empty_str: '',
			spaces_only: '   ',
			leading_space: '  lead',
			trailing_space: 'trail  ',
			doc_dash: '---',
			doc_dots: '...',
			sexagesimal: '12:30',
			iso_date: '2026-12-10',
			iso_datetime: '2026-12-10T00:00:00.000Z',
			hex_str: '0x10',
			oct_str: '0o77',
			float_str: '-3.14e2',
			inf_str: '.inf',
			nan_str: '.nan',
			tilde_str: '~',
			off_str: 'off',
			hash_inline: 'value # not a comment',
			trailing_colon: 'ends:',
			crlf: 'a\r\nb',
			indented_multiline: '  indented first\nsecond',
			only_newlines: '\n\n',
			two_trailing_newlines: 'para 1\n\npara 2\n\n',
			unicode_sep: 'a\u2028b\u2029c',
			empty_obj: {},
			empty_arr: [],
			nested_arr: [[1, 'a: b'], []],
			arr_of_objs: [
				{ id: 'one', items: ['x', 'y: z'], meta: { active: true } },
				{},
				{ id: 'two', note: 'multi\nline' },
			],
			final_keep_two: 'last\n\n',
		};
		const serialized = serializeStackFieldsYaml(fields);
		expect(serializeStackFieldsYaml(fields)).toBe(serialized);
		const parsed = load(serialized) as Record<string, unknown>;
		expect(parsed).toEqual(fields);
		expect(Object.keys(parsed)).toEqual(Object.keys(fields));
	});
});
