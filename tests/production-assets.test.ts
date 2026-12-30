/** @jest-environment node */
/**
 * Production-only asset transforms (scripts/production-assets.mjs):
 * - bundled spec schemas lose annotation keywords only, and validate exactly
 *   like the source files;
 * - the release stylesheet is minified without losing names, and the authored
 *   stylesheet is never the output.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020';
import type { AnySchema } from 'ajv';
import addFormats from 'ajv-formats';

const ROOT = resolve(__dirname, '..');
const HELPER_URL = pathToFileURL(join(ROOT, 'scripts', 'production-assets.mjs')).href;
const SCHEMAS = ['tier1', 'recipe', 'execution-record', 'package-manifest', 'stack'] as const;
const ANNOTATIONS = new Set(['title', 'description', 'examples', '$comment', 'markdownDescription']);
const NAME_MAPS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// Run the helper under Node's native ESM loader, like the SQLite build tests.
// Input goes through stdin: one argument may not exceed 128 KiB on Linux.
function runHelper<T>(body: string, input: unknown = null): T {
	const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
		import { readFileSync } from 'node:fs';
		import * as helper from ${JSON.stringify(HELPER_URL)};
		const input = JSON.parse(readFileSync(0, 'utf8'));
		const output = await (async () => { ${body} })();
		process.stdout.write(JSON.stringify(output));
	`], { cwd: ROOT, input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 30_000 });
	if (result.status !== 0) throw new Error(`production-assets helper failed: ${result.stderr}`);
	return JSON.parse(result.stdout) as T;
}

const readJson = (path: string): Json => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
const originals = Object.fromEntries(SCHEMAS.map((name) => [name, readJson(`spec/${name}.schema.json`)])) as Record<string, Json>;
const stripped = runHelper<Record<string, Json>>(
	'return Object.fromEntries(Object.entries(input).map(([name, schema]) => [name, helper.stripSchemaAnnotations(schema)]));',
	originals,
);

// Where a value sits: a schema, a map from names to schemas, or plain data.
type Role = 'schema' | 'names' | 'data';
const SUBSCHEMA_KEYWORDS = new Set([
	'items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems', 'propertyNames',
	'contains', 'not', 'if', 'then', 'else', 'contentSchema', 'allOf', 'anyOf', 'oneOf', 'prefixItems',
]);
function childRole(role: Role, key: string, value: Json): Role {
	if (role === 'names') return Array.isArray(value) ? 'data' : 'schema';
	if (role === 'data') return 'data';
	if (NAME_MAPS.has(key)) return 'names';
	return SUBSCHEMA_KEYWORDS.has(key) ? 'schema' : 'data';
}

/**
 * Every value in `after` equals the same path in `before`, and every key that
 * disappeared is an annotation keyword of a schema (never a property or
 * definition name, and never inside data such as enum, const or default).
 */
function removedPaths(before: Json, after: Json, role: Role = 'schema', path: string[] = []): string[] {
	if (Array.isArray(before)) {
		expect(Array.isArray(after) && after.length === before.length).toBe(true);
		return before.flatMap((item, i) => removedPaths(item, (after as Json[])[i], role, [...path, String(i)]));
	}
	if (before === null || typeof before !== 'object') {
		expect(after).toEqual(before);
		return [];
	}
	expect(after !== null && typeof after === 'object' && !Array.isArray(after)).toBe(true);
	const out = after as Record<string, Json>;
	const removed: string[] = [];
	for (const [key, value] of Object.entries(before)) {
		if (!(key in out)) {
			if (role !== 'schema' || !ANNOTATIONS.has(key)) {
				throw new Error(`Non-annotation key removed at /${[...path, key].join('/')}`);
			}
			removed.push([...path, key].join('/'));
			continue;
		}
		removed.push(...removedPaths(value, out[key], childRole(role, key, value), [...path, key]));
	}
	expect(Object.keys(out).every((key) => key in before)).toBe(true);
	return removed;
}

