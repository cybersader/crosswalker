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
import { dirname } from 'node:path';
import ts from 'typescript';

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

/** Matches SheetJS's bundled ESM module (node_modules/xlsx/xlsx.mjs) on any OS. */
export const XLSX_MODULE_FILTER = /[\\/]node_modules[\\/]xlsx[\\/]xlsx\.mjs$/;

function replaceExactlyOnce(source, anchor, replacement, label) {
	const first = source.indexOf(anchor);
	if (first === -1) {
		throw new Error(`[crosswalker slim-xlsx] Missing expected SheetJS anchor (${label}). Review xlsx upgrade before building.`);
	}
	const second = source.indexOf(anchor, first + anchor.length);
	if (second !== -1) {
		throw new Error(`[crosswalker slim-xlsx] Expected unique SheetJS anchor (${label}), found multiple matches. Review xlsx upgrade before building.`);
	}
	return source.slice(0, first) + replacement + source.slice(first + anchor.length);
}

const CFB_START_ANCHOR = 'var CFB = /*#__PURE__*/(function _CFB(){';
const CFB_END_ANCHOR = [
	'exports.find = find;',
	'exports.read = read;',
	'exports.parse = parse;',
	'exports.write = write;',
	'exports.writeFile = write_file;',
	'exports.utils = {',
	'\tcfb_new: cfb_new,',
	'\tcfb_add: cfb_add,',
	'\tcfb_del: cfb_del,',
	'\tcfb_mov: cfb_mov,',
	'\tcfb_gc: cfb_gc,',
	'\tReadShift: ReadShift,',
	'\tCheckField: CheckField,',
	'\tprep_blob: prep_blob,',
	'\tbconcat: bconcat,',
	'\tuse_zlib: use_zlib,',
	'\t_deflateRaw: _deflate,',
	'\t_inflateRaw: _inflate,',
	'\tconsts: consts',
	'};',
	'',
	'return exports;',
	'})();',
].join('\n');

const CFB_READONLY_END = [
	'exports.find = find;',
	'exports.read = read;',
	'exports.parse = parse;',
	'exports.utils = {',
	'\tcfb_new: cfb_new,',
	'\tcfb_add: cfb_add,',
	'\tcfb_gc: cfb_gc,',
	'\tReadShift: ReadShift,',
	'\tCheckField: CheckField,',
	'\tprep_blob: prep_blob,',
	'\tbconcat: bconcat,',
	'\tuse_zlib: use_zlib,',
	'\t_inflateRaw: _inflate,',
	'\tconsts: consts',
	'};',
	'',
	'return exports;',
	'})();',
].join('\n');

// Write-only declarations inside SheetJS's CFB IIFE that esbuild cannot tree-shake
// across the IIFE boundary. Verified unreferenced by any kept CFB read statement.
const CFB_WRITE_ONLY_DECLS = [
	'write_dos_date',
	'_write',
	'write_file',
	'write',
	'write_bits_3',
	'write_bits_1',
	'write_bits_8',
	'write_bits_16',
	'_deflateRaw',
	'write_zip',
	'write_base64_76',
	'write_quoted_printable',
	'write_mad',
	'cfb_del',
	'cfb_mov',
];

const XLSX_UTILS_START = 'var utils/*:any*/ = {';
const XLSX_UTILS_END = '\tconsts: {\n\t\tSHEET_VISIBLE: 0,\n\t\tSHEET_HIDDEN: 1,\n\t\tSHEET_VERY_HIDDEN: 2\n\t}\n};';
const XLSX_EXPORTS_START = 'export const version = XLSX.version;';

