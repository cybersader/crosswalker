jest.mock('obsidian', () => {
	const actual = jest.requireActual('./__mocks__/obsidian');
	class Setting extends actual.Setting {
		settingEl: HTMLElement;
		descEl: HTMLElement;
		controlEl: HTMLElement;
		constructor(container: HTMLElement) {
			super(container);
			this.settingEl = document.createElement('div');
			this.settingEl.className = 'setting-item';
			const info = document.createElement('div');
			info.className = 'setting-item-info';
			this.descEl = document.createElement('div');
			this.descEl.className = 'setting-item-description';
			info.appendChild(this.descEl);
			this.controlEl = document.createElement('div');
			this.controlEl.className = 'setting-item-control';
			this.settingEl.append(info, this.controlEl);
			container.appendChild(this.settingEl);
		}
		setName = jest.fn().mockImplementation((name: string) => {
			this.settingEl.dataset.name = name;
			return this;
		});
		setDesc = jest.fn().mockImplementation((desc: string) => {
			this.descEl.textContent = desc;
			return this;
		});
		addDropdown = (callback: (control: any) => void) => {
			const select = document.createElement('select');
			callback({
				selectEl: select,
				addOption: (value: string, label: string) => {
					select.add(new Option(label, value));
					return this;
				},
				setValue: (value: string) => {
					select.value = value;
					return this;
				},
				onChange: (handler: (value: string) => void) => {
					select.addEventListener('change', () => handler(select.value));
					return this;
				},
			});
			this.controlEl.appendChild(select);
			return this;
		};
		addText = (callback: (control: any) => void) => {
			const input = document.createElement('input');
			input.type = 'text';
			callback({
				inputEl: input,
				setValue: (value: string) => {
					input.value = value;
					return this;
				},
				onChange: (handler: (value: string) => void) => {
					input.addEventListener('input', () => handler(input.value));
					return this;
				},
			});
			this.controlEl.appendChild(input);
			return this;
		};
	}
	return { ...actual, Setting };
});

import { load } from 'js-yaml';
import { TFile } from 'obsidian';
import { renderRecipeTemplate } from '../src/views/recipe-templates';
import { inspectFrameworkFamilyProperty, renderParameterEditor } from '../src/views/recipe-parameter-editor';
import { buildLoadedRecipe } from '../src/views/recipe-loader';
import listView from '../recipes/v0-1/list-view.json';

beforeAll(() => {
	Object.assign(HTMLElement.prototype, {
		empty(this: HTMLElement) { this.replaceChildren(); },
		createEl(this: HTMLElement, tag: string, options: any = {}) {
			const el = document.createElement(tag);
			if (options.cls) el.className = options.cls;
			if (options.text !== undefined) el.textContent = options.text;
			this.append(el);
			return el;
		},
		createDiv(this: any, options: any = {}) { return this.createEl('div', options); },
		addClass(this: HTMLElement, ...names: string[]) { this.classList.add(...names); },
		setText(this: HTMLElement, text: string) { this.textContent = text; },
	});
});

/**
 * Evaluate the generated Bases filter AST against a note's `family` value,
 * implementing the subset of Obsidian Bases syntax used by controls-by-family-list.
 */
function evalBasesExpr(expr: string, family: unknown): boolean {
	const trimmed = expr.trim();
	if (trimmed === '!family.isEmpty()') {
		return family !== undefined && family !== null && String(family).length > 0;
	}
	const eqMatch = /^family\.toString\(\)\s*==\s*(".*")$/.exec(trimmed);
	if (eqMatch) {
		const target = JSON.parse(eqMatch[1]) as string;
		return family !== undefined && family !== null && String(family) === target;
	}
	const swMatch = /^family\.toString\(\)\.startsWith\((".*")\)$/.exec(trimmed);
	if (swMatch) {
		const prefix = JSON.parse(swMatch[1]) as string;
		return family !== undefined && family !== null && String(family).startsWith(prefix);
	}
	const plainEq = /^family\s*==\s*(".*")$/.exec(trimmed);
	if (plainEq) {
		const target = JSON.parse(plainEq[1]) as string;
		return family === target;
	}
	throw new Error(`Unsupported test expression: ${expr}`);
}

function evalFilterNode(node: unknown, family: unknown): boolean {
	if (typeof node === 'string') {
		if (node.includes('import_set.id') || node.includes('file.inFolder')) return true;
		return evalBasesExpr(node, family);
	}
	if (node && typeof node === 'object') {
		const obj = node as { and?: unknown[]; or?: unknown[] };
		if (Array.isArray(obj.and)) return obj.and.every((child) => evalFilterNode(child, family));
		if (Array.isArray(obj.or)) return obj.or.some((child) => evalFilterNode(child, family));
	}
	throw new Error(`Unexpected filter node: ${JSON.stringify(node)}`);
}

