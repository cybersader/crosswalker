import * as fs from 'node:fs';
import * as path from 'node:path';
import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import {
	parseStackFile,
	STACK_STEP_KINDS,
	StackFileError,
	type StackFile,
} from '../src/import/stack/stack-file-contract';
import {
	assertLogicalReferencesOnly,
	BUILT_IN_CSF_80053_SOURCE,
	commitSavedStackBuildFileSession,
	detectStackJsonFormat,
	exportGuidedSelectionToStackFile,
	isHostFilesystemPath,
	normalizeVaultStackFilePath,
	openStackBuildFile,
	saveStackBuildFileSession,
	summarizeStackBuildFile,
	updateStackBuildFileMetadata,
} from '../src/import/stack/stack-file-session';
import { DEFAULT_STACK_SELECTION } from '../src/import/stack/stack-model';
import { importStackDefinition, toDefinition, type StackRunRecord } from '../src/import/stack/stack-persistence';
import { writeBuildFileToVault } from '../src/import/stack/stack-build-file-modals';

const REPO = path.resolve(__dirname, '..');

const ALL_NINE_KINDS_STACK: StackFile = {
	stack: 'v0',
	id: 'all-nine-kinds-roundtrip',
	label: 'All nine step kinds round trip',
	description: 'Verifies lossless open and save across every v0 step kind, condition, and reference.',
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
				catalog: 'Frameworks/d3fend_catalog.csv',
				table: 'Frameworks/d3fend_table.csv',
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
			frontmatter: { title: 'Policy', kind: 'evidence-document', tags: ['policy', 'sample'] },
			body: 'Synthetic policy note body.',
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

function readImports(relPath: string): string[] {
	const source = fs.readFileSync(path.join(REPO, relPath), 'utf8');
	return [
		...Array.from(source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g), (m) => m[1]),
		...Array.from(source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]),
		...Array.from(source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]),
	];
}

describe('browser and OpenClast safety', () => {
	it('keeps stack-file-session free of Node-only and Obsidian imports', () => {
		const forbidden = /^(node:|fs|path|process|child_process|os|crypto|url|buffer|stream|util|obsidian)(\/|$)/;
		expect(readImports('src/import/stack/stack-file-session.ts').filter((spec) => forbidden.test(spec))).toEqual([]);
	});

	it('keeps stack build file UI modules free of Node-only imports', () => {
		const nodeOnly = /^(node:|fs|path|process|child_process|os|crypto|url|buffer|stream|util)(\/|$)/;
		expect(readImports('src/import/stack/stack-build-file-modals.ts').filter((spec) => nodeOnly.test(spec))).toEqual([]);
		expect(readImports('src/import/stack/stack-modal.ts').filter((spec) => nodeOnly.test(spec))).toEqual([]);
	});
});

