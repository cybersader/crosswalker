/**
 * recipe-parameter-editor.ts — Phase 4b inline param editor.
 *
 * Renders the user-editable parameters of a LoadedRecipe inline (one widget
 * per param). Per Ch 32 deliverable B + the v0.1.6 milestone plan: ONLY
 * `query.params` fields are surfaced. `query.primitives` is never user-
 * editable from the inline UI — that breaks the wizard round-trip invariant.
 *
 * Type dispatch (commitment #5 — runtime-agnostic):
 *   - 'string'  → text input
 *   - 'number'  → number input (with step inferred from default)
 *   - 'boolean' → toggle
 *   - 'import-set' → dropdown of the frameworks or mapping sets in the vault
 *     (SchemaVer 1.19.0). Preselected only when exactly one exists; otherwise
 *     the user chooses, and `isComplete()` stays false until they do
 *   - anything else (future shapes) → text input (fallback)
 *
 * Returns a `getValues()` accessor so the picker modal can grab the final
 * params dict at "Insert" time.
 */

import { FuzzySuggestModal, Setting } from 'obsidian';
import type { listEvidenceControls } from './evidence-report-command';
import type { App, EventRef } from 'obsidian';
import type { LoadedRecipe, RecipeParam, RecipeParamType } from './recipe-loader';
import { familyQuery, familyHelp } from './mapping-families';
import { getRecipeParams } from './recipe-loader';
import { importSetIdOf } from '../mappings/conversion-marker';
import { RELATIONSHIP_NOTE_KINDS } from './workspace-view-helpers';
import {
	importSetParamLabel,
	loadImportSetChoices,
	noImportSetMessage,
	type ImportSetChoices,
	type ImportSetKind,
} from './import-set-options';

export interface ParameterEditorHandle {
	getValues(): Record<string, unknown>;
	hasAnyParams(): boolean;
	reset(): void;
	dispose?(): void;
	/**
	 * False while a set choice is still loading, or while any `import-set`
	 * parameter has no chosen set. The picker keeps Apply disabled until true.
	 */
	isComplete(): boolean;
}

export interface ParameterEditorOptions {
	/** Needed to list the vault's sets for `import-set` parameters. */
	app?: App;
	loadControls?: () => ReturnType<typeof listEvidenceControls>;
	/** Called whenever `isComplete()` may have changed. */
	onValidityChange?: (complete: boolean) => void;
	/** Test seam: replaces the vault lookup behind `import-set` parameters. */
	loadChoices?: (kind: ImportSetKind) => Promise<ImportSetChoices>;
}

interface ImportSetContext {
	pending: number;
	load: (kind: ImportSetKind) => Promise<ImportSetChoices>;
	/** The preselect per import-set param, restored by reset(). */
	defaults: Record<string, string | null>;
	notify: () => void;
}

/**
 * Render the parameter editor for a recipe into `container`. Returns a
 * handle the caller (the picker modal) can use to retrieve the current
 * values at insert time.
 *
 * `initialValues` (optional, Phase 4.5 UPDATE-mode addition): if provided,
 * seeds each input with the existing user value instead of the recipe's
 * default. Used by the picker when re-opening on a note with existing
 * `crosswalker_query:` frontmatter.
 */
