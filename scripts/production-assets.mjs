/**
 * Production-only transforms for the three files Obsidian installs.
 *
 * The production build writes the installable plugin to RELEASE_DIR, with the
 * authored root files left untouched:
 *   - main.js: the same bytes as the root build output.
 *   - manifest.json: a copy of the root manifest.
 *   - styles.css: a minified copy of the authored root stylesheet.
 *
 * Bundled JSON schemas lose annotation keywords that no validator reads. The
 * spec/ files themselves never change, and every validation keyword, default,
 * enum, const and property name is kept. Built-in query templates lose their
 * author comment the same way. Import recipes keep theirs, because a set records
 * a digest of the whole recipe file.
 */

import esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';

/** The staged install directory. Size, test-vault, E2E and release steps read it. */
export const RELEASE_DIR = 'dist';
/** The files Obsidian installs, in the order the release lists them. */
export const RELEASE_FILES = ['main.js', 'manifest.json', 'styles.css'];

/**
 * Annotation keywords (JSON Schema 2020-12 meta-data and comments). Ajv does
 * not use them to validate, and Crosswalker never reads them at runtime.
 */
export const SCHEMA_ANNOTATION_KEYWORDS = new Set(['title', 'description', 'examples', '$comment', 'markdownDescription']);

// Keywords whose values are maps from user-chosen names to subschemas. The
// names are data and stay; only the subschemas are walked.
const SCHEMA_MAP_KEYWORDS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas']);
// Keywords whose value is one subschema (or, for draft-07 `items`, an array of them).
const SCHEMA_VALUE_KEYWORDS = new Set([
	'items', 'additionalItems', 'additionalProperties', 'unevaluatedProperties', 'unevaluatedItems',
	'propertyNames', 'contains', 'not', 'if', 'then', 'else', 'contentSchema',
]);
// Keywords whose value is an array of subschemas.
const SCHEMA_ARRAY_KEYWORDS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);

function isObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stripSubschemas(value) {
	return Array.isArray(value) ? value.map(stripSchemaAnnotations) : stripSchemaAnnotations(value);
}

/**
 * Return a copy of a JSON Schema without annotation keywords at schema
 * positions. Values of every other keyword (enum, const, default, required,
 * pattern and so on) are kept by reference and never walked, so data that
 * happens to contain a key named `description` survives. Unknown keywords are
 * kept whole. The input is not modified.
 */
export function stripSchemaAnnotations(schema) {
	if (!isObject(schema)) return schema;
	const out = {};
	for (const [key, value] of Object.entries(schema)) {
		if (SCHEMA_ANNOTATION_KEYWORDS.has(key)) continue;
		if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(value)) {
			out[key] = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, stripSchemaAnnotations(sub)]));
		} else if (key === 'dependencies' && isObject(value)) {
			// Draft-07: each value is a subschema or a list of property names.
			out[key] = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, isObject(sub) ? stripSchemaAnnotations(sub) : sub]));
		} else if (SCHEMA_VALUE_KEYWORDS.has(key)) {
			out[key] = stripSubschemas(value);
		} else if (SCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(value)) {
			out[key] = value.map(stripSchemaAnnotations);
		} else {
			out[key] = value;
		}
	}
	return out;
}

/** Matches the canonical spec schemas (spec/<name>.schema.json) on any OS. */
export const SPEC_SCHEMA_FILTER = /[\\/]spec[\\/][^\\/]+\.schema\.json$/;

/**
 * esbuild plugin for production builds: bundle spec/*.schema.json without
 * annotation keywords. Input paths and the metafile stay the same.
 */
export function createSchemaAnnotationStripPlugin() {
	return {
		name: 'crosswalker-strip-schema-annotations',
		setup(build) {
			build.onLoad({ filter: SPEC_SCHEMA_FILTER }, async (args) => {
				const schema = JSON.parse(await readFile(args.path, 'utf8'));
				return { contents: JSON.stringify(stripSchemaAnnotations(schema)), loader: 'json' };
			});
		},
	};
}

/** Matches the built-in query templates (recipes/v0-1/<name>.json) on any OS. */
export const QUERY_TEMPLATE_FILTER = /[\\/]recipes[\\/]v0-1[\\/][^\\/]+\.json$/;

/** Return a copy of a query template without its top-level author comment. */
export function stripQueryTemplateComment(template) {
	return Object.fromEntries(Object.entries(template).filter(([key]) => key !== '$comment'));
}

/** esbuild plugin for production builds: bundle query templates without author comments. */
export function createQueryTemplateCommentStripPlugin() {
	return {
		name: 'crosswalker-strip-query-template-comments',
		setup(build) {
			build.onLoad({ filter: QUERY_TEMPLATE_FILTER }, async (args) => {
				const template = JSON.parse(await readFile(args.path, 'utf8'));
				return { contents: JSON.stringify(stripQueryTemplateComment(template)), loader: 'json' };
			});
		},
	};
}

// Class names and custom properties in a stylesheet, with comments removed.
function stylesheetNames(css) {
	const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const names = new Set();
	for (const match of code.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) names.add('.' + match[1]);
	for (const match of code.matchAll(/--[\w-]+/g)) names.add(match[0]);
	return names;
}

/**
 * Minify the authored stylesheet for release. No syntax lowering: esbuild only
 * removes whitespace and comments and shortens values. Refuses Style Settings
 * comments, which minification would delete, and fails if any class name or
 * custom property disappears.
 */
export async function minifyStylesheet(css) {
	if (/\/\*\s*@settings\b/.test(css)) {
		throw new Error('styles.css contains a Style Settings @settings comment, which minification would remove. Keep it in the release stylesheet before enabling this.');
	}
	const result = await esbuild.transform(css, { loader: 'css', minify: true, legalComments: 'inline', logLevel: 'silent' });
	if (result.warnings.length > 0) {
		throw new Error(`Minifying styles.css produced warnings: ${result.warnings.map((w) => w.text).join('; ')}`);
	}
	const kept = stylesheetNames(result.code);
	const lost = [...stylesheetNames(css)].filter((name) => !kept.has(name));
	if (lost.length > 0) {
		throw new Error(`Minifying styles.css dropped ${lost.length} names, for example ${lost.slice(0, 5).join(', ')}. Check for empty rules or invalid CSS.`);
	}
	return result.code;
}
