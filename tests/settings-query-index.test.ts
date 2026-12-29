const folderSuggestInputs: HTMLInputElement[] = [];

jest.mock('obsidian', () => {
	const actual = jest.requireActual('./__mocks__/obsidian');
	class AbstractInputSuggest {
		app: unknown;
		constructor(app: unknown, inputEl: HTMLInputElement) {
			this.app = app;
			folderSuggestInputs.push(inputEl);
		}
	}
	class Setting extends actual.Setting {
		settingEl: HTMLElement;
		nameEl: HTMLElement;
		descEl: HTMLElement;
		controlEl: HTMLElement;
		constructor(container: HTMLElement) {
			super(container);
			this.settingEl = document.createElement('div');
			this.settingEl.className = 'setting-item';
			const info = document.createElement('div');
			info.className = 'setting-item-info';
			this.nameEl = document.createElement('div');
			this.nameEl.className = 'setting-item-name';
			this.descEl = document.createElement('div');
			this.descEl.className = 'setting-item-description';
			info.append(this.nameEl, this.descEl);
			this.controlEl = document.createElement('div');
			this.controlEl.className = 'setting-item-control';
			this.settingEl.append(info, this.controlEl);
			container.appendChild(this.settingEl);
		}
		setName = jest.fn().mockImplementation((name: string) => {
			this.nameEl.textContent = name;
			return this;
		});
		setDesc = jest.fn().mockImplementation((desc: string) => {
			this.descEl.textContent = desc;
			return this;
		});
		setHeading = jest.fn().mockReturnThis();
		addText = (callback: (control: any) => void) => {
			const input = document.createElement('input');
			input.type = 'text';
			let onChangeHandler: ((v: string) => unknown) | null = null;
			const control = {
				inputEl: input,
				setPlaceholder: (p: string) => { input.placeholder = p; return control; },
				setValue: (v: string) => { input.value = v; return control; },
				onChange: (handler: (v: string) => unknown) => {
					onChangeHandler = handler;
					input.addEventListener('input', () => { void onChangeHandler?.(input.value); });
					return control;
				},
			};
			callback(control);
			this.controlEl.appendChild(input);
			return this;
		};
		addToggle = jest.fn().mockImplementation((cb: (control: any) => void) => {
			const control = { setValue: () => control, onChange: () => control };
			cb(control);
			return this;
		});
		addDropdown = jest.fn().mockImplementation((cb: (control: any) => void) => {
			const control = { addOption: () => control, setValue: () => control, onChange: () => control };
			cb(control);
			return this;
		});
		addButton = jest.fn().mockImplementation((cb: (control: any) => void) => {
			const control = { setButtonText: () => control, setCta: () => control, onClick: () => control };
			cb(control);
			return this;
		});
	}
	return { ...actual, AbstractInputSuggest, Setting, setIcon: jest.fn() };
});

jest.mock('../src/tier2/sidecar', () => ({
	lastSidecarInfo: jest.fn(() => ({ mode: 'persistent', vfs: 'opfs-sahpool', filename: '.crosswalker.sqlite' })),
	searchIndexStatusLine: jest.fn(() => 'Search index: stored on this device'),
}));

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CrosswalkerSettingTab } from '../src/settings/settings-tab';
import { DEFAULT_SETTINGS } from '../src/settings/settings-data';

beforeAll(() => {
	Object.assign(HTMLElement.prototype, {
		empty(this: HTMLElement) { this.replaceChildren(); },
		createEl(this: HTMLElement, tag: string, options: any = {}) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, String(value));
			this.append(el);
			return el;
		},
		createDiv(this: any, options: any = {}) { return this.createEl('div', options); },
		createSpan(this: any, options: any = {}) { return this.createEl('span', options); },
		addClass(this: HTMLElement, ...names: string[]) { this.classList.add(...names); },
		setText(this: HTMLElement, text: string) { this.textContent = text; },
	});
});

beforeEach(() => {
	folderSuggestInputs.length = 0;
});

function renderAdvancedSection(initialSidecar = DEFAULT_SETTINGS.tier2SidecarPath) {
	const saveSettings = jest.fn().mockResolvedValue(undefined);
	const plugin = {
		settings: { ...DEFAULT_SETTINGS, tier2SidecarPath: initialSidecar },
		saveSettings,
		tier2Handle: null,
		app: { vault: { getAllLoadedFiles: () => [] } },
	};
	const tab = new CrosswalkerSettingTab(plugin.app as any, plugin as any);
	const container = document.createElement('div');
	tab.containerEl = container;
	(tab as any).renderAdvanced(container);
	return { container, plugin, saveSettings };
}

function findSetting(container: HTMLElement, name: string): HTMLElement {
	const match = Array.from(container.querySelectorAll<HTMLElement>('.setting-item'))
		.find((el) => el.querySelector('.setting-item-name')?.textContent === name);
	if (!match) throw new Error(`Setting "${name}" not found`);
	return match;
}

describe('Query index file setting (#189)', () => {
	it('describes local app storage instead of a vault path and does not attach vault folder suggestions', async () => {
		const { container, plugin, saveSettings } = renderAdvancedSection();

		const row = findSetting(container, 'Query index file');
		const desc = row.querySelector('.setting-item-description')?.textContent ?? '';
		const input = row.querySelector<HTMLInputElement>('input[type="text"]')!;

		expect(desc).not.toMatch(/relative to the vault root/i);
		expect(desc).toMatch(/its own storage on this device/i);
		expect(desc).toMatch(/never appears in your vault/i);

		// FolderSuggest must NOT be attached to Query index file, while vault-folder rows still get it.
		expect(folderSuggestInputs).not.toContain(input);
		const evidenceInput = findSetting(container, 'Evidence link folder').querySelector<HTMLInputElement>('input[type="text"]')!;
		const reportInput = findSetting(container, 'Coverage report folder').querySelector<HTMLInputElement>('input[type="text"]')!;
		expect(folderSuggestInputs).toContain(evidenceInput);
		expect(folderSuggestInputs).toContain(reportInput);

		// Stored value, placeholder, default fallback and preview behavior remain intact.
		expect(input.placeholder).toBe('.crosswalker.sqlite');
		expect(input.value).toBe('.crosswalker.sqlite');
		expect(container.querySelector('.crosswalker-setting-preview-label')?.textContent).toBe('Local app storage');
		expect(container.querySelector('.crosswalker-wb-chip')?.textContent).toBe('.crosswalker.sqlite');

		input.value = 'custom-index.sqlite';
		input.dispatchEvent(new Event('input'));
		await Promise.resolve();
		expect(plugin.settings.tier2SidecarPath).toBe('custom-index.sqlite');
		expect(saveSettings).toHaveBeenCalledTimes(1);
		expect(container.querySelector('.crosswalker-wb-chip')?.textContent).toBe('custom-index.sqlite');

		input.value = '';
		input.dispatchEvent(new Event('input'));
		await Promise.resolve();
		expect(plugin.settings.tier2SidecarPath).toBe('.crosswalker.sqlite');
		expect(container.querySelector('.crosswalker-wb-chip')?.textContent).toBe('.crosswalker.sqlite');
	});

	it('updates the settings reference doc so it does not describe a vault-root file', () => {
		const doc = readFileSync(path.resolve('docs/src/content/docs/reference/settings.mdx'), 'utf8');
		const line = doc.split('\n').find((l) => l.startsWith('| Query index file |')) ?? '';
		expect(line).not.toBe('');
		expect(line).not.toMatch(/relative to the vault root/i);
		expect(line).toMatch(/its own storage on this device/i);
		expect(line).toMatch(/never appears in your vault/i);
	});
});