export function renderParameterEditor(
	container: HTMLElement,
	recipe: LoadedRecipe,
	initialValues?: Record<string, unknown>,
	options: ParameterEditorOptions = {},
): ParameterEditorHandle {
	const params = getRecipeParams(recipe);
	const values: Record<string, unknown> = {};

	// Seed: prefer initialValues (UPDATE flow), fall back to recipe defaults.
	// A set choice has no default: it is chosen, never guessed.
	for (const p of params) {
		if (initialValues && p.name in initialValues) {
			values[p.name] = initialValues[p.name];
		} else if (p.type !== 'import-set') {
			values[p.name] = p.defaultValue ?? defaultForType(p.type);
		}
	}

	if (params.length === 0) {
		container.createEl('p', {
			text: 'This recipe has no exposed parameters to edit. Click Apply to add the block as-is.',
			cls: 'setting-item-description crosswalker-param-editor-empty',
		});
		return {
			getValues: () => ({}),
			hasAnyParams: () => false,
			reset: () => {},
			isComplete: () => true,
		};
	}

	const section = container.createEl('div', { cls: 'crosswalker-param-editor' });
	section.createEl('h4', { text: 'Parameters' });

	const controlParam = (p: RecipeParam) => recipe.id === 'evidence-for-control' && p.name === 'control';
	const setParams = params.filter((p) => p.type === 'import-set' || controlParam(p));
	let familyReady = true;
	let dispose: (() => void) | undefined;
	const isComplete = (): boolean =>
		familyReady && ctx.pending === 0 &&
		setParams.every((p) => typeof values[p.name] === 'string' && (values[p.name] as string).length > 0);
	const app = options.app;
	const ctx: ImportSetContext = {
		pending: 0,
		load: options.loadChoices ?? ((kind) => (app ? loadImportSetChoices(app, kind) : Promise.resolve(unavailableChoices()))),
		defaults: {},
		notify: () => options.onValidityChange?.(isComplete()),
	};

	for (const p of params) {
		if (controlParam(p)) {
			renderControlRow(section, p, values, ctx, options);
		} else if (p.type === 'import-set') {
			renderImportSetRow(section, p, values, ctx);
		} else if (recipe.id === 'mappings-by-family') {
			if (p.name === 'family' && app) {
				familyReady = false;
				const notify = ctx.notify;
				const families = familyParameters(app, section, values, ready => {
					familyReady = ready;
					notify();
				});
				ctx.notify = families.refresh;
				dispose = families.dispose;
			}
		} else if (recipe.id === 'controls-by-family-list' && p.name === 'family_filter' && app) {
			const notify = ctx.notify;
			const controlsFamily = controlsFamilyFilterParameter(app, section, p, values, (ready) => {
				familyReady = ready;
				notify();
			});
			ctx.notify = controlsFamily.refresh;
			dispose = controlsFamily.dispose;
		} else {
			renderParamRow(section, p, values);
		}
	}

	return {
		dispose,
		getValues: () => ({ ...values }),
		hasAnyParams: () => params.length > 0,
		reset: () => {
			for (const p of params) {
				if (p.type === 'import-set') {
					const preselect = ctx.defaults[p.name];
					if (preselect) values[p.name] = preselect;
					else delete values[p.name];
				} else {
					values[p.name] = p.defaultValue ?? defaultForType(p.type);
				}
			}
			ctx.notify();
		},
		isComplete,
	};
}

/** Both controls depend on the selected set. Invalidate the prior family
 * immediately, even if its table read finishes after the next selection. */
