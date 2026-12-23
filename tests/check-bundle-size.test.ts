/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const script = resolve('scripts/check-bundle-size.mjs');

// The gate measures the staged install files in dist/, and compares the
// staged stylesheet with the authored root styles.css.
function check(main: Buffer, styles: Buffer, authoredStyles: Buffer = Buffer.alloc(styles.length + 1, 'a')) {
	const cwd = mkdtempSync(join(tmpdir(), 'cw-size-'));
	const staged = { 'main.js': main, 'styles.css': styles, 'manifest.json': '{}' };
	mkdirSync(join(cwd, 'dist'));
	try {
		writeFileSync(join(cwd, 'styles.css'), authoredStyles);
		for (const [name, content] of Object.entries(staged)) writeFileSync(join(cwd, 'dist', name), content);
		return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
	} finally {
		for (const name of Object.keys(staged)) unlinkSync(join(cwd, 'dist', name));
		rmdirSync(join(cwd, 'dist'));
		unlinkSync(join(cwd, 'styles.css'));
		rmdirSync(cwd);
	}
}

it('checks compressed bytes, not raw length, without needing a plugin build', () => {
	const result = check(Buffer.alloc(2_000_000), Buffer.from('body {}'));
	expect(result.status).toBe(0);
	expect(result.stdout).toContain(join('dist', 'manifest.json'));
	expect(result.stdout).toContain('2000009 raw');
});

it('rejects a combined download over budget even if each file fits alone', () => {
	const result = check(randomBytes(800_000), randomBytes(500_000));
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/exceeds 1200000 bytes by \d+ bytes/);
	expect(result.stderr).toContain('bun run build');
});

it('rejects a staged stylesheet that is not smaller than the authored one', () => {
	const css = Buffer.from('.crosswalker-a { color: red; }\n');
	const result = check(Buffer.alloc(10), css, css);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('not smaller than the authored styles.css');
});

it('explains a missing staged file', () => {
	const cwd = mkdtempSync(join(tmpdir(), 'cw-size-'));
	try {
		const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
		expect(result.status).toBe(1);
		expect(result.stderr).toContain('run bun run build first');
	} finally {
		rmdirSync(cwd);
	}
});