describe('bundled schema annotation stripping', () => {
	it.each(SCHEMAS)('%s keeps every validation keyword, value and name and only drops annotations', (name) => {
		const removed = removedPaths(originals[name], stripped[name]);
		expect(removed.length).toBeGreaterThan(0);
		expect(JSON.stringify(stripped[name]).length).toBeLessThan(JSON.stringify(originals[name]).length);
	});

	it('keeps data that looks like annotations and walks every subschema position', () => {
		const fixture = {
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			$id: 'https://example.test/fixture.schema.json',
			title: 'drop', description: 'drop', $comment: 'drop',
			type: 'object',
			required: ['title', 'description'],
			properties: {
				title: { type: 'string', description: 'drop', default: 'kept default', examples: ['drop'] },
				description: { const: { description: 'data stays', title: 'data stays' } },
				examples: { enum: [{ title: 'data stays' }], markdownDescription: 'drop' },
			},
			patternProperties: { '^x-': { title: 'drop', type: 'number' } },
			$defs: { description: { type: 'string', $comment: 'drop' } },
			allOf: [{ if: { description: 'drop', properties: { a: { const: 1 } } }, then: { title: 'drop', required: ['a'] }, else: { not: { description: 'drop' } } }],
			items: [{ title: 'drop' }, true],
			additionalProperties: { description: 'drop', type: 'string' },
			dependencies: { a: ['title'], b: { description: 'drop', required: ['a'] } },
			'x-unknown': { description: 'unknown keywords stay whole' },
		};
		const input = JSON.parse(JSON.stringify(fixture));
		const result = runHelper<{ out: Json; input: Json }>('return { out: helper.stripSchemaAnnotations(input), input };', input);
		expect(result.input).toEqual(fixture);
		expect(result.out).toEqual({
			$schema: 'https://json-schema.org/draft/2020-12/schema',
			$id: 'https://example.test/fixture.schema.json',
			type: 'object',
			required: ['title', 'description'],
			properties: {
				title: { type: 'string', default: 'kept default' },
				description: { const: { description: 'data stays', title: 'data stays' } },
				examples: { enum: [{ title: 'data stays' }] },
			},
			patternProperties: { '^x-': { type: 'number' } },
			$defs: { description: { type: 'string' } },
			allOf: [{ if: { properties: { a: { const: 1 } } }, then: { required: ['a'] }, else: { not: {} } }],
			items: [{}, true],
			additionalProperties: { type: 'string' },
			dependencies: { a: ['title'], b: { required: ['a'] } },
			'x-unknown': { description: 'unknown keywords stay whole' },
		});
	});

	it('keeps the schema values the plugin reads at runtime', () => {
		const get = (value: Json, path: string[]) => path.reduce<Json>((node, key) => (node as Record<string, Json>)[key], value);
		for (const [name, path] of [
			['tier1', ['$defs', 'curie', 'pattern']],
			['tier1', ['$defs', 'crosswalk_edge_frontmatter', 'properties', 'predicate_id', 'enum']],
			['stack', ['$defs', 'step', 'properties', 'kind', 'enum']],
		] as const) {
			expect(get(stripped[name], [...path])).toEqual(get(originals[name], [...path]));
			expect(get(stripped[name], [...path])).toBeTruthy();
		}
	});

	it('only targets the canonical spec schemas', () => {
		const matches = runHelper<boolean[]>('return input.map((path) => helper.SPEC_SCHEMA_FILTER.test(path));', [
			'/repo/spec/tier1.schema.json', 'C:\\repo\\spec\\recipe.schema.json',
			'/repo/recipes/import/nist-csf-2.json', '/repo/spec/conformance/source-expressions.json', '/repo/manifest.json',
		]);
		expect(matches).toEqual([true, true, false, false, false]);
	});
});