describe('lossless open and save round trips for all 9 step kinds', () => {
	it('round-trips a build file containing all 9 step kinds without losing order, IDs, references, or conditions', () => {
		const raw = JSON.stringify(ALL_NINE_KINDS_STACK, null, 2);
		const session = openStackBuildFile(raw, {
			sourceName: 'all-nine-kinds-roundtrip.stack.json',
			vaultPath: 'Stacks/all-nine-kinds-roundtrip.stack.json',
			origin: 'vault',
		});

		const saved = saveStackBuildFileSession(session);
		const reparsed = parseStackFile(saved.json);

		expect(reparsed).toEqual(ALL_NINE_KINDS_STACK);
		expect(reparsed.steps.map((step) => step.kind)).toEqual(ALL_NINE_KINDS_STACK.steps.map((step) => step.kind));
		expect(new Set(reparsed.steps.map((step) => step.kind))).toEqual(new Set(STACK_STEP_KINDS));
		expect(reparsed.steps.map((step) => step.id)).toEqual(ALL_NINE_KINDS_STACK.steps.map((step) => step.id));
		expect(saved.suggestedFileName).toBe('all-nine-kinds-roundtrip.stack.json');
	});

	it('preserves all steps, conditions, requires, and guard verbatim when editing safe top-level metadata', () => {
		const session = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'all-nine-kinds-roundtrip.stack.json',
			origin: 'external',
		});

		const edited = updateStackBuildFileMetadata(session, {
			id: 'renamed-build-v0',
			label: 'Renamed all nine kinds',
			description: 'Updated description without touching any steps.',
			public: false,
		});

		const saved = saveStackBuildFileSession(edited);
		const reparsed = parseStackFile(saved.json);

		expect(reparsed.id).toBe('renamed-build-v0');
		expect(reparsed.label).toBe('Renamed all nine kinds');
		expect(reparsed.description).toBe('Updated description without touching any steps.');
		expect(reparsed.public).toBe(false);
		expect(reparsed.requires).toEqual(ALL_NINE_KINDS_STACK.requires);
		expect(reparsed.steps).toEqual(ALL_NINE_KINDS_STACK.steps);
		expect(reparsed.guard).toEqual(ALL_NINE_KINDS_STACK.guard);

		// Committing the save advances the baseline so a second edit/save round-trips cleanly.
		const committed = commitSavedStackBuildFileSession(edited, saved.stack, 'Stacks/renamed-build-v0.stack.json');
		expect(committed.vaultPath).toBe('Stacks/renamed-build-v0.stack.json');
		expect(committed.origin).toBe('vault');
		const secondSave = saveStackBuildFileSession(updateStackBuildFileMetadata(committed, { label: 'Second edit' }));
		expect(secondSave.stack.label).toBe('Second edit');
		expect(secondSave.stack.steps).toEqual(ALL_NINE_KINDS_STACK.steps);
	});

	it('round-trips the shipped public demo stack losslessly', () => {
		const raw = fs.readFileSync(path.join(REPO, 'stacks/public-grc-demo.stack.json'), 'utf8');
		const expected = parseStackFile(raw);
		const session = openStackBuildFile(raw, {
			sourceName: 'public-grc-demo.stack.json',
			origin: 'external',
		});
		const saved = saveStackBuildFileSession(session);
		expect(parseStackFile(saved.json)).toEqual(expected);
	});

	it('summarizes all 9 step kinds as read-only rows preserving order, IDs, conditions, and references', () => {
		const summary = summarizeStackBuildFile(ALL_NINE_KINDS_STACK);
		expect(summary.steps).toHaveLength(ALL_NINE_KINDS_STACK.steps.length);
		expect(summary.steps.every((row) => row.editable === false)).toBe(true);
		expect(summary.steps.map((row) => row.index)).toEqual(ALL_NINE_KINDS_STACK.steps.map((_, i) => i + 1));
		expect(summary.steps.map((row) => row.id)).toEqual(ALL_NINE_KINDS_STACK.steps.map((step) => step.id));
		expect(new Set(summary.steps.map((row) => row.kind))).toEqual(new Set(STACK_STEP_KINDS));

		const olirRow = summary.steps.find((row) => row.id === 'olirExtra');
		expect(olirRow?.details).toContain('Condition: adds-pairs-over:baseMap');

		const licenseRow = summary.steps.find((row) => row.id === 'termsLicense');
		expect(licenseRow?.details).toContain('Condition: set:ctidMap');

		const queryRow = summary.steps.find((row) => row.id === 'coverageQuery');
		expect(queryRow?.details).toContain('Referenced sets: ctidMap, fw');

		const startHereRow = summary.steps.find((row) => row.id === 'welcome');
		expect(startHereRow?.details).toContain('Placeholders: {{frameworks}}, {{mappings}}, {{graph-colors}}');

		expect(summary.guardMarker).toBe('Start here.md');
	});
});

