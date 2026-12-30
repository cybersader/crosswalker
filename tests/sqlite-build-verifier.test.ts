import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const REPO_ROOT = path.resolve(__dirname, '..');
const VERIFY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'verify-inline-sqlite-assets.mjs');
const HELPER_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'sqlite-inline-build.mjs')).href;
const PACKAGE_JSON = require.resolve('@sqlite.org/sqlite-wasm/package.json');
const PACKAGE_DIR = path.dirname(PACKAGE_JSON);
const WASM_PATH = path.join(PACKAGE_DIR, 'dist', 'sqlite3.wasm');
const MJS_PATH = path.join(PACKAGE_DIR, 'dist', 'index.mjs');
const RAW_WASM = readFileSync(WASM_PATH);
const RAW_WASM_BASE64 = RAW_WASM.toString('base64');
const RAW_MJS_TEXT = readFileSync(MJS_PATH, 'utf8');

function computeExpectedPayloads(): { wasmBase64: string; mjsText: string } {
	const result = spawnSync(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`import { readFileSync } from 'node:fs';
			import { compressSqliteWasm, minifySqliteMjs } from ${JSON.stringify(HELPER_URL)};
			const wasmBase64 = compressSqliteWasm(readFileSync(${JSON.stringify(WASM_PATH)})).toString('base64');
			const mjsText = minifySqliteMjs(readFileSync(${JSON.stringify(MJS_PATH)}, 'utf8'));
			process.stdout.write(JSON.stringify({ wasmBase64, mjsText }));`,
		],
		{ cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
	);
	if (result.status !== 0) {
		throw new Error(`Failed to compute expected SQLite payloads: ${result.stderr}`);
	}
	return JSON.parse(result.stdout) as { wasmBase64: string; mjsText: string };
}

const { wasmBase64: WASM_BASE64, mjsText: MJS_TEXT } = computeExpectedPayloads();

interface RunOptions {
	wasmPayload?: string;
	mjsPayload?: string;
	includeWasm?: boolean;
	includeMjs?: boolean;
	duplicateWasm?: boolean;
	duplicateMjs?: boolean;
	externalImport?: boolean;
	includeWasmMetafile?: boolean;
	includeMjsMetafile?: boolean;
	extraOutput?: boolean;
	minifiedKeys?: boolean;
}

function assetLiteral(kind: 'wasm-base64' | 'mjs-text', payload: string, minifiedKeys = false): string {
	if (minifiedKeys) {
		return `{cwSqliteAsset:${JSON.stringify(kind)},payload:${JSON.stringify(payload)}}`;
	}
	return JSON.stringify({ cwSqliteAsset: kind, payload });
}

