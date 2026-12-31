/**
 * The import wizard's "Tracking details" choice and what a refresh then reports.
 * Invented data only.
 */
import { TextDecoder, TextEncoder } from 'node:util';
Object.assign(globalThis, { TextDecoder, TextEncoder });

const picked: { columns: readonly string[]; choose: (column: string) => void }[] = [];
jest.mock('obsidian', () => ({ ...jest.requireActual('./__mocks__/obsidian'), setIcon: jest.fn() }));
jest.mock('../src/ui/column-picker', () => ({
	ColumnPicker: class { constructor(_app: unknown, columns: readonly string[], _hint: string, choose: (column: string) => void) { picked.push({ columns, choose }); } open() {} },
}));

import { TFile, TFolder } from 'obsidian';
import { ImportFlow } from '../src/import/import-wizard';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';
import type { DebugLog } from '../src/utils/debug';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (text: string) => unknown; dump: (value: unknown) => string };

type FlowApp = ConstructorParameters<typeof ImportFlow>[0];
type FlowPlugin = ConstructorParameters<typeof ImportFlow>[1];
interface Internals {
	doGenerate(): Promise<void>;
	renderStep(): void;
	prepareStep3(force?: boolean): Promise<unknown>;
	renderRepeatChoice(container: HTMLElement): void;
	renderTrackingChoice(container: HTMLElement): void;
	renderTrackingReview(container: HTMLElement): void;
	waitForMetadataResolve(): Promise<void>;
	snapshotDraft(): { trackingColumns?: string[] };
	importSetChoice: unknown;
	recognizedFastPath: boolean;
}

const debug = {
	info() {}, trace() {}, warn() {}, error() {},
	newTraceId: () => 'tracking', withTrace: <T>(_id: string, fn: () => T): T => fn(),
} as unknown as DebugLog;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const obsidianModule = require('obsidian') as { Notice: unknown; Setting: unknown };
const real = { ...obsidianModule };
const notices: string[] = [];
beforeAll(() => {
	obsidianModule.Notice = class { constructor(message: string) { notices.push(message); } };
	obsidianModule.Setting = class {
		constructor(private readonly host: HTMLElement) {}
		setName(text: string) { this.host.append(`${text} `); return this; }
		setDesc(text: string) { this.host.append(`${text} `); return this; }
		addToggle(build: (toggle: unknown) => void) {
			const el = document.createElement('input');
			el.type = 'checkbox';
			this.host.append(el);
			const toggle = {
				setValue(value: boolean) { el.checked = value; return toggle; },
				onChange(run: (value: boolean) => void) { el.onchange = () => run(el.checked); return toggle; },
			};
			build(toggle);
			return this;
		}
		addButton(build: (button: unknown) => void) {
			const el = document.createElement('button');
			this.host.append(el);
			const button = {
				setButtonText(text: string) { el.textContent = text; return button; },
				setDisabled(off: boolean) { el.disabled = off; return button; },
				onClick(run: () => void) { el.addEventListener('click', run); return button; },
			};
			build(button);
			return this;
		}
	};
	Object.assign(HTMLElement.prototype, {
		empty(this: HTMLElement) { this.replaceChildren(); },
		createEl(this: HTMLElement, tag: string, options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
			this.append(el);
			return el;
		},
		createDiv(this: any, options: object = {}) { return this.createEl('div', options); },
		createSpan(this: any, options: object = {}) { return this.createEl('span', options); },
	});
});
afterAll(() => { Object.assign(obsidianModule, { Notice: real.Notice, Setting: real.Setting }); });
beforeEach(() => { notices.length = 0; picked.length = 0; });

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
		fileManager: { renameFile: async () => undefined },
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

const HEADER = 'Control ID,Control Name,Description,Owner,Last Reviewed,Priority';
const row = (n: number, owner = 'IT', text = 'Do it every month.', date = '2026-01-05') => `AC-${n},Rule ${n},${text},${owner},${date},High`;
const ROWS = [1, 2, 3, 4].map((n) => row(n));

async function open(vault: ReturnType<typeof makeVault>, lines: string[]) {
	const plugin = { settings: { ...DEFAULT_SETTINGS, enableConfigSuggestions: false, enableDraftSessions: false }, debug, draftStore: { delete: jest.fn() } } as unknown as FlowPlugin;
	const containerEl = document.createElement('div');
	const close = jest.fn();
	const flow = new ImportFlow(vault.app, plugin, { containerEl, close });
	const inner = flow as unknown as Internals;
	inner.renderStep = jest.fn();
	inner.waitForMetadataResolve = jest.fn(async () => undefined);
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
	return { flow, inner, containerEl, close };
}

