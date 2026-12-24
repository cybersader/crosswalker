/**
 * Rollback safety for list settings (CW-H2).
 *
 * A newer build, or another device running one, can write stacks, stack runs
 * and recipe runs this build cannot read. Startup saves on any version change,
 * including a downgrade, so opening the vault in this build used to delete
 * them. These tests drive the real `loadSettings` / `saveSettings` pair and the
 * startup version-change save against an in-memory data.json.
 *
 * Invariants:
 * - unreadable entries never reach runtime and come back out of every save verbatim;
 * - readable entries keep unknown and nested fields while runtime leaves them unchanged;
 * - a record runtime deletes or rewrites is never brought back or duplicated.
 */
import { TextDecoder } from 'node:util';
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });

function makeMockElement(): Record<string, any> {
	const el: Record<string, any> = { style: {}, addEventListener: jest.fn() };
	el.createEl = jest.fn(() => makeMockElement());
	el.createDiv = jest.fn(() => makeMockElement());
	return el;
}

jest.mock('obsidian', () => {
	const actual = jest.requireActual('obsidian');
	class MockNotice {
		noticeEl = makeMockElement();
		hide = jest.fn();
		constructor(_message?: string, _timeout?: number) {}
	}
	return { ...actual, Notice: MockNotice };
});

// main.ts wires many UI modules that are irrelevant to settings persistence.
jest.mock('../src/tier2/projector', () => ({ projectFromTier1: jest.fn() }));
jest.mock('../src/tier2/sidecar', () => ({
	openSidecar: jest.fn(),
	clearSidecar: jest.fn(),
	shutdownSidecarHost: jest.fn(),
}));
jest.mock('../src/settings/settings-tab', () => ({ CrosswalkerSettingTab: class {} }));
jest.mock('../src/import/import-wizard', () => ({ ImportWizardModal: class {} }));
jest.mock('../src/import/sssom-import-modal', () => ({ SssomImportModal: class {} }));
jest.mock('../src/config/config-browser-modal', () => ({ ConfigBrowserModal: class {} }));
jest.mock('../src/views/crosswalker-pivot-view', () => ({ buildCrosswalkerPivotViewFactory: jest.fn() }));
jest.mock('../src/views/workspace-view', () => ({
	CrosswalkerWorkspaceView: class {},
	VIEW_TYPE_CROSSWALKER_WORKSPACE: 'crosswalker-workspace',
}));
jest.mock('../src/views/recipe-picker-modal', () => ({ RecipePickerModal: class {} }));
jest.mock('../src/views/mapping-review-view', () => ({
	MappingReviewView: class {},
	VIEW_TYPE_MAPPING_REVIEW: 'crosswalker-mapping-review',
	statusLabel: jest.fn(),
}));
jest.mock('../src/views/mapping-table-picker', () => ({ MappingTablePickerModal: class {} }));
jest.mock('../src/views/evidence-link-modal', () => ({ EvidenceLinkModal: class {} }));

import CrosswalkerPlugin from '../src/main';
import { applyFrameworkGraph, previewFrameworkGraph } from '../src/graph/graph-color-command';
import { GRAPH_COLOR_OWNERSHIP_KEY } from '../src/graph/graph-colors';
import { DEFAULT_STACK_SELECTION } from '../src/import/stack/stack-model';
import { deleteStackRecord, toDefinition } from '../src/import/stack/stack-persistence';
import { pruneRecipeRuns, upsertRecipeRun, type RecipeRunRecord } from '../src/import/recipe-runs';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const D = (c: string) => `sha256-${c.repeat(64)}`;

// Synthetic records only. "Future" entries model what a newer build might write.
const known = toDefinition({ ...DEFAULT_STACK_SELECTION, chosen: ['cri-profile', 'nist-800-53'], optionalMappings: [] },
	'stack-abc123', 'Invented stack', '2026-09-23T00:00:00Z');
const knownStack = {
	...known,
	color: 'teal',
	slots: known.slots.map((slot, i) => (i === 0 ? { ...slot, pin: { release: '9.9', note: 'nested future field' } } : slot)),
};
const futureStack = {
	id: 'stack-zzz999', label: 'Future stack', createdAt: '2026-12-01T00:00:00Z', detail: 'max',
	slots: [{ presetId: 'future-preset-v2', role: 'chosen' }], mappings: [], layout: { columns: 3 },
};
const fact = { importSetId: 'iset-synthetic', sourceDigest: 'source-a', recipeDigest: 'recipe-a', sourceName: 'invented.csv' };
const knownStackRun = {
	stackId: known.id, finishedAt: '2026-09-23T01:00:00Z', detail: known.detail, durationMs: 1200,
	slotSets: { [known.slots[0].presetId]: { ...fact, rowCount: 5 }, 'future-preset-v2': fact }, mappingSets: {},
};
const futureStackRun = {
	stackId: futureStack.id, finishedAt: '2026-12-01T01:00:00Z', detail: 'max',
	slotSets: { 'future-preset-v2': fact }, mappingSets: {},
};
const futureDetailRun = { ...knownStackRun, detail: 'custom', finishedAt: '2026-12-02T00:00:00Z' };
const knownRecipeRun = {
	recipeId: 'invented-recipe', recipeDocumentDigest: D('a'), importSetId: 'iset-one',
	source: { name: 'invented.csv', digest: 'source-a', encoding: 'utf-16' },
	overwriteMode: 'replace', finishedAt: '2026-09-23T02:00:00Z', sourceCopy: 'none', actor: { kind: 'cli' },
};
const futureRecipeRun = {
	recipeId: 'invented-recipe', recipeDocumentDigest: D('b'), importSetId: 'iset-two',
	source: { name: 'invented.csv' }, overwriteMode: 'merge', finishedAt: '2026-12-01T02:00:00Z', sourceCopy: 'retained',
};