describe('refusal of lossy or corrupting saves', () => {
	it('refuses saving when a loaded step would be silently omitted', () => {
		const session = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'demo.stack.json',
			origin: 'external',
		});
		session.document.steps = session.document.steps.filter((step) => step.id !== 'midReport');
		expect(() => saveStackBuildFileSession(session))
			.toThrow(/Refusing to save: step "midReport" \(report\) from the loaded build file would be omitted/);
	});

	it('refuses saving when loaded step order changes', () => {
		const session = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'demo.stack.json',
			origin: 'external',
		});
		const swapped = [...session.document.steps];
		[swapped[6], swapped[7]] = [swapped[7], swapped[6]];
		session.document.steps = swapped;
		expect(() => saveStackBuildFileSession(session))
			.toThrow(/Refusing to save: step order changed at position 7/);
	});

	it('refuses saving when any read-only step field, reference, or condition would be altered', () => {
		const session = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'demo.stack.json',
			origin: 'external',
		});
		const olir = session.document.steps.find((step) => step.id === 'olirExtra');
		if (olir?.kind === 'derived-mappings') {
			delete olir.when;
		}
		expect(() => saveStackBuildFileSession(session))
			.toThrow(/Refusing to save: read-only step "olirExtra" \(derived-mappings\) would be altered or corrupted/);
	});

	it('refuses saving when requires or guard.emptyOrMarker would be dropped', () => {
		const sessionA = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'demo.stack.json',
			origin: 'external',
		});
		sessionA.document.requires = [];
		expect(() => saveStackBuildFileSession(sessionA))
			.toThrow(/logical input requirements \("requires"\)/);

		const sessionB = openStackBuildFile(JSON.stringify(ALL_NINE_KINDS_STACK), {
			sourceName: 'demo.stack.json',
			origin: 'external',
		});
		delete sessionB.document.guard;
		expect(() => saveStackBuildFileSession(sessionB))
			.toThrow(/replacement guard \("guard\.emptyOrMarker"\)/);
	});

	it('refuses toggling public=true on a private stack that references restricted paths', () => {
		const privateStack: StackFile = {
			stack: 'v0',
			id: 'private-iso',
			label: 'Private ISO stack',
			description: 'Private licensed framework.',
			public: false,
			requires: ['Frameworks/iso27001.csv'],
			steps: [
				{
					kind: 'import',
					id: 'iso',
					label: 'ISO 27001',
					source: 'Frameworks/iso27001.csv',
					destination: 'Frameworks/ISO-27001',
					role: 'framework',
				},
			],
		};
		const session = openStackBuildFile(JSON.stringify(privateStack), {
			sourceName: 'private-iso.stack.json',
			origin: 'external',
		});
		const madePublic = updateStackBuildFileMetadata(session, { public: true });
		expect(() => saveStackBuildFileSession(madePublic)).toThrow(StackFileError);
		expect(() => saveStackBuildFileSession(madePublic)).toThrow(/public stacks use public-domain/);
	});

	it('refuses guided build file exports that would silently omit detail filters, table storage, unsupported options, or missing sources', () => {
		const baseSelection = {
			chosen: ['nist-800-53', 'mitre-attack'],
			connectorExcluded: false,
			optionalMappings: [],
			detail: 'max' as const,
		};

		expect(() => exportGuidedSelectionToStackFile({
			selection: { ...baseSelection, chosen: [] },
			label: 'Empty',
			frameworkSources: {},
			mappingSources: {},
		})).toThrow(/no frameworks selected/);

		expect(() => exportGuidedSelectionToStackFile({
			selection: { ...baseSelection, detail: 'top-levels' },
			label: 'Filtered',
			frameworkSources: {
				'nist-800-53': { path: 'Frameworks/sp80053.csv' },
				'mitre-attack': { path: 'Frameworks/attack.xlsx' },
			},
			mappingSources: {
				'80053-attack': { path: 'Frameworks/ctid.json' },
			},
		})).toThrow(/Top framework levels as notes/);

		expect(() => exportGuidedSelectionToStackFile({
			selection: baseSelection,
			label: 'Table form',
			frameworkSources: {
				'nist-800-53': { path: 'Frameworks/sp80053.csv' },
				'mitre-attack': { path: 'Frameworks/attack.xlsx' },
			},
			mappingSources: {
				'80053-attack': { path: 'Frameworks/ctid.json' },
			},
			mappingForms: { '80053-attack': 'table' },
		})).toThrow(/mapping table storage/);

		expect(() => exportGuidedSelectionToStackFile({
			selection: {
				chosen: ['cri-profile', 'nist-800-53'],
				connectorExcluded: false,
				optionalMappings: ['cri-80053'],
				detail: 'max',
			},
			label: 'Direct OLIR',
			frameworkSources: {
				'cri-profile': { path: 'Frameworks/cri.xlsx' },
				'nist-csf-2': { path: 'Frameworks/csf2.xlsx' },
				'nist-800-53': { path: 'Frameworks/sp80053.csv' },
			},
			mappingSources: {
				'cri-80053': { path: 'Frameworks/cri-80053.xlsx' },
			},
		})).toThrow(/CRI Profile to NIST 800-53 \(direct\)/);

		expect(() => exportGuidedSelectionToStackFile({
			selection: baseSelection,
			label: 'Missing source',
			frameworkSources: {
				'nist-800-53': { path: 'Frameworks/sp80053.csv' },
			},
			mappingSources: {},
		})).toThrow(/has no logical input path yet/);
	});
});