const choice = (inner: Internals): HTMLElement => { const box = document.createElement('div'); inner.renderTrackingChoice(box); return box; };
const chips = (box: HTMLElement): string[] => [...box.querySelectorAll('.crosswalker-tracking-chip')].map((chip) => chip.textContent!);
const review = (inner: Internals): string => { const box = document.createElement('div'); inner.renderTrackingReview(box); return box.textContent ?? ''; };
const note = (files: Map<string, string>, name: string) => yaml.load(/^---\n([\s\S]*?)\n---/.exec(files.get([...files.keys()].find((path) => path.endsWith(`/${name}.md`) && path.startsWith('Ontologies/'))!)!)![1]) as Record<string, any>;

function approve(files: Map<string, string>, name: string): void {
	const { curie, _crosswalker: { review_cid } } = note(files, name);
	files.set(`Evidence/${name}.md`, `---\n${yaml.dump({ kind: 'junction-note', _crosswalker: { producer: { kind: 'plugin-engine' } }, curie: `cwk:${name.replace(' ', '-')}`, subject: 's', object: 'o', subject_curie: curie, predicate: 'has_evidence', coverage: 'full', status: 'approved', reviewed_against: { curie, review_cid } })}---\n`);
}

describe('choosing tracking details in the wizard', () => {
	it('starts on the columns it recognizes, lets any of them go and any other be added, and records the result', async () => {
		const vault = makeVault();
		const { inner } = await open(vault, [HEADER, ...ROWS]);
		const box = choice(inner);
		expect(chips(box)).toEqual(['Owner', 'Last Reviewed']);
		expect(box.textContent).toContain('a real change to it would not cancel an approval');
		expect(inner.snapshotDraft()).not.toHaveProperty('trackingColumns');

		box.querySelector<HTMLButtonElement>('[aria-label="Remove Owner"]')!.click();
		expect(chips(box)).toEqual(['Last Reviewed']);
		[...box.querySelectorAll('button')].find((button) => button.textContent === 'Add a column')!.click();
		// The ID, the title and the body column are never offered.
		expect(picked[0].columns).toEqual(['Owner', 'Priority']);
		picked[0].choose('Priority');
		expect(chips(box)).toEqual(['Last Reviewed', 'Priority']);
		expect(inner.snapshotDraft().trackingColumns).toEqual(['Last Reviewed', 'Priority']);
		expect(review(inner)).toContain('Last Reviewed');

		await inner.prepareStep3();
		await inner.doGenerate();
		expect(note(vault.files, 'Rule 1')._crosswalker.import_set.tracking_columns).toEqual(['Last Reviewed', 'Priority']);
	});

	it('drops a column as soon as it names the note, and records nothing when the person removes them all', async () => {
		const vault = makeVault();
		const { flow, inner } = await open(vault, [HEADER, ...ROWS]);
		const box = choice(inner);
		flow.columnConfigs.get('Control Name')!.useAs = 'frontmatter';
		flow.columnConfigs.get('Owner')!.useAs = 'title';
		(inner as unknown as { refreshTrackingChoice(): void }).refreshTrackingChoice();
		expect(chips(box)).toEqual(['Last Reviewed']);
		flow.columnConfigs.get('Owner')!.useAs = 'frontmatter';
		flow.columnConfigs.get('Control Name')!.useAs = 'title';
		(inner as unknown as { refreshTrackingChoice(): void }).refreshTrackingChoice();
		for (const name of ['Owner', 'Last Reviewed']) box.querySelector<HTMLButtonElement>(`[aria-label="Remove ${name}"]`)!.click();
		expect(box.textContent).toContain('Every column counts as part of the requirement');
		await inner.prepareStep3();
		await inner.doGenerate();
		expect([...vault.files.values()].join('\n')).not.toContain('tracking_columns');
	});

	it('is left out for recipes, saved configurations and mapping lists', async () => {
		const recognized = await open(makeVault(), [HEADER, ...ROWS]);
		recognized.inner.recognizedFastPath = true;
		expect(choice(recognized.inner).textContent).toBe('');
		const saved = await open(makeVault(), [HEADER, ...ROWS]);
		saved.flow.appliedConfig = { id: 'x', name: 'x', config: {} } as never;
		expect(review(saved.inner)).toBe('');
		const mapping = await open(makeVault(), ['subject_id,object_id,Owner', 'a:1,b:1,IT']);
		expect(choice(mapping.inner).textContent).toBe('');
	});

	it('shows the recorded list on refresh and reports exactly what the refresh did', async () => {
		const vault = makeVault();
		const first = await open(vault, [HEADER, ...ROWS]);
		await first.inner.prepareStep3();
		await first.inner.doGenerate();
		const id = note(vault.files, 'Rule 1')._crosswalker.import_set.id;
		for (const n of [1, 2, 3, 4]) approve(vault.files, `Rule ${n}`);

		const again = await open(vault, [HEADER, row(1, 'Facilities'), row(2, 'IT', undefined, '2026-06-01'), row(3, 'IT', 'Do it every week.'), row(4)]);
		await again.inner.prepareStep3();
		again.inner.importSetChoice = { id };
		expect(review(again.inner)).toBe('Changes to these columns do not affect approvals: Owner, Last Reviewed, as chosen when this was first imported.');
		await again.inner.doGenerate();
		const text = again.containerEl.textContent!;
		expect(again.close).not.toHaveBeenCalled();
		expect(text).toContain('Only tracking details changed on 2 controls (Owner, Last Reviewed). This does not affect approvals.');
		expect(text).toContain('1 approved evidence link needs another look because the requirement changed on 1 control.');
		expect([...again.containerEl.querySelectorAll('.crosswalker-affected-controls strong')].map((el) => el.textContent)).toEqual(['mine:AC-3']);
		expect(again.containerEl.querySelector('.crosswalker-affected-controls .crosswalker-left-control-path')?.textContent).toMatch(/\/Rule 3\.md$/);
		expect(text).toContain('turn on Approve again');
		expect(notices.join('\n')).toContain('1 approved evidence link needs another look');

		const renamed = await open(vault, [HEADER.replace('Owner', 'Control Owner'), ...ROWS]);
		await renamed.inner.prepareStep3();
		renamed.inner.importSetChoice = { id };
		expect(review(renamed.inner)).toContain('could not find exactly one column named "Owner"');
	});

	it('pages a long list of affected controls', async () => {
		const vault = makeVault();
		const many = Array.from({ length: 23 }, (_, i) => i + 1);
		const first = await open(vault, [HEADER, ...many.map((n) => row(n))]);
		await first.inner.prepareStep3();
		await first.inner.doGenerate();
		for (const n of many) approve(vault.files, `Rule ${n}`);
		const again = await open(vault, [HEADER, ...many.map((n) => row(n, 'IT', 'Changed.'))]);
		await again.inner.prepareStep3();
		again.inner.importSetChoice = { id: note(vault.files, 'Rule 1')._crosswalker.import_set.id };
		await again.inner.doGenerate();
		const shown = () => again.containerEl.querySelectorAll('.crosswalker-affected-controls .crosswalker-left-control-item').length;
		expect(shown()).toBe(20);
		const more = [...again.containerEl.querySelectorAll('button')].find((button) => button.textContent === 'Show remaining 3 controls')!;
		more.click();
		expect(shown()).toBe(23);
	});
});

