/**
 * The import wizard's "Recognize each control by" choice: what it starts with,
 * what it says, and that the review counts the notes the import really makes.
 * Invented data only.
 */
import { TextDecoder, TextEncoder } from 'node:util';
Object.assign(globalThis, { TextDecoder, TextEncoder });

jest.mock('obsidian', () => ({ ...jest.requireActual('./__mocks__/obsidian'), setIcon: jest.fn() }));

import { TFile, TFolder } from 'obsidian';
import { ImportFlow } from '../src/import/import-wizard';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';
import type { DiscoveredImportSet } from '../src/generation/import-set';
import type { DebugLog } from '../src/utils/debug';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (text: string) => unknown };

type FlowApp = ConstructorParameters<typeof ImportFlow>[0];
type FlowPlugin = ConstructorParameters<typeof ImportFlow>[1];
interface Internals {
	fillDown: string[];
	updateSpreadsheet(): void;
	chooseImportSet(choice: 'new' | { id: string }): void;
	renderImportSetReview(container: HTMLElement): void;
	discoveredSets: DiscoveredImportSet[];
	offeredRefreshSet(sets: DiscoveredImportSet[], reasons: Map<string, string>): DiscoveredImportSet | null;
	doGenerate(): Promise<void>;
	renderStep(): void;
	prepareStep3(force?: boolean): Promise<unknown>;
	renderIdentityReview(container: HTMLElement): void;
	renderIdentityChoice(container: HTMLElement): void;
	renderGenerationResults(): void;
	waitForMetadataResolve(): Promise<void>;
	snapshotDraft(): { identityColumn?: string | null };
	validateImportSetSelection(): boolean;
	identityColumn: string | null;
	importSetChoice: unknown;
	refusedRows(): unknown[];
}

const debug = {
	info() {}, trace() {}, warn() {}, error() {},
	newTraceId: () => 'identity-column', withTrace: <T>(_id: string, fn: () => T): T => fn(),
} as unknown as DebugLog;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const obsidianModule = require('obsidian') as { Notice: unknown; Setting: unknown };
const { Notice: RealNotice, Setting: RealSetting } = obsidianModule;
const notices: string[] = [];
beforeAll(() => {
	obsidianModule.Notice = class { constructor(message: string) { notices.push(message); } };
	// Enough of Obsidian's Setting to read its words and use its dropdown.
	obsidianModule.Setting = class {
		constructor(private readonly host: HTMLElement) {}
		setName(text: string) { this.host.append(`${text} `); return this; }
		setDesc(text: string) { this.host.append(`${text} `); return this; }
		addDropdown(build: (dropdown: unknown) => void) {
			const select = document.createElement('select');
			this.host.append(select);
			const dropdown = {
				addOption(value: string, label: string) { select.append(new Option(label, value)); return dropdown; },
				setValue(value: string) { select.value = value; return dropdown; },
				onChange(run: (value: string) => void) { select.addEventListener('change', () => run(select.value)); return dropdown; },
			};
			build(dropdown);
			return this;
		}
	};
	Object.assign(HTMLElement.prototype, {
		setText(this: HTMLElement, value: string) { this.textContent = value; },
		setAttr(this: HTMLElement, name: string, value: string) { this.setAttribute(name, value); },
		addClass(this: HTMLElement, cls: string) { this.classList.add(cls); },
		createEl(this: HTMLElement, tag: string, options: { cls?: string; text?: string } = {}) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			this.append(el);
			return el;
		},
		createDiv(this: any, options: object = {}) { return this.createEl('div', options); },
	});
});
afterAll(() => { Object.assign(obsidianModule, { Notice: RealNotice, Setting: RealSetting }); });
beforeEach(() => { notices.length = 0; });

function makeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].filter((path) => path.endsWith('.md')).map((path) => new TFile(path)),
			getFiles: () => [...files.keys()].map((path) => new TFile(path)),
			getAbstractFileByPath: (path: string) => files.has(path) ? new TFile(path) : folders.has(path) ? new TFolder(path) : null,
			create: async (path: string, content: string) => { files.set(path, content); return new TFile(path); },
			modify: async (file: TFile, content: string) => { files.set(file.path, content); },
			read: async (file: TFile) => files.get(file.path) ?? '',
			cachedRead: async (file: TFile) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: {
			renameFile: async (file: TFile, path: string) => { files.set(path, files.get(file.path)!); files.delete(file.path); file.path = path; },
		},
		metadataCache: {
			on: () => ({}), offref: () => undefined,
			getFileCache: (file: { path: string }) => {
				const match = /^---\n([\s\S]*?)\n---/.exec(files.get(file.path) ?? '');
				return { frontmatter: match ? yaml.load(match[1]) as Record<string, unknown> : {} };
			},
		},
	};
	return { app: app as unknown as FlowApp, files };
}