function stripCfbWriters(cfbInner) {
	const sf = ts.createSourceFile('cfb.js', cfbInner, ts.ScriptTarget.ES2020, true, ts.ScriptKind.JS);
	if (sf.parseDiagnostics.length > 0) {
		const diag = sf.parseDiagnostics[0];
		throw new Error(`[crosswalker slim-xlsx] Could not parse CFB body: ${ts.flattenDiagnosticMessageText(diag.messageText, '\n')}`);
	}
	const declsByName = new Map();
	for (const st of sf.statements) {
		let name = null;
		if (ts.isFunctionDeclaration(st) && st.name) name = st.name.text;
		else if (ts.isVariableStatement(st) && st.declarationList.declarations.length === 1) {
			name = st.declarationList.declarations[0].name.getText(sf);
		}
		if (name && CFB_WRITE_ONLY_DECLS.includes(name)) {
			if (declsByName.has(name)) {
				throw new Error(`[crosswalker slim-xlsx] Duplicate CFB declaration ${name}. Review xlsx upgrade before building.`);
			}
			declsByName.set(name, { start: st.getStart(sf), end: st.getEnd() });
		}
	}
	for (const name of CFB_WRITE_ONLY_DECLS) {
		if (!declsByName.has(name)) {
			throw new Error(`[crosswalker slim-xlsx] Missing expected CFB write declaration ${name}. Review xlsx upgrade before building.`);
		}
	}
	const removals = [...declsByName.values()].sort((a, b) => b.start - a.start);
	let trimmed = cfbInner;
	for (const { start, end } of removals) {
		trimmed = trimmed.slice(0, start) + trimmed.slice(end);
	}
	// Replace `_deflate` body with a guard since `_deflateRaw` was removed; `use_zlib` stays intact.
	trimmed = replaceExactlyOnce(
		trimmed,
		'function _deflate(data) {\n\tvar buf = new_buf(50+Math.floor(data.length*1.1));\n\tvar off = _deflateRaw(data, buf);\n\treturn buf.slice(0, off);\n}',
		'function _deflate() { throw new Error("Unsupported write deflate"); }',
		'CFB _deflate stub',
	);
	// Verify via AST that no kept identifier reference in CFB still points to a removed declaration.
	const trimmedSf = ts.createSourceFile('cfb-trimmed.js', trimmed, ts.ScriptTarget.ES2020, true, ts.ScriptKind.JS);
	if (trimmedSf.parseDiagnostics.length > 0) {
		const diag = trimmedSf.parseDiagnostics[0];
		throw new Error(`[crosswalker slim-xlsx] Trimmed CFB body failed to parse: ${ts.flattenDiagnosticMessageText(diag.messageText, '\n')}`);
	}
	const removedSet = new Set(CFB_WRITE_ONLY_DECLS);
	const checkRefs = (node) => {
		if (ts.isIdentifier(node) && removedSet.has(node.text)) {
			const parent = node.parent;
			const isPropName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
				|| (ts.isPropertyAssignment(parent) && parent.name === node);
			if (!isPropName) {
				throw new Error(`[crosswalker slim-xlsx] Removed CFB declaration ${node.text} is still referenced. Review xlsx upgrade before building.`);
			}
		}
		ts.forEachChild(node, checkRefs);
	};
	checkRefs(trimmedSf);
	return trimmed;
}

/**
 * Exact, fail-loudly production slimming of SheetJS (`node_modules/xlsx/xlsx.mjs`).
 *
 * Crosswalker only reads spreadsheets (`.xlsx` and `.xls`) via `XLSX.read` and
 * `XLSX.utils.{encode_cell, encode_range, decode_range, sheet_to_json}`. This
 * transform:
 *   1. Narrows exports and `utils` to those read APIs and strips write-only
 *      declarations from the `CFB` IIFE so esbuild shakes all workbook/ZIP/CFB
 *      writers, VBA export helpers and the 11 KB default Office theme XML writer.
 *   2. Stubs parsers for file formats Crosswalker's pickers and importers never
 *      accept (Apple Numbers, OpenDocument ODS/FODS/UOF, Lotus 1-2-3 / Quattro
 *      Pro, dBase DBF, DIF, EtherCalc/SocialCalc, RTF, SYLK, and binary XLSB).
 *
 * Every `.xlsx` and `.xls` path stays intact: OOXML XML workbooks, encrypted
 * OOXML error detection, BIFF2/3/4/5/8 `.xls`, SpreadsheetML 2003 XML, HTML
 * and MHTML tables saved as `.xls`, and CSV/TSV plaintext saved as `.xls`
 * (including files whose first header starts with `ID,` or `ID\t`).
 */
