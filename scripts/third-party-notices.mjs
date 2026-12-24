import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const readFile = path => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n');
const listFiles = dir => readdirSync(new URL(dir, root));
const projectRoot = fileURLToPath(root).replaceAll('\\', '/');
const inventory = 'THIRD-PARTY-NOTICES.txt';
const reviewedTables = new Set([
	'recipes/import/crosswalks/nist-csf-2-to-nist-800-53.sssom.tsv',
	'tools/fixtures/realistic/moonwharf-to-glowbuoy.sssom.tsv',
	'tools/fixtures/realistic/moonwharf-to-mothwake.sssom.tsv',
]);
export const metafilePath = 'node_modules/.cache/crosswalker/sqlite-build-metafile.json';

// Use contributing inputs, not the top-level dependencies or even all parsed modules.
// The worker is bundled separately and appears in the main input map as one string.
export function bundledPackages(meta) {
	const dirs = new Set();
	const main = meta.outputs['main.js'];
	if (!main) throw new Error('Expected the production main.js input map. Run bun run build first.');
	const outputs = [main];
	if (Object.entries(main.inputs).some(([path, input]) => input.bytesInOutput && path.startsWith('crosswalker-tier2-worker-text:'))) {
		if (!meta.worker?.outputs) throw new Error('Missing embedded worker input map. Run bun run build first.');
		outputs.push(...Object.values(meta.worker.outputs));
	}
	for (const output of outputs) {
		for (const [path, input] of Object.entries(output.inputs)) {
			if (!input.bytesInOutput) continue;
			// Virtual SQLite inputs include an absolute prefix. Keep nested installations
			// distinct so each notice comes from the package that supplied the bytes.
			const normalized = path.replaceAll('\\', '/');
			const parts = normalized.split(/(?<![^/])node_modules\//);
			if (parts.length === 1) {
				const worker = normalized.replace(/^crosswalker-tier2-worker-text:/, '');
				const local = worker.startsWith(projectRoot) ? worker.slice(projectRoot.length) : worker;
				if (reviewedTables.has(local)) continue;
				if (!local.split('/').includes('..') && /^(?:src\/|(?:spec|recipes)\/.+\.json$|manifest\.json$)/.test(local)) continue;
				throw new Error(`Review the contributing input ${path} and add its notice before building.`);
			}
			const leaf = parts.pop();
			const name = leaf.split('/').slice(0, leaf.startsWith('@') ? 2 : 1).join('/');
			dirs.add(['', ...parts.slice(1), name].join('node_modules/'));
		}
	}
	return [...dirs].sort();
}

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isLockedPackage(key, name, version, lock) {
	const id = `${name}@${version}`;
	if (lock.some(line => line.trimStart().startsWith(`"${key}": ["${id}",`))) return true;
	// Direct tarball dependencies (e.g. SheetJS xlsx from cdn.sheetjs.com) record
	// their URL in bun.lock instead of a registry version. Require the exact URL
	// declared in the workspace section, a matching versioned .tgz suffix, and a
	// SHA-512 integrity hash.
	const entryPattern = new RegExp(
		`^"${escapeRegExp(key)}": \\["${escapeRegExp(name)}@(https://[^"]+)",.*, "sha512-[A-Za-z0-9+/=]+"\\],?$`,
	);
	for (const line of lock) {
		const match = line.trimStart().match(entryPattern);
		if (!match) continue;
		const url = match[1];
		if (url.endsWith(`-${version}.tgz`) && lock.some(decl => decl.trimStart().startsWith(`"${key}": "${url}"`))) {
			return true;
		}
	}
	return false;
}

function section(dir, lock, dirs, read, list) {
	const notice = list(dir).find(file => /^notice(?:$|[._-])/i.test(file));
	if (notice) throw new Error(`Review the additional notice ${dir}/${notice} and include it before building.`);
	const name = dir.split('node_modules/').at(-1);
	const pkg = JSON.parse(read(`${dir}/package.json`));
	const id = `${name}@${pkg.version}`;
	const key = dir.replaceAll('node_modules/', '');
	if (pkg.name !== name || !isLockedPackage(key, name, pkg.version, lock)) {
		throw new Error(`Expected ${id} in bun.lock. Run bun install --frozen-lockfile and review the inventory.`);
	}
	if (typeof pkg.license !== 'string' || !pkg.license.trim()) throw new Error(`Review the licence field for ${id}: it is missing or not text.`);
	const heading = `=== ${id} (${pkg.license}) ===`;
	if (name === '@sqlite.org/sqlite-wasm') {
		// This distribution omits LICENSE.md. Keep its binding notice and share
		// the full Apache text only while the reviewed source is also bundled.
		if (pkg.license !== 'Apache-2.0' || !dirs.includes('node_modules/xlsx')
			|| JSON.parse(read('node_modules/xlsx/package.json')).license !== pkg.license) {
			throw new Error(`Review the shared Apache-2.0 licence text for ${id} before building.`);
		}
		const binding = read(`${dir}/dist/index.mjs`);
		const sdk = '5.0.5';
		const versions = binding.match(/^\*\* Emscripten SDK: .*$/gm);
		if (versions?.length !== 1 || versions[0] !== `** Emscripten SDK: ${sdk}`) {
			throw new Error(`Review the Emscripten SDK version and refresh its licence text for ${id} before building.`);
		}
		const runtime = read(`scripts/emscripten-${sdk}-LICENSE.txt`).trimEnd();
		if (!runtime) throw new Error('Restore the reviewed Emscripten licence before building.');
		const header = binding.match(/\/\* @preserve\n\*\*\n(\*\* LICENSE for the sqlite3[\s\S]*?)\n\*\//);
		if (!header) throw new Error('Review the new SQLite binding licence header.');
		return [heading, `Sources: ${dir}/package.json, README.md and dist/index.mjs`,
			'Wrapper: https://github.com/sqlite/sqlite-wasm/blob/main/LICENSE.md',
			'Apache License 2.0 terms are reproduced in the xlsx section below.',
			'', header[1], '', `Emscripten SDK ${sdk}: https://github.com/emscripten-core/emscripten/blob/${sdk}/LICENSE`,
			'', runtime].join('\n');
	}
	const lines = [heading, `Source: ${dir}/LICENSE`];
	// Keep the credits, not the source comment delimiters, inside the footer.
	if (name === 'jsonata' || name === 'xlsx') {
		const source = `${dir}/${name === 'jsonata' ? 'jsonata.js' : 'xlsx.mjs'}`;
		const pattern = name === 'jsonata' ? /© Copyright IBM Corp\..+/g : /^\/\*.*\(C\).*SheetJS.*$/gm;
		const credits = read(source).match(pattern);
		if (!credits) throw new Error(`Review changed credits in ${source}.`);
		lines.push(`Additional credits from ${source}:`, ...new Set(credits.map(line => line.replace(/^\/\*!? | \*\/$/g, ''))));
	}
	const missing = `Missing or empty licence text for ${id}. Review ${dir}/LICENSE and update the notice generator before building.`;
	let text;
	try { text = read(`${dir}/LICENSE`).trimEnd(); }
	catch { throw new Error(missing); }
	if (!text) throw new Error(missing);
	return [...lines, '', text].join('\n');
}

function safeComment(text) {
	if (text.includes('*/')) throw new Error('Licence text contains a comment terminator. Review the notice sources before embedding.');
	return text;
}

export function generateNotices(dirs, read = readFile, list = listFiles) {
	const lock = read('bun.lock').split('\n');
	return safeComment([
		'Crosswalker third-party notices\nGenerated by bun run notices:write. Bundled code is minified for distribution.\nSee https://crosswalker.io/development/release-inventory/ for scope and outstanding reviews.',
		...dirs.map(dir => section(dir, lock, dirs, read, list)),
	].join('\n\n') + '\n');
}

export function checkedFooter(meta, read = readFile, list = listFiles) {
	const notices = generateNotices(bundledPackages(meta), read, list);
	const stale = `${inventory} does not match the bundled packages. Run bun run notices:write, review the changes and rebuild.`;
	let reviewed;
	try { reviewed = read(inventory); }
	catch { throw new Error(stale); }
	if (notices !== reviewed) throw new Error(stale);
	const license = safeComment(read('LICENSE'));
	if (!license.trim()) throw new Error('Restore the project LICENSE before building.');
	return `\n/*! Crosswalker licence\n${license}\n${notices}*/\n`;
}

export function verifyNotices(meta, script, read = readFile, list = listFiles) {
	if (!script.endsWith(checkedFooter(meta, read, list))) {
		throw new Error('main.js is missing the complete licence footer. Run bun run build and check the production output.');
	}
	console.log(`[crosswalker notices] main.js contains the Crosswalker licence and all ${bundledPackages(meta).length} bundled package notices. ${inventory} matches.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	if (process.argv.includes('--write') || process.argv.includes('--check')) {
		let meta;
		try { meta = JSON.parse(readFile(metafilePath)); }
		catch { throw new Error('Missing or invalid production input map. Run bun run build first.'); }
		if (process.argv.includes('--write')) writeFileSync(new URL(inventory, root), generateNotices(bundledPackages(meta)));
		else verifyNotices(meta, readFileSync(new URL('main.js', root), 'utf8'));
	} else {
		// Jest checks the reviewed sources before building. Only production's
		// metafile can establish completeness; never use this list for --write.
		const dirs = [...readFile(inventory).matchAll(/^Sources?: (node_modules\/.*)\/(?:LICENSE|package\.json)/gm)].map(match => match[1]);
		process.stdout.write(generateNotices(dirs, readFile));
	}
}
