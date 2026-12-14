import { execFileSync } from 'node:child_process';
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
	expect(generated).toBe(readFileSync(join(root, 'THIRD-PARTY-NOTICES.txt'), 'utf8').replace(/\r\n/g, '\n'));
});