describe('legacy StackDefinition preset JSON vs portable v0 .stack.json distinction', () => {
	const legacyPreset = toDefinition(
		{ ...DEFAULT_STACK_SELECTION, chosen: ['cri-profile', 'nist-800-53'], optionalMappings: [] },
		'stack-abc123',
		'Legacy financial stack',
		'2026-09-23T00:00:00Z',
	);

	const runHistory: StackRunRecord = {
		stackId: legacyPreset.id,
		finishedAt: '2026-09-23T01:00:00Z',
		detail: legacyPreset.detail,
		slotSets: {
			[legacyPreset.slots[0].presetId]: {
				importSetId: 'iset-001',
				sourceDigest: 'sha256-aaa',
				recipeDigest: 'sha256-bbb',
				sourceName: 'catalog.xlsx',
			},
		},
		mappingSets: {},
	};

	it('classifies portable v0 build files, legacy presets, and run history distinctly', () => {
		expect(detectStackJsonFormat(ALL_NINE_KINDS_STACK)).toBe('v0-build-file');
		expect(detectStackJsonFormat(legacyPreset)).toBe('legacy-preset');
		expect(detectStackJsonFormat(runHistory)).toBe('run-history');
		expect(detectStackJsonFormat({ unrelated: true })).toBe('unknown');
	});

	it('refuses opening legacy StackDefinition preset JSON as a v0 build file without silent cross-conversion', () => {
		expect(() => openStackBuildFile(JSON.stringify(legacyPreset), {
			sourceName: 'crosswalker-stack-stack-abc123.json',
			origin: 'external',
		})).toThrow(/legacy stack preset definition, not a portable v0 \.stack\.json build file/);
	});

	it('refuses opening StackRunRecord JSON as a v0 build file', () => {
		expect(() => openStackBuildFile(JSON.stringify(runHistory), {
			sourceName: 'run-history.json',
			origin: 'external',
		})).toThrow(/vault-specific stack run history/);
	});

	it('refuses importing a v0 .stack.json build file via legacy importStackDefinition while keeping legacy preset import working', () => {
		expect(() => importStackDefinition(JSON.stringify(ALL_NINE_KINDS_STACK), []))
			.toThrow(/portable v0 \.stack\.json build file, not a legacy stack preset definition/);

		const imported = importStackDefinition(JSON.stringify(legacyPreset), [legacyPreset], () => 0.4);
		expect(imported.label).toBe(legacyPreset.label);
		expect(imported.slots).toEqual(legacyPreset.slots);
		expect(imported.mappings).toEqual(legacyPreset.mappings);
		expect(imported.id).not.toBe(legacyPreset.id);
	});
});

