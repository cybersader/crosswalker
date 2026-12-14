/**
 * Unit tests for gating Obsidian command palette discovery of SSSOM crosswalk
 * mapping file export (`export-folder-as-crosswalk-mapping-file`) behind the
 * default-off `enableSssomExport` setting.
 *
 * Verifies off, on, toggling back off, plugin reload with persisted settings,
 * zero duplicate command registrations, settings-tab toggle wiring, and that
 * SSSOM import plus STRM/CSV exports remain unaffected.
 */

const mockExportPickerOpen = jest.fn();
const mockSssomImportOpen = jest.fn();

interface CapturedSettingRow {
	name?: string;
	desc?: string;
	isHeading?: boolean;
	toggleValue?: boolean;
	onChange?: (value: boolean) => Promise<void> | void;
}

const capturedSettings: CapturedSettingRow[] = [];

function makeMockElement(): Record<string, any> {
	const el: Record<string, any> = {
		style: {},
		empty: jest.fn(),
		addClass: jest.fn(),
		setAttr: jest.fn(),
		setText: jest.fn(),
		addEventListener: jest.fn(),
		closest: jest.fn(() => null),
	};
	el.createDiv = jest.fn(() => makeMockElement());
	el.createEl = jest.fn(() => makeMockElement());
	el.createSpan = jest.fn(() => makeMockElement());
	return el;
}

jest.mock('obsidian', () => {
	const actual = jest.requireActual('obsidian');
	class AbstractInputSuggest {
		app: unknown;
		inputEl: unknown;
		constructor(app: unknown, inputEl: unknown) {
			this.app = app;
			this.inputEl = inputEl;
		}
		close = jest.fn();
	}
	class CapturingSetting {
		descEl = makeMockElement();
		private row: CapturedSettingRow;
		constructor(_containerEl: HTMLElement) {
			this.row = {};
			capturedSettings.push(this.row);
		}
		setName(name: string) {
			this.row.name = name;
			return this;
		}
		setDesc(desc: string) {
			this.row.desc = desc;
			return this;
		}
		setHeading() {
			this.row.isHeading = true;
			return this;
		}
		addDropdown() { return this; }
		addText() { return this; }
		addSlider() { return this; }
		addButton() { return this; }
		addToggle(cb: (toggle: Record<string, any>) => void) {
			const toggle: Record<string, any> = {
				setValue: (val: boolean) => {
					this.row.toggleValue = val;
					return toggle;
				},
				onChange: (fn: (val: boolean) => Promise<void> | void) => {
					this.row.onChange = fn;
					return toggle;
				},
			};
			cb(toggle);
			return this;
		}
	}
	class MockNotice {
		noticeEl = makeMockElement();
		hide = jest.fn();
		constructor(_message?: string, _timeout?: number) {}
	}
	return {
		...actual,
		AbstractInputSuggest,
		Notice: MockNotice,
		Setting: CapturingSetting,
		setIcon: jest.fn(),
	};
});

jest.mock('../src/export', () => ({
	ExportFolderPickerModal: class {
		constructor(_app: unknown, _onChoose: unknown) {}
		open = mockExportPickerOpen;
	},
	exportFolderAsSssomTsv: jest.fn(),
	releaseRecordLine: jest.fn(() => ''),
	exportFolderAsCsv: jest.fn(),
	csvExportNotice: jest.fn(() => ''),
	exportSiblingPath: jest.fn(),
	writeExportFile: jest.fn(),
	runFolderTypedTableExport: jest.fn(),
}));

jest.mock('../src/import/sssom-import-modal', () => ({
	SssomImportModal: class {
		constructor(_app: unknown, _plugin: unknown) {}
		open = mockSssomImportOpen;
	},
}));