it('does not reset repeated categories when a folder tree comes from the control ID', async () => {
	const { flow, inner, containerEl } = await open(makeVault(), ['Control ID,Family,Control Name',
		'P-1,Doors,Gate', 'P-2,,Latch', 'P-3,Alarms,Bell', 'P-4,,Horn']);
	flow.columnConfigs.set('Control ID', { useAs: 'folder-tree', outputKey: 'id', folderTemplates: ['{Control ID|split(-,0)}'] });
	inner.renderRepeatChoice(containerEl);
	expect(containerEl.textContent).toContain('2 rows have a blank after a value like “Doors”');
	const toggle = containerEl.querySelector('input')!;
	toggle.checked = true;
	toggle.dispatchEvent(new Event('change'));
	expect(containerEl.textContent).not.toContain('until Control ID changes');
	expect((flow.parsedData!.rows as Record<string, string>[]).map(row => row.Family)).toEqual(['Doors', 'Doors', 'Alarms', 'Alarms']);
});

it('counts and repeats only blanks inside the same folder, including on refresh', async () => {
	const vault = makeVault();
	const lines = ['Control ID,Control Name,Family,Sub', '1,Gate,Doors,Locks', '2,Latch,Doors,', '3,Bell,Alarms,', '4,Sensor,Alarms,Sirens'];
	const wizard = async () => {
		const page = await open(vault, lines);
		page.flow.columnConfigs.set('Sub', { useAs: 'hierarchy', outputKey: 'sub' });
		return page;
	};
	const { flow, inner, containerEl } = await wizard();
	inner.renderRepeatChoice(containerEl);
	expect(containerEl.textContent).toContain('Those cells will stay blank.');
	expect(containerEl.textContent).toContain('1 row has a blank after a value like “Locks”');
	const toggle = containerEl.querySelector('input')!;
	toggle.checked = true;
	toggle.dispatchEvent(new Event('change'));
	expect(containerEl.textContent).toContain('Each blank uses the value above it, until Family changes.');
	expect((flow.parsedData!.rows as Record<string, string>[]).map(row => row.Sub)).toEqual(['Locks', 'Locks', '', 'Sirens']);
	await inner.prepareStep3();
	await inner.doGenerate();
	const block = note(vault.files, 'Latch')._crosswalker.import_set;
	expect(block).toMatchObject({ fill_down: ['Sub'], fill_down_groups: ['Family'] });
	const next = await wizard();
	await next.inner.prepareStep3();
	next.inner.importSetChoice = { id: block.id };
	await next.inner.prepareStep3(true);
	await next.inner.doGenerate();
	expect([...vault.files.keys()]).toEqual(expect.arrayContaining([
		expect.stringMatching('/Doors/Locks/Latch.md$'), expect.stringMatching('/Alarms/Bell.md$'),
	]));
});

