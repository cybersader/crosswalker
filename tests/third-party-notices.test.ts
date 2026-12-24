import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

it('keeps the committed third-party notices in sync with the locked, installed packages', () => {
	const root = join(__dirname, '..');
	// The unit suite runs before the build in CI. No main.js or metafile required.
	const generated = execFileSync(process.execPath, ['scripts/third-party-notices.mjs'], {
		cwd: root, encoding: 'utf8', timeout: 10_000,
	});
	expect(generated).toContain('© Copyright IBM Corp.');
	expect(generated).toContain('LICENSE for the sqlite3 WebAssembly/JavaScript APIs');
	expect(generated).toContain('Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.');
	expect(generated).toContain(readFileSync(join(root, 'scripts/emscripten-5.0.5-LICENSE.txt'), 'utf8').replace(/\r\n/g, '\n').trimEnd());
	expect(generated).toBe(readFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8').replace(/\r\n/g, '\n'));
});

// Exercise the build helpers under Node's native ESM loader, like the SQLite verifier tests.
function synthetic(action: string) {
	return spawnSync(process.execPath, ['--input-type=module', '-e', `
		import { bundledPackages, generateNotices as generate, checkedFooter as check, verifyNotices as verify } from './scripts/third-party-notices.mjs';
		const list = dir => Object.keys(files).filter(path => path.startsWith(dir + '/')).map(path => path.slice(dir.length + 1));
		const generateNotices = (dirs, read) => generate(dirs, read, list);
		const checkedFooter = (meta, read) => check(meta, read, list);
		const verifyNotices = (meta, script, read) => verify(meta, script, read, list);
		const files = {
			'LICENSE': 'Crosswalker licence\\n',
			'bun.lock': '    "example": ["example@1", ""],\\n    "example/@nested/helper": ["@nested/helper@2", ""],',
			'node_modules/example/package.json': JSON.stringify({ name: 'example', version: '1', license: 'MIT' }),
			'node_modules/example/LICENSE': 'Copyright One\\nPermission One',
			'node_modules/example/node_modules/@nested/helper/package.json': JSON.stringify({ name: '@nested/helper', version: '2', license: 'BSD-3-Clause' }),
			'node_modules/example/node_modules/@nested/helper/LICENSE': 'Copyright Two\\nPermission Two',
		};
		const read = path => {
			if (!(path in files)) throw new Error('Missing fixture: ' + path);
			return files[path];
		};
		const meta = { outputs: { 'main.js': { inputs: {
			'src/main.ts': { bytesInOutput: 40 },
			'node_modules/unused/index.js': { bytesInOutput: 0 },
			'virtual:root/node_modules/example/extra.js': { bytesInOutput: 10 },
			'node_modules/example/index.js': { bytesInOutput: 42 },
			'crosswalker-tier2-worker-text:src/worker.ts': { bytesInOutput: 19 },
		} } }, worker: { outputs: { 'worker.js': { inputs: {
			'node_modules/example/node_modules/@nested/helper/index.js': { bytesInOutput: 13 },
		} } } } };
		const dirs = bundledPackages(meta);
		${action}
	`], { cwd: join(__dirname, '..'), encoding: 'utf8', timeout: 10_000 });
}

it('includes each contributing package once, including worker-only dependencies, and preserves both licences verbatim', () => {
	const result = synthetic(`
		files['THIRD-PARTY-NOTICES.txt'] = generateNotices(dirs, read);
		const footer = checkedFooter(meta, read);
		verifyNotices(meta, '"use strict";' + footer, read);
		console.log(footer);
	`);
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	expect(result.stdout.match(/=== example@1 \(MIT\) ===/g)).toHaveLength(1);
	expect(result.stdout).toContain('=== @nested/helper@2 (BSD-3-Clause) ===');
	expect(result.stdout).toContain('Copyright One\nPermission One');
	expect(result.stdout).toContain('Copyright Two\nPermission Two');
	expect(result.stdout).toContain('Crosswalker licence\n');
});

it.each([
	['delete files["node_modules/example/LICENSE"]', 'Missing or empty licence text for example@1'],
	['files["node_modules/example/LICENSE"] = "  "', 'Missing or empty licence text for example@1'],
	['files["node_modules/example/package.json"] = JSON.stringify({ name: "example", version: "1" })', 'Review the licence field for example@1'],
	['files["node_modules/example/LICENSE"] = "Copyright */ run()"', 'comment terminator'],
	['files["THIRD-PARTY-NOTICES.txt"] = generateNotices(["node_modules/example"], read)', 'Run bun run notices:write'],
])('rejects an incomplete or unsafe inventory: %s', (change, error) => {
	const result = synthetic(`${change}; checkedFooter(meta, read);`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain(error);
});

it('rejects a built script missing one credit even when the repository copy is current', () => {
	const result = synthetic(`
		files['THIRD-PARTY-NOTICES.txt'] = generateNotices(dirs, read);
		verifyNotices(meta, checkedFooter(meta, read).replace('Copyright Two', ''), read);
	`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('main.js is missing the complete licence footer');
});

it.each(['** Emscripten SDK: 6.0.0', '', '** Emscripten SDK: 5.0.5\n** Emscripten SDK: 5.0.5'])(
	'requires one reviewed Emscripten SDK line: %s', replacement => {
		const result = synthetic(`
			import { readFileSync } from 'node:fs';
			generateNotices(['node_modules/@sqlite.org/sqlite-wasm', 'node_modules/xlsx'],
				path => readFileSync(path, 'utf8').replace(/\\r\\n/g, '\\n').replace('** Emscripten SDK: 5.0.5', ${JSON.stringify(replacement)}));
		`);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('Review the Emscripten SDK');
	},
);

it('stops when the committed SDK licence is missing', () => {
	const result = synthetic(`
		import { readFileSync } from 'node:fs';
		generateNotices(['node_modules/@sqlite.org/sqlite-wasm', 'node_modules/xlsx'], path => {
			if (path.endsWith('emscripten-5.0.5-LICENSE.txt')) throw new Error('Missing SDK text');
			return readFileSync(path, 'utf8').replace(/\\r\\n/g, '\\n');
		});
	`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('Missing SDK text');
});

it.each(['NOTICE', 'notice.txt', 'NOTICE.md'])('requires review for an extra %s file', name => {
	const result = synthetic(`files['node_modules/example/${name}'] = 'Other credits'; generateNotices(dirs, read);`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('Review the additional notice');
});

it.each(['tools/fixtures/realistic/unreviewed.tsv', 'recipes/import/crosswalks/new.tsv', '../linked/index.js', 'vendor/code.js', 'src/../external/code.js', 'not_node_modules/example/index.js'])('rejects unexpected contributing input %s', path => {
	const result = synthetic(`meta.outputs['main.js'].inputs['${path}'] = { bytesInOutput: 1 }; bundledPackages(meta);`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('Review the contributing input');
});

it('accepts a direct HTTPS tarball dependency when bun.lock pins its URL, version suffix, and SHA-512 integrity', () => {
	const result = synthetic(`
		files['bun.lock'] = [
			'        "example": "https://cdn.example.test/example-1.2.3/example-1.2.3.tgz",',
			'    "example": ["example@https://cdn.example.test/example-1.2.3/example-1.2.3.tgz", {}, "sha512-AAAA=="],',
		].join('\\n');
		files['node_modules/example/package.json'] = JSON.stringify({ name: 'example', version: '1.2.3', license: 'Apache-2.0' });
		console.log(generateNotices(['node_modules/example'], read));
	`);
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	expect(result.stdout).toContain('=== example@1.2.3 (Apache-2.0) ===');
});

it.each([
	['mismatched tarball version', 'https://cdn.example.test/example-9.9.9.tgz', 'sha512-AAAA=='],
	['missing integrity hash', 'https://cdn.example.test/example-1.2.3.tgz', ''],
])('rejects an unverified direct tarball entry: %s', (_label, url, integrity) => {
	const integrityPart = integrity ? `, "${integrity}"` : '';
	const result = synthetic(`
		files['bun.lock'] = [
			'        "example": "${url}",',
			'    "example": ["example@${url}", {}${integrityPart}],',
		].join('\\n');
		files['node_modules/example/package.json'] = JSON.stringify({ name: 'example', version: '1.2.3', license: 'Apache-2.0' });
		generateNotices(['node_modules/example'], read);
	`);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('Expected example@1.2.3 in bun.lock');
});
