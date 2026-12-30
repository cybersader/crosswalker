import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, basename, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import esbuild from 'esbuild';
import ts from 'typescript';

export const SQLITE_WASM_VIRTUAL_ID = 'virtual:sqlite3-wasm-base64';
export const SQLITE_MJS_VIRTUAL_ID = 'virtual:sqlite3-mjs-text';
export const TIER2_WORKER_VIRTUAL_ID = 'virtual:tier2-worker-text';
/** Sentinel the worker program carries (its protocol id); the verifier requires it. */
export const TIER2_WORKER_SENTINEL = 'cw-tier2-worker-v1';
const DEFAULT_WORKER_SOURCE = resolve(dirname(fileURLToPath(import.meta.url)), '../src/tier2/worker-source.ts');
const WORKER_NAMESPACE = 'crosswalker-tier2-worker-text';

const WASM_NAMESPACE = 'crosswalker-sqlite-wasm-base64';
const MJS_NAMESPACE = 'crosswalker-sqlite-mjs-text';
const ASSET_KINDS = ['wasm-base64', 'mjs-text'];

function sha256(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

function fail(message) {
	throw new Error(`[crosswalker sqlite verify] ${message}`);
}

/** Resolve the lockfile-installed package through its exported package.json. */
export function resolveSqlitePackageAssets() {
	const require = createRequire(import.meta.url);
	let packageJsonPath;
	try {
		packageJsonPath = require.resolve('@sqlite.org/sqlite-wasm/package.json');
	} catch (error) {
		throw new Error(
			'[crosswalker sqlite build] Could not resolve @sqlite.org/sqlite-wasm/package.json. '
			+ 'Restore dependencies with bun install --frozen-lockfile and rebuild. '
			+ `(${error instanceof Error ? error.message : String(error)})`,
		);
	}
	const packageDirectory = dirname(packageJsonPath);
	const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
	return {
		packageJsonPath,
		packageDirectory,
		packageVersion: String(packageJson.version ?? '(unknown)'),
		wasmPath: resolve(packageDirectory, 'dist/sqlite3.wasm'),
		mjsPath: resolve(packageDirectory, 'dist/index.mjs'),
	};
}

function readRequiredAsset(path, label) {
	try {
		return readFileSync(path);
	} catch (error) {
		throw new Error(
			`[crosswalker sqlite build] Could not read installed ${label} at ${path}. `
			+ 'Restore dependencies with bun install --frozen-lockfile and rebuild. '
			+ `(${error instanceof Error ? error.message : String(error)})`,
		);
	}
}

/**
 * Deterministically gzip-compress sqlite3.wasm at level 9 with fixed RFC 1952
 * MTIME (0) and OS (255 = unknown) header bytes so builds across hosts are
 * byte-identical. memLevel 7 packs this file about 670 bytes smaller than the
 * default 8 (399,628 against 400,297, measured 2026-12-29).
 */
export function compressSqliteWasm(wasmBytes) {
	const compressed = Buffer.from(gzipSync(wasmBytes, { level: 9, memLevel: 7 }));
	compressed[4] = 0;
	compressed[5] = 0;
	compressed[6] = 0;
	compressed[7] = 0;
	compressed[9] = 0xff;
	return compressed;
}

const SQLITE_PROMISER_START = '//#region src/bin/sqlite3-worker1-promiser.mjs';
const SQLITE_PROMISER_END = '//#endregion';
const SQLITE_EXPORT_ANCHOR = 'export { sqlite3_bundler_friendly_default as default, sqlite3_worker1_promiser_default as sqlite3Worker1Promiser };';
const SQLITE_EXPORT_TRIMMED = 'export { sqlite3_bundler_friendly_default as default };';

const SQLITE_DROPPED_INITIALIZERS = [
	['worker1-api', 'sqlite3.initWorker1API = function()'],
	['vtab-api', 'sqlite3.vtab = vtab;'],
	['kvvfs-vfs', 'sqlite3.config.disable?.vfs?.kvvfs'],
	['opfs-proxy-vfs', 'opfs-async-proxy'],
	['opfs-install', 'const installOpfsVfs = async function'],
	['opfs-wl-install', 'const installOpfsWlVfs = async function'],
];

const SQLITE_KEPT_INITIALIZERS = [
	['version', 'sqlite3.version ='],
	['capi-wasm', 'globalThis.WhWasmUtilInstaller(wasm)'],
	['oo1', 'sqlite3.oo1 ='],
	['vfs', 'sqlite3.vfs = vfs;'],
	['opfs-sahpool', 'sqlite3.installOpfsSAHPoolVfs = async function'],
];

/**
 * Remove unused optional subsystems from `@sqlite.org/sqlite-wasm/dist/index.mjs`
 * before minification: the built-in Worker1 promiser and Worker1 API (Crosswalker
 * runs its own worker in `src/tier2/worker-source.ts`), JS virtual-table helpers
 * (`sqlite3.vtab`), `kvvfs`, and the COOP/COEP `opfs` / `opfs-wl` VFS layers
 * (Crosswalker uses `opfs-sahpool` plus `:memory:` fallback).
 *
 * Uses TypeScript's AST parser to locate exact `sqlite3ApiBootstrap.initializers.push`
 * statements and fails loudly if any expected dropped or kept section changes.
 */
export function trimSqliteMjs(mjsText) {
	const normalized = mjsText.replace(/\r\n/g, '\n');

	const promStart = normalized.indexOf(SQLITE_PROMISER_START);
	if (promStart === -1 || normalized.indexOf(SQLITE_PROMISER_START, promStart + SQLITE_PROMISER_START.length) !== -1) {
		fail('Missing or duplicate sqlite3-worker1-promiser region in dist/index.mjs. Review @sqlite.org/sqlite-wasm upgrade.');
	}
	const promEnd = normalized.indexOf(SQLITE_PROMISER_END, promStart);
	if (promEnd === -1) {
		fail('Missing //#endregion for sqlite3-worker1-promiser in dist/index.mjs. Review @sqlite.org/sqlite-wasm upgrade.');
	}

	const exportIdx = normalized.indexOf(SQLITE_EXPORT_ANCHOR);
	if (exportIdx === -1 || normalized.indexOf(SQLITE_EXPORT_ANCHOR, exportIdx + SQLITE_EXPORT_ANCHOR.length) !== -1) {
		fail('Missing or duplicate export line in dist/index.mjs. Review @sqlite.org/sqlite-wasm upgrade.');
	}

	const source = ts.createSourceFile('index.mjs', normalized, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
	if (source.parseDiagnostics.length > 0) {
		const diagnostic = source.parseDiagnostics[0];
		fail(`dist/index.mjs could not be parsed as JavaScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
	}

	const initializers = [];
	const visit = (node) => {
		if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
			if (node.expression.expression.getText(source) === 'globalThis.sqlite3ApiBootstrap.initializers.push') {
				const start = node.getStart(source);
				const end = node.getEnd();
				initializers.push({ start, end, text: normalized.slice(start, end) });
				return;
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);

	const dropNodes = new Set();
	for (const [label, marker] of SQLITE_DROPPED_INITIALIZERS) {
		const matches = initializers.filter((item) => item.text.includes(marker));
		if (matches.length !== 1) {
			fail(`Expected exactly 1 sqlite3ApiBootstrap initializer for ${label}; found ${matches.length}. Review @sqlite.org/sqlite-wasm upgrade.`);
		}
		dropNodes.add(matches[0]);
	}

	const kept = initializers.filter((item) => !dropNodes.has(item));
	for (const [label, marker] of SQLITE_KEPT_INITIALIZERS) {
		const matches = kept.filter((item) => item.text.includes(marker));
		if (matches.length !== 1) {
			fail(`Expected exactly 1 kept sqlite3ApiBootstrap initializer for ${label}; found ${matches.length}. Review @sqlite.org/sqlite-wasm upgrade.`);
		}
	}

	const removals = [
		{ start: promStart, end: promEnd + SQLITE_PROMISER_END.length, replacement: '' },
		...[...dropNodes].map((node) => ({ start: node.start, end: node.end, replacement: '' })),
		{ start: exportIdx, end: exportIdx + SQLITE_EXPORT_ANCHOR.length, replacement: SQLITE_EXPORT_TRIMMED },
	].sort((a, b) => b.start - a.start);

	for (let i = 1; i < removals.length; i++) {
		if (removals[i].end > removals[i - 1].start) {
			fail('Overlapping removal ranges in trimSqliteMjs');
		}
	}

	let trimmed = normalized;
	for (const edit of removals) {
		trimmed = trimmed.slice(0, edit.start) + edit.replacement + trimmed.slice(edit.end);
	}
	return trimmed;
}

/**
 * Deterministically trim unused subsystems and minify @sqlite.org/sqlite-wasm/dist/index.mjs
 * as ES2020 ESM.
 */
export function minifySqliteMjs(mjsText) {
	return esbuild.transformSync(trimSqliteMjs(mjsText), {
		loader: 'js',
		format: 'esm',
		target: 'es2020',
		minify: true,
	}).code;
}

/**
 * One narrowly scoped esbuild plugin for the virtual SQLite asset modules and
 * the Tier 2 Worker program text (W2, 2026-10-03). The Worker program is
 * bundled on its own (ESM, browser, no Obsidian) and embedded as a string, so
 * the plugin still ships only main.js, manifest.json and styles.css.
 */
export function createInlineSqliteAssetsPlugin(assets = resolveSqlitePackageAssets(), options = {}) {
	const workerSourcePath = assets.workerSourcePath ?? DEFAULT_WORKER_SOURCE;
	const minifyWorker = options.minifyWorker ?? true;
	return {
		name: 'crosswalker-inline-sqlite-assets',
		setup(build) {
			build.onResolve({ filter: /^virtual:tier2-worker-text$/ }, () => ({
				path: workerSourcePath,
				namespace: WORKER_NAMESPACE,
			}));
			build.onLoad({ filter: /.*/, namespace: WORKER_NAMESPACE }, async (args) => {
				const result = await build.esbuild.build({
					entryPoints: [args.path],
					bundle: true,
					write: false,
					format: 'esm',
					platform: 'browser',
					target: 'es2020',
					minify: minifyWorker,
					metafile: true,
					logLevel: 'silent',
				});
				options.onWorkerMetafile?.(result.metafile);
				const payload = result.outputFiles[0].text;
				return {
					contents: `export default ${JSON.stringify({ cwTier2Worker: 'worker-text', payload })};`,
					loader: 'js',
					watchFiles: Object.keys(result.metafile.inputs).map((input) => resolve(input)),
				};
			});
			build.onResolve({ filter: /^virtual:sqlite3-wasm-base64$/ }, () => ({
				path: assets.wasmPath,
				namespace: WASM_NAMESPACE,
			}));
			build.onResolve({ filter: /^virtual:sqlite3-mjs-text$/ }, () => ({
				path: assets.mjsPath,
				namespace: MJS_NAMESPACE,
			}));
			build.onLoad({ filter: /.*/, namespace: WASM_NAMESPACE }, (args) => {
				const wasmBytes = readRequiredAsset(args.path, 'sqlite3.wasm');
				const payload = compressSqliteWasm(wasmBytes).toString('base64');
				return {
					contents: `export default ${JSON.stringify({ cwSqliteAsset: 'wasm-base64', payload })};`,
					loader: 'js',
					watchFiles: [args.path],
				};
			});
			build.onLoad({ filter: /.*/, namespace: MJS_NAMESPACE }, (args) => {
				const sourceMjs = readRequiredAsset(args.path, 'dist/index.mjs').toString('utf8');
				const payload = minifySqliteMjs(sourceMjs);
				return {
					contents: `export default ${JSON.stringify({ cwSqliteAsset: 'mjs-text', payload })};`,
					loader: 'js',
					watchFiles: [args.path],
				};
			});
		},
	};
}

function propertyNameText(name) {
	if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
	return null;
}

function parseBundleSource(bundlePath, sourceText) {
	const source = ts.createSourceFile(bundlePath, sourceText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
	if (source.parseDiagnostics.length > 0) {
		const diagnostic = source.parseDiagnostics[0];
		fail(`main.js could not be parsed as JavaScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`);
	}
	return source;
}

function extractEmbeddedAssetLiterals(source) {
	const found = new Map(ASSET_KINDS.map((kind) => [kind, []]));
	const visit = (node) => {
		if (ts.isObjectLiteralExpression(node)) {
			const values = new Map();
			let shapeIsLiteral = true;
			for (const property of node.properties) {
				if (!ts.isPropertyAssignment(property)) {
					shapeIsLiteral = false;
					continue;
				}
				const key = propertyNameText(property.name);
				if (key !== null) values.set(key, property.initializer);
			}
			const discriminator = values.get('cwSqliteAsset');
			if (discriminator && ts.isStringLiteralLike(discriminator) && ASSET_KINDS.includes(discriminator.text)) {
				const payload = values.get('payload');
				if (!shapeIsLiteral || node.properties.length !== 2 || !payload || !ts.isStringLiteralLike(payload)) {
					fail(`embedded ${discriminator.text} object must contain exactly literal string cwSqliteAsset and payload properties`);
				}
				found.get(discriminator.text).push(payload.text);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	for (const kind of ASSET_KINDS) {
		const matches = found.get(kind);
		if (matches.length !== 1) fail(`expected exactly one ${kind} object literal in main.js; found ${matches.length}`);
	}
	return {
		wasmBase64: found.get('wasm-base64')[0],
		mjsText: found.get('mjs-text')[0],
	};
}

function decodeCanonicalBase64(payload) {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload) || payload.length % 4 !== 0) {
		fail('wasm-base64 payload is not canonical base64');
	}
	const bytes = Buffer.from(payload, 'base64');
	if (bytes.toString('base64') !== payload) fail('wasm-base64 payload changed during decoding');
	return bytes;
}

function decompressEmbeddedWasm(compressedBytes) {
	if (compressedBytes.length < 2 || compressedBytes[0] !== 0x1f || compressedBytes[1] !== 0x8b) {
		fail('wasm-base64 payload must be gzip-compressed');
	}
	try {
		return gunzipSync(compressedBytes);
	} catch (error) {
		fail(`wasm-base64 payload could not be gunzipped: ${error instanceof Error ? error.message : String(error)}`);
	}
}

function assertExactBytes(label, actual, expected) {
	const actualHash = sha256(actual);
	const expectedHash = sha256(expected);
	if (actual.length !== expected.length || actualHash !== expectedHash || !actual.equals(expected)) {
		fail(
			`${label} payload does not match the installed package file: `
			+ `bundle=${actual.length} bytes/${actualHash}, source=${expected.length} bytes/${expectedHash}`,
		);
	}
	return { length: actual.length, sha256: actualHash };
}

function findMainOutput(metafile, bundlePath) {
	const outputs = Object.entries(metafile.outputs ?? {});
	if (outputs.length !== 1) {
		fail(`expected exactly one esbuild output (main.js); found ${outputs.length}: ${outputs.map(([key]) => key).join(', ') || '(none)'}`);
	}
	const [outputPath, output] = outputs[0];
	if (basename(outputPath) !== basename(bundlePath) || basename(outputPath) !== 'main.js') {
		fail(`esbuild output must be main.js matching ${bundlePath}; found ${outputPath}`);
	}
	return { outputPath, output };
}

function assertMetafileContract(metafile, bundlePath, assets) {
	const { outputPath, output } = findMainOutput(metafile, bundlePath);
	const inputEntries = Object.entries(output.inputs ?? {});
	const matchingInputs = (sourcePath) => inputEntries.filter(([key]) => key.includes(sourcePath));
	for (const [label, sourcePath] of [['sqlite3.wasm', assets.wasmPath], ['dist/index.mjs', assets.mjsPath]]) {
		const matches = matchingInputs(sourcePath);
		if (matches.length !== 1) fail(`${label} must appear exactly once in main.js metafile inputs; found ${matches.length}`);
		const bytesInOutput = Number(matches[0][1]?.bytesInOutput ?? 0);
		if (bytesInOutput <= 0) fail(`${label} contributes no bytes to main.js according to the esbuild metafile`);
	}
	const forbiddenImport = (output.imports ?? []).find((entry) => {
		const value = String(entry.path ?? '');
		return entry.external && (
			value.includes('virtual:sqlite3-')
			|| value.includes('@sqlite.org/sqlite-wasm')
			|| /(?:^|\/)sqlite3\.(?:wasm|mjs)$/.test(value)
			|| /(?:^|\/)dist\/index\.mjs$/.test(value)
		);
	});
	if (forbiddenImport) fail(`SQLite runtime asset remained external in main.js: ${forbiddenImport.path}`);
	if (/sqlite3\.(?:wasm|mjs)$/.test(outputPath) || /(?:^|\/)index\.mjs$/.test(outputPath)) {
		fail(`loose SQLite runtime asset was emitted: ${outputPath}`);
	}
}

/**
 * Find the single embedded Tier 2 Worker program literal and check it is the
 * Worker program: it carries the protocol sentinel and reaches for no Obsidian
 * module (a Worker has no Obsidian API; such an import would fail at start).
 */
function verifyEmbeddedWorkerText(source) {
	const found = [];
	const visit = (node) => {
		if (ts.isObjectLiteralExpression(node)) {
			const values = new Map();
			for (const property of node.properties) {
				if (!ts.isPropertyAssignment(property)) continue;
				const key = propertyNameText(property.name);
				if (key !== null) values.set(key, property.initializer);
			}
			const discriminator = values.get('cwTier2Worker');
			if (discriminator && ts.isStringLiteralLike(discriminator) && discriminator.text === 'worker-text') {
				const payload = values.get('payload');
				if (node.properties.length !== 2 || !payload || !ts.isStringLiteralLike(payload)) {
					fail('embedded tier2 worker object must contain exactly literal string cwTier2Worker and payload properties');
				}
				found.push(payload.text);
			}
		}
		ts.forEachChild(node, visit);
	};
	visit(source);
	if (found.length !== 1) fail(`expected exactly one tier2 worker-text object literal in main.js; found ${found.length}`);
	const text = found[0];
	if (!text.includes(TIER2_WORKER_SENTINEL)) fail('embedded tier2 worker text does not carry its protocol sentinel');
	if (/from\s*["']obsidian["']|require\(\s*["']obsidian["']\s*\)/.test(text)) {
		fail('embedded tier2 worker text imports obsidian, which a Worker cannot load');
	}
	const bytes = Buffer.from(text, 'utf8');
	return { length: bytes.length, sha256: sha256(bytes) };
}

/**
 * Parse and verify the actual production main.js without executing application code.
 * `requireWorkerText` (set by the plugin build) also requires the embedded Tier 2
 * Worker program.
 */
export function verifyInlineSqliteBundle({ bundlePath, metafile, assets = resolveSqlitePackageAssets(), print = console.log, requireWorkerText = false }) {
	const bundleBytes = readFileSync(bundlePath);
	const source = parseBundleSource(bundlePath, bundleBytes.toString('utf8'));
	const literals = extractEmbeddedAssetLiterals(source);
	const worker = requireWorkerText ? verifyEmbeddedWorkerText(source) : null;
	const sourceWasm = readRequiredAsset(assets.wasmPath, 'sqlite3.wasm');
	const sourceMjs = readRequiredAsset(assets.mjsPath, 'dist/index.mjs');
	const expectedMjs = Buffer.from(minifySqliteMjs(sourceMjs.toString('utf8')), 'utf8');
	const compressedWasm = decodeCanonicalBase64(literals.wasmBase64);
	const embeddedWasm = decompressEmbeddedWasm(compressedWasm);
	const embeddedMjs = Buffer.from(literals.mjsText, 'utf8');
	const wasm = assertExactBytes('sqlite3.wasm', embeddedWasm, sourceWasm);
	const mjs = assertExactBytes('dist/index.mjs', embeddedMjs, expectedMjs);
	if (mjs.length > 185_000) {
		fail(`dist/index.mjs minified size guard failed: got ${mjs.length} bytes (expected <= 185000 after trimming unused VFS/Worker1/VTab initializers; untrimmed is ~219 KB)`);
	}
	assertMetafileContract(metafile, bundlePath, assets);
	const report = {
		packageVersion: assets.packageVersion,
		wasm: { ...wasm, compressedLength: compressedWasm.length },
		mjs,
		worker,
		bundle: { length: bundleBytes.length, sha256: sha256(bundleBytes) },
	};
	print(`[crosswalker sqlite verify] package @sqlite.org/sqlite-wasm ${report.packageVersion}`);
	print(`[crosswalker sqlite verify] sqlite3.wasm ${wasm.length} bytes sha256=${wasm.sha256} (gzip ${compressedWasm.length} bytes)`);
	print(`[crosswalker sqlite verify] dist/index.mjs ${mjs.length} bytes sha256=${mjs.sha256}`);
	if (worker) print(`[crosswalker sqlite verify] tier2 worker text ${worker.length} bytes sha256=${worker.sha256}`);
	print(`[crosswalker sqlite verify] main.js ${report.bundle.length} bytes sha256=${report.bundle.sha256}`);
	return report;
}