jest.mock('../src/import/import-wizard', () => ({ ImportWizardModal: class {} }));
jest.mock('../src/config/config-browser-modal', () => ({ ConfigBrowserModal: class {} }));
jest.mock('../src/views/crosswalker-pivot-view', () => ({ buildCrosswalkerPivotViewFactory: jest.fn() }));
jest.mock('../src/views/bases-api', () => ({
	registerCrosswalkerBasesView: jest.fn(() => ({ success: true })),
	isBasesPluginAvailable: jest.fn(() => true),
}));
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
jest.mock('../src/tier2/sidecar', () => ({
	openSidecar: jest.fn(),
	clearSidecar: jest.fn(),
	shutdownSidecarHost: jest.fn(),
	lastSidecarInfo: jest.fn(() => ({ mode: 'unopened' })),
	searchIndexStatusLine: jest.fn(() => 'Not opened'),
}));
jest.mock('../src/validation/validator', () => ({
	initValidator: jest.fn(),
	validateRecipe: jest.fn(),
	validateTier1Frontmatter: jest.fn(),
}));

import CrosswalkerPlugin from '../src/main';
import { CrosswalkerSettingTab } from '../src/settings/settings-tab';

interface RegisteredCommand {
	id: string;
	name: string;
	callback?: () => unknown;
	checkCallback?: (checking: boolean) => boolean | void;
}

function makePluginApp() {
	return {
		vault: {
			on: jest.fn(() => ({})),
			getAllLoadedFiles: jest.fn(() => []),
			getMarkdownFiles: jest.fn(() => []),
			getAbstractFileByPath: jest.fn(() => null),
			adapter: {
				exists: jest.fn().mockResolvedValue(false),
				read: jest.fn().mockResolvedValue(''),
				write: jest.fn().mockResolvedValue(undefined),
				append: jest.fn().mockResolvedValue(undefined),
			},
		},
		metadataCache: {
			on: jest.fn(() => ({})),
			offref: jest.fn(),
			getFileCache: jest.fn(() => null),
		},
		workspace: {
			on: jest.fn(() => ({})),
			onLayoutReady: jest.fn(),
			getLeavesOfType: jest.fn(() => []),
		},
		plugins: {
			enabledPlugins: new Set<string>(),
		},
	};
}

/**
 * Boot a CrosswalkerPlugin instance backed by an in-memory persisted data.json
 * store so tests can exercise onload, settings persistence, and full reloads.
 */
async function bootPlugin(persisted: { data: Record<string, unknown> }) {
	const plugin = new CrosswalkerPlugin() as CrosswalkerPlugin & Record<string, any>;
	const commands: RegisteredCommand[] = [];

	plugin.app = makePluginApp() as any;
	plugin.manifest = { id: 'crosswalker', version: '0.1.6' } as any;
	plugin.loadData = jest.fn(async () => ({ ...persisted.data }));
	plugin.saveData = jest.fn(async (next: Record<string, unknown>) => {
		persisted.data = { ...next };
	});
	plugin.addCommand = jest.fn((cmd: RegisteredCommand) => {
		commands.push(cmd);
		return cmd;
	});
	plugin.addSettingTab = jest.fn();
	plugin.addRibbonIcon = jest.fn();
	plugin.addStatusBarItem = jest.fn(() => makeMockElement());
	plugin.registerView = jest.fn();
	plugin.registerExtensions = jest.fn();
	plugin.registerEvent = jest.fn();

	await plugin.onload();
	return { plugin, commands };
}

function findCommands(commands: RegisteredCommand[], id: string): RegisteredCommand[] {
	return commands.filter((c) => c.id === id);
}

it('explains what happens to private keys without naming a host application', async () => {
	const { plugin } = await bootPlugin({ data: {} });
	try {
		const tab = new CrosswalkerSettingTab(plugin.app, plugin);
		tab['renderAdvanced'](makeMockElement() as unknown as HTMLElement);
		expect(capturedSettings.find(row => row.name === 'Signing key source')?.desc).toBe(
			'Private keys are entered for one operation at a time and are never saved in vault files, plugin settings, browser storage or logs.',
		);
	} finally {
		plugin.onunload();
	}
});