export function slimXlsxModule(source) {
	const normalized = source.replace(/\r\n/g, '\n');

	// 1. Strip write-only declarations inside the CFB IIFE in place, keeping all closures intact.
	const cfbStart = normalized.indexOf(CFB_START_ANCHOR);
	if (cfbStart === -1 || normalized.indexOf(CFB_START_ANCHOR, cfbStart + CFB_START_ANCHOR.length) !== -1) {
		throw new Error('[crosswalker slim-xlsx] Missing or duplicate CFB IIFE start anchor. Review xlsx upgrade before building.');
	}
	const cfbEnd = normalized.indexOf(CFB_END_ANCHOR, cfbStart);
	if (cfbEnd === -1 || normalized.indexOf(CFB_END_ANCHOR, cfbEnd + CFB_END_ANCHOR.length) !== -1) {
		throw new Error('[crosswalker slim-xlsx] Missing or duplicate CFB IIFE end anchor. Review xlsx upgrade before building.');
	}
	const cfbInner = normalized.slice(cfbStart + CFB_START_ANCHOR.length, cfbEnd);
	const slimCfbInner = stripCfbWriters(cfbInner);

	let out = normalized.slice(0, cfbStart + CFB_START_ANCHOR.length)
		+ slimCfbInner
		+ CFB_READONLY_END
		+ normalized.slice(cfbEnd + CFB_END_ANCHOR.length);

	// 2. Narrow `utils` and final module exports to the exact read APIs Crosswalker uses.
	const utilsStart = out.indexOf(XLSX_UTILS_START);
	if (utilsStart === -1 || out.indexOf(XLSX_UTILS_START, utilsStart + XLSX_UTILS_START.length) !== -1) {
		throw new Error('[crosswalker slim-xlsx] Missing or duplicate XLSX utils anchor. Review xlsx upgrade before building.');
	}
	const utilsEnd = out.indexOf(XLSX_UTILS_END, utilsStart);
	if (utilsEnd === -1) {
		throw new Error('[crosswalker slim-xlsx] Missing XLSX utils closing anchor. Review xlsx upgrade before building.');
	}
	out = out.slice(0, utilsStart)
		+ 'var utils = { encode_cell: encode_cell, encode_range: encode_range, decode_range: decode_range, sheet_to_json: sheet_to_json };'
		+ out.slice(utilsEnd + XLSX_UTILS_END.length);

	const exportsStart = out.indexOf(XLSX_EXPORTS_START);
	if (exportsStart === -1 || out.indexOf(XLSX_EXPORTS_START, exportsStart + XLSX_EXPORTS_START.length) !== -1) {
		throw new Error('[crosswalker slim-xlsx] Missing or duplicate XLSX exports tail anchor. Review xlsx upgrade before building.');
	}
	out = `${out.slice(0, exportsStart)}export { readSync as read, utils };\n`;

	// 3. Drop write-only helpers referenced from read code paths Crosswalker never enables.
	const edits = [
		['default theme XML writer', 'if(!data || data.length === 0) data = write_theme();', 'if(!data || data.length === 0) return {};'],
		['VBA project extractor', "if(options.bookVBA && cfb.FullPaths && CFB.find(cfb, '/_VBA_PROJECT_CUR/VBA/dir')) WorkbookP.vbaraw = make_vba_xls(cfb);", ''],
		['PRN writer property', '\t\tfrom_sheet: sheet_to_prn', ''],
		['EtherCalc/SocialCalc reader', 'if(str.slice(0,19) == "socialcalc:version:") return ETH.to_sheet(opts.type == \'string\' ? str : utf8read(str), opts);', 'if(str.slice(0,19) == "socialcalc:version:") throw new Error("This is a SocialCalc file. Save it as .xlsx in your spreadsheet program");'],
		['Apple Numbers reader', 'if(typeof parse_numbers_iwa != "undefined") {', 'if(false) {'],
		['Apple Numbers message', "throw new Error('Unsupported NUMBERS file');", "throw new Error('This is an Apple Numbers file. Save it as .xlsx in your spreadsheet program');"],
		['OpenDocument ODS reader', "if(safegetzipfile(zip, 'META-INF/manifest.xml')) return parse_ods(zip, opts);", "if(safegetzipfile(zip, 'META-INF/manifest.xml')) throw new Error('This is an ODS file. Save it as .xlsx in your spreadsheet program');"],
		['UOC reader', "if(safegetzipfile(zip, 'objectdata.xml')) return parse_ods(zip, opts);", "if(safegetzipfile(zip, 'objectdata.xml')) throw new Error('This is a UOC file. Save it as .xlsx in your spreadsheet program');"],
		['Flat ODS reader', 'if(state.length == 0 && Rn[3] == "document") return parse_fods(str, opts);', 'if(state.length == 0 && Rn[3] == "document") throw new Error("This is an FODS file. Save it as .xlsx in your spreadsheet program");'],
		['UOF reader', 'if(state.length == 0 && Rn[3] == "uof"/*"UOF"*/) return parse_fods(str, opts);', 'if(state.length == 0 && Rn[3] == "uof") throw new Error("This is a UOF file. Save it as .xlsx in your spreadsheet program");'],
		['Lotus 0xFF reader', 'else if(n[1] === 0x00 && n[2] === 0x02 && n[3] === 0x00) return WK_.to_workbook(d, o);', 'else if(n[1] === 0x00 && n[2] === 0x02 && n[3] === 0x00) throw new Error("This is a Lotus file. Save it as .xlsx in your spreadsheet program");'],
		['Lotus 0x00 >=2 reader', 'if(n[2] >= 0x02 && n[3] === 0x00) return WK_.to_workbook(d, o);', 'if(n[2] >= 0x02 && n[3] === 0x00) throw new Error("This is a Lotus file. Save it as .xlsx in your spreadsheet program");'],
		['Lotus 0x00 8|9 reader', 'if(n[2] === 0x00 && (n[3] === 0x08 || n[3] === 0x09)) return WK_.to_workbook(d, o);', 'if(n[2] === 0x00 && (n[3] === 0x08 || n[3] === 0x09)) throw new Error("This is a Lotus file. Save it as .xlsx in your spreadsheet program");'],
		['Quattro Pro 7-8 reader', "else if((_data=CFB.find(cfb, 'PerfectOffice_MAIN')) && _data.content) WorkbookP = WK_.to_workbook(_data.content, (options.type = T, options));", "else if((_data=CFB.find(cfb, 'PerfectOffice_MAIN')) && _data.content) throw new Error('This is a Quattro Pro file. Save it as .xlsx in your spreadsheet program');"],
		['Quattro Pro 9 reader', "else if((_data=CFB.find(cfb, 'NativeContent_MAIN')) && _data.content) WorkbookP = WK_.to_workbook(_data.content, (options.type = T, options));", "else if((_data=CFB.find(cfb, 'NativeContent_MAIN')) && _data.content) throw new Error('This is a Quattro Pro file. Save it as .xlsx in your spreadsheet program');"],
		['DBF magic reader', 'case 0x03: case 0x83: case 0x8B: case 0x8C: return DBF.to_workbook(d, o);', 'case 0x03: case 0x83: case 0x8B: case 0x8C: throw new Error("This is a DBF file. Save it as .xlsx in your spreadsheet program");'],
		['DBF fallback reader', 'if(DBF_SUPPORTED_VERSIONS.indexOf(n[0]) > -1 && n[2] <= 12 && n[3] <= 31) return DBF.to_workbook(d, o);', 'if(DBF_SUPPORTED_VERSIONS.indexOf(n[0]) > -1 && n[2] <= 12 && n[3] <= 31) throw new Error("This is a DBF file. Save it as .xlsx in your spreadsheet program");'],
		['DIF magic reader', 'case 0x54: if(n[1] === 0x41 && n[2] === 0x42 && n[3] === 0x4C) return DIF.to_workbook(d, o); break;', 'case 0x54: if(n[1] === 0x41 && n[2] === 0x42 && n[3] === 0x4C) throw new Error("This is a DIF file. Save it as .xlsx in your spreadsheet program"); break;'],
		// Only reject true SYLK headers (`ID;`); plaintext saved as `.xls` starting with `ID,` or `ID\t` falls through to `read_prn`.
		['SYLK magic reader', 'if(n[1] === 0x44) return read_wb_ID(d, o);', 'if(n[1] === 0x44 && n[2] === 0x3B) throw new Error("This is a SYLK file. Save it as .xlsx in your spreadsheet program");'],
		['RTF magic reader', 'case 0x7B: if(n[1] === 0x5C && n[2] === 0x72 && n[3] === 0x74) return rtf_to_workbook(d, o); break;', 'case 0x7B: if(n[1] === 0x5C && n[2] === 0x72 && n[3] === 0x74) throw new Error("This is an RTF file. Save it as .xlsx in your spreadsheet program"); break;'],
		// XLSB (BIFF12 binary OOXML `.bin` parts) — Crosswalker accepts `.xlsx` and `.xls`, not `.xlsb`.
		['XLSB workbook.bin', 'if(name.slice(-4)===".bin") return parse_wb_bin((data/*:any*/), opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB worksheet.bin', 'if(name.slice(-4)===".bin") return parse_ws_bin((data/*:any*/), opts, idx, rels, wb, themes, styles);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB chartsheet.bin', 'if(name.slice(-4)===".bin") return parse_cs_bin((data/*:any*/), opts, idx, rels, wb, themes, styles);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB macrosheet.bin', 'if(name.slice(-4)===".bin") return parse_ms_bin((data/*:any*/), opts, idx, rels, wb, themes, styles);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB dialogsheet.bin', 'if(name.slice(-4)===".bin") return parse_ds_bin((data/*:any*/), opts, idx, rels, wb, themes, styles);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB styles.bin', 'if(name.slice(-4)===".bin") return parse_sty_bin((data/*:any*/), themes, opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB sharedStrings.bin', 'if(name.slice(-4)===".bin") return parse_sst_bin((data/*:any*/), opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB comments.bin', 'if(name.slice(-4)===".bin") return parse_comments_bin((data/*:any*/), opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB calcChain.bin', 'if(name.slice(-4)===".bin") return parse_cc_bin((data/*:any*/), name, opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB externalLink.bin', 'if(name.slice(-4)===".bin") return parse_xlink_bin((data/*:any*/), rel, name, opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
		['XLSB metadata.bin', 'if(name.slice(-4)===".bin") return parse_xlmeta_bin((data/*:any*/), name, opts);', 'if(name.slice(-4)===".bin") throw new Error("This is an XLSB file. Save it as .xlsx in your spreadsheet program");'],
	];

	for (const [label, anchor, replacement] of edits) {
		out = replaceExactlyOnce(out, anchor, replacement, label);
	}

	return out;
}

/**
 * esbuild plugin for production builds: slim `node_modules/xlsx/xlsx.mjs` to
 * Crosswalker's read-only `.xlsx`/`.xls` surface. Fails the build loudly if any
 * SheetJS anchor changes, and reports via `options.onApplied` so the build can
 * guard against the plugin silently failing to match.
 */
export function createSlimXlsxPlugin(options = {}) {
	return {
		name: 'crosswalker-slim-xlsx',
		setup(build) {
			build.onLoad({ filter: XLSX_MODULE_FILTER }, async (args) => {
				const raw = await readFile(args.path, 'utf8');
				const contents = slimXlsxModule(raw);
				options.onApplied?.({ path: args.path });
				return {
					contents,
					loader: 'js',
					resolveDir: dirname(args.path),
				};
			});
		},
	};
}
