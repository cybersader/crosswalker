/**
 * Each Import behavior and Suggestions setting changes what it says it changes
 * (issue 188), its default leaves the wizard as it was, and none of them reach
 * what an import or a refresh writes.
 */
import { TextDecoder, TextEncoder } from 'node:util';
Object.assign(globalThis, { TextDecoder, TextEncoder });

jest.mock('obsidian', () => ({ ...jest.requireActual('./__mocks__/obsidian'), setIcon: jest.fn() }));

import { TFile, TFolder } from 'obsidian';
import { ImportFlow } from '../src/import/import-wizard';
import { columnDisplay } from '../src/import/column-display';
import { createSavedConfig } from '../src/config/config-manager';
import { DEFAULT_SETTINGS, type CrosswalkerSettings } from '../src/settings/settings-data';
import type { SavedConfig } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (text: string) => unknown };
// eslint-disable-next-line @typescript-eslint/no-var-requires
const obsidianModule = require('obsidian') as { Notice: unknown };
const RealNotice = obsidianModule.Notice;
const notices: string[] = [];

beforeAll(() => {
	obsidianModule.Notice = class { constructor(message: string) { notices.push(message); } };
	Object.assign(HTMLElement.prototype, {
		empty(this: HTMLElement) { this.replaceChildren(); },
		createEl(this: HTMLElement, tag: string, options: any = {}, callback?: (el: HTMLElement) => void) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			if (options.type) el.setAttribute('type', options.type);
			if (options.value !== undefined) (el as HTMLInputElement).value = options.value;
			if (options.placeholder) el.setAttribute('placeholder', options.placeholder);
			for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, String(value));
			this.append(el); callback?.(el); return el;
		},
		createDiv(this: any, options: any = {}) { return this.createEl('div', options); },
		createSpan(this: any, options: any = {}) { return this.createEl('span', options); },
		setText(this: HTMLElement, text: string) { this.textContent = text; },
		setAttr(this: HTMLElement, key: string, value: string) { this.setAttribute(key, value); },
		addClass(this: HTMLElement, ...names: string[]) { this.classList.add(...names); },
		toggleClass(this: HTMLElement, name: string, on: boolean) { this.classList.toggle(name, on); },
	});
});
afterAll(() => { obsidianModule.Notice = RealNotice; });
beforeEach(() => { notices.length = 0; });

const IDS = Array.from({ length: 12 }, (_, i) => `AC-${i + 1}`);
const HEADER = 'Control ID,Control Name,Owner,Related.Items';
const csv = (changed = '') => [HEADER,
	...IDS.map((id, i) => `${id},Name ${i + 1},${i % 2 ? '' : 'Team'}${i === 0 ? changed : ''},"one, two"`)].join('\n');

/** Every setting issue 188 lists, away from its default, including keys this version no longer has. */
const EVERYTHING_CHANGED = {
	showColumnStatistics: false,
	showSampleValues: false,
	sampleValueCount: 9,
	showProgressNotices: false,
	enablePatternDetection: false,
	confirmBeforeGenerate: false,
	defaultArrayHandling: 'first',
	defaultEmptyHandling: 'empty_string',
	defaultFrontmatterStyle: 'dot_to_nest',
	defaultKeyNamingStyle: 'camelCase',
	linkSyntaxPreset: 'full',
	customLinkNamespace: 'changed',
	maxRowsForPreview: 10,
	streamingThresholdMB: 1,
	promptToSaveConfig: false,
} as Partial<CrosswalkerSettings>;

