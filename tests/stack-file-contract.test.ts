import * as fs from 'node:fs';
import * as path from 'node:path';
import schema from '../spec/stack.schema.json';
import {
	assertRelativeStackPath,
	collectStackInputs,
	extractQuerySetReferences,
	isRecipePath,
	parseStackFile,
	planStackBuild,
	queryParams,
	READER_INPUTS,
	renderLicenseFiles,
	renderStartHereLines,
	resolveStackInputPath,
	STACK_STEP_KINDS,
	StackFileError,
	stackInputRoot,
	validateStackFile,
	type LicenseStep,
	type StackFile,
} from '../src/import/stack/stack-file-contract';

const REPO = path.resolve(__dirname, '..');

const FULL_NINE_KIND_STACK: StackFile = {
	stack: 'v0',
	id: 'all-nine-kinds',
	label: 'All nine step kinds',
	description: 'Exercises every v0 step kind, named reader, condition, and reference.',
	public: true,
	requires: [
		'Frameworks/catalog.csv',
		'tools/fixtures/synthetic/nist-mini.csv',
	],
	steps: [
		{
			kind: 'import',
			id: 'fw',
			label: 'Sample Framework',
			source: 'Frameworks/catalog.csv',
			recipe: 'recipes/import/nist-csf-2-linked.json',
			sheet: 'Controls',
			headerRow: 2,
			destination: 'Frameworks/Sample',
			role: 'framework',
			describe: 'synthetic catalog',
			graphKey: 'sample_fw',
		},
		{
			kind: 'import',
			id: 'baseMap',
			label: 'Base Mapping',
			source: 'tools/fixtures/synthetic/nist-mini.csv',
			destination: '_crosswalker/mappings/base',
			role: 'mapping',
		},
		{
			kind: 'import',
			id: 'ev',
			label: 'Evidence Links',
			source: 'tools/fixtures/demo/evidence-links.csv',
			recipe: 'evidence-junction-notes',
			destination: '.',
			role: 'evidence',
		},
		{
			kind: 'derived-mappings',
			id: 'ctidMap',
			reader: 'ctid-json',
			label: 'CTID Bundle',
			destination: '_crosswalker/mappings/ctid',
			provider: 'Example Provider',
			from: 'fw-a',
			to: 'fw-b',
			release: '1.0',
			inputs: { bundle: 'Frameworks/ctid.json' },
		},
		{
			kind: 'derived-mappings',
			id: 'd3fendControls',
			reader: 'd3fend-controls',
			label: 'D3FEND Controls',
			destination: '_crosswalker/mappings/d3fend-controls',
			provider: 'Example Provider',
			from: 'fw-a',
			to: 'd3fend',
			release: '1.0',
			inputs: {
				table: 'Frameworks/d3fend_table.csv',
				catalog: 'Frameworks/d3fend_catalog.csv',
			},
		},
		{
			kind: 'derived-mappings',
			id: 'olirExtra',
			reader: 'olir-workbook',
			label: 'OLIR Extra',
			destination: '_crosswalker/mappings/olir',
			provider: 'Example Provider',
			from: 'fw-a',
			to: 'fw-b',
			release: '1.0',
			inputs: { workbook: 'Frameworks/olir.xlsx' },
			when: 'adds-pairs-over:baseMap',
		},
		{
			kind: 'note',
			id: 'docNote',
			path: 'Evidence/Documents/Policy.md',
			frontmatter: { title: 'Policy', kind: 'evidence-document' },
			body: 'Synthetic policy note.',
		},
		{
			kind: 'set-fields',
			id: 'approveEvidence',
			folder: 'Evidence/Junctions',
			files: ['jn-1.md', 'jn-2.md'],
			fields: { status: 'approved', reviewer: 'Reviewer' },
		},
		{
			kind: 'report',
			id: 'midReport',
		},
		{
			kind: 'derived-mappings',
			id: 'attackMitigations',
			reader: 'd3fend-attack-mitigations',
			label: 'Mitigations',
			destination: '_crosswalker/mappings/mitigations',
			provider: 'Example Provider',
			from: 'attack',
			to: 'd3fend',
			release: '1.0',
			inputs: { table: 'Frameworks/mitigations.csv' },
		},
		{
			kind: 'license',
			id: 'wrappedLicense',
			folder: 'Frameworks/Sample',
			publisher: 'Example Org',
			url: 'https://example.org/license',
			file: 'Frameworks/LICENSES/sample.txt',
			style: 'wrapped-md',
			name: 'Sample Framework',
			shortName: 'Sample',
			license: 'Apache-2.0',
		},
		{
			kind: 'license',
			id: 'termsLicense',
			folder: '_crosswalker/mappings/ctid',
			publisher: 'Example Org',
			url: 'https://example.org/terms',
			file: 'Frameworks/LICENSES/terms.txt',
			style: 'terms',
			when: 'set:ctidMap',
		},
		{
			kind: 'query',
			id: 'coverageQuery',
			path: 'Queries/Coverage.base',
			template: 'nist-csf-coverage-matrix',
			params: {
				mapping_set: '{set:ctidMap}',
				nested: { also: '{set:fw}', repeated: ['{set:ctidMap}', 'literal {set:ignored}'] },
				confidence_threshold: 0.7,
			},
		},
		{
			kind: 'start-here',
			id: 'welcome',
			path: 'Start here.md',
			lines: [
				'# Start here',
				'{{frameworks}}',
				'{{mappings}}',
				'{{graph-colors}}',
				'Literal {{frameworks}} inline stays literal',
			],
		},
		{
			kind: 'graph',
			id: 'graphSettings',
			path: '.obsidian/graph.json',
		},
	],
	guard: { emptyOrMarker: 'Start here.md' },
};