function newerBuildData(): Record<string, unknown> {
	return clone({
		lastSeenVersion: '0.2.0',
		futureTopLevel: { keep: true },
		stacks: [knownStack, futureStack],
		stackRuns: [knownStackRun, futureStackRun],
		recipeRuns: [knownRecipeRun, futureRecipeRun],
	});
}

async function loaded(persisted: { data: Record<string, unknown> }, version = '0.1.7') {
	const plugin = new CrosswalkerPlugin() as CrosswalkerPlugin & Record<string, any>;
	plugin.manifest = { id: 'crosswalker', version } as any;
	plugin.loadData = jest.fn(async () => clone(persisted.data));
	plugin.saveData = jest.fn(async (next: Record<string, unknown>) => { persisted.data = clone(next); });
	await plugin.loadSettings();
	return plugin;
}

describe('list settings written by a newer build', () => {
	it('survive the startup save an older build makes on a version change', async () => {
		const persisted = { data: newerBuildData() };
		const plugin = await loaded(persisted);

		// Runtime only ever sees what this build can read.
		expect(plugin.settings.stacks).toEqual([known]);
		expect(plugin.settings.stackRuns).toEqual([{ stackId: known.id, finishedAt: knownStackRun.finishedAt, detail: known.detail,
			slotSets: { [known.slots[0].presetId]: fact }, mappingSets: {} }]);
		expect(plugin.settings.recipeRuns).toHaveLength(1);
		expect(plugin.settings.recipeRuns[0]).not.toHaveProperty('actor');

		plugin['maybeShowFirstRunNotice']();
		await Promise.resolve();

		expect(plugin.saveData).toHaveBeenCalledTimes(1);
		const original = newerBuildData();
		expect(persisted.data.lastSeenVersion).toBe('0.1.7');
		expect(persisted.data.stacks).toEqual(original.stacks);
		expect(persisted.data.stackRuns).toEqual(original.stackRuns);
		expect(persisted.data.recipeRuns).toEqual(original.recipeRuns);
		expect(persisted.data.futureTopLevel).toEqual({ keep: true });
	});

	it('round trip through repeated loads and saves without growing or changing', async () => {
		const persisted = { data: newerBuildData() };
		const first = await loaded(persisted);
		await first.saveSettings();
		const once = clone(persisted.data);
		const second = await loaded(persisted);
		expect(second.settings.stacks).toEqual(first.settings.stacks);
		expect(second.settings.stackRuns).toEqual(first.settings.stackRuns);
		expect(second.settings.recipeRuns).toEqual(first.settings.recipeRuns);
		await second.saveSettings();
		await second.saveSettings();
		expect(persisted.data).toEqual(once);
	});

	it('do not bring back a stack, or its runs, that the user deleted in the older build', async () => {
		const persisted = { data: newerBuildData() };
		persisted.data.stackRuns = [...(persisted.data.stackRuns as unknown[]), clone(futureDetailRun)];
		const plugin = await loaded(persisted);
		const next = deleteStackRecord(plugin.settings.stacks, plugin.settings.stackRuns, known.id);
		plugin.settings.stacks = next.stacks;
		plugin.settings.stackRuns = next.stackRuns;
		await plugin.saveSettings();

		// The unreadable run of the deleted stack goes with it; the newer build's own stack and run stay.
		expect(persisted.data.stacks).toEqual([futureStack]);
		expect(persisted.data.stackRuns).toEqual([futureStackRun]);
		const reloaded = await loaded(persisted);
		expect(reloaded.settings.stacks).toEqual([]);
		expect(reloaded.settings.stackRuns).toEqual([]);
	});

	it('let a newer run of the same record replace a held one instead of duplicating it', async () => {
		const persisted = { data: newerBuildData() };
		const plugin = await loaded(persisted);
		const rerun: RecipeRunRecord = {
			recipeId: futureRecipeRun.recipeId, recipeDocumentDigest: D('c'), importSetId: futureRecipeRun.importSetId,
			source: { name: 'invented.csv' }, overwriteMode: 'skip', finishedAt: '2026-12-18T00:00:00Z', sourceCopy: 'none',
		};
		plugin.settings.recipeRuns = upsertRecipeRun(plugin.settings.recipeRuns, rerun);
		await plugin.saveSettings();

		const runs = persisted.data.recipeRuns as Array<Record<string, unknown>>;
		expect(runs.filter((run) => run.importSetId === futureRecipeRun.importSetId)).toEqual([rerun]);
		// The untouched readable record keeps its unknown and nested fields.
		expect(runs.find((run) => run.importSetId === knownRecipeRun.importSetId)).toEqual(knownRecipeRun);

		// Pruning the replacement in this session must not restore the old run.
		plugin.settings.recipeRuns = pruneRecipeRuns(plugin.settings.recipeRuns, new Set([knownRecipeRun.importSetId]));
		await plugin.saveSettings();
		expect(persisted.data.recipeRuns).toEqual([knownRecipeRun]);
	});

	it('write a changed readable record in this build\'s form and keep the held entries', async () => {
		const persisted = { data: newerBuildData() };
		const plugin = await loaded(persisted);
		const edited = { ...plugin.settings.stacks[0], label: 'Renamed stack' };
		plugin.settings.stacks = [edited];
		await plugin.saveSettings();
		expect(persisted.data.stacks).toEqual([edited, futureStack]);
	});

	it('keep a list stored in a shape this build cannot read until runtime writes its own', async () => {
		const persisted = { data: { ...newerBuildData(), stacks: { version: 2, items: [futureStack] }, stackRuns: [] } as Record<string, unknown> };
		const plugin = await loaded(persisted);
		expect(plugin.settings.stacks).toEqual([]);
		await plugin.saveSettings();
		expect(persisted.data.stacks).toEqual({ version: 2, items: [futureStack] });

		plugin.settings.stacks = [known];
		await plugin.saveSettings();
		expect(persisted.data.stacks).toEqual([known]);

		plugin.settings.stacks = [];
		await plugin.saveSettings();
		expect(persisted.data.stacks).toEqual([]);
	});

	it('stay on disk and out of runtime when graph colours are applied', async () => {
		const persisted = { data: newerBuildData() };
		const plugin = await loaded(persisted);
		const dataPath = '.obsidian/plugins/crosswalker/data.json';
		const graph = { text: '{}' };
		const app = {
			vault: {
				configDir: '.obsidian',
				getMarkdownFiles: () => [{ path: 'A.md', name: 'A.md' }],
				adapter: {
					exists: async () => true,
					read: async (path: string) => path === dataPath ? JSON.stringify(persisted.data) : graph.text,
					write: async (path: string, text: string) => {
						if (path === dataPath) persisted.data = JSON.parse(text);
						else graph.text = text;
					},
				},
			},
			metadataCache: { getFileCache: () => ({ frontmatter: { curie: 'invented:A', _crosswalker: { producer: { kind: 'cli' } } } }) },
			workspace: { getLeavesOfType: () => [] },
			internalPlugins: { getPluginById: () => null },
		} as any;
		const preview = await previewFrameworkGraph(app, 'colors');
		if (preview.status !== 'preview') throw new Error(`Expected a preview, got ${preview.status}`);
		await applyFrameworkGraph(app, plugin as any, preview);

		expect(graph.text).toContain('invented:');
		expect(persisted.data[GRAPH_COLOR_OWNERSHIP_KEY]).toMatchObject({ version: 1 });
		const original = newerBuildData();
		expect(persisted.data.stacks).toEqual(original.stacks);
		expect(persisted.data.stackRuns).toEqual(original.stackRuns);
		expect(persisted.data.recipeRuns).toEqual(original.recipeRuns);
		expect(plugin.settings.stacks).toEqual([known]);
	});

	it('leave ordinary current settings unchanged', async () => {
		const persisted = { data: { lastSeenVersion: '0.1.7', stacks: [clone(known)], stackRuns: [], recipeRuns: [] } as Record<string, unknown> };
		const plugin = await loaded(persisted);
		await plugin.saveSettings();
		expect(persisted.data.stacks).toEqual([known]);
		expect(persisted.data.stackRuns).toEqual([]);
		expect(persisted.data.recipeRuns).toEqual([]);
	});
});

