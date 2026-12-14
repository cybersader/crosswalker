/** Load the picker model: only runnable recipes get cards and controls. */
import { App, TFolder, TFile } from 'obsidian';
import type { DebugLog } from '../utils/debug';
import { validateRecipe, type ValidationResult } from '../validation/validator';
import { resolveQueryTemplate } from './recipe-templates';

// Only Bases recipes ship in the picker. The orphan-controls reference
// describes an evidence report, not a view (query.output.target = tier2).
import coverageMatrix from '../../recipes/v0-1/coverage-matrix.json';
import crosswalkDensity from '../../recipes/v0-1/crosswalk-density.json';
import hierarchyView from '../../recipes/v0-1/hierarchy-view.json';
import listView from '../../recipes/v0-1/list-view.json';
import mitreCoverage from '../../recipes/v0-1/mitre-coverage.json';

const SHIPPED_RECIPES = [coverageMatrix, crosswalkDensity, hierarchyView, listView, mitreCoverage];

// User recipes live here. Same gitignored folder as other plugin-emitted
// files (per Phase 3 design); user-authored .json files are not gitignored
// from the user's perspective — they're just inside the gitignored test-vault
// path. The plugin reads them via the Obsidian Vault API.
const USER_RECIPES_DIR = '_crosswalker/recipes';

/**
 * One loaded + validated recipe + its provenance.
 */
export interface LoadedRecipe {
	/** Stable ID — the JSON's `recipe` field. */
	id: string;
	/** Trusted origin, never inferred from an ID or recipe contents. */
	source: 'shipped' | 'user';
	/** The raw recipe JSON, already AJV-validated. */
	recipe: Record<string, unknown>;
	/** Display title — pulled from `query.title` if present, else `recipe` ID. */
	title: string;
	/** Display description — pulled from `query.description` if present, else empty. */
	description: string;
	/** View shape — read from `query.shape` (string value, not TS enum). Unknown shapes are passed through as-is so the picker can render "Unknown shape" placeholders for future shapes. */
	shape: string;
	/** Path to the source file (vault-relative for user; "shipped:<id>" for shipped). */
	originPath: string;
}

/**
 * A recipe the picker cannot offer, with a user-facing explanation.
 */
export interface RecipeLoadError {
	source: 'shipped' | 'user';
	originPath: string;
	error: string;
}

export interface LoadResult {
	recipes: LoadedRecipe[];
	errors: RecipeLoadError[];
}

/**
 * Load all available recipes (shipped + user) + validate each. Returns
 * structured results so the picker can surface both successes + failures.
 *
 * The `schemaStyle` parameter routes to the right AJV schema (Phase 1 added
 * both styles A + B). No longer settings-exposed; callers pass 'A'
 * (settings-redesign report, 2026-07-11).
 */
export async function loadAllRecipes(
	app: App,
	schemaStyle: 'A' | 'B',
	debug?: DebugLog,
): Promise<LoadResult> {
	const recipes: LoadedRecipe[] = [];
	const errors: RecipeLoadError[] = [];

	function add(json: unknown, source: LoadedRecipe['source'], originPath: string): void {
		const validation = validateRecipe(json, schemaStyle);
		// Style A reports failures from every shape. Style B focuses the
		// explanation on the declared shape without changing acceptance.
		const validationError = validation.valid ? undefined
			: explainInvalidRecipe(schemaStyle === 'A' ? validateRecipe(json, 'B') : validation);
		const recipe = buildLoadedRecipe((json ?? {}) as Record<string, unknown>, source, originPath);
		const result = resolveQueryTemplate({ ...recipe, validationError });
		if (result.ok) {
			recipes.push(recipe);
		} else {
			errors.push({ source, originPath, error: result.message });
			if (validationError) debug?.warn('view', 'recipe-validation-failed', `Invalid recipe: ${originPath}`, { errors: validation.errors });
		}
	}

	for (const json of SHIPPED_RECIPES) add(json, 'shipped', `shipped:${json.recipe}`);
	recipes.sort((a, b) => a.id.localeCompare(b.id));

	try {
		const folder = app.vault.getAbstractFileByPath(USER_RECIPES_DIR);
		if (folder instanceof TFolder) {
			for (const child of folder.children) {
				if (!(child instanceof TFile) || !child.name.endsWith('.json')) continue;
				let text: string;
				try {
					text = await app.vault.read(child);
				} catch {
					errors.push({ source: 'user', originPath: child.path, error: 'Could not read this file; check that it is available locally and try again.' });
					continue;
				}
				try {
					add(JSON.parse(text), 'user', child.path);
				} catch (err) {
					const error = err instanceof SyntaxError
						? 'This file is not valid JSON; check the quotes, commas and brackets.'
						: 'Could not check this recipe; compare it with a built-in recipe and try again.';
					errors.push({ source: 'user', originPath: child.path, error });
				}
			}
		}
	} catch (err) {
		errors.push({ source: 'user', originPath: USER_RECIPES_DIR, error: 'Could not read this folder; check access and reopen the picker.' });
		debug?.warn('view', 'user-recipes-scan-failed', 'User recipes folder scan failed', { error: String(err) });
	}

	debug?.info('view', 'recipes-loaded', `Loaded ${recipes.length} recipes (${errors.length} errors)`, {
		count: recipes.length,
		errorCount: errors.length,
		shipped: recipes.filter((r) => r.source === 'shipped').length,
		user: recipes.filter((r) => r.source === 'user').length,
	});

	return { recipes, errors };
}