const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function makeMockApp(notes: Record<string, Record<string, unknown> | null>) {
	const mdFiles = Object.keys(notes).map((p) => new TFile(p));
	const listeners: Array<() => void> = [];
	return {
		app: {
			vault: {
				getMarkdownFiles: () => mdFiles,
			},
			metadataCache: {
				getFileCache: (file: TFile) => {
					const fm = notes[file.path];
					return fm === null ? null : { frontmatter: fm };
				},
				on: (_event: string, cb: () => void) => {
					listeners.push(cb);
					return cb;
				},
				offref: (ref: () => void) => {
					const idx = listeners.indexOf(ref);
					if (idx >= 0) listeners.splice(idx, 1);
				},
			},
		},
		triggerResolved: () => { for (const cb of [...listeners]) cb(); },
	};
}

describe('controls-by-family-list prefix filter (#216)', () => {
	it('matches exact family and delimited prefixes like AC-1 without matching ACX or AU', () => {
		const yaml = renderRecipeTemplate('controls-by-family-list', {
			framework_set: 'iset-a1b2c3',
			family_filter: 'AC',
		});
		expect(yaml).not.toBeNull();
		const parsed = load(yaml!) as { filters: unknown };

		expect(evalFilterNode(parsed.filters, 'AC')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC-1')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC.2')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC/3')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC(1)')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC Access Control')).toBe(true);

		expect(evalFilterNode(parsed.filters, 'ACX')).toBe(false);
		expect(evalFilterNode(parsed.filters, 'AC1')).toBe(false);
		expect(evalFilterNode(parsed.filters, 'AU')).toBe(false);
		expect(evalFilterNode(parsed.filters, 'AU-1')).toBe(false);
		expect(evalFilterNode(parsed.filters, undefined)).toBe(false);
	});

	it('matches numeric family prefixes like 1 and 1.1 without matching 10', () => {
		const yaml = renderRecipeTemplate('controls-by-family-list', {
			framework_set: 'iset-a1b2c3',
			family_filter: '1',
		});
		const parsed = load(yaml!) as { filters: unknown };

		expect(evalFilterNode(parsed.filters, 1)).toBe(true);
		expect(evalFilterNode(parsed.filters, '1')).toBe(true);
		expect(evalFilterNode(parsed.filters, '1.1')).toBe(true);
		expect(evalFilterNode(parsed.filters, '1-2')).toBe(true);
		expect(evalFilterNode(parsed.filters, 10)).toBe(false);
		expect(evalFilterNode(parsed.filters, '10')).toBe(false);
	});

	it('handles a trailing separator such as AC- without doubling the separator', () => {
		const yaml = renderRecipeTemplate('controls-by-family-list', {
			framework_set: 'iset-a1b2c3',
			family_filter: 'AC-',
		});
		const parsed = load(yaml!) as { filters: unknown };

		expect(evalFilterNode(parsed.filters, 'AC-1')).toBe(true);
		expect(evalFilterNode(parsed.filters, 'AC')).toBe(false);
		expect(evalFilterNode(parsed.filters, 'ACX')).toBe(false);
	});

	it('treats whitespace-only family_filter as no filter and escapes quotes cleanly', () => {
		const blank = renderRecipeTemplate('controls-by-family-list', {
			framework_set: 'iset-a1b2c3',
			family_filter: '   ',
		})!;
		expect(blank).not.toContain('family.toString()');

		const quoted = renderRecipeTemplate('controls-by-family-list', {
			framework_set: 'iset-a1b2c3',
			family_filter: `O'Brien "AC"`,
		})!;
		const parsed = load(quoted) as { filters: unknown };
		expect(evalFilterNode(parsed.filters, `O'Brien "AC"`)).toBe(true);
		expect(evalFilterNode(parsed.filters, `O'Brien "AC"-1`)).toBe(true);
		expect(evalFilterNode(parsed.filters, `O'Brien "AC"X`)).toBe(false);
	});
});