describe('SSSOM export command gating', () => {
	beforeEach(() => {
		mockExportPickerOpen.mockClear();
		mockSssomImportOpen.mockClear();
		capturedSettings.length = 0;
	});

	it('hides and blocks SSSOM export by default while leaving SSSOM import and STRM/CSV exports unaffected', async () => {
		const persisted = { data: {} as Record<string, unknown> };
		const { plugin, commands } = await bootPlugin(persisted);

		try {
			expect(plugin.settings.enableSssomExport).toBe(false);

			const sssomExports = findCommands(commands, 'export-folder-as-crosswalk-mapping-file');
			expect(sssomExports).toHaveLength(1);
			const cmd = sssomExports[0];
			expect(typeof cmd.checkCallback).toBe('function');
			expect(cmd.callback).toBeUndefined();

			// Hidden from command palette discovery when off.
			expect(cmd.checkCallback!(true)).toBe(false);
			// Direct invocation also refuses to open the picker when off.
			expect(cmd.checkCallback!(false)).toBe(false);
			expect(mockExportPickerOpen).not.toHaveBeenCalled();

			// Unaffected commands remain unconditionally available.
			const importCmd = findCommands(commands, 'import-sssom');
			const strmCmd = findCommands(commands, 'export-folder-as-typed-mapping-table');
			const csvCmd = findCommands(commands, 'export-folder-as-csv');
			expect(importCmd).toHaveLength(1);
			expect(strmCmd).toHaveLength(1);
			expect(csvCmd).toHaveLength(1);
			expect(importCmd[0].checkCallback).toBeUndefined();
			expect(strmCmd[0].checkCallback).toBeUndefined();
			expect(csvCmd[0].checkCallback).toBeUndefined();

			importCmd[0].callback!();
			expect(mockSssomImportOpen).toHaveBeenCalledTimes(1);

			strmCmd[0].callback!();
			csvCmd[0].callback!();
			expect(mockExportPickerOpen).toHaveBeenCalledTimes(2);
		} finally {
			plugin.onunload();
		}
	});

	it('enables and disables command discovery dynamically without registering duplicate commands', async () => {
		const persisted = { data: {} as Record<string, unknown> };
		const { plugin, commands } = await bootPlugin(persisted);

		try {
			const cmd = findCommands(commands, 'export-folder-as-crosswalk-mapping-file')[0];
			expect(cmd.checkCallback!(true)).toBe(false);

			// Toggle on.
			plugin.settings.enableSssomExport = true;
			await plugin.saveSettings();
			expect(persisted.data.enableSssomExport).toBe(true);
			expect(cmd.checkCallback!(true)).toBe(true);
			expect(mockExportPickerOpen).not.toHaveBeenCalled();

			// Execute while enabled.
			expect(cmd.checkCallback!(false)).toBe(true);
			expect(mockExportPickerOpen).toHaveBeenCalledTimes(1);

			// Toggle back off.
			plugin.settings.enableSssomExport = false;
			await plugin.saveSettings();
			expect(persisted.data.enableSssomExport).toBe(false);
			expect(cmd.checkCallback!(true)).toBe(false);
			expect(cmd.checkCallback!(false)).toBe(false);
			expect(mockExportPickerOpen).toHaveBeenCalledTimes(1);

			// Toggle on again — still exactly one command registered.
			plugin.settings.enableSssomExport = true;
			await plugin.saveSettings();
			expect(cmd.checkCallback!(true)).toBe(true);
			expect(findCommands(commands, 'export-folder-as-crosswalk-mapping-file')).toHaveLength(1);
		} finally {
			plugin.onunload();
		}
	});

	it('persists across plugin reloads with zero duplicate command registrations', async () => {
		const persisted = { data: {} as Record<string, unknown> };

		// 1. Fresh load (off by default), enable and persist, then unload.
		const first = await bootPlugin(persisted);
		expect(first.commands.map((c) => c.id)).toHaveLength(new Set(first.commands.map((c) => c.id)).size);
		first.plugin.settings.enableSssomExport = true;
		await first.plugin.saveSettings();
		first.plugin.onunload();

		// 2. Reload with setting persisted as true.
		const second = await bootPlugin(persisted);
		expect(second.commands.map((c) => c.id)).toHaveLength(new Set(second.commands.map((c) => c.id)).size);
		const secondMatches = findCommands(second.commands, 'export-folder-as-crosswalk-mapping-file');
		expect(secondMatches).toHaveLength(1);
		expect(second.plugin.settings.enableSssomExport).toBe(true);
		expect(secondMatches[0].checkCallback!(true)).toBe(true);
		expect(secondMatches[0].checkCallback!(false)).toBe(true);
		expect(mockExportPickerOpen).toHaveBeenCalledTimes(1);

		// Disable and persist, then unload.
		second.plugin.settings.enableSssomExport = false;
		await second.plugin.saveSettings();
		second.plugin.onunload();

		// 3. Reload with setting persisted as false.
		const third = await bootPlugin(persisted);
		try {
			expect(third.commands.map((c) => c.id)).toHaveLength(new Set(third.commands.map((c) => c.id)).size);
			const thirdMatches = findCommands(third.commands, 'export-folder-as-crosswalk-mapping-file');
			expect(thirdMatches).toHaveLength(1);
			expect(third.plugin.settings.enableSssomExport).toBe(false);
			expect(thirdMatches[0].checkCallback!(true)).toBe(false);
			expect(thirdMatches[0].checkCallback!(false)).toBe(false);
			expect(mockExportPickerOpen).toHaveBeenCalledTimes(1);
		} finally {
			third.plugin.onunload();
		}
	});

	it.each(['true', 1, null, {}])('coerces non-boolean persisted enableSssomExport (%p) safely to false on reload', async (raw) => {
		const persisted = { data: { enableSssomExport: raw } as Record<string, unknown> };
		const { plugin, commands } = await bootPlugin(persisted);
		try {
			expect(plugin.settings.enableSssomExport).toBe(false);
			const cmd = findCommands(commands, 'export-folder-as-crosswalk-mapping-file')[0];
			expect(cmd.checkCallback!(true)).toBe(false);
			expect(cmd.checkCallback!(false)).toBe(false);
		} finally {
			plugin.onunload();
		}
	});

	it('wires the Advanced settings toggle to enableSssomExport and saveSettings', async () => {
		const persisted = { data: {} as Record<string, unknown> };
		const { plugin, commands } = await bootPlugin(persisted);

		try {
			const tab = new CrosswalkerSettingTab(plugin.app, plugin) as CrosswalkerSettingTab & {
				renderAdvanced: (root: HTMLElement) => void;
			};
			tab.renderAdvanced(makeMockElement() as unknown as HTMLElement);

			const exportsHeading = capturedSettings.find((r) => r.name === 'Exports' && r.isHeading);
			expect(exportsHeading).toBeDefined();

			const sssomRow = capturedSettings.find((r) => r.name === 'Crosswalk mapping file export');
			expect(sssomRow).toBeDefined();
			expect(sssomRow!.toggleValue).toBe(false);
			expect(typeof sssomRow!.onChange).toBe('function');

			const cmd = findCommands(commands, 'export-folder-as-crosswalk-mapping-file')[0];
			expect(cmd.checkCallback!(true)).toBe(false);

			await sssomRow!.onChange!(true);
			expect(plugin.settings.enableSssomExport).toBe(true);
			expect(persisted.data.enableSssomExport).toBe(true);
			expect(cmd.checkCallback!(true)).toBe(true);

			await sssomRow!.onChange!(false);
			expect(plugin.settings.enableSssomExport).toBe(false);
			expect(persisted.data.enableSssomExport).toBe(false);
			expect(cmd.checkCallback!(true)).toBe(false);
		} finally {
			plugin.onunload();
		}
	});
});