function familyParameters(app: App, section: HTMLElement, values: Record<string, unknown>, ready: (ok: boolean) => void) {
	section.addClass('crosswalker-family-parameters');
	let revision = 0;
	let retry: EventRef | undefined;
	const cancelRetry = () => {
		if (retry) app.metadataCache.offref(retry);
		retry = undefined;
	};
	let initial = typeof values.family === 'string' ? values.family : '';
	const sideSetting = new Setting(section).setName('Group by').setDesc('Relationships always read from source to target.');
	const group = new Setting(section).setName('Family').setDesc('Choose a mapping set first.');
	const refresh = () => {
		cancelRetry();
		const generation = ++revision;
		const current = () => generation === revision;
		const set = values.mapping_set;
		const side = values.group_side === 'source' ? 'source' : 'target';
		values.family = '';
		group.controlEl.empty();
		ready(false);
		if (typeof set !== 'string' || !set) {
			group.setDesc('Choose a mapping set first.');
			return;
		}
		group.setDesc('Looking for families…');
		const wanted = initial;
		initial = '';
		void familyQuery(app, { set, side, family: '' }, undefined, current).then(result => {
			if (!current()) return;
			if (result.indexing) {
				group.setDesc('Obsidian is still indexing notes. Families will appear when indexing finishes.');
				retry = app.metadataCache.on('resolved', () => {
					if (!current()) return;
					initial = wanted;
					refresh();
				});
				return;
			}
			if (result.message && !result.rows.length && !result.negated.length) {
				group.setDesc(result.message);
				return;
			}
			const missing = wanted && !result.groups.some(g => g.id === wanted);
			const prompt = missing ? 'The saved family is unavailable. Choose a family to continue.' : result.message;
			group.setDesc([prompt, familyHelp(result)].filter(Boolean).join(' '));
			group.addDropdown(d => {
				d.selectEl.setAttribute('aria-label', 'Family');
				if (missing) d.addOption('?', 'Choose a family');
				d.addOption('', 'All families');
				for (const g of result.groups) d.addOption(g.id, g.label);
				d.setValue(missing ? '?' : wanted);
				d.onChange(value => { values.family = value; ready(value !== '?'); });
			});
			values.family = wanted;
			ready(!missing);
		}).catch(() => {
			if (current()) group.setDesc('Could not load families. Check the mapping set and reopen the query picker.');
		});
	};
	sideSetting.addDropdown(d => {
		d.selectEl.setAttribute('aria-label', 'Group by');
		d.addOption('target', 'Target families').addOption('source', 'Source families');
		d.setValue(values.group_side === 'source' ? 'source' : 'target');
		d.onChange(value => { values.group_side = value; refresh(); });
	});
	return { refresh, dispose: () => { revision++; cancelRetry(); } };
}

export type FrameworkFamilyPropertyCheck =
	| { state: 'indexing' }
	| { state: 'has-family'; notesWithFamily: number; totalNotes: number }
	| { state: 'no-family'; totalNotes: number };

/**
 * Inspect whether notes in a chosen framework import set record a `family`
 * frontmatter property. Never infers a family from folder paths, and reports
 * indexing rather than absence when Obsidian's metadata cache is still cold.
 */
export function inspectFrameworkFamilyProperty(app: App, setId: string): FrameworkFamilyPropertyCheck {
	let totalNotes = 0;
	let notesWithFamily = 0;
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) return { state: 'indexing' };
		const fm = cache.frontmatter;
		if (!fm || importSetIdOf(fm._crosswalker) !== setId) continue;
		const kind = typeof fm.kind === 'string' ? fm.kind : '';
		if (kind === 'hub' || kind === 'facet' || RELATIONSHIP_NOTE_KINDS.has(kind)) continue;
		totalNotes += 1;
		// Bases prefers the exact key, even when empty, then the first spelling in the note.
		const key = Object.prototype.hasOwnProperty.call(fm, 'family') ? 'family'
			: Object.keys(fm).find(name => name.toLowerCase() === 'family');
		const family: unknown = key === undefined ? undefined : fm[key];
		if ((typeof family === 'string' && family.trim().length > 0) || typeof family === 'number') {
			notesWithFamily += 1;
		}
	}
	return notesWithFamily > 0
		? { state: 'has-family', notesWithFamily, totalNotes }
		: { state: 'no-family', totalNotes };
}

const NO_FAMILY_BLANK_MESSAGE =
	'This framework does not record a family property on its notes, so filtering by family will not match any controls. Leave the family filter blank to list all controls, choose a framework whose notes include a family property, or re-import this source with its family column saved as a property.';

const NO_FAMILY_FILTERED_MESSAGE =
	'This framework does not record a family property on its notes, so this family filter would return an empty list. Clear the family filter to list all controls, choose a framework whose notes include a family property, or re-import this source with its family column saved as a property.';

