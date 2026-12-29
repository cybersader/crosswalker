jest.mock('obsidian', () => {
	const actual = jest.requireActual('./__mocks__/obsidian');
	return { ...actual, setIcon: jest.fn() };
});

import { TextDecoder, TextEncoder } from 'node:util';
import { TFile } from 'obsidian';
import * as XLSX from 'xlsx';
import { ImportFlow } from '../src/import/import-wizard';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';
import { createSavedConfig } from '../src/config/config-manager';
import { STREAMING_THRESHOLD_BYTES } from '../src/import/parsers/csv-parser';
import type { SavedConfig } from '../src/types/config';

Object.assign(globalThis, { TextDecoder, TextEncoder });

beforeAll(() => {
	if (typeof Blob.prototype.arrayBuffer !== 'function') {
		Blob.prototype.arrayBuffer = function arrayBuffer(): Promise<ArrayBuffer> {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(reader.result as ArrayBuffer);
				reader.onerror = () => reject(reader.error ?? new Error('Failed to read Blob'));
				reader.readAsArrayBuffer(this);
			});
		};
	}
	if (typeof Blob.prototype.text !== 'function') {
		Blob.prototype.text = async function text(): Promise<string> {
			return new TextDecoder().decode(new Uint8Array(await this.arrayBuffer()));
		};
	}
	Object.assign(HTMLElement.prototype, {
		empty(this: HTMLElement) { this.replaceChildren(); },
		createEl(this: HTMLElement, tag: string, options: any = {}) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			if (options.type) el.setAttribute('type', options.type);
			for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, String(value));
			this.append(el);
			return el;
		},
		createDiv(this: any, options: any = {}) { return this.createEl('div', options); },
		createSpan(this: any, options: any = {}) { return this.createEl('span', options); },
		appendText(this: HTMLElement, text: string) { this.append(document.createTextNode(text)); },
		setText(this: HTMLElement, text: string) { this.textContent = text; },
		setAttr(this: HTMLElement, key: string, value: string) { this.setAttribute(key, value); },
		addClass(this: HTMLElement, ...names: string[]) { this.classList.add(...names); },
	});
});

interface MockVaultOptions {
	textFiles?: Record<string, string>;
	binaryFiles?: Record<string, ArrayBuffer>;
	existingMarkdown?: Record<string, Record<string, unknown>>;
	settings?: Partial<typeof DEFAULT_SETTINGS>;
	savedConfigs?: SavedConfig[];
}

function makeTFile(path: string): TFile {
	const file = new TFile(path);
	(file as unknown as { name: string }).name = path.split('/').pop() ?? path;
	file.extension = path.split('.').pop() ?? '';
	return file;
}

function makeHarness(options: MockVaultOptions = {}) {
	const files = new Map<string, TFile>();
	const textFiles = new Map<string, string>(Object.entries(options.textFiles ?? {}));
	const binaryFiles = new Map<string, ArrayBuffer>(Object.entries(options.binaryFiles ?? {}));
	const mdFrontmatter = new Map<string, Record<string, unknown>>(Object.entries(options.existingMarkdown ?? {}));

	for (const path of [...textFiles.keys(), ...binaryFiles.keys(), ...mdFrontmatter.keys()]) {
		files.set(path, makeTFile(path));
	}

	const app = {
		vault: {
			getAbstractFileByPath: (path: string) => files.get(path) ?? null,
			getFiles: () => [...files.values()],
			getMarkdownFiles: () => [...files.values()].filter((f) => f.extension === 'md'),
			read: async (file: TFile) => textFiles.get(file.path) ?? '',
			readBinary: async (file: TFile) => binaryFiles.get(file.path) ?? new ArrayBuffer(0),
			adapter: {
				exists: async () => false,
				list: async () => ({ files: [], folders: [] }),
				read: async () => '',
			},
		},
		metadataCache: {
			getFileCache: (file: TFile) => {
				const fm = mdFrontmatter.get(file.path);
				return fm ? { frontmatter: fm } : { frontmatter: {} };
			},
			on: jest.fn(),
			offref: jest.fn(),
		},
	};

	const plugin = {
		settings: {
			...DEFAULT_SETTINGS,
			...(options.settings ?? {}),
			savedConfigs: options.savedConfigs ?? [],
		},
		debug: {
			info: jest.fn(),
			trace: jest.fn(),
			warn: jest.fn(),
			error: jest.fn(),
			newTraceId: () => 'trace-test',
			withTrace: async <T>(_id: string, fn: () => Promise<T>) => fn(),
		},
		draftStore: {
			list: async () => [],
			save: async () => {},
			delete: async () => {},
		},
		saveSettings: jest.fn().mockResolvedValue(undefined),
	};

	const containerEl = document.createElement('div');
	const flow = new ImportFlow(app as any, plugin as any, { containerEl, close: jest.fn() });
	return { flow, inner: flow as any, app, plugin, containerEl, files };
}