describe('stack-file-contract browser safety', () => {
	it('has zero Node-only or Obsidian imports', () => {
		const contractPath = path.join(REPO, 'src/import/stack/stack-file-contract.ts');
		const source = fs.readFileSync(contractPath, 'utf8');
		const importSpecifiers = [
			...Array.from(source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g), (m) => m[1]),
			...Array.from(source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]),
			...Array.from(source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]),
		];
		const forbidden = /^(node:|fs|path|process|child_process|os|crypto|url|buffer|stream|util|obsidian)(\/|$)/;
		expect(importSpecifiers.filter((spec) => forbidden.test(spec))).toEqual([]);
	});

	it('enumerates all 9 step kinds from spec/stack.schema.json', () => {
		expect([...STACK_STEP_KINDS]).toEqual(schema.$defs.step.properties.kind.enum);
		expect(STACK_STEP_KINDS).toHaveLength(9);
	});
});

describe('browser-safe v0 stack validation', () => {
	it('parses and validates the shipped public demo stack from JSON text', () => {
		const raw = fs.readFileSync(path.join(REPO, 'stacks/public-grc-demo.stack.json'), 'utf8');
		const parsed = parseStackFile(raw, 'stacks/public-grc-demo.stack.json');
		expect(parsed.stack).toBe('v0');
		expect(parsed.id).toBe('public-grc-demo');
		expect(parsed.public).toBe(true);
	});

	it('reports clear JSON syntax errors with and without sourceLabel', () => {
		expect(() => parseStackFile('{bad json', 'demo.stack.json'))
			.toThrow(new StackFileError('Stack file "demo.stack.json" is not valid JSON. Fix its syntax, then try again.'));
		expect(() => parseStackFile('{bad json'))
			.toThrow(new StackFileError('Stack file is not valid JSON. Fix its syntax, then try again.'));
	});

	it('accepts a valid stack containing all 9 step kinds, conditions, and references', () => {
		const validated = validateStackFile(FULL_NINE_KIND_STACK);
		expect(validated.steps.map((s) => s.kind)).toEqual(expect.arrayContaining([...STACK_STEP_KINDS]));
	});

	it('enforces exact named inputs per mapping reader', () => {
		for (const [reader, expectedNames] of Object.entries(READER_INPUTS)) {
			const badStep = {
				kind: 'derived-mappings',
				id: 'badInputs',
				reader,
				label: 'Bad',
				destination: '_crosswalker/mappings/bad',
				provider: 'Example',
				from: 'a',
				to: 'b',
				release: '1',
				inputs: { wrong: 'Frameworks/file.csv' },
			};
			expect(() => validateStackFile({ ...FULL_NINE_KIND_STACK, guard: undefined, steps: [badStep] }))
				.toThrow(`Reader "${reader}" needs these named inputs: ${expectedNames.join(', ')}. Update inputs on step "badInputs".`);
		}
	});

	it('validates derived-mappings adds-pairs-over reader and earlier mapping constraints', () => {
		const wrongReader = {
			kind: 'derived-mappings' as const,
			id: 'wrongWhen',
			reader: 'ctid-json' as const,
			label: 'CTID',
			destination: '_crosswalker/mappings/ctid',
			provider: 'Example',
			from: 'a',
			to: 'b',
			release: '1',
			inputs: { bundle: 'Frameworks/ctid.json' },
			when: 'adds-pairs-over:baseMap',
		};
		expect(() => validateStackFile({
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [FULL_NINE_KIND_STACK.steps[1], wrongReader],
		})).toThrow(/uses adds-pairs-over with the wrong reader/);

		const pointsAtFramework = {
			kind: 'derived-mappings' as const,
			id: 'olirBadRef',
			reader: 'olir-workbook' as const,
			label: 'OLIR',
			destination: '_crosswalker/mappings/olir',
			provider: 'Example',
			from: 'a',
			to: 'b',
			release: '1',
			inputs: { workbook: 'Frameworks/olir.xlsx' },
			when: 'adds-pairs-over:fw',
		};
		expect(() => validateStackFile({
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [FULL_NINE_KIND_STACK.steps[0], pointsAtFramework],
		})).toThrow(/not an earlier mapping step/);
	});

	it('validates license style fields and set condition references', () => {
		const missingWrappedFields = {
			kind: 'license',
			id: 'badLic',
			folder: 'Frameworks/Sample',
			publisher: 'Example',
			url: 'https://example.org/license',
			file: 'Frameworks/LICENSES/sample.txt',
			style: 'wrapped-md',
		};
		expect(() => validateStackFile({ ...FULL_NINE_KIND_STACK, guard: undefined, steps: [missingWrappedFields] }))
			.toThrow(StackFileError);

		const badWhen = {
			kind: 'license' as const,
			id: 'badWhenLic',
			folder: 'Frameworks/Sample',
			publisher: 'Example',
			url: 'https://example.org/license',
			file: 'Frameworks/LICENSES/sample.txt',
			style: 'terms' as const,
			when: 'set:docNote',
		};
		expect(() => validateStackFile({
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [FULL_NINE_KIND_STACK.steps[6], badWhen],
		})).toThrow(/not an earlier import or derived mapping step/);
	});

	it('validates guard.emptyOrMarker against root note or start-here steps only', () => {
		expect(() => validateStackFile({
			...FULL_NINE_KIND_STACK,
			guard: { emptyOrMarker: 'Evidence/Documents/Policy.md' },
		})).toThrow(/must be a root note written by this stack/);

		expect(() => validateStackFile({
			...FULL_NINE_KIND_STACK,
			guard: { emptyOrMarker: 'Nonexistent.md' },
		})).toThrow(/must be a root note written by this stack/);
	});

	it('rejects invalid stack paths including traversal, backslashes, colons, trailing dots/spaces, and control chars', () => {
		const badPaths = [
			'/leading.csv',
			'trailing/',
			'double//slash.csv',
			'.',
			'..',
			'../escape.csv',
			'a/../b.csv',
			'win\\slash.csv',
			'C:/drive.csv',
			'Frameworks/dot.',
			'Frameworks/space ',
			'Frameworks/nul\u0000.csv',
			'Frameworks/newline\n.csv',
		];
		for (const bad of badPaths) {
			expect(() => assertRelativeStackPath(bad)).toThrow(/Invalid stack path/);
		}
	});

	it('checks public restrictions across recipe paths, derived inputs, licenses, and set-fields folders', () => {
		const restrictedRecipe = {
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [{
				kind: 'import' as const,
				id: 'fw',
				label: 'FW',
				source: 'tools/fixtures/synthetic/nist-mini.csv',
				recipe: 'recipes/import/iso27001.json',
				role: 'framework' as const,
			}],
		};
		expect(() => validateStackFile(restrictedRecipe)).toThrow(/Refusing recipes\/import\/iso27001\.json/);
		expect(() => validateStackFile({ ...restrictedRecipe, public: false })).not.toThrow();

		const restrictedSetFields = {
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [{
				kind: 'set-fields' as const,
				id: 'sf',
				folder: 'Frameworks/cis-controls',
				files: ['a.md'],
				fields: { reviewed: true },
			}],
		};
		expect(() => validateStackFile(restrictedSetFields)).toThrow(/folder named "Frameworks\/cis-controls"/);
		expect(() => validateStackFile({ ...restrictedSetFields, public: false })).not.toThrow();
	});

	it('substitutes only whole-value {set:<id>} references in queryParams', () => {
		const resolved = queryParams(
			{
				direct: '{set:fw}',
				partial: 'prefix-{set:fw}',
				arr: ['{set:baseMap}', 42, null, true],
				nested: { ref: '{set:ctidMap}' },
			},
			(id) => `iset-${id}`,
		);
		expect(resolved).toEqual({
			direct: 'iset-fw',
			partial: 'prefix-{set:fw}',
			arr: ['iset-baseMap', 42, null, true],
			nested: { ref: 'iset-ctidMap' },
		});
		expect(extractQuerySetReferences({
			a: '{set:one}',
			b: ['{set:two}', '{set:one}', 'literal {set:three}'],
		})).toEqual(['one', 'two']);
	});
});

