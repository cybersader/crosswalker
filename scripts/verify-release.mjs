import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = 'cybersader/crosswalker';
const files = ['main.js', 'manifest.json', 'styles.css', 'LICENSE', 'THIRD-PARTY-NOTICES.txt'];
const assets = ['SHA256SUMS', ...files];
const github = args => execFileSync('gh', args, { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });

function exactInventory(names) {
	const missing = new Set(assets);
	let ok = true;
	for (const name of names) {
		if (missing.delete(name)) continue;
		console.error(`FAIL ${name}: unexpected or duplicate file. Check the release and use a clean download directory.`);
		ok = false;
	}
	for (const name of missing) console.error(`FAIL ${name}: missing file. Download the complete release again.`);
	return ok && !missing.size;
}

// Read only the fixed asset names, never paths supplied by a checksum file.
function verifyFiles(dir, commit, gh) {
	if (!exactInventory(readdirSync(dir))) return false;
	let hashes;
	let ok = true;
	for (const name of assets) {
		const path = join(dir, name);
		let problem = 'file missing, empty or unreadable. Download the complete release again.';
		try {
			if (!lstatSync(path).isFile()) throw new Error();
			const bytes = readFileSync(path);
			if (!bytes.length) throw new Error();
			problem = 'could not verify the build attestation. Check the commit, GitHub CLI version, sign-in and connection.';
			gh(['attestation', 'verify', path, '--repo', repo, '--signer-workflow', `${repo}/.github/workflows/release.yml`,
				'--source-digest', commit, '--digest-alg', 'sha256']);
			if (name === 'SHA256SUMS') {
				problem = 'invalid or incomplete checksum list. Download all files from the same release.';
				const lines = bytes.toString('utf8').trimEnd().split('\n');
				if (lines.length !== files.length || !files.every((file, i) =>
					/^[a-f0-9]{64}  /.test(lines[i]) && lines[i].slice(66) === file)) throw new Error();
				hashes = new Map(files.map((file, i) => [file, lines[i].slice(0, 64)]));
			} else {
				problem = hashes ? 'SHA-256 mismatch. Download the file again and report a repeated mismatch.'
					: 'could not verify the checksum list. Restore a verified SHA256SUMS first.';
				if (hashes?.get(name) !== createHash('sha256').update(bytes).digest('hex')) throw new Error();
			}
			console.log(`PASS ${name}`);
		} catch {
			console.error(`FAIL ${name}: ${problem}`);
			ok = false;
		}
	}
	return ok;
}

export function verifyRelease(args, gh = github) {
	const [tag, commit, directory] = args;
	if (args.length < 2 || args.length > 3 || !/^\d+\.\d+\.\d+[-+.\w]*$/.test(tag) || !/^[a-f0-9]{40}$/.test(commit)) {
		console.error('Usage: node scripts/verify-release.mjs TAG REVIEWED_COMMIT_SHA [DOWNLOAD_DIRECTORY] (use the full 40-character commit)');
		return false;
	}
	let temporary;
	try {
		// Resolve the tag independently, including annotated tags. Never infer the reviewed SHA from the draft.
		if (gh(['api', `repos/${repo}/commits/refs/tags/${tag}`, '--jq', '.sha']).trim() !== commit) {
			throw new Error();
		}
		if (directory) return verifyFiles(resolve(directory), commit, gh);
		const release = JSON.parse(gh(['release', 'view', tag, '--repo', repo, '--json', 'assets']));
		if (!exactInventory(release.assets.map(asset => asset.name))) return false;
		temporary = mkdtempSync(join(tmpdir(), 'crosswalker-release-'));
		gh(['release', 'download', tag, '--repo', repo, '--dir', temporary, ...assets.flatMap(name => ['--pattern', name])]);
		return verifyFiles(temporary, commit, gh);
	} catch {
		for (const name of assets) console.error(`FAIL ${name}: could not verify the tag or download. Check the reviewed commit, tag, GitHub CLI sign-in and connection.`);
		return false;
	} finally {
		if (temporary) {
			for (const file of readdirSync(temporary)) unlinkSync(join(temporary, file));
			rmdirSync(temporary);
		}
	}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	if (!verifyRelease(process.argv.slice(2))) process.exitCode = 1;
}