it('shows the count and example, previews the choice and keeps it when refreshing from a fresh wizard', async () => {
	const vault = makeVault();
	const lines = ['Control ID,Control Name,Family', '1,Gate,Doors', '2,Latch,', '3,Bell,Alarms', '4,Sensor,'];
	const { flow, inner, containerEl } = await open(vault, lines);
	inner.renderRepeatChoice(containerEl);
	expect(containerEl.textContent).toContain('2 rows have a blank after a value like “Doors”');
	const rows = () => (flow.parsedData!.rows as Record<string, string>[]).map(row => row.Family);
	expect(rows()).toEqual(['Doors', '', 'Alarms', '']);
	const repeat = containerEl.querySelector('input')!;
	repeat.checked = true;
	repeat.dispatchEvent(new Event('change'));
	expect(rows()).toEqual(['Doors', 'Doors', 'Alarms', 'Alarms']);
	await inner.prepareStep3();
	await inner.doGenerate();
	expect(note(vault.files, 'Latch').family).toBe('Doors');
	expect(note(vault.files, 'Sensor').family).toBe('Alarms');
	const block = note(vault.files, 'Latch')._crosswalker;
	expect(block.import_set.fill_down).toEqual(['Family']);
	expect([...vault.files.keys()].some(path => path.endsWith('/Doors/Latch.md'))).toBe(true);
	approve(vault.files, 'Latch');
	const next = await open(vault, lines);
	await next.inner.prepareStep3();
	next.inner.importSetChoice = { id: block.import_set.id };
	await next.inner.prepareStep3(true);
	await next.inner.doGenerate();
	expect(note(vault.files, 'Latch')._crosswalker.review_cid).toBe(block.review_cid);
	expect(note(vault.files, 'Latch').family).toBe('Doors');
});


it('does not add level properties when refreshing a folder-only layout', async () => {
	const vault = makeVault();
	const lines = ['Control ID,Control Name,Family', '1,Gate,Doors', '2,Latch,Doors', '3,Bell,Alarms', '4,Sensor,Alarms'];
	const first = await open(vault, lines);
	first.flow.appliedConfig = { id: 'saved', name: 'saved', config: {} } as never;
	await first.inner.prepareStep3();
	await first.inner.doGenerate();
	const original = note(vault.files, 'Latch');
	expect(original).not.toHaveProperty('family');
	const again = await open(vault, lines);
	await again.inner.prepareStep3();
	again.inner.importSetChoice = { id: original._crosswalker.import_set.id };
	await again.inner.doGenerate();
	expect(note(vault.files, 'Latch')).not.toHaveProperty('family');
});
