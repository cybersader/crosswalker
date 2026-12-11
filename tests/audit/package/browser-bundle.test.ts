/**
 * @jest-environment node
 *
 * browser-bundle.test.ts — Verifies that `src/audit/package/index.ts` and
 * `src/audit/attestation/index.ts` bundle cleanly with esbuild under BOTH
 * `platform: 'browser'` and the plugin's `esbuild.config.mjs` settings with
 * ZERO Node builtins, ZERO Obsidian runtime imports, and ZERO `pdf-lib`.
 */

import * as path from 'node:path';
import * as esbuild from 'esbuild';

const REPO_ROOT = path.resolve(__dirname, '../../..');

const NODE_BUILTINS = [
	'assert', 'buffer', 'child_process', 'cluster', 'console', 'constants',
	'crypto', 'dgram', 'dns', 'domain', 'events', 'fs', 'http', 'http2',
	'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks',
	'process', 'punycode', 'querystring', 'readline', 'repl', 'stream',
	'string_decoder', 'sys', 'timers', 'tls', 'trace_events', 'tty', 'url',
	'util', 'v8', 'vm', 'wasi', 'worker_threads', 'zlib',
];

const FORBIDDEN_IMPORT_RE = new RegExp(
	`^(?:node:|obsidian$|pdf-lib$|(?:${NODE_BUILTINS.join('|')})(?:/|$))`,
);

describe('Browser-bundle cleanliness for v0.1.8 package and attestation modules', () => {
	const entrypoints = [
		'src/audit/package/index.ts',
		'src/audit/attestation/index.ts',
	];

	for (const entry of entrypoints) {
		it(`bundles ${entry} cleanly with platform: "browser" and zero Node builtins`, async () => {
			const result = await esbuild.build({
				entryPoints: [path.join(REPO_ROOT, entry)],
				bundle: true,
				platform: 'browser',
				format: 'esm',
				target: 'es2020',
				write: false,
				metafile: true,
			});

			expect(result.errors).toEqual([]);
			expect(result.outputFiles).toHaveLength(1);
			const code = result.outputFiles[0].text;

			const inputKeys = Object.keys(result.metafile.inputs);
			expect(inputKeys.filter((k) => k.startsWith('(disabled):') || FORBIDDEN_IMPORT_RE.test(k))).toEqual([]);
			expect(inputKeys.some((k) => k.includes('pdf-lib'))).toBe(false);

			// Also verify no CommonJS require() of any Node builtin survived
			const requireMatches = Array.from(code.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]);
			expect(requireMatches.filter((spec) => FORBIDDEN_IMPORT_RE.test(spec))).toEqual([]);

			// Also verify plugin-style esbuild.config.mjs (cjs + external builtins) emits zero external Node requires
			const cjsResult = await esbuild.build({
				entryPoints: [path.join(REPO_ROOT, entry)],
				bundle: true,
				format: 'cjs',
				target: 'es2020',
				external: ['obsidian', ...NODE_BUILTINS, ...NODE_BUILTINS.map((b) => `node:${b}`)],
				write: false,
				metafile: true,
			});
			expect(cjsResult.errors).toEqual([]);
			const cjsCode = cjsResult.outputFiles[0].text;
			const cjsRequires = Array.from(cjsCode.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]);
			expect(cjsRequires.filter((spec) => FORBIDDEN_IMPORT_RE.test(spec))).toEqual([]);
		});
	}
});