/** Show one field and a repair, not a dump of schema branches or file contents. */
function explainInvalidRecipe(result: ValidationResult): string {
	const issue = result.rawErrors?.[0];
	if (!issue) {
		const field = result.errors[0]?.split(':')[0] || 'recipe';
		return `Check the value of “${field}” against a built-in recipe.`;
	}
	const field = issue.instancePath.slice(1).replace(/\//g, '.') || 'recipe';
	switch (issue.keyword) {
		case 'required': return `Add the missing “${String(issue.params.missingProperty)}” field to ${field}.`;
		case 'type': return `Check “${field}”: the expected value is ${String(issue.params.type)}.`;
		case 'enum': return `Choose a supported value for “${field}”: ${(issue.params.allowedValues as string[]).join(', ')}.`;
		case 'additionalProperties': return `Remove the unrecognized field “${String(issue.params.additionalProperty)}” from ${field}.`;
		default: return `Check the invalid value of “${field}” against a built-in recipe.`;
	}
}

/**
 * Build a LoadedRecipe from a validated JSON. Pulls title / description /
 * shape from the standard slots; falls back to recipe ID + empty string for
 * missing optional fields.
 *
 * Exported for direct unit testing without going through the full load
 * flow.
 */
export function buildLoadedRecipe(
	json: Record<string, unknown>,
	source: 'shipped' | 'user',
	originPath: string,
): LoadedRecipe {
	const query = (json.query ?? {}) as Record<string, unknown>;
	const id = typeof json.recipe === 'string' ? json.recipe : 'unknown';
	const title = typeof query.title === 'string' ? query.title : id;
	const description = typeof query.description === 'string' ? query.description : '';
	const shape = typeof query.shape === 'string' ? query.shape : 'unknown';
	return { id, source, recipe: json, title, description, shape, originPath };
}

/**
 * Get the list of `query.params` declarations for a recipe — these are the
 * ONLY fields the Phase 4 inline editor exposes (architectural commitment:
 * `primitives` is never user-editable; raw-YAML escape required for that).
 *
 * Returns an empty array if the recipe has no params block.
 */
export function getRecipeParams(recipe: LoadedRecipe): RecipeParam[] {
	const query = (recipe.recipe.query ?? {}) as Record<string, unknown>;
	const params = (query.params ?? {}) as Record<string, unknown>;
	const out: RecipeParam[] = [];
	for (const [name, decl] of Object.entries(params)) {
		if (!decl || typeof decl !== 'object') continue;
		const d = decl as Record<string, unknown>;
		const type = typeof d.type === 'string' ? d.type : 'string';
		const param: RecipeParam = {
			name,
			type: normalizeType(type),
			description: typeof d.description === 'string' ? d.description : '',
			defaultValue: d.default,
		};
		if (param.type === 'import-set') {
			param.kind = d.kind === 'mapping' ? 'mapping' : 'framework';
		}
		out.push(param);
	}
	return out;
}

/**
 * `import-set` (SchemaVer 1.19.0): the value is one imported set's minted id,
 * chosen by the user from the sets the vault holds. `kind` says which sets it
 * offers: frameworks (concept notes) or mapping sets (relationship notes).
 */
export type RecipeParamType = 'string' | 'number' | 'boolean' | 'import-set';

export interface RecipeParam {
	name: string;
	type: RecipeParamType;
	/** Only for type `import-set`. */
	kind?: 'framework' | 'mapping';
	description: string;
	defaultValue: unknown;
}

function normalizeType(t: string): RecipeParamType {
	if (t === 'number' || t === 'integer') return 'number';
	if (t === 'boolean') return 'boolean';
	if (t === 'import-set') return 'import-set';
	return 'string';
}