describe('controls-by-family-list missing family property guidance (#216)', () => {
	const recipe = buildLoadedRecipe(listView, 'shipped', 'shipped:controls-by-family-list');

	it('warns before creating the view when the chosen import has no family property and does not invent one from folder paths', async () => {
		// Notes are grouped into an AC folder, but carry no `family` frontmatter property.
		const { app } = makeMockApp({
			'Frameworks/FolderOnly/AC/AC-1.md': {
				id: 'AC-1',
				title: 'Invented access policy',
				_crosswalker: { import_set: { id: 'iset-f01de2' } },
			},
		});
		const container = document.createElement('div');
		const validity: boolean[] = [];
		const handle = renderParameterEditor(container, recipe, undefined, {
			app: app as any,
			onValidityChange: (ok) => validity.push(ok),
			loadChoices: async () => ({
				state: 'ready',
				options: [{ id: 'iset-f01de2', label: 'FolderOnly (1 note)' }],
				preselect: 'iset-f01de2',
			}),
		});
		await settle();

		const notice = container.querySelector('.crosswalker-family-filter-notice');
		expect(notice).not.toBeNull();
		expect(notice?.textContent).toMatch(/family property/i);
		expect(notice?.textContent).toMatch(/leave the family filter blank|re-import/i);
		// With blank filter, the user can still create an unfiltered list of all controls.
		expect(handle.isComplete()).toBe(true);

		// Typing a family filter against a set without `family` disables Apply so it cannot create an empty view.
		const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
		input.value = 'AC';
		input.dispatchEvent(new Event('input'));
		expect(handle.isComplete()).toBe(false);
		expect(validity[validity.length - 1]).toBe(false);

		// Clearing the filter re-enables Apply.
		input.value = '';
		input.dispatchEvent(new Event('input'));
		expect(handle.isComplete()).toBe(true);
		handle.dispose?.();
	});

	it.each([
		{ Family: 'AC-1' }, { FAMILY: 'AC-1' }, { family: 'AC-1' },
		{ Family: '', family: 'AC-1' }, { family: 'AC-1', Family: '' }, { FAMILY: 'AC-1', Family: '' },
	])('allows prefix filtering on the property Bases reads: %j', async properties => {
		const { app } = makeMockApp({
			'Frameworks/Demo/AC-1.md': {
				id: 'AC-1',
				...properties,
				_crosswalker: { import_set: { id: 'iset-a1b2c3' } },
			},
		});
		const container = document.createElement('div');
		const handle = renderParameterEditor(container, recipe, undefined, {
			app: app as any,
			loadChoices: async () => ({
				state: 'ready',
				options: [{ id: 'iset-a1b2c3', label: 'Demo (1 note)' }],
				preselect: 'iset-a1b2c3',
			}),
		});
		await settle();

		const notice = container.querySelector<HTMLElement>('.crosswalker-family-filter-notice');
		expect(notice?.textContent?.trim() ?? '').toBe('');
		const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
		input.value = 'AC';
		input.dispatchEvent(new Event('input'));
		expect(handle.isComplete()).toBe(true);
		handle.dispose?.();
	});

	it.each([{ Family: 'AC-1', family: '' }, { family: null, Family: 'AC-1' }, { Family: '', FAMILY: 'AC-1' }])(
		'respects an empty exact key or the first case-insensitive key: %j', properties => {
			const { app } = makeMockApp({ 'A.md': { ...properties, _crosswalker: { import_set: { id: 'iset-a1b2c3' } } } });
			expect(inspectFrameworkFamilyProperty(app as any, 'iset-a1b2c3').state).toBe('no-family');
		});

	it('reports indexing instead of claiming family is missing when metadataCache is cold', async () => {
		const notes: Record<string, Record<string, unknown> | null> = {
			'Frameworks/Demo/AC-1.md': null,
		};
		const { app, triggerResolved } = makeMockApp(notes);
		const container = document.createElement('div');
		const handle = renderParameterEditor(container, recipe, undefined, {
			app: app as any,
			loadChoices: async () => ({
				state: 'ready',
				options: [{ id: 'iset-a1b2c3', label: 'Demo (1 note)' }],
				preselect: 'iset-a1b2c3',
			}),
		});
		await settle();

		const notice = container.querySelector('.crosswalker-family-filter-notice');
		expect(notice?.textContent).toMatch(/still indexing/i);
		expect(handle.isComplete()).toBe(false);

		notes['Frameworks/Demo/AC-1.md'] = {
			id: 'AC-1',
			family: 'AC',
			_crosswalker: { import_set: { id: 'iset-a1b2c3' } },
		};
		triggerResolved();
		await settle();

		expect(notice?.textContent?.trim() ?? '').toBe('');
		expect(handle.isComplete()).toBe(true);
		handle.dispose?.();
	});
});