describe('v0 path resolution rules', () => {
	it('routes Frameworks/... to sources and every other input to repo root, never stack-file directory', () => {
		expect(stackInputRoot('Frameworks/csf2.xlsx')).toBe('sources');
		expect(stackInputRoot('Frameworks/LICENSES/mitre-f3-LICENSE.txt')).toBe('sources');
		expect(stackInputRoot('recipes/import/nist-csf-2-linked.json')).toBe('repo');
		expect(stackInputRoot('tools/fixtures/demo/evidence-links.csv')).toBe('repo');
		// Exact prefix match: case-sensitive and requires trailing slash
		expect(stackInputRoot('frameworks/csf2.xlsx')).toBe('repo');
		expect(stackInputRoot('Frameworks-extra/csf2.xlsx')).toBe('repo');
	});

	it('resolves input paths against sourcesDir or repoRoot cleanly', () => {
		const roots = { sourcesDir: '/opt/sources-checkout/', repoRoot: '/opt/repo-checkout' };
		expect(resolveStackInputPath('Frameworks/csf2.xlsx', roots))
			.toBe('/opt/sources-checkout/Frameworks/csf2.xlsx');
		expect(resolveStackInputPath('recipes/import/nist-csf-2-linked.json', roots))
			.toBe('/opt/repo-checkout/recipes/import/nist-csf-2-linked.json');
		expect(resolveStackInputPath('Frameworks/csf2.xlsx', { sourcesDir: '/', repoRoot: '/' }))
			.toBe('/Frameworks/csf2.xlsx');
		expect(resolveStackInputPath('tools/a.csv', { sourcesDir: '.', repoRoot: '.' }))
			.toBe('tools/a.csv');
		expect(() => resolveStackInputPath('../escape.csv', roots)).toThrow(/Invalid stack path/);
	});

	it('distinguishes recipe file paths from built-in recipe ids', () => {
		expect(isRecipePath('recipes/import/nist-csf-2-linked.json')).toBe(true);
		expect(isRecipePath('custom.json')).toBe(true);
		expect(isRecipePath('evidence-junction-notes')).toBe(false);
	});
});