function sourceFile(text: string, size?: number): File {
	const bytes = new TextEncoder().encode(text);
	return {
		name: 'controls.csv', type: 'text/csv', size: size ?? bytes.byteLength,
		arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
}

function vaultOver(files: Map<string, string>) {
	const folders = new Set<string>(['']);
	return {
		vault: {
			getName: () => 'synthetic',
			getFiles: () => [...files.keys()].map((path) => new TFile(path)),
			getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
			getAbstractFileByPath: (path: string) =>
				files.has(path) ? new TFile(path) : folders.has(path) ? new TFolder(path) : null,
			create: async (path: string, content: string) => { files.set(path, content); return new TFile(path); },
			modify: async (file: TFile, content: string) => { files.set(file.path, content); },
			read: async (file: TFile) => files.get(file.path) ?? '',
			cachedRead: async (file: TFile) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
			adapter: { exists: async () => false, list: async () => ({ files: [], folders: [] }) },
		},
		metadataCache: {
			resolvedLinks: {},
			getFileCache: (file: TFile) => {
				const match = /^---\n([\s\S]*?)\n---/.exec(files.get(file.path) ?? '');
				return { frontmatter: match ? yaml.load(match[1]) : {} };
			},
		},
	};
}

function makeFlow(changes: Partial<CrosswalkerSettings> = {}, files = new Map<string, string>()) {
	const plugin = {
		settings: { ...DEFAULT_SETTINGS, enableDraftSessions: false, savedConfigs: [] as SavedConfig[], ...changes },
		debug: {
			info() {}, trace() {}, warn() {}, error() {}, currentTraceId: () => 'trace',
			newTraceId: () => 'trace', withTrace: <T>(_id: string, fn: () => T): T => fn(),
		},
		draftStore: { delete: jest.fn() },
	};
	const flow = new ImportFlow(vaultOver(files) as any, plugin as any, {
		containerEl: document.createElement('div'), close: jest.fn(),
	});
	const inner = flow as any;
	inner.renderStep = jest.fn();
	inner.waitForMetadataResolve = async () => undefined;
	inner.recordRecipeRun = async () => undefined;
	return { flow, inner, files, plugin };
}

async function parsedFlow(changes: Partial<CrosswalkerSettings> = {}, files?: Map<string, string>, text = csv()) {
	const subject = makeFlow(changes, files);
	subject.flow.sourceFile = sourceFile(text);
	subject.flow.sourceType = 'csv';
	expect(await subject.flow.parseSourceFile()).toBe(true);
	return subject;
}

async function columnTable(changes: Partial<CrosswalkerSettings> = {}) {
	const { flow } = await parsedFlow(changes);
	const root = document.createElement('div');
	flow.renderStep2_ConfigureColumns(root);
	const row = [...root.querySelectorAll('tbody tr')].find((tr) => tr.textContent?.includes('Control ID'))!;
	return {
		root, row,
		headings: [...root.querySelectorAll('th')].map((th) => th.textContent),
		samples: row.querySelector('.crosswalker-samples')?.textContent ?? null,
		search: root.querySelector<HTMLInputElement>('input[type=search]')!,
	};
}

/** The workbench's column chooser, opened, as text for the Control ID column. */
async function chooser(changes: Partial<CrosswalkerSettings> = {}) {
	const { inner } = await parsedFlow({ ...changes, enableShapeWorkbench: true });
	const workbench = inner.makeWorkbench();
	workbench.mappingChooserOpen = true;
	const root = document.createElement('div');
	workbench.renderMappingChooser(root);
	const option = root.querySelector('[data-column="Control ID"]')!;
	return {
		meta: [...option.querySelectorAll('.crosswalker-wb-column-meta span')].map((el) => el.textContent),
		samples: option.querySelector('.crosswalker-wb-column-samples')?.textContent ?? null,
		search: (value: string) => {
			const input = root.querySelector<HTMLInputElement>('.crosswalker-wb-chooser-search')!;
			input.value = value; input.dispatchEvent(new Event('input'));
			return [...root.querySelectorAll('[data-column]')].map((el) => el.getAttribute('data-column'));
		},
	};
}

const count = (text: string | null) => (text ?? '').match(/AC-\d+/g)?.length ?? 0;

describe('defaults leave the wizard as it was', () => {
	it('column table shows types, three samples and statistics', async () => {
		const { root, headings, samples, search } = await columnTable();
		expect(headings).toEqual(['Column', 'Detected type', 'Sample values', 'Use as', 'Output key', 'In the vault']);
		expect(samples).toBe('AC-1, AC-2, AC-3');
		expect(search.getAttribute('placeholder')).toBe('Filter columns by name, key, or sample value…');
		expect(root.querySelector('.crosswalker-stats-heading')?.textContent).toBe('Column statistics');
		expect(root.textContent).toContain('100% of rows');
	});

	it('column chooser shows type, unique count, blanks and three examples', async () => {
		const { meta, samples, search } = await chooser();
		expect(meta.slice(0, 3)).toEqual(['Type: string', '12 unique', 'No empty values']);
		expect(samples).toBe('Examples: AC-1 · AC-2 · AC-3');
		// The search has always covered the five values kept per column.
		expect(search('AC-5')).toEqual(['Control ID']);
	});

	it('reading a file reports its size', async () => {
		await parsedFlow();
		expect(notices).toEqual(['Parsed 12 rows with 4 columns.']);
	});
});

describe('show column statistics', () => {
	it('off removes types and unique counts from the table and the chooser', async () => {
		const { root, headings, row, samples } = await columnTable({ showColumnStatistics: false });
		expect(headings).toEqual(['Column', 'Sample values', 'Use as', 'Output key', 'In the vault']);
		expect(row.childElementCount).toBe(headings.length);
		expect(root.textContent).not.toMatch(/Column statistics|of rows|has blanks/);
		expect(samples).toBe('AC-1, AC-2, AC-3');

		const { meta, samples: examples } = await chooser({ showColumnStatistics: false });
		expect(meta.join()).not.toMatch(/Type:|unique|empty values/);
		expect(examples).toBe('Examples: AC-1 · AC-2 · AC-3');
	});
});

describe('show sample values', () => {
	it('off removes samples, and searching no longer matches values nobody can see', async () => {
		const { root, headings, row, samples, search } = await columnTable({ showSampleValues: false });
		expect(headings).toEqual(['Column', 'Detected type', 'Use as', 'Output key', 'In the vault']);
		expect(row.childElementCount).toBe(headings.length);
		expect(samples).toBeNull();
		expect(search.getAttribute('placeholder')).toBe('Filter columns by name or key…');
		search.value = 'AC-1'; search.dispatchEvent(new Event('input'));
		const empty = root.querySelector('tbody td')!;
		expect(empty.textContent).toBe('No columns match the filter.');
		expect(empty.getAttribute('colspan')).toBe(String(headings.length));

		const hidden = await chooser({ showSampleValues: false });
		expect(hidden.samples).toBeNull();
		expect(hidden.search('AC-1')).toEqual([]);
		expect(hidden.search('control id')).toEqual(['Control ID']);
	});
});

describe('sample values shown', () => {
	// Ten is more than the five values the column profile keeps.
	it.each([1, 5, 10])('%i shows that many values in the table and the chooser', async (n) => {
		expect(count((await columnTable({ sampleValueCount: n })).samples)).toBe(n);
		expect(count((await chooser({ sampleValueCount: n })).samples)).toBe(n);
	});

	it('finds a column by any value it shows', async () => {
		const { root, search } = await columnTable({ sampleValueCount: 10 });
		search.value = 'AC-10'; search.dispatchEvent(new Event('input'));
		expect(root.querySelectorAll('tbody tr')).toHaveLength(1);
		expect((await chooser({ sampleValueCount: 10 })).search('AC-10')).toEqual(['Control ID']);
	});

	it('keeps an unusable stored value inside the range the slider offers', () => {
		const shown = (sampleValueCount: unknown) =>
			columnDisplay({ ...DEFAULT_SETTINGS, sampleValueCount: sampleValueCount as number }).samples;
		expect([shown(0), shown(500), shown('many'), shown(undefined)]).toEqual([1, 10, 3, 3]);
	});
});

describe('show file reading messages', () => {
	it('off silences the counts, including the large file message', async () => {
		for (const showProgressNotices of [true, false]) {
			notices.length = 0;
			const { flow } = makeFlow({ showProgressNotices });
			flow.sourceFile = sourceFile(csv(), 6 * 1024 * 1024);
			flow.sourceType = 'csv';
			expect(await flow.parseSourceFile()).toBe(true);
			expect(notices).toHaveLength(showProgressNotices ? 2 : 0);
		}
	});

	it('off still reports a file that cannot be read', async () => {
		const { flow } = makeFlow({ showProgressNotices: false });
		flow.sourceFile = { ...sourceFile(''), arrayBuffer: async () => { throw new Error('unreadable'); } } as unknown as File;
		flow.sourceType = 'csv';
		expect(await flow.parseSourceFile()).toBe(false);
		expect(notices).toEqual(['Parse error: unreadable']);
	});
});

describe('detect data patterns', () => {
	async function match(changes: Partial<CrosswalkerSettings>) {
		const subject = await parsedFlow(changes);
		const saved = createSavedConfig('Controls', '', subject.flow.parsedData!, {}, 'csv', 'controls.csv');
		const stored = JSON.stringify(saved);
		expect(saved.fingerprint.samplePatterns).toBeDefined();
		subject.plugin.settings.savedConfigs = [saved];
		subject.flow.findMatchingConfigsForFile();
		expect(JSON.stringify(saved)).toBe(stored);
		return subject.flow.configMatches[0];
	}

	it('off leaves value shapes out of the score and never edits the saved config', async () => {
		const on = await match({});
		const off = await match({ enablePatternDetection: false });
		expect(on.score).toBe(80);
		expect(on.matchDetails.join()).toContain('data pattern(s) match');
		expect(off.score).toBe(65);
		expect(off.matchDetails.join()).not.toContain('data pattern');
	});
});

describe('settings never change what is written', () => {
	async function run(files: Map<string, string>, changes: Partial<CrosswalkerSettings>, text: string, refresh?: string) {
		const { flow, inner } = await parsedFlow(changes, files, text);
		flow.renderStep2_ConfigureColumns(document.createElement('div'));
		await inner.prepareStep3();
		if (refresh) {
			expect(inner.discoveredSets.map((set: { id: string }) => set.id)).toEqual([refresh]);
			inner.importSetChoice = { id: refresh };
			flow.overwriteMode = 'replace';
		}
		inner.renderGenerationResults = jest.fn();
		await inner.doGenerate();
		expect(notices.filter((text) => text.includes('❌'))).toEqual([]);
		return files;
	}
	/** Timestamps and minted ids differ between any two runs. */
	const stable = (files: Map<string, string>) => [...files].map(([path, text]) => [path, text
		.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'TIME').replace(/iset-[a-z0-9]{6}/g, 'SET').replace(/exec-[\w-]+/g, 'EXEC')]);

	it('a new import writes the same notes whatever the settings say', async () => {
		const plain = await run(new Map(), {}, csv());
		const changed = await run(new Map(), EVERYTHING_CHANGED, csv());
		expect(plain.size).toBeGreaterThanOrEqual(IDS.length);
		expect(stable(changed)).toEqual(stable(plain));
		const text = [...plain.values()].join('\n');
		expect(text).toContain('related_items: one, two');
		expect(text).toContain('owner: Team');
	});

	it('refreshing an existing set writes the same notes whatever the settings say', async () => {
		const original = await run(new Map(), {}, csv());
		const id = /iset-[a-z0-9]{6}/.exec([...original.values()].join('\n'))![0];
		const refreshed = (changes: Partial<CrosswalkerSettings>) => run(new Map(original), changes, csv(' revised'), id);
		const plain = await refreshed({});
		const changed = await refreshed(EVERYTHING_CHANGED);

		expect([...plain.values()].filter((text) => text.includes('owner: Team revised'))).toHaveLength(1);
		expect(stable(changed)).toEqual(stable(plain));
		// The same notes were rewritten, and no note was added or renamed.
		const rewritten = (after: Map<string, string>) => [...after.keys()].filter((path) => after.get(path) !== original.get(path));
		expect(rewritten(changed)).toEqual(rewritten(plain));
		expect(changed.size).toBe(original.size);
	});
});