const HEADER = 'Control ID,Control Name,Owner';
const rows = (count: number): string[] => Array.from({ length: count }, (_, i) => `AC-${i + 1},Rule ${i + 1},IT`);

async function open(vault: ReturnType<typeof makeVault>, lines: string[], settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
	const plugin = {
		settings: { ...DEFAULT_SETTINGS, enableConfigSuggestions: false, enableDraftSessions: false, ...settings },
		debug, draftStore: { delete: jest.fn() },
	} as unknown as FlowPlugin;
	const flow = new ImportFlow(vault.app, plugin, { containerEl: document.createElement('div'), close: jest.fn() });
	const inner = flow as unknown as Internals;
	inner.renderStep = jest.fn();
	inner.waitForMetadataResolve = jest.fn(async () => undefined);
	inner.renderGenerationResults = jest.fn();
	flow.sourceType = 'csv';
	const bytes = new TextEncoder().encode(lines.join('\n') + '\n');
	flow.sourceFile = {
		name: 'mine.csv', type: 'text/csv', size: bytes.byteLength,
		arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	} as unknown as File;
	flow.overwriteMode = 'replace';
	expect(await flow.parseSourceFile()).toBe(true);
	for (const info of flow.columnInfos) {
		if (!flow.columnConfigs.has(info.name)) flow.columnConfigs.set(info.name, { useAs: 'frontmatter', outputKey: info.name.toLowerCase().replace(/ /g, '_') });
	}
	return { flow, inner };
}

const review = (inner: Internals): string => {
	const box = document.createElement('div');
	inner.renderIdentityReview(box);
	return box.textContent ?? '';
};
const names = (files: Map<string, string>): string[] => [...files.keys()].filter((path) => path.startsWith('Ontologies/') && path.endsWith('.md')).map((path) => path.split('/').pop()!);