describe('named-input inventory', () => {
	it('collects deduplicated required/optional inputs, recipes, and licenses across all step kinds', () => {
		const inventory = collectStackInputs(FULL_NINE_KIND_STACK);

		expect(inventory.required.map((i) => i.path)).toEqual([
			'Frameworks/catalog.csv',
			'tools/fixtures/synthetic/nist-mini.csv',
			'recipes/import/nist-csf-2-linked.json',
			'tools/fixtures/demo/evidence-links.csv',
			'Frameworks/ctid.json',
			'Frameworks/d3fend_catalog.csv',
			'Frameworks/d3fend_table.csv',
			'Frameworks/olir.xlsx',
			'Frameworks/mitigations.csv',
			'Frameworks/LICENSES/sample.txt',
		]);
		expect(inventory.optional.map((i) => i.path)).toEqual([
			'Frameworks/LICENSES/terms.txt',
		]);

		// Built-in recipe IDs stay out of file inputs, while path recipes are included in both.
		expect(inventory.recipes).toEqual([
			{
				stepId: 'fw',
				label: 'Sample Framework',
				recipe: 'recipes/import/nist-csf-2-linked.json',
				kind: 'path',
				root: 'repo',
			},
			{
				stepId: 'ev',
				label: 'Evidence Links',
				recipe: 'evidence-junction-notes',
				kind: 'built-in',
			},
		]);

		// Derived inputs preserve canonical READER_INPUTS order and inputName metadata.
		const d3fendCatalog = inventory.all.find((i) => i.path === 'Frameworks/d3fend_catalog.csv');
		expect(d3fendCatalog).toEqual({
			path: 'Frameworks/d3fend_catalog.csv',
			root: 'sources',
			required: true,
			usages: [{
				kind: 'derived-input',
				stepId: 'd3fendControls',
				label: 'D3FEND Controls',
				reader: 'd3fend-controls',
				inputName: 'catalog',
			}],
		});

		expect(inventory.licenses).toEqual([
			{
				stepId: 'wrappedLicense',
				folder: 'Frameworks/Sample',
				publisher: 'Example Org',
				url: 'https://example.org/license',
				file: 'Frameworks/LICENSES/sample.txt',
				root: 'sources',
				style: 'wrapped-md',
				optional: false,
			},
			{
				stepId: 'termsLicense',
				folder: '_crosswalker/mappings/ctid',
				publisher: 'Example Org',
				url: 'https://example.org/terms',
				file: 'Frameworks/LICENSES/terms.txt',
				root: 'sources',
				style: 'terms',
				whenSetId: 'ctidMap',
				optional: true,
			},
		]);
	});

	it('upgrades an input to required when referenced by both an optional license and a required step', () => {
		const sharedPath = 'Frameworks/shared.txt';
		const stack: StackFile = {
			stack: 'v0',
			id: 'upgrade-test',
			label: 'Upgrade test',
			description: 'Optional usage first, then required usage.',
			public: true,
			requires: [],
			steps: [
				{
					kind: 'license',
					id: 'optLic',
					folder: 'Frameworks/A',
					publisher: 'Example',
					url: 'https://example.org/terms',
					file: sharedPath,
					style: 'terms',
				},
				{
					kind: 'import',
					id: 'imp',
					label: 'Import',
					source: sharedPath,
					role: 'framework',
				},
			],
		};
		const inventory = collectStackInputs(stack);
		expect(inventory.all).toHaveLength(1);
		expect(inventory.required.map((i) => i.path)).toEqual([sharedPath]);
		expect(inventory.optional).toEqual([]);
		expect(inventory.all[0].usages.map((u) => u.kind)).toEqual(['license', 'import-source']);
	});

	it('inventories the shipped public demo stack accurately', () => {
		const raw = fs.readFileSync(path.join(REPO, 'stacks/public-grc-demo.stack.json'), 'utf8');
		const stack = parseStackFile(raw);
		const inventory = collectStackInputs(stack);

		expect(inventory.optional.map((i) => i.path)).toEqual([
			'Frameworks/LICENSES/mitre-attack-LICENSE.txt',
			'Frameworks/LICENSES/mitre-d3fend-LICENSE.txt',
			'Frameworks/LICENSES/ctid-mappings-LICENSE.txt',
		]);
		const attackLicense = inventory.optional.find((i) => i.path === 'Frameworks/LICENSES/mitre-attack-LICENSE.txt');
		expect(attackLicense?.usages).toHaveLength(2);
		expect(inventory.recipes.filter((r) => r.kind === 'built-in').map((r) => r.recipe)).toEqual([
			'evidence-junction-notes',
		]);
		expect(inventory.recipes.filter((r) => r.kind === 'path').every((r) => r.root === 'repo')).toBe(true);
	});
});