describe('stripped schemas validate exactly like the source schemas', () => {
	const walk = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true })
		.flatMap((entry) => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
	// eslint-disable-next-line @typescript-eslint/no-var-requires
	const yaml = require('js-yaml') as { load: (s: string) => unknown };
	const frontmatter = walk('tools/golden').filter((file) => file.endsWith('.md')).flatMap((file) => {
		const block = readFileSync(join(ROOT, file), 'utf8').match(/^---\n([\s\S]*?)\n---/);
		return block ? [yaml.load(block[1])] : [];
	});
	const recipes = walk('recipes').filter((file) => file.endsWith('.json')).map((file) => readJson(file));
	// Break each case in a few different ways so the error lists are compared too.
	const broken = (value: unknown) => {
		const copy = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
		copy.unexpected_field = 1;
		for (const key of Object.keys(copy).slice(0, 2)) copy[key] = 12345;
		return copy;
	};
	const compile = (schema: Json) => {
		const ajv = new Ajv2020({ allErrors: true, strict: false, useDefaults: false });
		addFormats(ajv);
		return ajv.compile(schema as unknown as AnySchema);
	};

	it.each([
		['tier1', () => frontmatter],
		['recipe', () => recipes],
	] as const)('%s gives the same verdicts and errors', (name, corpus) => {
		const cases = corpus();
		expect(cases.length).toBeGreaterThan(5);
		const source = compile(originals[name]);
		const bundled = compile(stripped[name]);
		let valid = 0;
		for (const value of [...cases, ...cases.map(broken)]) {
			const verdict = source(value);
			if (verdict) valid++;
			expect(bundled(value)).toBe(verdict);
			expect(bundled.errors ?? null).toEqual(source.errors ?? null);
		}
		expect(valid).toBeGreaterThanOrEqual(cases.length);
	});

	it('still compiles every stripped schema, including the stack schema under strict mode', () => {
		for (const name of SCHEMAS) expect(() => compile(stripped[name])).not.toThrow();
		expect(() => new Ajv2020().compile(stripped.stack as unknown as AnySchema)).not.toThrow();
	});
});

describe('release stylesheet', () => {
	const authored = readFileSync(join(ROOT, 'styles.css'), 'utf8');

	it('minifies the authored stylesheet without losing class names or custom properties', () => {
		const minified = runHelper<string>('return helper.minifyStylesheet(input);', authored);
		expect(minified.length).toBeLessThan(authored.length * 0.9);
		const names = (css: string) => new Set(css.replace(/\/\*[\s\S]*?\*\//g, '').match(/\.-?[_a-zA-Z][\w-]*|--[\w-]+/g));
		const kept = names(minified);
		expect([...names(authored)].filter((name) => !kept.has(name))).toEqual([]);
	});

	it('refuses Style Settings comments and CSS that would lose names', () => {
		const errors = runHelper<string[]>(`
			const out = [];
			for (const css of input) {
				try { await helper.minifyStylesheet(css); out.push(''); } catch (error) { out.push(error.message); }
			}
			return out;
		`, ['/* @settings\nname: x\n*/ .a { color: red; }', '.kept { color: red; } .gone {}', '.ok { color: red; }']);
		expect(errors[0]).toContain('@settings');
		expect(errors[1]).toContain('.gone');
		expect(errors[2]).toBe('');
	});

	it('stages the install files in their own directory so the authored stylesheet is never overwritten', () => {
		const staging = runHelper<{ dir: string; files: string[] }>('return { dir: helper.RELEASE_DIR, files: helper.RELEASE_FILES };');
		expect(staging.files).toEqual(['main.js', 'manifest.json', 'styles.css']);
		expect(staging.dir).not.toMatch(/^\.?\/?$/);
		const config = readFileSync(join(ROOT, 'esbuild.config.mjs'), 'utf8');
		expect(config).not.toMatch(/writeFileSync\(\s*["']styles\.css["']/);
	});
});

describe('bundled query templates', () => {
	it('lose only their author comment', () => {
		const files = readdirSync(join(ROOT, 'recipes', 'v0-1')).filter((name) => name.endsWith('.json'));
		const before = Object.fromEntries(files.map((name) => [name, readJson(`recipes/v0-1/${name}`)])) as Record<string, { [key: string]: Json }>;
		const after = runHelper<Record<string, Json>>(
			'return Object.fromEntries(Object.entries(input).map(([name, template]) => [name, helper.stripQueryTemplateComment(template)]));',
			before,
		);
		expect(files.some((name) => '$comment' in before[name])).toBe(true);
		for (const name of files) {
			const { $comment: _comment, ...rest } = before[name];
			expect(after[name]).toEqual(rest);
		}
	});

	it('are the only recipes the release build changes', () => {
		const matches = runHelper<boolean[]>(
			'return input.map((path) => helper.QUERY_TEMPLATE_FILTER.test(path));',
			['/repo/recipes/v0-1/list-view.json', 'C:\\repo\\recipes\\v0-1\\list-view.json', '/repo/recipes/import/nist-csf-2.json', '/repo/recipes/starter/evidence-junction-notes.json'],
		);
		expect(matches).toEqual([true, true, false, false]);
	});
});
