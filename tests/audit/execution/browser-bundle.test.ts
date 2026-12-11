/** @jest-environment node */
/**
 * Verifies `src/audit/execution/index.ts` bundles cleanly with esbuild
 * `platform: 'browser'` and zero Node builtins or Obsidian runtime imports.
 */

import * as path from 'node:path';
import { builtinModules } from 'node:module';
import { buildSync } from 'esbuild';

const BUILTIN_NAMES = builtinModules.map((name) => name.replace(/^node:/, ''));
const NODE_BUILTINS = new Set<string>([
	...BUILTIN_NAMES,
	...BUILTIN_NAMES.map((name) => `node:${name}`),
]);

describe('src/audit/execution browser bundle safety', () => {
	it('bundles cleanly with esbuild platform: browser and zero Node builtins', () => {
		const entry = path.resolve(__dirname, '../../../src/audit/execution/index.ts');
		const result = buildSync({
			entryPoints: [entry],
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
		expect(code.length).toBeGreaterThan(0);

		const inputs = Object.keys(result.metafile?.inputs ?? {});
		for (const inputPath of inputs) {
			expect(NODE_BUILTINS.has(inputPath)).toBe(false);
			expect(inputPath).not.toMatch(/^node:/);
		}
		for (const builtin of BUILTIN_NAMES) {
			expect(code).not.toContain(`from "node:${builtin}"`);
			expect(code).not.toContain(`require("node:${builtin}")`);
			expect(code).not.toContain(`require("${builtin}")`);
		}
		expect(code).not.toContain('require("obsidian")');
		expect(code).not.toContain('from "obsidian"');
	});
});