describe('ordered build planning and pure renderers', () => {
	it('plans all 9 step kinds in order and batches only consecutive derived-mappings steps', () => {
		const plan = planStackBuild(FULL_NINE_KIND_STACK);

		expect(plan.steps).toHaveLength(15);
		expect(plan.steps.map((s) => s.kind)).toEqual([
			'import', 'import', 'import',
			'derived-mappings', 'derived-mappings', 'derived-mappings',
			'note', 'set-fields', 'report',
			'derived-mappings',
			'license', 'license',
			'query', 'start-here', 'graph',
		]);

		// 3 consecutive derived-mappings become 1 batch; 1 later derived-mappings becomes a second batch.
		expect(plan.units.map((u) => u.kind)).toEqual([
			'import', 'import', 'import',
			'derived-mappings-batch',
			'note', 'set-fields', 'report',
			'derived-mappings-batch',
			'license', 'license',
			'query', 'start-here', 'graph',
		]);

		const firstBatch = plan.units[3];
		expect(firstBatch.kind).toBe('derived-mappings-batch');
		if (firstBatch.kind === 'derived-mappings-batch') {
			expect(firstBatch.steps.map((s) => s.id)).toEqual(['ctidMap', 'd3fendControls', 'olirExtra']);
			expect(firstBatch.steps[1].inputs).toEqual([
				{ name: 'catalog', path: 'Frameworks/d3fend_catalog.csv', root: 'sources' },
				{ name: 'table', path: 'Frameworks/d3fend_table.csv', root: 'sources' },
			]);
			expect(firstBatch.steps[2].compareAgainstSetId).toBe('baseMap');
		}

		const secondBatch = plan.units[7];
		expect(secondBatch.kind).toBe('derived-mappings-batch');
		if (secondBatch.kind === 'derived-mappings-batch') {
			expect(secondBatch.steps.map((s) => s.id)).toEqual(['attackMitigations']);
		}

		// Check import metadata normalization.
		expect(plan.steps[0]).toMatchObject({
			kind: 'import',
			displayLabel: 'Sample Framework',
			destination: 'Frameworks/Sample',
			graphKey: 'sample_fw',
			sourceRoot: 'sources',
			recipeKind: 'path',
			recipeRoot: 'repo',
		});
		expect(plan.steps[1]).toMatchObject({
			kind: 'import',
			displayLabel: 'Base Mapping links',
			destination: '_crosswalker/mappings/base',
			sourceRoot: 'repo',
			recipeKind: 'none',
		});
		expect(plan.steps[2]).toMatchObject({
			kind: 'import',
			displayLabel: 'Evidence Links',
			destination: '',
			recipeKind: 'built-in',
		});

		// Check set-fields, license, query, start-here, and top-level metadata.
		expect(plan.steps[7]).toMatchObject({
			kind: 'set-fields',
			targetPaths: ['Evidence/Junctions/jn-1.md', 'Evidence/Junctions/jn-2.md'],
		});
		expect(plan.steps[10]).toMatchObject({
			kind: 'license',
			optional: false,
			markdownPath: 'Frameworks/Sample/LICENSE.md',
			textPath: 'Frameworks/Sample/LICENSE.txt',
		});
		expect(plan.steps[11]).toMatchObject({
			kind: 'license',
			optional: true,
			whenSetId: 'ctidMap',
		});
		expect(plan.steps[12]).toMatchObject({
			kind: 'query',
			referencedSetIds: ['ctidMap', 'fw'],
		});
		expect(plan.steps[13]).toMatchObject({
			kind: 'start-here',
			placeholders: ['{{frameworks}}', '{{mappings}}', '{{graph-colors}}'],
		});
		expect(plan.setProducerIds).toEqual([
			'fw', 'baseMap', 'ev', 'ctidMap', 'd3fendControls', 'olirExtra', 'attackMitigations',
		]);
		expect(plan.guardMarker).toBe('Start here.md');
	});

	it('rejects missing shipped query templates during planning', () => {
		const badQueryStack: StackFile = {
			...FULL_NINE_KIND_STACK,
			guard: undefined,
			steps: [{
				kind: 'query',
				id: 'missingTpl',
				path: 'Queries/Bad.base',
				template: 'no-such-template',
				params: {},
			}],
		};
		expect(() => planStackBuild(badQueryStack))
			.toThrow('Query step "missingTpl": No template is available for “no-such-template”. Choose a built-in query instead.');
		expect(() => planStackBuild(badQueryStack, { hasQueryTemplate: () => true })).not.toThrow();
	});

	it('refuses a missing or malformed evidence control before writing a view', () => {
		for (const params of [{}, { control: 'AC-2' }, { control: 'nist:AC-2"' }]) {
			expect(() => planStackBuild({ ...FULL_NINE_KIND_STACK, guard: undefined, steps: [{
				kind: 'query', id: 'evidence', path: 'Queries/Links.base', template: 'evidence-for-control', params,
			}] })).toThrow(/evidence.*choose an imported control/i);
		}
	});

	it('directs a withdrawn stack query to the evidence coverage report', () => {
		expect(() => planStackBuild({ ...FULL_NINE_KIND_STACK, guard: undefined, steps: [{
			kind: 'query', id: 'gaps', path: 'Queries/Gaps.base', template: 'orphan-controls-no-evidence', params: {},
		}] })).toThrow(/gaps.*withdrawn.*Evidence: create coverage report/);
	});

	it('renders license files and start-here lines identically to v0 CLI rules', () => {
		const termsStep: LicenseStep = {
			kind: 'license',
			id: 't',
			folder: 'Frameworks/A',
			publisher: 'MITRE',
			url: 'https://example.org/terms',
			file: 'Frameworks/LICENSES/a.txt',
			style: 'terms',
		};
		expect(renderLicenseFiles(termsStep)).toEqual({
			markdown: 'MITRE\n\n[Official terms](https://example.org/terms)\n',
			linkOnly: true,
		});
		expect(renderLicenseFiles(termsStep, 'Line 1\n')).toEqual({
			text: 'Line 1\n',
			markdown: '# MITRE\n\n[Official terms](https://example.org/terms)\n\n```text\nLine 1\n```\n',
			linkOnly: false,
		});

		const wrappedStep: LicenseStep = {
			kind: 'license',
			id: 'w',
			folder: 'Frameworks/B',
			publisher: 'MITRE',
			url: 'https://example.org/apache',
			file: 'Frameworks/LICENSES/b.txt',
			style: 'wrapped-md',
			name: 'Example Framework',
			shortName: 'Example',
			license: 'Apache License 2.0',
		};
		expect(renderLicenseFiles(wrappedStep, 'Apache text\n')).toEqual({
			text: 'Apache text\n',
			markdown: [
				'# Example Framework license',
				'',
				'The Example data in this folder is published by MITRE under the Apache License 2.0. The text below is the upstream LICENSE file, unchanged.',
				'',
				'```text',
				'Apache text',
				'```',
				'',
			].join('\n'),
			linkOnly: false,
		});
		expect(() => renderLicenseFiles(wrappedStep)).toThrow(/Missing fixture Frameworks\/LICENSES\/b\.txt/);

		expect(renderStartHereLines(
			['# Title', '{{frameworks}}', 'Inline {{frameworks}}', '{{mappings}}'],
			{
				'{{frameworks}}': ['- FW 1', '- FW 2'],
				'{{mappings}}': ['- Map 1'],
			},
		)).toBe('# Title\n- FW 1\n- FW 2\nInline {{frameworks}}\n- Map 1');
	});
});
