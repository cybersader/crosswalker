// Run from the repository root on Linux: node tools/scale/run.mjs
// --fixture creates just the first table vault for the optional desktop spec.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';

const fixtureOnly = process.argv.includes('--fixture');
mkdirSync('.workspace', { recursive: true });
const root = fixtureOnly ? '.workspace/scale-desktop' : mkdtempSync('.workspace/scale-');
if (fixtureOnly) mkdirSync(root); // Never overlay an earlier run.
console.log(`Disposable fixtures: ${root}`);
const controls = Array.from({ length: 1000 }, (_, i) => ({ id: `c-${i}`, title: `Control ${i}` }));
for (const id of ['demo-a', 'demo-b']) {
	writeFileSync(join(root, `${id}.csv`), ['id,title', ...controls.map(c => `${c.id},${c.title}`)].join('\n'));
}
const source = join(root, 'scale.sssom.tsv');
const changed = join(root, 'refresh.sssom.tsv');
for (const file of [source, changed]) {
	const rows = Array.from({ length: 10_000 }, (_, i) => {
		// Ten distinct targets per subject. Refresh only the confidence on every hundredth row.
		const subject = Math.floor(i / 10);
		const target = (subject + i % 10) % controls.length;
		const confidence = file === changed && i % 100 === 0 ? '0.8' : '1';
		return `demo-a:c-${subject}\tskos:exactMatch\tdemo-b:c-${target}\tsemapv:ManualMappingCuration\t${confidence}`;
	});
	writeFileSync(file, ['# mapping_set_id: "urn:example:synthetic"', '# license: "https://creativecommons.org/publicdomain/zero/1.0/"',
		'subject_id\tpredicate_id\tobject_id\tmapping_justification\tconfidence', ...rows].join('\n'));
}

// Compile the test adapter once, outside the timed Node processes.
const project = join(root, 'project.cjs');
if (!fixtureOnly) buildSync({
	entryPoints: ['tools/scale/project.ts'], outfile: project, bundle: true, platform: 'node',
	alias: { obsidian: './tests/__mocks__/obsidian.ts' },
});

function measure(label, command, ...args) {
	const memory = execFileSync('free', ['-m'], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
	if (Number(memory.split('\n')[1].trim().split(/\s+/).at(-1)) < 4096) throw new Error('Less than 4 GiB available. Retry later.');
	const log = join(root, 'time.txt');
	const start = performance.now();
	const output = execFileSync('time', ['-v', '-o', log, command, ...args], {
		encoding: 'utf8', timeout: 180_000, env: { ...process.env, LC_ALL: 'C' },
	});
	const ms = Math.round(performance.now() - start);
	const peakKiB = Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(readFileSync(log, 'utf8'))[1]);
	console.log(label, ms, 'ms', peakKiB, 'KiB', output.trim().split('\n')[0]);
	return output;
}

for (let run = 1; run <= (fixtureOnly ? 1 : 3); run++) {
	for (const form of fixtureOnly ? ['table'] : ['table', 'notes']) {
		const dir = join(root, `${form}-${run}`);
		const vault = join(dir, 'vault');
		mkdirSync(vault, { recursive: true });
		console.log(vault);
		const cw = (label, verb, ...args) => measure(label, 'bun', 'run', 'cw', '--', verb, '--vault', vault, ...args);
		const frameworks = [];
		for (const id of ['demo-a', 'demo-b']) {
			const summary = cw(id, 'import', '--source', join(root, `${id}.csv`), '--ontology', id, '--destination', id, '--deterministic');
			assert.match(summary, /Imported 1000 rows/);
			frameworks.push(/Set id: (iset-[a-z0-9]+)/.exec(summary)[1]);
		}
		const mappings = (label, file, set) => form === 'table'
			? measure(label, 'bun', '--preload', './cli/preload.ts', 'tools/scale/table.ts', vault, file, ...(set ? [set] : []))
			: cw(label, 'import', '--source', file, '--destination', 'Maps', '--deterministic', ...(set ? ['--set', set] : []));
		const set = /Set id: (iset-[a-z0-9]+)/.exec(mappings('import', source))?.[1];
		assert.ok(set);
		assert.ok(mappings('refresh', changed, set).includes(`Set id: ${set}.`));
		const fixtures = 'tests/fixtures/oscal-1.2.3';
		for (const name of ['source.json', 'target.json']) {
			const doc = JSON.parse(readFileSync(join(fixtures, name), 'utf8'));
			doc.catalog.groups[0].controls = controls;
			writeFileSync(join(vault, name), JSON.stringify(doc));
		}
		copyFileSync(join(fixtures, 'bindings.json'), join(vault, 'bindings.json'));
		if (fixtureOnly) {
			// Store canonical query definitions. The plugin regenerates the two views on load.
			for (const [slug, recipe, params, suffix] of [
				['table', 'skos-hierarchy-narrower', { framework_set: frameworks[0] }, '1'],
				['pivot', 'nist-csf-coverage-matrix', { mapping_set: set, confidence_threshold: 0.7 }, '2'],
			]) {
				const path = `_crosswalker/queries/${slug}`;
				mkdirSync(join(vault, path), { recursive: true });
				const query = { query_id: `q-2026-12-13-0000000${suffix}`, slug, recipe, shape: slug, params,
					view_file: `${path}/view.base`, generated_at: '2026-12-13T00:00:00Z', schema_version: 2 };
				writeFileSync(join(vault, path, 'index.md'), `---\ncrosswalker_query: ${JSON.stringify(query)}\n---\n`);
			}
			continue;
		}
		for (const format of ['sssom', 'strm', 'oscal']) {
			const out = join(dir, format === 'oscal' ? 'oscal.json' : `${format}.tsv`);
			const args = ['--folder', 'Maps', '--format', format, '--out', out,
				...(format === 'oscal' ? ['--bindings', 'bindings.json'] : [])];
			let summary = cw(format, 'export', ...args);
			if (format === 'oscal' && !summary.trim() && !statSync(out, { throwIfNoEntry: false })) {
				// Bun can exit 0 during the asynchronous digest work. Retain the failed
				// observation above and time the same CLI with an explicit event-loop handle.
				console.warn('OSCAL exited silently without output. Measuring separately with a keepalive.');
				summary = measure('oscal-keepalive', 'bun', '--preload', './cli/preload.ts', '-e',
					"setInterval(() => {}, 1000); await import('./cli/main.ts')", 'cli/main.ts', 'export', '--vault', vault, ...args);
			}
			assert.match(summary, /Exported 10,?000 /);
			if (format === 'oscal') assert.equal(JSON.parse(readFileSync(out, 'utf8'))['mapping-collection'].mappings[0].maps.length, 10_000);
			if (format === 'sssom') assert.equal(readFileSync(out, 'utf8').split('\n').filter(line => line.startsWith('demo-a:') && line.split('\t').includes('0.8')).length, 100);
			console.log(format, statSync(out).size, 'bytes', ...(format === 'strm' ? [statSync(join(dir, 'strm.mapping-set.json')).size, 'companion bytes'] : []));
		}
		measure('index', process.execPath, project, vault);
	}
}