describe('logical-reference-only export (no host paths, source bytes, or run history)', () => {
	it('detects host filesystem paths across POSIX, Windows, UNC, file URI, tilde, and parent traversal forms', () => {
		const hostPaths = [
			'/opt/frameworks/csf2.xlsx',
			'D:\\vault\\csf2.xlsx',
			'E:/work/csf2.xlsx',
			'\\\\fileserver\\share\\csf2.xlsx',
			'file:///opt/frameworks/csf2.xlsx',
			'~/frameworks/csf2.xlsx',
			'../outside/csf2.xlsx',
		];
		for (const candidate of hostPaths) {
			expect(isHostFilesystemPath(candidate)).toBe(true);
		}
		expect(isHostFilesystemPath('Frameworks/csf2.xlsx')).toBe(false);
		expect(isHostFilesystemPath('recipes/import/nist-csf-2-linked.json')).toBe(false);
	});

	it('refuses host paths, embedded source bytes, and run history fields in build files', () => {
		const withHostPath: StackFile = {
			...ALL_NINE_KINDS_STACK,
			guard: undefined,
			requires: ['/opt/sources/catalog.csv'],
			steps: [
				{
					kind: 'import',
					id: 'fw',
					label: 'Sample',
					source: '/opt/sources/catalog.csv',
					role: 'framework',
				},
			],
		};
		expect(() => assertLogicalReferencesOnly(withHostPath))
			.toThrow(/host filesystem path, not a portable logical input reference/);

		const withEmbeddedBytes = {
			...ALL_NINE_KINDS_STACK,
			steps: [
				{
					...ALL_NINE_KINDS_STACK.steps[0],
					source: 'data:text/csv;base64,YSwgYg==',
				},
			],
		};
		expect(() => openStackBuildFile(JSON.stringify(withEmbeddedBytes), {
			sourceName: 'bytes.stack.json',
			origin: 'external',
		})).toThrow(/embedded file bytes/);

		const withRunHistory = {
			...ALL_NINE_KINDS_STACK,
			slotSets: { 'nist-800-53-linked': { importSetId: 'iset-123' } },
		};
		expect(() => openStackBuildFile(JSON.stringify(withRunHistory), {
			sourceName: 'with-history.stack.json',
			origin: 'external',
		})).toThrow(/run history/);
	});

	it('exports guided selections with logical input references only, 1-based headerRow, and zero run history', () => {
		const exported = exportGuidedSelectionToStackFile({
			selection: {
				chosen: ['nist-csf-2', 'nist-800-53', 'mitre-attack'],
				connectorExcluded: false,
				optionalMappings: [],
				detail: 'max',
			},
			label: 'Public GRC Starter',
			frameworkSources: {
				'nist-csf-2': {
					path: 'Frameworks/csf2.xlsx',
					destination: 'Frameworks/NIST-CSF-2.0',
					sheet: 'CSF 2.0',
					headerRow: 1, // 0-based -> becomes 2 in v0 .stack.json
				},
				'nist-800-53': {
					path: 'Frameworks/sp80053.csv',
					destination: 'Frameworks/NIST-SP-800-53-r5',
				},
				'mitre-attack': {
					path: 'Frameworks/attack.xlsx',
					destination: 'Frameworks/MITRE-ATT&CK',
					sheet: 'techniques',
					headerRow: 0, // 0-based first row -> omitted
				},
			},
			mappingSources: {
				'80053-attack': { path: 'Frameworks/ctid-80053-attack.json' },
			},
		});

		const parsed = parseStackFile(exported.json);
		expect(parsed.stack).toBe('v0');
		expect(parsed.id).toBe('public-grc-starter');
		expect(parsed.public).toBe(true);
		expect(parsed.requires).toEqual([
			'Frameworks/attack.xlsx',
			'Frameworks/sp80053.csv',
			'Frameworks/csf2.xlsx',
			BUILT_IN_CSF_80053_SOURCE,
			'Frameworks/ctid-80053-attack.json',
		]);

		const csfStep = parsed.steps.find((step) => step.kind === 'import' && step.source === 'Frameworks/csf2.xlsx');
		expect(csfStep).toMatchObject({
			kind: 'import',
			sheet: 'CSF 2.0',
			headerRow: 2,
			role: 'framework',
		});

		const attackStep = parsed.steps.find((step) => step.kind === 'import' && step.source === 'Frameworks/attack.xlsx');
		expect(attackStep).toMatchObject({
			kind: 'import',
			sheet: 'techniques',
			role: 'framework',
		});
		expect(attackStep).not.toHaveProperty('headerRow');

		const derived = parsed.steps.find((step) => step.kind === 'derived-mappings');
		expect(derived).toMatchObject({
			kind: 'derived-mappings',
			reader: 'ctid-json',
			inputs: { bundle: 'Frameworks/ctid-80053-attack.json' },
		});

		// Zero run history or host paths in serialized output.
		expect(exported.json).not.toContain('slotSets');
		expect(exported.json).not.toContain('mappingSets');
		expect(exported.json).not.toContain('importSetId');
		expect(exported.json).not.toContain('sourceDigest');
	});

	it('refuses guided export when a source path is a host filesystem path', () => {
		expect(() => exportGuidedSelectionToStackFile({
			selection: {
				chosen: ['nist-800-53'],
				connectorExcluded: false,
				optionalMappings: [],
				detail: 'max',
			},
			label: 'Bad Host Path',
			frameworkSources: {
				'nist-800-53': { path: '/opt/private/sp80053.csv' },
			},
			mappingSources: {},
		})).toThrow(/host filesystem path/);
	});
});