describe('settings this version no longer has', () => {
	it('load without errors, stay in the settings file and are not given to new vaults', async () => {
		// The ten controls removed for issue 188, as an earlier version stored them.
		const removed = {
			defaultKeyNamingStyle: 'camelCase', defaultArrayHandling: 'join', defaultEmptyHandling: 'null',
			defaultFrontmatterStyle: 'dot_to_nest', linkSyntaxPreset: 'custom', customLinkNamespace: 'invented',
			confirmBeforeGenerate: false, promptToSaveConfig: false, maxRowsForPreview: 500, streamingThresholdMB: 50,
		};
		const persisted = { data: clone({ ...removed, sampleValueCount: 7 }) as Record<string, unknown> };
		const plugin = await loaded(persisted);
		expect(plugin.settings.sampleValueCount).toBe(7);
		expect(plugin.settings.defaultOutputPath).toBe('Ontologies');

		plugin.settings.showSampleValues = false;
		await plugin.saveSettings();
		expect(persisted.data).toMatchObject({ ...removed, sampleValueCount: 7, showSampleValues: false });

		const fresh = { data: {} as Record<string, unknown> };
		await (await loaded(fresh)).saveSettings();
		for (const key of Object.keys(removed)) expect(fresh.data).not.toHaveProperty(key);
	});
});
