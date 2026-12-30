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

describe('production slim xlsx transform', () => {
	const xlsxMjsPath = join(ROOT, 'node_modules', 'xlsx', 'xlsx.mjs');

	it('only matches node_modules/xlsx/xlsx.mjs', () => {
		const matches = runHelper<boolean[]>(
			'return input.map((path) => helper.XLSX_MODULE_FILTER.test(path));',
			[
				'/repo/node_modules/xlsx/xlsx.mjs',
				'C:\\repo\\node_modules\\xlsx\\xlsx.mjs',
				'/repo/node_modules/xlsx/xlsx.js',
				'/repo/src/import/parsers/xlsx-parser.ts',
			],
		);
		expect(matches).toEqual([true, true, false, false]);
	});

	it('fails loudly if any SheetJS anchor disappears or duplicates', () => {
		const errors = runHelper<string[]>(`
			const src = readFileSync(${JSON.stringify(xlsxMjsPath)}, 'utf8');
			const cases = [
				src.replace('var CFB = /*#__PURE__*/(function _CFB(){', 'var CFB = (function(){'),
				src.replace('var utils/*:any*/ = {', 'var utils = {'),
				src.replace('if(name.slice(-4)===".bin") return parse_wb_bin((data/*:any*/), opts);', ''),
				src.replace('if(typeof parse_numbers_iwa != "undefined") {', ''),
			];
			return cases.map((mutated) => {
				try { helper.slimXlsxModule(mutated); return ''; } catch (e) { return e.message; }
			});
		`);
		for (const msg of errors) expect(msg).toContain('[crosswalker slim-xlsx]');
	});

	it('shrinks the bundled xlsx reader and matches unmodified SheetJS cell-by-cell across every accepted format and edge case', () => {
		const report = runHelper<{
			origBytes: number;
			slimBytes: number;
			checkedCases: number;
			mismatches: string[];
			damagedMismatches: string[];
			unsupportedErrors: Record<string, string>;
		}>(`
			const vm = await import('node:vm');
			const { default: esbuild } = await import('esbuild');
			const { unzipSync, zipSync, strFromU8, strToU8 } = await import('fflate');
			const origXlsx = await import('xlsx');

			const entryCode = "import * as XLSX from 'xlsx'; export { XLSX };";
			const buildOne = async (plugins) => {
				const res = await esbuild.build({
					stdin: { contents: entryCode, resolveDir: ${JSON.stringify(ROOT)}, loader: 'js' },
					bundle: true, write: false, format: 'cjs', target: 'es2020', minify: true, treeShaking: true, plugins,
				});
				return res.outputFiles[0].text;
			};
			const origBundle = await buildOne([]);
			const slimBundle = await buildOne([helper.createSlimXlsxPlugin()]);
			const mod = { exports: {} };
			new vm.Script('(function(exports, require, module){' + slimBundle + '\\n})').runInThisContext()(mod.exports, () => { throw new Error('unexpected require'); }, mod);
			const slimXlsx = mod.exports.XLSX;

			const toU8 = (raw) => raw instanceof Uint8Array ? raw : new Uint8Array(raw);
			const writeBook = (wb, bookType = 'xlsx', bookSST = false) => toU8(origXlsx.write(wb, { type: 'array', bookType, bookSST }));

			// 1. Rich synthetic workbook: dates, times, numbers, percentages, formulas, merged cells, Unicode, hidden & empty sheets
			const richWb = origXlsx.utils.book_new();
			const wsTypes = {
				'!ref': 'A1:H5',
				'!merges': [origXlsx.utils.decode_range('A2:A3')],
				A1: { t: 's', v: 'ID' }, B1: { t: 's', v: 'Code' }, C1: { t: 's', v: 'Amount' },
				D1: { t: 's', v: 'Date' }, E1: { t: 's', v: 'Time' }, F1: { t: 's', v: 'Pct' },
				G1: { t: 's', v: 'Formula' }, H1: { t: 's', v: 'Unicode\\r\\nText' },
				A2: { t: 's', v: 'R-1' }, B2: { t: 's', v: '4.10' }, C2: { t: 'n', v: 1234.5, z: '#,##0.00' },
				D2: { t: 'n', v: 45292, z: 'yyyy-mm-dd' }, E2: { t: 'n', v: 0.5625, z: 'hh:mm:ss' },
				F2: { t: 'n', v: 0.125, z: '0.00%' }, G2: { t: 'n', f: 'SUM(1,2)', v: 3, z: '0.00' },
				H2: { t: 's', v: 'Référence\\nΚωδικός 項目 ✓' },
				B3: { t: 'n', v: 7, z: '000' }, C3: { t: 'n', v: -42.5, z: '0.00' },
				D3: { t: 'n', v: 45351.75, z: 'yyyy-mm-dd hh:mm' }, E3: { t: 'n', v: 0.25, z: 'h:mm AM/PM' },
				F3: { t: 'n', v: 1, z: '0%' }, G3: { t: 's', f: '"AC-"&"01"', v: 'AC-01' },
				H3: { t: 'b', f: 'TRUE()', v: true },
				A4: { t: 's', v: 'R-3' }, B4: { t: 'e', v: 0x07, w: '#DIV/0!' },
				A5: { t: 's', v: 'R-4' }, B5: { t: 's', v: '007' },
			};
			origXlsx.utils.book_append_sheet(richWb, wsTypes, 'Data');
			origXlsx.utils.book_append_sheet(richWb, {}, 'Empty');
			origXlsx.utils.book_append_sheet(richWb, origXlsx.utils.aoa_to_sheet([['k', 'v'], ['a', '1']]), 'Hidden');
			richWb.Workbook = { Sheets: [{ name: 'Data', Hidden: 0 }, { name: 'Empty', Hidden: 0 }, { name: 'Hidden', Hidden: 1 }] };

			// 2. Inline rich-text XML & shared-string rich-text XML in .xlsx
			const inlineRichBytes = (() => {
				const wb = origXlsx.utils.book_new();
				origXlsx.utils.book_append_sheet(wb, origXlsx.utils.aoa_to_sheet([['id', 'desc'], ['RT-1', 'PLACEHOLDER']]), 'Rich');
				const entries = unzipSync(writeBook(wb, 'xlsx', false));
				const sheetXml = strFromU8(entries['xl/worksheets/sheet1.xml']).replace(
					/<c r="B2"[^>]*>.*?<\\/c>/,
					'<c r="B2" t="inlineStr"><is><r><t xml:space="preserve">Bold </t></r><r><rPr><b/></rPr><t>Segment</t></r></is></c>'
				);
				entries['xl/worksheets/sheet1.xml'] = strToU8(sheetXml);
				return zipSync(entries);
			})();
			const sharedRichBytes = (() => {
				const wb = origXlsx.utils.book_new();
				origXlsx.utils.book_append_sheet(wb, origXlsx.utils.aoa_to_sheet([['id', 'desc'], ['SR-1', 'PLACEHOLDER']]), 'SharedRich');
				const entries = unzipSync(writeBook(wb, 'xlsx', true));
				const sstXml = strFromU8(entries['xl/sharedStrings.xml']).replace(
					'<t>PLACEHOLDER</t>',
					'<r><t xml:space="preserve">Part 1 </t></r><r><rPr><i/></rPr><t>Part 2</t></r>'
				);
				entries['xl/sharedStrings.xml'] = strToU8(sstXml);
				return zipSync(entries);
			})();

			const biff5Wb = origXlsx.utils.book_new();
			origXlsx.utils.book_append_sheet(biff5Wb, origXlsx.utils.aoa_to_sheet([['id', 'num', 'txt'], ['B-1', 12.5, 'Hello'], ['B-2', 42, 'World']]), 'Biff5');

			// 3. SpreadsheetML 2003 XML saved as .xls
			const xlmlBytes = strToU8(
				'<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
				+ '<Worksheet ss:Name="Sheet1"><Table><Row><Cell><Data ss:Type="String">ID</Data></Cell><Cell><Data ss:Type="String">Val</Data></Cell></Row>'
				+ '<Row><Cell><Data ss:Type="String">X-1</Data></Cell><Cell><Data ss:Type="Number">42</Data></Cell></Row></Table></Worksheet></Workbook>'
			);
			// 4. HTML table saved as .xls
			const htmlBytes = strToU8('<html><body><table><tr><th>ID</th><th>Title</th></tr><tr><td>H-1</td><td>HTML row</td></tr></table></body></html>');
			// 5. Plaintext CSV starting with "ID," saved as .xls (must NOT trip SYLK check!)
			const idCsvBytes = strToU8('ID,Name\\nC-1,Alpha\\nC-2,Beta\\n');

			const cases = [
				['xlsx-inline', writeBook(richWb, 'xlsx', false)],
				['xlsx-shared', writeBook(richWb, 'xlsx', true)],
				['xlsx-inline-richtext', inlineRichBytes],
				['xlsx-shared-richtext', sharedRichBytes],
				['xls-biff8', writeBook(richWb, 'biff8', false)],
				['xls-biff5', writeBook(biff5Wb, 'biff5', false)],
				['xls-xlml', xlmlBytes],
				['xls-html', htmlBytes],
				['xls-csv-starting-with-ID', idCsvBytes],
			];

			const dumpBook = (lib, bytes) => {
				const wb = lib.read(bytes.slice(), { type: 'array' });
				const out = { SheetNames: wb.SheetNames, Sheets: {} };
				for (const name of wb.SheetNames) {
					const ws = wb.Sheets[name] || {};
					const cells = {};
					for (const [k, v] of Object.entries(ws)) {
						if (k.startsWith('!')) continue;
						cells[k] = { t: v.t, v: v.v, w: v.w };
					}
					out.Sheets[name] = {
						ref: ws['!ref'] ?? null,
						merges: ws['!merges'] ?? null,
						cells,
						aoa: lib.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true }),
						rows: lib.utils.sheet_to_json(ws, { raw: false, defval: '', blankrows: false }),
					};
				}
				return out;
			};

			const mismatches = [];
			for (const [label, bytes] of cases) {
				const a = JSON.stringify(dumpBook(origXlsx, bytes));
				const b = JSON.stringify(dumpBook(slimXlsx, bytes));
				if (a !== b) mismatches.push(label);
			}

			// Damaged files: compare throw/no-throw behavior
			const damaged = [
				['truncated-zip', writeBook(richWb, 'xlsx', false).slice(0, 80)],
				['corrupt-ole', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])],
				['png-magic', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
				['tiff-magic', new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])],
			];
			const damagedMismatches = [];
			for (const [label, bytes] of damaged) {
				let errA = null, errB = null;
				try { origXlsx.read(bytes.slice(), { type: 'array' }); } catch (e) { errA = e.message; }
				try { slimXlsx.read(bytes.slice(), { type: 'array' }); } catch (e) { errB = e.message; }
				if ((errA === null) !== (errB === null)) damagedMismatches.push(label + ':' + errA + '!=' + errB);
			}

			// Unsupported non-Excel formats must fail loudly with clear error
			const unsupported = {
				ods: zipSync({ 'META-INF/manifest.xml': strToU8('<manifest/>') }),
				numbers: zipSync({ 'Index/Document.iwa': new Uint8Array([0, 1, 2]) }),
				xlsb: writeBook(biff5Wb, 'xlsb', false),
				sylk: strToU8('ID;PWXL;N;E\\nC;Y1;X1;K"hi"\\nE\\n'),
				dif: strToU8('TABLE\\r\\n0,1\\r\\n"EXCEL"\\r\\n'),
				rtf: strToU8('{\\\\rtf1\\\\ansi hi}'),
				dbf: new Uint8Array([0x03, 0x1a, 0x01, 0x01, 0, 0, 0, 0]),
				wk1: new Uint8Array([0x00, 0x00, 0x02, 0x00, 0x06, 0x04]),
			};
			const unsupportedErrors = {};
			for (const [label, bytes] of Object.entries(unsupported)) {
				try { slimXlsx.read(bytes, { type: 'array' }); unsupportedErrors[label] = ''; }
				catch (e) { unsupportedErrors[label] = e.message; }
			}

			return {
				origBytes: origBundle.length,
				slimBytes: slimBundle.length,
				checkedCases: cases.length,
				mismatches,
				damagedMismatches,
				unsupportedErrors,
			};
		`);

		expect(report.slimBytes).toBeLessThan(270_000);
		expect(report.origBytes - report.slimBytes).toBeGreaterThan(100_000);
		expect(report.checkedCases).toBe(9);
		expect(report.mismatches).toEqual([]);
		expect(report.damagedMismatches).toEqual([]);
		for (const [fmt, msg] of Object.entries(report.unsupportedErrors)) {
			expect({ fmt, msg }).toEqual({ fmt, msg: expect.stringMatching(/^This is an? .+ file\. Save it as \.xlsx in your spreadsheet program$/) });
		}
	});
});