function controlsFamilyFilterParameter(
	app: App,
	section: HTMLElement,
	param: RecipeParam,
	values: Record<string, unknown>,
	ready: (ok: boolean) => void,
) {
	let retry: EventRef | undefined;
	let disposed = false;
	const cancelRetry = () => {
		if (retry) app.metadataCache.offref(retry);
		retry = undefined;
	};

	const setting = new Setting(section).setName('Family filter');
	if (param.description) setting.setDesc(param.description);
	let inputEl: HTMLInputElement | null = null;
	setting.addText((t) => {
		inputEl = t.inputEl;
		const cur = values[param.name];
		t.setValue(typeof cur === 'string' ? cur : typeof cur === 'number' ? String(cur) : '');
		t.onChange((raw: string) => {
			values[param.name] = raw;
			refresh();
		});
	});
	const notice = section.createEl('p', { cls: 'crosswalker-family-filter-notice' });
	notice.hidden = true;

	const showNotice = (text: string, warning: boolean) => {
		notice.textContent = text;
		notice.hidden = text.length === 0;
		notice.classList.toggle('crosswalker-warning', warning);
		notice.classList.toggle('setting-item-description', !warning);
	};

	const refresh = () => {
		if (disposed) return;
		cancelRetry();
		const currentVal = typeof values[param.name] === 'string' ? (values[param.name] as string) : '';
		if (inputEl && inputEl.value !== currentVal) inputEl.value = currentVal;
		const setId = values.framework_set;
		if (typeof setId !== 'string' || !setId) {
			showNotice('', false);
			ready(true);
			return;
		}
		const check = inspectFrameworkFamilyProperty(app, setId);
		if (check.state === 'indexing') {
			showNotice('Obsidian is still indexing notes. Crosswalker will check for a family property when indexing finishes.', false);
			ready(false);
			retry = app.metadataCache.on('resolved', () => refresh());
			return;
		}
		if (check.state === 'no-family') {
			const hasFilter = currentVal.trim().length > 0;
			showNotice(hasFilter ? NO_FAMILY_FILTERED_MESSAGE : NO_FAMILY_BLANK_MESSAGE, true);
			ready(!hasFilter);
			return;
		}
		showNotice('', false);
		ready(true);
	};

	return {
		refresh,
		dispose: () => {
			disposed = true;
			cancelRetry();
		},
	};
}

/** No app to read the vault with: nothing can be offered, so nothing is complete. */
function unavailableChoices(): ImportSetChoices {
	return { state: 'ready', options: [], preselect: null };
}

/**
 * One dropdown of the vault's frameworks or mapping sets. The list loads
 * asynchronously; until it settles the row says it is looking, and the editor
 * reports itself incomplete. An indexing vault is said to be indexing, never
 * empty. A value seeded from a saved query is kept only if that set still exists.
 */
function renderImportSetRow(
	container: HTMLElement,
	param: RecipeParam,
	values: Record<string, unknown>,
	ctx: ImportSetContext,
): void {
	const kind: ImportSetKind = param.kind ?? 'framework';
	const setting = new Setting(container).setName(importSetParamLabel(kind));
	setting.setDesc(kind === 'mapping' ? 'Looking for imported mapping sets.' : 'Looking for imported frameworks.');

	const wanted = values[param.name];
	delete values[param.name];
	ctx.pending += 1;

	const settle = (choices: ImportSetChoices): void => {
		ctx.pending -= 1;
		if (choices.state === 'indexing') {
			setting.setDesc(choices.message);
			ctx.notify();
			return;
		}
		if (choices.options.length === 0) {
			setting.setDesc(noImportSetMessage(kind));
			ctx.notify();
			return;
		}
		const initial =
			typeof wanted === 'string' && choices.options.some((o) => o.id === wanted) ? wanted : choices.preselect;
		ctx.defaults[param.name] = choices.preselect;
		if (initial) values[param.name] = initial;
		setting.setDesc(param.description || '');
		setting.addDropdown((d) => {
			if (!initial) d.addOption('', kind === 'mapping' ? 'Choose a mapping set' : 'Choose a framework');
			for (const o of choices.options) d.addOption(o.id, o.label);
			d.setValue(initial ?? '');
			d.onChange((v: string) => {
				if (v) values[param.name] = v;
				else delete values[param.name];
				ctx.notify();
			});
		});
		ctx.notify();
	};

	ctx.load(kind).then(settle, () => {
		ctx.pending -= 1;
		setting.setDesc(
			kind === 'mapping'
				? 'Could not list your mapping sets. Close this window and try again.'
				: 'Could not list your frameworks. Close this window and try again.',
		);
		ctx.notify();
	});
}