const RECOGNIZED_CSV = [
	'element_identifier,element_type,text',
	'GV.OC-01,subcategory,Invented organizational context outcome.',
	'GV.OC-02,subcategory,Invented stakeholder expectation outcome.',
].join('\n');

const CUSTOM_CSV = [
	'item_code,item_label,owner_team',
	'ZZ-1,Alpha item,Team A',
	'ZZ-2,Beta item,Team B',
].join('\n');

const RECOGNIZED_NESTED_JSON = JSON.stringify({
	response: {
		elements: {
			elements: [
				{ element_identifier: 'GV.OC-01', element_type: 'subcategory', text: 'Invented outcome one.' },
				{ element_identifier: 'GV.OC-02', element_type: 'subcategory', text: 'Invented outcome two.' },
			],
		},
	},
});

function makeWorkbookBuffer(sheets: Record<string, unknown[][]>): ArrayBuffer {
	const wb = XLSX.utils.book_new();
	for (const [name, rows] of Object.entries(sheets)) {
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
	}
	const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer | Uint8Array;
	return out instanceof Uint8Array
		? out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength)
		: out;
}

describe('vault picker parity with disk picker recognition (#191)', () => {
	it('shows the same recognized-source card on Step 1 for disk and vault pickers when auto-apply is off', async () => {
		const disk = makeHarness({ settings: { autoApplyExactMatch: false } });
		disk.flow.sourceFile = new File([RECOGNIZED_CSV], 'synthetic-cprt.csv');
		disk.flow.sourceType = 'csv';
		const diskAdvance = await disk.flow.validateCurrentStep();

		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.csv': RECOGNIZED_CSV },
			settings: { autoApplyExactMatch: false },
		});
		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.csv'));

		expect(diskAdvance).toBe(false);
		expect(vault.flow.currentStep).toBe(1);
		expect(vault.inner.recognizedMatch?.entry.id).toBe(disk.inner.recognizedMatch?.entry.id);
		expect(vault.inner.recognizedMatch?.score).toBe(100);
		expect(vault.containerEl.querySelector('.crosswalker-recognized-card')).not.toBeNull();
	});

	it('auto-applies an exact bundled match straight to Step 3 review for both pickers when auto-apply is on', async () => {
		const disk = makeHarness({ settings: { autoApplyExactMatch: true } });
		disk.flow.sourceFile = new File([RECOGNIZED_CSV], 'synthetic-cprt.csv');
		disk.flow.sourceType = 'csv';
		const diskAdvance = await disk.flow.validateCurrentStep();

		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.csv': RECOGNIZED_CSV },
			settings: { autoApplyExactMatch: true },
		});
		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.csv'));

		expect(diskAdvance).toBe(false);
		expect(disk.flow.currentStep).toBe(3);
		expect(vault.flow.currentStep).toBe(3);
		expect(vault.inner.recognizedMatch?.entry.id).toBe(disk.inner.recognizedMatch?.entry.id);
		expect(vault.inner.recognizedFastPath).toBe(true);
		expect(vault.flow.workbench).not.toBeNull();
	});

	it('holds on Step 1 with saved-configuration suggestions when a vault file matches a saved config', async () => {
		const saved = createSavedConfig(
			'Synthetic team list',
			'Saved layout for custom team CSV',
			{
				columns: ['item_code', 'item_label', 'owner_team'],
				rows: [{ item_code: 'ZZ-1', item_label: 'Alpha item', owner_team: 'Team A' }],
				rowCount: 1,
			},
			{},
			'csv',
			'team-list.csv',
		);

		const vault = makeHarness({
			textFiles: { 'Sources/team-list.csv': CUSTOM_CSV },
			settings: { enableConfigSuggestions: true, configMatchThreshold: 50 },
			savedConfigs: [saved],
		});
		await vault.inner.selectVaultFile(vault.files.get('Sources/team-list.csv'));

		expect(vault.flow.currentStep).toBe(1);
		expect(vault.flow.configMatches).toHaveLength(1);
		expect(vault.flow.configMatches[0].config.name).toBe('Synthetic team list');
		expect(vault.containerEl.querySelector('.crosswalker-config-suggestion')).not.toBeNull();
	});

	it('applies a hand-chosen library recipe preset instead of running recognition', async () => {
		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.csv': RECOGNIZED_CSV },
			settings: { autoApplyExactMatch: false },
		});
		vault.inner.presetLibraryRecipeId = 'custom-preset';
		const applySpy = jest.spyOn(vault.inner, 'applyLibraryPreset').mockResolvedValue(true);
		const recognizeSpy = jest.spyOn(vault.inner, 'computeRecognizedMatch');

		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.csv'));

		expect(applySpy).toHaveBeenCalledTimes(1);
		expect(recognizeSpy).not.toHaveBeenCalled();
	});

	it('handles a multi-sheet workbook that needs a sheet choice and recognizes after switching sheets', async () => {
		const wbBuf = makeWorkbookBuffer({
			Cover: [['Note'], ['Read before importing']],
			Elements: [
				['element_identifier', 'element_type', 'text'],
				['GV.OC-01', 'subcategory', 'Invented statement'],
			],
		});
		const vault = makeHarness({
			binaryFiles: { 'Sources/multi-sheet.xlsx': wbBuf },
			settings: { autoApplyExactMatch: false },
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/multi-sheet.xlsx'));

		// Either workbook suggestion picked Elements immediately and held on Step 1 with a recognized match,
		// or Cover parsed as unrecognized and switching to Elements re-runs shared recognition.
		if (vault.flow.selectedSheet === 'Elements') {
			expect(vault.flow.currentStep).toBe(1);
			expect(vault.inner.recognizedMatch?.entry.id).toBe('nist-csf-2-cprt-linked');
		} else {
			expect(vault.flow.currentStep).toBe(2);
			vault.flow.currentStep = 1;
			vault.flow.selectSheet('Elements');
			const advanced = await vault.flow.validateCurrentStep();
			expect(advanced).toBe(false);
			expect(vault.flow.currentStep).toBe(1);
			expect(vault.inner.recognizedMatch?.entry.id).toBe('nist-csf-2-cprt-linked');
		}
	});

	it('re-runs shared matching after going back to choose another worksheet when no sheet was suggested', async () => {
		const saved = createSavedConfig(
			'Team workbook',
			'Saved layout for second worksheet',
			{
				columns: ['item_code', 'item_label', 'owner_team'],
				rows: [{ item_code: 'ZZ-1', item_label: 'Alpha item', owner_team: 'Team A' }],
				rowCount: 1,
			},
			{},
			'xlsx',
			'team-workbook.xlsx',
		);
		const wbBuf = makeWorkbookBuffer({
			Overview: [['Intro'], ['Pick the second sheet']],
			Items: [
				['item_code', 'item_label', 'owner_team'],
				['ZZ-1', 'Alpha item', 'Team A'],
			],
		});
		const vault = makeHarness({
			binaryFiles: { 'Sources/team-workbook.xlsx': wbBuf },
			settings: { enableConfigSuggestions: true, configMatchThreshold: 50 },
			savedConfigs: [saved],
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/team-workbook.xlsx'));
		expect(vault.flow.selectedSheet).toBe('Overview');
		expect(vault.flow.currentStep).toBe(2);

		vault.flow.currentStep = 1;
		vault.flow.selectSheet('Items');
		const advanced = await vault.flow.validateCurrentStep();
		expect(advanced).toBe(false);
		expect(vault.flow.currentStep).toBe(1);
		expect(vault.flow.configMatches).toHaveLength(1);
		expect(vault.flow.configMatches[0].config.name).toBe('Team workbook');
	});

	it('inspects nested JSON structure and recognizes a nested JSON file chosen from the vault', async () => {
		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.json': RECOGNIZED_NESTED_JSON },
			settings: { autoApplyExactMatch: false },
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.json'));

		expect(vault.flow.jsonStructure?.candidates.length).toBeGreaterThan(0);
		expect(vault.flow.jsonIterator).toBe('$.response.elements.elements[*]');
		expect(vault.flow.currentStep).toBe(1);
		expect(vault.inner.recognizedMatch?.entry.id).toBe('nist-csf-2-cprt-linked');
	});

	it('recognizes a CSV file larger than 5 MB chosen from the vault through the streaming parser', async () => {
		const filler = 'X'.repeat(2000);
		const rowCount = Math.ceil((STREAMING_THRESHOLD_BYTES + 200_000) / (filler.length + 30));
		const rows = ['element_identifier,element_type,text'];
		for (let i = 0; i < rowCount; i++) {
			rows.push(`GV.OC-${i + 1},subcategory,${filler}`);
		}
		const bigCsv = rows.join('\n');
		expect(new Blob([bigCsv]).size).toBeGreaterThan(STREAMING_THRESHOLD_BYTES);

		const vault = makeHarness({
			textFiles: { 'Sources/large-cprt.csv': bigCsv },
			settings: { autoApplyExactMatch: false },
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/large-cprt.csv'));

		expect(vault.flow.currentStep).toBe(1);
		expect(vault.inner.recognizedMatch?.entry.id).toBe('nist-csf-2-cprt-linked');
	});

	it('clears prior recognition when going back and choosing a different file from the vault', async () => {
		const vault = makeHarness({
			textFiles: {
				'Sources/synthetic-cprt.csv': RECOGNIZED_CSV,
				'Sources/custom-list.csv': CUSTOM_CSV,
			},
			settings: { autoApplyExactMatch: true },
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.csv'));
		expect(vault.flow.currentStep).toBe(3);
		expect(vault.inner.recognizedMatch?.entry.id).toBe('nist-csf-2-cprt-linked');

		// Go back to Step 1 and pick a non-matching custom CSV.
		vault.flow.currentStep = 1;
		await vault.inner.selectVaultFile(vault.files.get('Sources/custom-list.csv'));

		expect(vault.inner.recognizedMatch).toBeNull();
		expect(vault.inner.recognizedFastPath).toBe(false);
		expect(vault.flow.currentStep).toBe(2);
	});

	it('does not trigger Step-1 recognition when resuming a saved draft from a vault file', async () => {
		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.csv': RECOGNIZED_CSV },
			settings: { autoApplyExactMatch: true },
		});
		const recognizeSpy = jest.spyOn(vault.inner, 'computeRecognizedMatch');

		await vault.inner.hydrateFromDraft({
			id: 'draft-1',
			name: 'Saved draft',
			currentStep: 2,
			sourceType: 'csv',
			sourceFile: { name: 'synthetic-cprt.csv', vaultPath: 'Sources/synthetic-cprt.csv' },
			selectedSheet: null,
			xlsxHeaderRow: 0,
			columnInfos: [],
			columnConfigsDict: {},
			config: {},
			outputPath: 'Frameworks/Custom',
			overwriteMode: 'skip',
			frameworkId: '',
			updatedAt: '2026-12-29T00:00:00.000Z',
		});

		expect(recognizeSpy).not.toHaveBeenCalled();
		expect(vault.flow.currentStep).toBe(2);
		expect(vault.inner.recognizedMatch).toBeNull();
	});

	it('never selects an existing import set for refresh when vault recognition auto-applies', async () => {
		const vault = makeHarness({
			textFiles: { 'Sources/synthetic-cprt.csv': RECOGNIZED_CSV },
			existingMarkdown: {
				'Frameworks/NIST-CSF-2/GV.OC-01.md': {
					curie: 'nist-csf-2:GV.OC-01',
					_crosswalker: {
						import_set: { id: 'iset-a1b2c3', scheme: 'endpoint-v1' },
						recipe: { id: 'nist-csf-2-cprt-linked' },
					},
				},
			},
			settings: { autoApplyExactMatch: true },
		});

		await vault.inner.selectVaultFile(vault.files.get('Sources/synthetic-cprt.csv'));

		expect(vault.flow.currentStep).toBe(3);
		expect(vault.inner.discoveredSets).toHaveLength(1);
		expect(vault.inner.importSetChoice).toBeNull();
		expect(vault.inner.refreshTargetSet()).toBeNull();
	});
});
