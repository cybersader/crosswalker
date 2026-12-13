/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const script = resolve('scripts/check-bundle-size.mjs');

function check(main: Buffer, styles: Buffer) {
	const cwd = mkdtempSync(join(tmpdir(), 'cw-size-'));
	const assets = { 'main.js': main, 'styles.css': styles, 'manifest.json': '{}' };
	try {
		for (const [name, content] of Object.entries(assets)) writeFileSync(join(cwd, name), content);
		return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
	} finally {
		for (const name of Object.keys(assets)) unlinkSync(join(cwd, name));
		rmdirSync(cwd);
	}
}

it('checks compressed bytes, not raw length, without needing a plugin build', () => {
	const result = check(Buffer.alloc(2_000_000), Buffer.from('body {}'));
	expect(result.status).toBe(0);
	expect(result.stdout).toContain('manifest.json');
	expect(result.stdout).toContain('2000009 raw');
});

it('rejects a combined download over budget even if each file fits alone', () => {
	const result = check(randomBytes(800_000), randomBytes(500_000));
	expect(result.status).toBe(1);
	expect(result.stderr).toMatch(/exceeds 1200000 bytes by \d+ bytes/);
	expect(result.stderr).toContain('bun run build');
});