interface ControlChoice { id: string; title: string; framework: string }

export function controlLabel(choice: ControlChoice): string {
	const short = choice.id.slice(choice.id.indexOf(':') + 1);
	return `${short}${choice.title ? `, ${choice.title}` : ''} (${choice.framework})`;
}

function renderControlRow(
	container: HTMLElement, param: RecipeParam, values: Record<string, unknown>, ctx: ImportSetContext, options: ParameterEditorOptions,
): void {
	const setting = new Setting(container).setName('Control').setDesc('Indexing notes and looking for controls…');
	const wanted = values[param.name];
	delete values[param.name];
	const app = options.app;
	if (!app || !options.loadControls) return;
	ctx.pending++;
	void options.loadControls().then(result => {
		if ('message' in result) { setting.setDesc(result.message); return; }
		const { controls } = result;
		if (!controls.length) { setting.setDesc('No imported controls found. Import a framework first.'); return; }
		const initial = controls.find(c => c.id === wanted);
		if (initial) values[param.name] = initial.id;
		setting.setDesc(initial ? controlLabel(initial) : param.description);
		setting.addButton(button => {
			button.setButtonText(initial ? 'Change control' : 'Choose control').onClick(() => {
				class ControlPicker extends FuzzySuggestModal<ControlChoice> {
					getItems() { return controls; }
					getItemText(item: ControlChoice) { return controlLabel(item); }
					onChooseItem(item: ControlChoice) {
						values[param.name] = item.id;
						setting.setDesc(controlLabel(item));
						button.setButtonText('Change control');
						ctx.notify();
					}
				}
				const picker = new ControlPicker(app);
				picker.setPlaceholder('Search by control identifier or title');
				picker.open();
			});
		});
	}).finally(() => { ctx.pending--; ctx.notify(); });
}

function renderParamRow(
	container: HTMLElement,
	param: RecipeParam,
	values: Record<string, unknown>,
): void {
	const setting = new Setting(container).setName(humanLabel(param.name));
	if (param.description) {
		setting.setDesc(param.description);
	}

	switch (param.type) {
		case 'boolean':
			setting.addToggle((t) =>
				t
					.setValue(Boolean(values[param.name]))
					.onChange((v: boolean) => {
						values[param.name] = v;
					}),
			);
			break;

		case 'number':
			setting.addText((t) => {
				t.inputEl.type = 'number';
				const cur = values[param.name];
				t.setValue(cur === undefined || cur === null ? '' : String(cur));
				// Choose a step that respects the default's precision.
				// Integers → step=1; decimals → step=0.05 (good enough for
				// confidence thresholds, depth limits, percentile cutoffs).
				const defaultVal = param.defaultValue;
				if (typeof defaultVal === 'number' && Number.isInteger(defaultVal)) {
					t.inputEl.step = '1';
				} else {
					t.inputEl.step = '0.05';
				}
				t.onChange((raw: string) => {
					const parsed = Number(raw);
					if (Number.isFinite(parsed)) {
						values[param.name] = parsed;
					} else if (raw === '') {
						values[param.name] = param.defaultValue ?? 0;
					}
				});
			});
			break;

		case 'string':
		default:
			setting.addText((t) => {
				const cur = values[param.name];
				t.setValue(cur === undefined || cur === null ? '' : String(cur));
				t.onChange((raw: string) => {
					values[param.name] = raw;
				});
			});
			break;
	}
}

/**
 * Best-effort transformation of a `snake_case_param` name into a human
 * label for the Setting.setName slot.
 */
export function humanLabel(name: string): string {
	if (!name) return '';
	return name
		.replace(/_/g, ' ')
		.replace(/\b\w/g, (c) => c.toUpperCase());
}

function defaultForType(type: RecipeParamType): unknown {
	switch (type) {
		case 'number':
			return 0;
		case 'boolean':
			return false;
		case 'string':
		default:
			return '';
	}
}