describe('vault build file path normalization and browser-safe vault writes', () => {
	it('enforces .stack.json relative vault paths and rejects plain .json or host paths', () => {
		expect(normalizeVaultStackFilePath('Stacks/demo')).toBe('Stacks/demo.stack.json');
		expect(normalizeVaultStackFilePath('Stacks/demo.stack.json')).toBe('Stacks/demo.stack.json');
		expect(() => normalizeVaultStackFilePath('Stacks/demo.json'))
			.toThrow(/Use the \.stack\.json extension/);
		expect(() => normalizeVaultStackFilePath('/opt/demo.stack.json'))
			.toThrow(/host filesystem path/);
		expect(() => normalizeVaultStackFilePath('../escape.stack.json'))
			.toThrow(/host filesystem path/);
	});

	it('creates folders, writes new .stack.json files, updates existing ones, and refuses folder collisions', async () => {
		const files = new Map<string, { file: TFile; content: string }>();
		const folders = new Set<string>();

		const mockApp = {
			vault: {
				getAbstractFileByPath: (targetPath: string) => {
					const found = files.get(targetPath);
					if (found) return found.file;
					if (folders.has(targetPath)) return { path: targetPath };
					return null;
				},
				createFolder: async (folderPath: string) => {
					folders.add(folderPath);
				},
				create: async (filePath: string, content: string) => {
					const tf = Object.assign(Object.create(TFile.prototype) as TFile, { path: filePath, name: filePath.split('/').pop() ?? filePath });
					files.set(filePath, { file: tf, content });
					return tf;
				},
				modify: async (file: TFile, content: string) => {
					files.set(file.path, { file, content });
				},
			},
		} as unknown as App;

		const jsonV1 = `${JSON.stringify(ALL_NINE_KINDS_STACK, null, 2)}\n`;
		const written = await writeBuildFileToVault(mockApp, 'Stacks/team/demo', jsonV1);
		expect(written).toBe('Stacks/team/demo.stack.json');
		expect(folders.has('Stacks')).toBe(true);
		expect(folders.has('Stacks/team')).toBe(true);
		expect(files.get('Stacks/team/demo.stack.json')?.content).toBe(jsonV1);

		const jsonV2 = `${JSON.stringify({ ...ALL_NINE_KINDS_STACK, label: 'Updated' }, null, 2)}\n`;
		const updated = await writeBuildFileToVault(mockApp, 'Stacks/team/demo.stack.json', jsonV2);
		expect(updated).toBe('Stacks/team/demo.stack.json');
		expect(files.get('Stacks/team/demo.stack.json')?.content).toBe(jsonV2);

		folders.add('Stacks/conflict.stack.json');
		await expect(writeBuildFileToVault(mockApp, 'Stacks/conflict.stack.json', jsonV1))
			.rejects.toThrow(/A folder already exists/);
	});
});
