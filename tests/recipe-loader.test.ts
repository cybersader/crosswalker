/**
 * recipe-loader.test.ts — Phase 4a unit tests.
 *
 * Verifies the recipe loader's shipped-recipes inventory + the
 * `buildLoadedRecipe` projection + `getRecipeParams` extraction. Includes a
 * mock vault with custom, invalid and unreadable files.
 *
 * NOTE: The Jest config maps `obsidian` → `tests/__mocks__/obsidian.ts`, so
 * the actual recipe-loader import + validation runs against the mocked
 * Obsidian API.
 */

import {
	buildLoadedRecipe,
	getRecipeParams,
	loadAllRecipes,
	type LoadedRecipe,
} from '../src/views/recipe-loader';
import * as validator from '../src/validation/validator';
import { TFile, TFolder, Vault } from 'obsidian';
import { getRecipeTemplate } from '../src/views/recipe-templates';
import { loadAllRecipes as loadFixturesFromDisk, loadRecipe } from './helpers/recipe-fixtures';

// Initialize AJV once for the whole suite
beforeAll(() => {
	validator.initValidator();
});

// ---------------------------------------------------------------------------
// Fixtures helper — sanity check
// ---------------------------------------------------------------------------

describe('recipe-fixtures helper', () => {
	it('loads all 6 reference recipes from disk, including non-Bases examples', () => {
		const all = loadFixturesFromDisk();
		const ids = Object.keys(all).sort();
		expect(ids).toContain('nist-csf-coverage-matrix');
		expect(ids).toContain('nist-csf-to-mitre-coverage');
		expect(ids.length).toBeGreaterThanOrEqual(6);
	});

	it('loadRecipe(id) returns the right recipe', () => {
		const r = loadRecipe<{ query: { shape: string } }>('nist-csf-coverage-matrix');
		expect(r.query.shape).toBe('pivot');
	});

	it('loadRecipe throws for unknown ID with helpful message', () => {
		expect(() => loadRecipe('not-a-real-recipe')).toThrow(/Available:/);
	});
});

// ---------------------------------------------------------------------------
// buildLoadedRecipe — pure projection
// ---------------------------------------------------------------------------

describe('buildLoadedRecipe', () => {
	it('extracts title + description + shape from query block', () => {
		const json = {
			recipe: 'test-rec',
			query: {
				title: 'Test Title',
				description: 'Test description',
				shape: 'pivot',
			},
		};
		const r = buildLoadedRecipe(json, 'shipped', 'shipped:test-rec');
		expect(r.id).toBe('test-rec');
		expect(r.title).toBe('Test Title');
		expect(r.description).toBe('Test description');
		expect(r.shape).toBe('pivot');
		expect(r.source).toBe('shipped');
		expect(r.originPath).toBe('shipped:test-rec');
	});

	it('falls back to recipe ID when query.title is missing', () => {
		const json = { recipe: 'no-title-rec', query: { shape: 'list' } };
		const r = buildLoadedRecipe(json, 'shipped', 'shipped:no-title-rec');
		expect(r.title).toBe('no-title-rec');
		expect(r.description).toBe('');
	});

	it('passes through unknown shapes (commitment #5 — runtime-agnostic dispatch)', () => {
		const json = {
			recipe: 'future-shape-rec',
			query: { shape: 'cards-v2-future' as string },
		};
		const r = buildLoadedRecipe(json, 'user', '_crosswalker/recipes/future.json');
		// Loader does NOT validate shape against a closed enum — it just passes the string through.
		// The picker is responsible for rendering "unknown shape" gracefully.
		expect(r.shape).toBe('cards-v2-future');
	});

	it('reports shape="unknown" only when JSON literally has no query.shape', () => {
		const json = { recipe: 'no-shape-rec' };
		const r = buildLoadedRecipe(json, 'shipped', 'shipped:no-shape-rec');
		expect(r.shape).toBe('unknown');
	});
});

// ---------------------------------------------------------------------------
// getRecipeParams — extract picker-visible params
// ---------------------------------------------------------------------------

