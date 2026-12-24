/** @jest-environment node */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const files = ['main.js', 'manifest.json', 'styles.css', 'LICENSE', 'THIRD-PARTY-NOTICES.txt'];
const tag = '1.2.3';
const commit = 'a'.repeat(40);
const checksum = (name: string) => createHash('sha256').update(name).digest('hex') + '  ' + name + '\n';

// Only the GitHub CLI is substituted. Exercise the actual hash, file and exit-status checks.
function run(scenario: string) {
	const dir = mkdtempSync(join(tmpdir(), 'crosswalker-check-'));
	try {
		for (const name of files) writeFileSync(join(dir, name), name);
		writeFileSync(join(dir, 'SHA256SUMS'), files.map(checksum).join(''));
		if (scenario === 'extra') writeFileSync(join(dir, 'other.js'), 'extra');
		if (scenario === 'changed') writeFileSync(join(dir, 'main.js'), 'different');
		if (scenario === 'missing') unlinkSync(join(dir, 'styles.css'));
		if (scenario === 'partial') writeFileSync(join(dir, 'SHA256SUMS'), files.slice(1).map(checksum).join(''));
		return spawnSync(process.execPath, ['--input-type=module', '-e', `
			import { verifyRelease } from './scripts/verify-release.mjs';
			import { basename, join } from 'node:path';
			import { copyFileSync } from 'node:fs';
			const [tag, commit, dir, scenario] = process.argv.slice(1);
			function gh(args) {
				if (args[0] === 'api' && args[1] === 'repos/cybersader/crosswalker/commits/refs/tags/' + tag) return scenario === 'wrong tag' ? 'b'.repeat(40) : commit;
				if (args[0] === 'release' && args[1] === 'view' && args[2] === tag && args[args.indexOf('--json') + 1] === 'assets') {
					const names = ['SHA256SUMS', ...${JSON.stringify(files)}];
					if (scenario === 'download extra') names.push('other.js');
					if (scenario === 'download missing') names.splice(1, 1);
					return JSON.stringify({ assets: names.reverse().map(name => ({name})) });
				}
				if (scenario.startsWith('download') && args[0] === 'release' && args[1] === 'download' && args[2] === tag) {
					const target = args[args.indexOf('--dir') + 1];
					for (const [i, arg] of args.entries()) if (arg === '--pattern') copyFileSync(join(dir, args[i + 1]), join(target, args[i + 1]));
					return;
				}
				if (scenario === 'unavailable') throw new Error('CLI unavailable');
				if (args[0] !== 'attestation' || args[1] !== 'verify' || args[args.indexOf('--source-digest') + 1] !== commit ||
					args[args.indexOf('--repo') + 1] !== 'cybersader/crosswalker' ||
					args[args.indexOf('--signer-workflow') + 1] !== 'cybersader/crosswalker/.github/workflows/release.yml') throw new Error('wrong verification policy');
				if (scenario === 'bad list signature' && basename(args[2]) === 'SHA256SUMS') throw new Error('rejected');
				if (scenario === 'bad signature' && basename(args[2]) === 'LICENSE') throw new Error('rejected');
				console.log('checked ' + basename(args[2]));
			}
			process.exitCode = verifyRelease(scenario.startsWith('download') ? [tag, commit] : [tag, commit, dir], gh) ? 0 : 1;
		`, tag, commit, dir, scenario], { encoding: 'utf8', timeout: 10000 });
	} finally {
		for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
		rmdirSync(dir);
	}
}

it.each(['match', 'download'])('verifies every digest and the list itself against the reviewed commit: %s', scenario => {
	const result = run(scenario);
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	for (const name of [...files, 'SHA256SUMS']) {
		expect(result.stdout).toContain('checked ' + name);
		expect(result.stdout).toContain('PASS ' + name);
	}
});

it.each([
	['changed', 'FAIL main.js'], ['missing', 'FAIL styles.css'], ['partial', 'FAIL SHA256SUMS'],
	['extra', 'FAIL other.js'], ['download extra', 'FAIL other.js'], ['download missing', 'FAIL main.js'],
	['bad list signature', 'FAIL SHA256SUMS'], ['unavailable', 'could not verify'], ['bad signature', 'FAIL LICENSE'], ['wrong tag', 'reviewed commit'],
])('does not accept %s', (scenario, message) => {
	const result = run(scenario);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain(message);
});

it('attests and uploads the checksum list for both draft types and checks the download', () => {
	const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
	// The install files come from the staged dist/ directory (minified styles.css),
	// and the checksum list names them without a directory.
	expect(workflow).toContain(`cd dist\n          sha256sum ${files.join(' ')} > SHA256SUMS`);
	const staged = [...files, 'SHA256SUMS'].map((file) => `dist/${file}`);
	expect(workflow).toContain(staged.map((file) => `            ${file}`).join('\n'));
	expect(workflow.split(`--title "$VERSION" --notes-file "$NOTES"`).slice(1)
		.map((rest) => rest.split('\n')[0].trim().split(' ').filter((arg) => !arg.startsWith('--')))).toEqual([staged, staged]);
	expect(workflow).toContain('node scripts/verify-release.mjs "$VERSION" "$GITHUB_SHA"');
});