describe('recognizing controls by an ID column in the wizard', () => {
	it('starts on the ID column, names notes by title and records the column', async () => {
		const vault = makeVault();
		const { flow, inner } = await open(vault, [HEADER, ...rows(3)]);
		expect(inner.identityColumn).toBe('Control ID');
		expect(flow.columnConfigs.get('Control Name')?.useAs).toBe('title');
		await inner.prepareStep3();
		await inner.doGenerate();
		expect(names(vault.files)).toEqual(['Rule 1.md', 'Rule 2.md', 'Rule 3.md']);
		const text = [...vault.files].find(([path]) => path.endsWith('/Rule 1.md'))![1];
		expect(text).toContain('curie: "mine:AC-1"');
		expect(text).toContain('identity_column: Control ID');
	});

	it('offers a renamed list by unique recorded IDs without choosing it or counting group notes', async () => {
		const vault = makeVault();
		const first = await open(vault, [HEADER, ...rows(28)]);
		await first.inner.prepareStep3();
		await first.inner.doGenerate();
		const { flow, inner } = await open(vault, ['CONTROL ID,Control Name,Department', ...rows(26), 'AC-51,New,IT', 'AC-52,Other,IT']);
		Object.assign(flow.sourceFile!, { name: 'revised.csv' });
		await inner.prepareStep3();
		const [set] = inner.discoveredSets;
		const reasons = new Map<string, string>();
		expect(inner.offeredRefreshSet([set], reasons)).toBe(set);
		expect(reasons.get(set.id)).toBe('26 of 28 IDs match');
		expect(inner.importSetChoice).toBeNull();
		const other = { ...set, id: 'iset-123456' };
		expect(inner.offeredRefreshSet([set, other], reasons)).toBeNull();
		expect(inner.offeredRefreshSet([{ ...set, identity_column: 'Other ID' }], reasons)).toBeNull();
		expect(inner.offeredRefreshSet([{ ...set, curies: new Set(['mine:AC-1', 'mine:AC-2']) }], reasons)).toBeNull();
		expect(inner.offeredRefreshSet([{ ...set, curies: new Set(['mine:XYZ']) }], reasons)).toBeNull();
	});

	it('uses the note name when the person says so, and says what that costs', async () => {
		const vault = makeVault();
		const { inner } = await open(vault, [HEADER, ...rows(3)]);
		inner.identityColumn = null;
		expect(review(inner)).toContain('treats it as a new control and your evidence stays on the old note');
		await inner.prepareStep3();
		await inner.doGenerate();
		expect([...vault.files.values()].join('\n')).not.toContain('identity_column');
	});

	it('counts and names the rows the import refuses before anything is written', async () => {
		const vault = makeVault();
		const { inner } = await open(vault, [HEADER, ...rows(30), ',Encrypt laptops,IT', 'AC-1,Approve access,IT', 'AC-90,Rule 2,IT']);
		await inner.prepareStep3();
		const text = review(inner);
		expect(text).toContain('3 rows will not become notes:');
		expect(text).toContain('Row 31, "Encrypt laptops", has no Control ID.');
		expect(text).toContain('Row 32, "Approve access", repeats the Control ID "AC-1" from row 1.');
		expect(text).toContain('Row 33, "Rule 2", would get the same note name as row 2.');
		expect(inner.refusedRows()).toHaveLength(3);
		await inner.doGenerate();
		expect(names(vault.files)).toHaveLength(30);
	});

	it('says why an ID column was not chosen', async () => {
		const { inner } = await open(makeVault(), [HEADER, 'AC-1,One,IT', 'AC-1,Two,IT', 'AC-2,Three,IT']);
		expect(inner.identityColumn).toBeNull();
		expect(review(inner)).toContain('"Control ID" was not chosen because too many rows share the same value.');
	});

	it('keeps an existing import on the column it recorded, and stops when the file lost it', async () => {
		const vault = makeVault();
		const first = await open(vault, [HEADER, ...rows(3)]);
		await first.inner.prepareStep3();
		await first.inner.doGenerate();
		const id = /id: (iset-[a-z0-9]{6})/.exec([...vault.files.values()].join('\n'))![1];

		const again = await open(vault, ['CONTROL ID,Control Name,Owner', 'AC-1,Rule one reworded,IT', 'AC-2,Rule 2,IT', 'AC-3,Rule 3,IT']);
		await again.inner.prepareStep3();
		again.inner.importSetChoice = { id };
		expect(review(again.inner)).toContain('Recognizing each control by: Control ID, as chosen when this was first imported.');
		await again.inner.doGenerate();
		expect(names(vault.files).sort()).toEqual(['Rule 2.md', 'Rule 3.md', 'Rule one reworded.md']);

		const lost = await open(vault, ['Reference,Control Name,Owner', 'AC-1,Rule 1,IT']);
		await lost.inner.prepareStep3();
		lost.inner.importSetChoice = { id };
		expect(review(lost.inner)).toContain('your file has no column with that name');
		const before = new Map(vault.files);
		expect(lost.inner.validateImportSetSelection()).toBe(false);
		expect(notices.join('\n')).toContain('Rename the matching column in your file back to "Control ID"');
		expect(vault.files).toEqual(before);
	});

	it('leaves the choice out for a saved configuration and for a file that states its own curie', async () => {
		const saved = await open(makeVault(), [HEADER, ...rows(3)]);
		saved.flow.appliedConfig = { id: 'x', name: 'x', config: {} } as never;
		expect(review(saved.inner)).toBe('');
		const stated = await open(makeVault(), ['curie,Control ID,Title', 'x:1,AC-1,One', 'x:2,AC-2,Two']);
		expect(review(stated.inner)).toBe('');
	});

	it('saves only a choice made by hand in a draft', async () => {
		const { inner } = await open(makeVault(), [HEADER, ...rows(3)]);
		expect(inner.snapshotDraft()).not.toHaveProperty('identityColumn');
		const box = document.createElement('div');
		inner.renderIdentityChoice(box);
		const select = box.querySelector('select')!;
		expect([...select.options].map((option) => option.text)).toEqual(['Control ID', 'Control Name', 'Note name']);
		select.value = '';
		select.dispatchEvent(new Event('change'));
		expect(inner.snapshotDraft().identityColumn).toBeNull();
	});
});