function runVerifier(options: RunOptions = {}): { status: number | null; output: string } {
	const dir = mkdtempSync(path.join(tmpdir(), 'crosswalker-sqlite-verify-'));
	try {
		const bundlePath = path.join(dir, 'main.js');
		const metafilePath = path.join(dir, 'metafile.json');
		const includeWasm = options.includeWasm !== false;
		const includeMjs = options.includeMjs !== false;
		const minifiedKeys = options.minifiedKeys === true;
		const chunks: string[] = [];
		if (includeWasm) chunks.push(`var wasmAsset=${assetLiteral('wasm-base64', options.wasmPayload ?? WASM_BASE64, minifiedKeys)};`);
		if (options.duplicateWasm) chunks.push(`var duplicateWasmAsset=${assetLiteral('wasm-base64', options.wasmPayload ?? WASM_BASE64, minifiedKeys)};`);
		if (includeMjs) chunks.push(`var mjsAsset=${assetLiteral('mjs-text', options.mjsPayload ?? MJS_TEXT, minifiedKeys)};`);
		if (options.duplicateMjs) chunks.push(`var duplicateMjsAsset=${assetLiteral('mjs-text', options.mjsPayload ?? MJS_TEXT, minifiedKeys)};`);
		writeFileSync(bundlePath, chunks.join(minifiedKeys ? '' : '\n'));

		const inputs: Record<string, { bytesInOutput: number }> = {};
		if (options.includeWasmMetafile !== false) inputs[`crosswalker-sqlite-wasm-base64:${WASM_PATH}`] = { bytesInOutput: WASM_BASE64.length };
		if (options.includeMjsMetafile !== false) inputs[`crosswalker-sqlite-mjs-text:${MJS_PATH}`] = { bytesInOutput: MJS_TEXT.length };
		const outputs: Record<string, unknown> = {
			[bundlePath]: {
				bytes: readFileSync(bundlePath).length,
				inputs,
				imports: options.externalImport
					? [{ path: 'virtual:sqlite3-wasm-base64', kind: 'require-call', external: true }]
					: [],
			},
		};
		if (options.extraOutput) outputs[path.join(dir, 'sqlite3.wasm')] = { bytes: 8, inputs: {}, imports: [] };
		writeFileSync(metafilePath, JSON.stringify({ inputs: {}, outputs }));

		const result = spawnSync(process.execPath, [VERIFY_SCRIPT, '--bundle', bundlePath, '--metafile', metafilePath], {
			cwd: REPO_ROOT,
			encoding: 'utf8',
		});
		return { status: result.status, output: `${result.stdout}${result.stderr}` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runBuildWithMissingWasm(): { status: number | null; output: string } {
	const dir = mkdtempSync(path.join(tmpdir(), 'crosswalker-sqlite-missing-'));
	try {
		const runner = path.join(dir, 'missing-asset-build.mjs');
		const helperUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'sqlite-inline-build.mjs')).href;
		const esbuildUrl = pathToFileURL(require.resolve('esbuild')).href;
		writeFileSync(runner, `
			import esbuild from ${JSON.stringify(esbuildUrl)};
			import { createInlineSqliteAssetsPlugin } from ${JSON.stringify(helperUrl)};
			await esbuild.build({
				stdin: { contents: "import asset from 'virtual:sqlite3-wasm-base64'; console.log(asset);", resolveDir: ${JSON.stringify(REPO_ROOT)} },
				bundle: true,
				write: false,
				plugins: [createInlineSqliteAssetsPlugin({
					packageVersion: 'test',
					packageJsonPath: ${JSON.stringify(PACKAGE_JSON)},
					packageDirectory: ${JSON.stringify(PACKAGE_DIR)},
					wasmPath: ${JSON.stringify(path.join(dir, 'missing-sqlite3.wasm'))},
					mjsPath: ${JSON.stringify(MJS_PATH)},
				})],
			});
		`);
		const result = spawnSync(process.execPath, [runner], { cwd: REPO_ROOT, encoding: 'utf8' });
		return { status: result.status, output: `${result.stdout}${result.stderr}` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runDeterministicHelperCheck(): { status: number | null; output: string } {
	const dir = mkdtempSync(path.join(tmpdir(), 'crosswalker-sqlite-det-'));
	try {
		const runner = path.join(dir, 'deterministic-check.mjs');
		const helperUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'sqlite-inline-build.mjs')).href;
		writeFileSync(runner, `
			import { readFileSync } from 'node:fs';
			import { gunzipSync } from 'node:zlib';
			import { compressSqliteWasm, minifySqliteMjs } from ${JSON.stringify(helperUrl)};
			const rawWasm = readFileSync(${JSON.stringify(WASM_PATH)});
			const gz1 = compressSqliteWasm(rawWasm);
			const gz2 = compressSqliteWasm(rawWasm);
			if (!gz1.equals(gz2)) throw new Error('compressSqliteWasm is not deterministic');
			if (gz1[4] !== 0 || gz1[5] !== 0 || gz1[6] !== 0 || gz1[7] !== 0 || gz1[9] !== 0xff) {
				throw new Error('compressSqliteWasm did not pin RFC 1952 MTIME/OS bytes');
			}
			if (!gunzipSync(gz1).equals(rawWasm)) throw new Error('compressSqliteWasm round-trip mismatch');
			const rawMjs = readFileSync(${JSON.stringify(MJS_PATH)}, 'utf8');
			const m1 = minifySqliteMjs(rawMjs);
			const m2 = minifySqliteMjs(rawMjs);
			if (m1 !== m2) throw new Error('minifySqliteMjs is not deterministic');
			if (m1.length >= rawMjs.length) throw new Error('minifySqliteMjs did not shrink dist/index.mjs');
			console.log('ok');
		`);
		const result = spawnSync(process.execPath, [runner], { cwd: REPO_ROOT, encoding: 'utf8' });
		return { status: result.status, output: `${result.stdout}${result.stderr}` };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe('inline sqlite production-build verifier', () => {
	it('accepts complete gzipped WASM and minified module bytes with contributing metafile inputs', () => {
		const result = runVerifier({ minifiedKeys: true });
		expect(result.status).toBe(0);
		expect(result.output).toContain('@sqlite.org/sqlite-wasm');
		expect(result.output).toMatch(/sqlite3\.wasm \d+ bytes sha256=[a-f0-9]{64}/);
		expect(result.output).toMatch(/dist\/index\.mjs \d+ bytes sha256=[a-f0-9]{64}/);
	});

	it('rejects a corrupted, uncompressed, or malformed WASM payload', () => {
		const wrongGzip = gzipSync(Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])).toString('base64');
		const mismatched = runVerifier({ wasmPayload: wrongGzip });
		expect(mismatched.status).toBe(1);
		expect(mismatched.output).toMatch(/sqlite3\.wasm payload does not match/);

		const corruptedGzip = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xde, 0xad]).toString('base64');
		const badGzip = runVerifier({ wasmPayload: corruptedGzip });
		expect(badGzip.status).toBe(1);
		expect(badGzip.output).toMatch(/could not be gunzipped/);

		const uncompressed = runVerifier({ wasmPayload: RAW_WASM_BASE64 });
		expect(uncompressed.status).toBe(1);
		expect(uncompressed.output).toMatch(/must be gzip-compressed/);

		const malformed = runVerifier({ wasmPayload: 'not-base64!' });
		expect(malformed.status).toBe(1);
		expect(malformed.output).toMatch(/not canonical base64/);
	});

	it('rejects either missing embedded asset', () => {
		const missingMjs = runVerifier({ includeMjs: false });
		expect(missingMjs.status).toBe(1);
		expect(missingMjs.output).toMatch(/exactly one mjs-text.*found 0/);

		const missingWasm = runVerifier({ includeWasm: false });
		expect(missingWasm.status).toBe(1);
		expect(missingWasm.output).toMatch(/exactly one wasm-base64.*found 0/);
	});

	it('rejects duplicate discriminated literals for either asset', () => {
		const duplicateWasm = runVerifier({ duplicateWasm: true });
		expect(duplicateWasm.status).toBe(1);
		expect(duplicateWasm.output).toMatch(/exactly one wasm-base64.*found 2/);

		const duplicateMjs = runVerifier({ duplicateMjs: true });
		expect(duplicateMjs.status).toBe(1);
		expect(duplicateMjs.output).toMatch(/exactly one mjs-text.*found 2/);
	});

	it('rejects unminified or escaping-corrupted module text', () => {
		const unminified = runVerifier({ mjsPayload: RAW_MJS_TEXT });
		expect(unminified.status).toBe(1);
		expect(unminified.output).toMatch(/dist\/index\.mjs payload does not match/);

		const escapedText = JSON.stringify(MJS_TEXT).slice(1, -1);
		const result = runVerifier({ mjsPayload: escapedText });
		expect(result.status).toBe(1);
		expect(result.output).toMatch(/dist\/index\.mjs payload does not match/);
	});

	it('rejects a source asset missing from main.js metafile inputs', () => {
		const result = runVerifier({ includeMjsMetafile: false });
		expect(result.status).toBe(1);
		expect(result.output).toMatch(/dist\/index\.mjs must appear exactly once.*found 0/);
	});

	it('rejects an external virtual or package asset dependency', () => {
		const result = runVerifier({ externalImport: true });
		expect(result.status).toBe(1);
		expect(result.output).toMatch(/remained external/);
	});

	it('rejects any extra build output, including a loose SQLite asset', () => {
		const result = runVerifier({ extraOutput: true });
		expect(result.status).toBe(1);
		expect(result.output).toMatch(/exactly one esbuild output.*found 2/);
	});

	it('fails the build when an installed input asset is unreadable or missing', () => {
		const result = runBuildWithMissingWasm();
		expect(result.status).toBe(1);
		expect(result.output).toMatch(/Could not read installed sqlite3\.wasm/);
		expect(result.output).toMatch(/bun install --frozen-lockfile/);
	});

	it('compresses WASM and minifies dist/index.mjs deterministically with pinned gzip headers', () => {
		const result = runDeterministicHelperCheck();
		expect(result.status).toBe(0);
		expect(result.output.trim()).toBe('ok');
	});

	it('trims unused VFS/Worker1/VTab initializers from dist/index.mjs, keeps SAHPool and OO1, and fails loudly on anchor drift', () => {
		const result = spawnSync(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`
				import { readFileSync } from 'node:fs';
				import { trimSqliteMjs, minifySqliteMjs } from ${JSON.stringify(HELPER_URL)};
				const raw = readFileSync(${JSON.stringify(MJS_PATH)}, 'utf8');
				const minified = minifySqliteMjs(raw);
				for (const gone of ['sqlite3Worker1Promiser', 'initWorker1API', 'opfs-async-proxy', 'installOpfsVfs', 'installOpfsWlVfs', 'kvvfs-']) {
					if (minified.includes(gone)) throw new Error('Expected ' + gone + ' to be removed from minified dist/index.mjs');
				}
				for (const kept of ['installOpfsSAHPoolVfs', '.oo1=', '.vfs=', '.version=']) {
					if (!minified.includes(kept)) throw new Error('Expected ' + kept + ' to stay in minified dist/index.mjs');
				}
				if (minified.length > 185_000) throw new Error('Expected minified dist/index.mjs <= 185000 bytes, got ' + minified.length);
				for (const broken of [
					raw.replace('sqlite3.initWorker1API = function()', 'sqlite3.initOther = function()'),
					raw.replace('sqlite3.installOpfsSAHPoolVfs = async function', 'sqlite3.installOther = async function'),
					raw.replace('//#region src/bin/sqlite3-worker1-promiser.mjs', ''),
				]) {
					let threw = false;
					try { trimSqliteMjs(broken); } catch { threw = true; }
					if (!threw) throw new Error('Expected trimSqliteMjs to fail loudly on mutated source');
				}
				console.log('ok:' + minified.length);
				`,
			],
			{ cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
		);
		expect(result.stderr).toBe('');
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toMatch(/^ok:\d+$/);
	});

	it('initializes SQLite and runs OO1 queries using the trimmed+minified dist/index.mjs and compressed WASM', () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'crosswalker-sqlite-boot-'));
		try {
			const mjsOut = path.join(dir, 'sqlite3-trimmed.mjs');
			const result = spawnSync(
				process.execPath,
				[
					'--input-type=module',
					'-e',
					`
					import { readFileSync, writeFileSync } from 'node:fs';
					import { pathToFileURL } from 'node:url';
					import { gunzipSync } from 'node:zlib';
					import { compressSqliteWasm, minifySqliteMjs } from ${JSON.stringify(HELPER_URL)};
					const wasmBytes = gunzipSync(compressSqliteWasm(readFileSync(${JSON.stringify(WASM_PATH)})));
					const mjsText = minifySqliteMjs(readFileSync(${JSON.stringify(MJS_PATH)}, 'utf8'));
					writeFileSync(${JSON.stringify(mjsOut)}, mjsText, 'utf8');
					const mod = await import(pathToFileURL(${JSON.stringify(mjsOut)}).href);
					const sqlite3 = await mod.default({ wasmBinary: wasmBytes, print: () => {}, printErr: () => {} });
					if (typeof sqlite3.installOpfsSAHPoolVfs !== 'function') throw new Error('Missing installOpfsSAHPoolVfs');
					const db = new sqlite3.oo1.DB(':memory:');
					db.exec("CREATE TABLE t(id TEXT PRIMARY KEY, n INTEGER); INSERT INTO t VALUES ('a', 7), ('b', 11);");
					const rows = db.exec({ sql: 'SELECT id, n FROM t ORDER BY id', rowMode: 'array', returnValue: 'resultRows' });
					db.close();
					process.stdout.write(JSON.stringify({ version: sqlite3.version.libVersion, rows }));
					`,
				],
				{ cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, timeout: 30_000 },
			);
			expect(result.stderr).toBe('');
			expect(result.status).toBe(0);
			const parsed = JSON.parse(result.stdout) as { version: string; rows: unknown[][] };
			expect(parsed.version).toMatch(/^3\./);
			expect(parsed.rows).toEqual([['a', 7], ['b', 11]]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