describe('getRecipeParams', () => {
	it('extracts params from a real shipped recipe', () => {
		const json = loadRecipe('nist-csf-coverage-matrix');
		const loaded = buildLoadedRecipe(json as Record<string, unknown>, 'shipped', 'shipped:nist-csf-coverage-matrix');
		const params = getRecipeParams(loaded);
		expect(params.length).toBeGreaterThan(0);
		const conf = params.find((p) => p.name === 'confidence_threshold');
		expect(conf).toBeDefined();
		expect(conf?.type).toBe('number');
		expect(conf?.defaultValue).toBe(0.7);
	});

	it('returns empty array when recipe has no params block', () => {
		const r: LoadedRecipe = buildLoadedRecipe(
			{ recipe: 'no-params', query: { shape: 'table' } },
			'shipped',
			'shipped:no-params',
		);
		expect(getRecipeParams(r)).toEqual([]);
	});

	it('coerces JSON Schema type names to widget types (integer → number)', () => {
		const r: LoadedRecipe = buildLoadedRecipe(
			{
				recipe: 'int-param',
				query: {
					shape: 'pivot',
					params: {
						depth: { type: 'integer', default: 3, description: 'Max depth' },
					},
				},
			},
			'shipped',
			'shipped:int-param',
		);
		const params = getRecipeParams(r);
		expect(params[0].type).toBe('number');
	});

	it('coerces unknown types to string (graceful fallback)', () => {
		const r: LoadedRecipe = buildLoadedRecipe(
			{
				recipe: 'weird-type',
				query: {
					shape: 'pivot',
					params: {
						field: { type: 'date-time-future', default: '', description: '' },
					},
				},
			},
			'shipped',
			'shipped:weird-type',
		);
		const params = getRecipeParams(r);
		expect(params[0].type).toBe('string');
	});

	it('handles boolean params correctly', () => {
		const r: LoadedRecipe = buildLoadedRecipe(
			{
				recipe: 'bool-param',
				query: {
					shape: 'pivot',
					params: {
						heatmap: { type: 'boolean', default: true, description: 'Toggle heatmap' },
					},
				},
			},
			'shipped',
			'shipped:bool-param',
		);
		const params = getRecipeParams(r);
		expect(params[0].type).toBe('boolean');
		expect(params[0].defaultValue).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// loadAllRecipes — shipped catalog inventory + validation
// ---------------------------------------------------------------------------

function loadVaultRecipes(files: Record<string, string | Error>, debug?: Parameters<typeof loadAllRecipes>[2]) {
	const vault = new Vault();
	const folder = new TFolder('_crosswalker/recipes');
	folder.children = Object.keys(files).map(name => Object.assign(new TFile(`${folder.path}/${name}`), { name }));
	(vault.getAbstractFileByPath as jest.Mock).mockReturnValue(folder);
	(vault.read as jest.Mock).mockImplementation(async (file: TFile) => {
		const content = files[file.name];
		if (content instanceof Error) throw content;
		return content;
	});
	return loadAllRecipes({ vault } as never, 'A', debug);
}

describe('loadAllRecipes — shipped catalog', () => {
	const mockApp = {
		vault: new Vault(),
	} as never;

	it('offers the evidence query with one control and a native fallback', async () => {
		const { recipes } = await loadAllRecipes(mockApp, 'A');
		const evidence = recipes.find(r => r.title === 'Evidence for a control');
		expect(evidence?.id).toBe('evidence-for-control');
		expect(getRecipeParams(evidence!).map(p => p.name)).toEqual(['control']);
		const template = getRecipeTemplate(evidence!.id)!;
		expect(template).toContain('subject_curie == "{{control}}"');
		expect(template).toContain('type: crosswalker-evidence');
		expect(template).toContain('type: table');
		expect(template).not.toContain('status ==');
	});

	it('ships every Bases reference recipe and only recipes with a template', async () => {
		const result = await loadAllRecipes(mockApp, 'A');
		expect(result.errors).toEqual([]);
		const bases = Object.entries(loadFixturesFromDisk()).filter(([, json]) =>
			(json as { query: { output: { target: string } } }).query.output.target === 'bases');
		expect(result.recipes.map(r => r.id).sort()).toEqual(bases.map(([id]) => id).sort());
		for (const r of result.recipes) expect(getRecipeTemplate(r.id)).toContain('views:');
	});

	it('separates custom files, including a matching built-in ID, from the configurable recipes', async () => {
		const json = loadRecipe<Record<string, unknown>>('nist-csf-coverage-matrix');
		const result = await loadVaultRecipes({
			'custom.json': JSON.stringify({ ...json, recipe: 'custom' }),
			'collision.json': JSON.stringify(json),
		});
		expect(result.recipes.filter(r => r.source === 'user')).toEqual([]);
		expect(result.recipes.filter(r => r.id === json.recipe)).toHaveLength(1);
		expect(result.errors.map(e => e.originPath)).toEqual(['_crosswalker/recipes/custom.json', '_crosswalker/recipes/collision.json']);
		expect(result.errors[0].error).toBe('“Mapping coverage matrix” is a custom recipe. The picker can apply only built-in queries.');
		expect(result.errors[1].error).toBe('“Mapping coverage matrix” reuses a built-in ID. Use the built-in “Mapping coverage matrix” in this list instead; a copy in your vault is not applied.');
	});

	it('logs read, parse and validation exceptions without showing them in the picker', async () => {
		const debug = { warn: jest.fn(), info: jest.fn() };
		const validate = validator.validateRecipe;
		const spy = jest.spyOn(validator, 'validateRecipe').mockImplementation((json, style) => {
			if (json === 'fail') throw new Error('check exception');
			return validate(json, style);
		});
		try {
			const result = await loadVaultRecipes({ 'read.json': new Error('read exception'), 'parse.json': '{', 'check.json': '"fail"' }, debug as never);
			expect(result.errors.map(e => e.error)).toEqual([expect.stringMatching(/read this file/), expect.stringMatching(/valid JSON/), expect.stringMatching(/check this recipe/)]);
			expect(JSON.stringify(result.errors)).not.toContain('exception');
			expect(debug.warn.mock.calls.map(([category, event, , data]) => [category, event, data.originPath, data.error])).toEqual([
				['view', 'recipe-parse-failed', '_crosswalker/recipes/read.json', 'read exception'],
				['view', 'recipe-parse-failed', '_crosswalker/recipes/parse.json', expect.stringMatching(/.+/)],
				['view', 'recipe-parse-failed', '_crosswalker/recipes/check.json', 'check exception'],
			]);
		} finally {
			spy.mockRestore();
		}
	});

	it('explains every unreadable, malformed or invalid vault file in plain words', async () => {
		const json = loadRecipe<Record<string, unknown>>('nist-csf-coverage-matrix');
		const result = await loadVaultRecipes({
			'unreadable.json': new Error('EACCES: private details'),
			'broken.json': '{',
			'missing.json': '{}',
			'null.json': 'null',
			'shape.json': JSON.stringify({ ...json, query: { shape: 'cube', primitives: {} } }),
			'pivot.json': JSON.stringify({ ...json, query: { shape: 'pivot', primitives: {} } }),
			'notes.txt': 'ignored',
		});
		expect(result.errors.map(e => e.error)).toEqual([
			expect.stringMatching(/read.*check/i), expect.stringMatching(/invalid JSON|not valid JSON/i),
			expect.stringMatching(/missing.*recipe/i), expect.stringMatching(/object/i),
			expect.stringMatching(/shape.*pivot/i), expect.stringMatching(/missing.*(rows|cols|cell)/i),
		]);
		expect(JSON.stringify(result.errors)).not.toMatch(/EACCES|private details|oneOf|must match|schema|Unexpected token/);
	});

	it('shipped catalog includes the new cross-domain mitre-coverage recipe (Phase 4a)', async () => {
		const result = await loadAllRecipes(mockApp, 'A');
		const ids = result.recipes.map((r) => r.id);
		expect(ids).toContain('nist-csf-to-mitre-coverage');
	});

	it('sorts shipped recipes first, then user', async () => {
		const result = await loadAllRecipes(mockApp, 'A');
		let sawUser = false;
		for (const r of result.recipes) {
			if (r.source === 'user') sawUser = true;
			else if (sawUser) {
				throw new Error('shipped recipe appeared after user — sort order broken');
			}
		}
		// passes either way (with or without user recipes; just enforces order)
	});

	it('validates against both schema styles A and B (recipes survive style switch)', async () => {
		const a = await loadAllRecipes(mockApp, 'A');
		const b = await loadAllRecipes(mockApp, 'B');
		expect(a.errors.filter((e) => e.source === 'shipped')).toEqual([]);
		expect(b.errors.filter((e) => e.source === 'shipped')).toEqual([]);
		expect(a.recipes.length).toBe(b.recipes.length);
	});
});
