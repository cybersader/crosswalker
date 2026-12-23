/**
 * Spec validators compile on first use, not at import or plugin load
 * (CW-H4 / B3). The style-B recipe variant compiles only when a caller asks
 * for it, which today is the invalid-recipe explanation in recipe-loader.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type ValidatorModule = typeof import('../src/validation/validator');
type CompiledSchema = { $id?: string; $defs?: { query_block?: { allOf?: Array<{ $ref?: string }> } } };

const TIER1_ID = 'https://crosswalker.dev/spec/tier1.schema.json';
const RECIPE_ID = 'https://crosswalker.dev/spec/recipe.schema.json';

// Load a fresh validator module (and Ajv) and count which schemas Ajv compiles.
function loadFresh(): { validator: ValidatorModule; compiled: () => string[]; restore: () => void } {
	let validator!: ValidatorModule;
	let spy!: jest.SpyInstance;
	jest.isolateModules(() => {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const Ajv2020 = require('ajv/dist/2020').default as { prototype: { compile: (schema: unknown) => unknown } };
		spy = jest.spyOn(Ajv2020.prototype, 'compile');
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		validator = require('../src/validation/validator') as ValidatorModule;
	});
	const compiled = () => spy.mock.calls.map(([schema]) => {
		const s = schema as CompiledSchema;
		if (s.$id === TIER1_ID) return 'tier1';
		if (s.$id === RECIPE_ID) return 'recipe-A';
		if (s.$id === undefined && s.$defs?.query_block?.allOf?.[0]?.$ref === '#/$defs/ShapeDispatchB') return 'recipe-B';
		return 'other';
	});
	return { validator, compiled, restore: () => spy.mockRestore() };
}

const recipe = JSON.parse(readFileSync(join(__dirname, '..', 'recipes', 'import', 'nist-csf-2.json'), 'utf8')) as unknown;

it('compiles nothing when the validator module is imported', () => {
	const { compiled, restore } = loadFresh();
	try {
		expect(compiled()).toEqual([]);
	} finally {
		restore();
	}
});

it('compiles each validator once, on first use, and style B only when asked', () => {
	const { validator, compiled, restore } = loadFresh();
	try {
		expect(validator.validateRecipe(recipe).valid).toBe(true);
		expect(compiled()).toEqual(['recipe-A']);

		validator.validateTier1Frontmatter({ curie: 'not a curie' });
		validator.validateTier1Frontmatter({ curie: 'still not' });
		validator.validateRecipe({});
		expect(compiled()).toEqual(['recipe-A', 'tier1']);

		const invalid = validator.validateRecipe({}, 'B');
		expect(invalid.valid).toBe(false);
		validator.validateRecipe({}, 'B');
		expect(compiled()).toEqual(['recipe-A', 'tier1', 'recipe-B']);

		validator.initValidator();
		expect(compiled()).toEqual(['recipe-A', 'tier1', 'recipe-B']);
	} finally {
		restore();
	}
});

it('initValidator still compiles every validator up front', () => {
	const { validator, compiled, restore } = loadFresh();
	try {
		validator.initValidator();
		expect(compiled().sort()).toEqual(['recipe-A', 'recipe-B', 'tier1']);
	} finally {
		restore();
	}
});

it('plugin load does not compile spec validators', () => {
	const source = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8');
	expect(source).not.toMatch(/\binitValidator\b/);
});