it('stops repeating a level immediately when it becomes the ID column on review', async () => {
	const vault = makeVault();
	const { flow, inner } = await open(vault, ['Control ID,Control Name,Code', ...rows(12).map((row, i) => row.replace('IT', i === 1 ? '' : `X${i}`))]);
	flow.columnConfigs.set('Code', { useAs: 'hierarchy', outputKey: 'code' });
	inner.fillDown = ['Code'];
	inner.updateSpreadsheet();
	await inner.prepareStep3();
	const second = () => (flow.parsedData!.rows as Record<string, string>[])[1].Code;
	expect(second()).toBe('X0');
	const box = document.createElement('div');
	inner.renderIdentityChoice(box);
	const select = box.querySelector('select')!;
	select.value = 'column:Code';
	select.dispatchEvent(new Event('change'));
	expect(inner.identityColumn).toBe('Code');
	expect(inner.fillDown).toEqual([]);
	expect(second()).toBe('');
	await inner.prepareStep3();
	expect(review(inner)).toContain('has no Code');
	await inner.doGenerate();
	expect([...vault.files.values()].join('\n')).toContain('fill_down: []');
});

async function matchingList(count: number, rename = true, hubs = 0) {
	const vault = makeVault();
	const lines = (n: number) => [HEADER, ...rows(n).map((row, i) => row.replace(`AC-${i + 1}`, String(i + 1)).replace('IT', i === 1 ? '' : 'IT'))];
	const first = await open(vault, lines(count));
	first.inner.fillDown = ['Owner'];
	await first.inner.prepareStep3();
	await first.inner.doGenerate();
	const control = [...vault.files].find(([path]) => path.endsWith('/Rule 1.md'))![1];
	for (let i = 0; i < hubs; i++) {
		vault.files.set(`Groups/${i}.md`, control.replace(/^curie:.*$/m, `curie: "mine:group-${i}"\nkind: hub`));
	}
	const { flow, inner } = await open(vault, lines(3));
	if (rename) Object.assign(flow.sourceFile!, { name: 'revised.csv' });
	await inner.prepareStep3();
	const render = () => {
		const box = document.createElement('div');
		inner.renderImportSetReview(box);
		return box.textContent;
	};
	return { inner, render };
}

it('restores the ID offer when leaving a refresh that repeats blank cells', async () => {
	const { inner, render } = await matchingList(3);
	expect(render()).toContain('3 of 3 IDs match');
	inner.chooseImportSet({ id: inner.discoveredSets[0].id });
	await inner.prepareStep3();
	inner.chooseImportSet('new');
	expect(await inner.prepareStep3()).toMatchObject({ changed: true });
	expect(render()).toContain('3 of 3 IDs match');
});

it.each([false, true])('keeps the identity collision warning when another matching set exists: %s', async ambiguous => {
	const { inner, render } = await matchingList(3, false);
	if (ambiguous) inner.discoveredSets.push({ ...inner.discoveredSets[0], id: 'iset-123456', ontology: 'other', ontologyPrefixes: ['other'], curies: new Set(['other:1', 'other:2', 'other:3']) });
	const text = render();
	expect(text).toContain('already held');
	if (ambiguous) expect(text).not.toContain('Refresh it instead?');
});

it.each([6, 50])('does not offer a refresh when three numeric IDs match at most half of %i controls', async count => {
	const { render } = await matchingList(count);
	expect(render()).not.toContain('Refresh it instead?');
});

it('does not recount matching control IDs on every review render', async () => {
	const { inner, render } = await matchingList(3);
	const has = jest.spyOn(inner.discoveredSets[0].curies, 'has');
	expect(render()).toContain('3 of 3 IDs match');
	const calls = has.mock.calls.length;
	expect(calls).toBeGreaterThan(0);
	expect(render()).toContain('3 of 3 IDs match');
	expect(has).toHaveBeenCalledTimes(calls);
});

it('counts controls rather than all owned notes when deciding whether to offer a refresh', async () => {
	const { inner, render } = await matchingList(5, true, 12);
	expect(inner.discoveredSets[0].curies.size).toBe(17);
	expect(render()).toContain('3 of 3 IDs match');
});
