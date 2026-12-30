/**
 * Makes the fixtures in this folder by running an older release's own code.
 * Run it inside a worktree of that release, never in the current checkout: see
 * README.md in this folder. All names, ids and labels are invented.
 */
/* eslint-disable */
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const FIXED = Date.UTC(2026, 9, 1, 12, 0, 0);
const RealDate = Date;
class FixedDate extends RealDate {
	constructor(...args: any[]) { super(...((args.length ? args : [FIXED]) as [number])); }
	static now(): number { return FIXED; }
}
(globalThis as any).Date = FixedDate;
let seed = 7;
crypto.getRandomValues = ((bytes: Uint8Array) => {
	for (let i = 0; i < bytes.length; i += 1) { seed = (seed * 48271) % 2147483647; bytes[i] = seed & 255; }
	return bytes;
}) as any;

/** `continueFrom` names a fixture an even older release made; this release then refreshes it. */
const [version, outDir, continueFrom] = process.argv.slice(2);
const root = process.cwd();
const { createFsApp } = await import(join(root, 'cli/fs-app.ts'));
const { importSssom } = await import(join(root, 'src/import/sssom-importer.ts'));

const concept = (curie: string, title: string, set: string) => `---
curie: ${curie}
kind: control
title: ${title}
_crosswalker:
  spec_version: https://crosswalker.dev/spec/tier1.schema.json
  produced_at: 2026-10-01T12:00:00.000Z
  import_set:
    id: ${set}
    scheme: endpoint-v1
    ontology: ${curie.split(':')[0]}
---
# ${title}
`;
const COLUMNS = 'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence';
// 0.1.0 to 0.1.2 refuse an empty label or confidence, so their rows are complete.
const complete = ['0.1.0', '0.1.1', '0.1.2'].includes(version) || !!continueFrom;
const tsv = (declared: boolean) => [
	...(declared ? ['# mapping_set_id: "https://example.test/acme-to-beta"', '# mapping_provider: "Example provider"'] : []),
	'# subject_source: "acme"',
	'# object_source: "beta"',
	COLUMNS,
	'acme:AC-1\tAccess policy\tskos:exactMatch\tbeta:B-10\tAccess rules\tsemapv:ManualMappingCuration\t0.9',
	'acme:AC-2\tAccount review\tskos:relatedMatch\tbeta:B-20\tAccount checks\tsemapv:ManualMappingCuration\t' + (complete ? '0.4' : ''),
	`acme:AC-3(1)\t${complete ? 'Shared accounts' : ''}\tskos:broadMatch\tbeta:B-30\t${complete ? 'Shared logins' : ''}\tsemapv:ManualMappingCuration\t0.50`,
	'',
].join('\n');

function snapshot(dir: string): Record<string, string> {
	const files: Record<string, string> = {};
	const walk = (at: string) => {
		for (const name of readdirSync(at).sort()) {
			const full = join(at, name);
			if (name === '.trash') continue;
			if (statSync(full).isDirectory()) walk(full);
			else files[relative(dir, full)] = readFileSync(full, 'utf8');
		}
	};
	walk(dir);
	return files;
}
async function make(name: string, declared: boolean, run: (app: any, source: string) => Promise<void>, start: Record<string, string> = {}): Promise<void> {
	seed = 7;
	const dir = mkdtempSync(join(tmpdir(), 'cw-old-'));
	const app = createFsApp(dir);
	for (const [path, text] of Object.entries(start)) await app.vault.create(path, text);
	if (!continueFrom) await app.vault.create('Frameworks/Acme/AC-1.md', concept('acme:AC-1', 'Access policy', 'iset-acme00'));
	if (!continueFrom) await app.vault.create('Frameworks/Beta/B-10.md', concept('beta:B-10', 'Access rules', 'iset-beta00'));
	const source = tsv(declared);
	await run(app, source);
	writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify({ version, source, files: snapshot(dir) }, null, '\t')}\n`);
	rmSync(dir, { recursive: true });
	console.log(`${version}: wrote ${name}.json`);
}
const ok = (result: any): any => {
	if (!result.generation?.success || result.generation.errors.length) throw new Error(JSON.stringify(result.generation?.errors ?? result.parse.errors));
	return result.generation;
};
const load = (app: any, source: string, options = {}) => importSssom(app, source, null, null, { importSet: 'new', ...options });

if (continueFrom) {
	const earlier = JSON.parse(readFileSync(continueFrom, 'utf8'));
	const id = /id: (iset-(?!acme|beta)[a-z0-9]{6})/.exec(Object.values(earlier.files).join('\n'))![1];
	await make(`${earlier.version}-refreshed-by-${version}`, true, async (app, source) => {
		ok(await load(app, source, { importSet: { id } }));
	}, earlier.files);
	process.exit(0);
}
await make(`${version}-notes`, version !== '0.1.5', async (app, source) => { ok(await load(app, source)); });
// A source framework whose own name ends in "-to", so its recipe id reads "acme-to-to-beta".
const endsInTo = (source: string) => source.replaceAll('acme', 'acme-to');
await make(`${version}-ends-in-to-notes`, true, async (app, source) => { ok(await load(app, endsInTo(source))); });
if (existsSync(join(root, 'src/mappings/mapping-conversion.ts'))) {
	const { startConversion } = await import(join(root, 'src/mappings/mapping-conversion.ts'));
	const convert = async (app: any, id: string, to: string) => {
		const done = await startConversion(app, {}, id, to);
		if (!done.ok) throw new Error(done.reason);
	};
	await make(`${version}-table`, true, async (app, source) => { ok(await load(app, source, { mappingForm: 'table' })); });
	await make(`${version}-ends-in-to-table`, true, async (app, source) => { ok(await load(app, endsInTo(source), { mappingForm: 'table' })); });
	await make(`${version}-notes-to-table`, true, async (app, source) => { await convert(app, ok(await load(app, source)).importSetId, 'table'); });
	await make(`${version}-table-to-notes`, true, async (app, source) => { await convert(app, ok(await load(app, source, { mappingForm: 'table' })).importSetId, 'notes'); });
	// A conversion stopped after its first old file went to the trash.
	for (const to of ['table', 'notes']) await make(`${version}-interrupted-to-${to}`, true, async (app, source) => {
		const id = ok(await load(app, source, to === 'table' ? {} : { mappingForm: 'table' })).importSetId;
		const trash = app.vault.trash;
		let moved = 0;
		app.vault.trash = async (...args: unknown[]) => {
			if (to === 'notes' || (moved += 1) > 1) throw new Error('locked');
			return trash(...args);
		};
		if ((await startConversion(app, {}, id, to)).phaseReached !== 'retiring') throw new Error('expected to stop while retiring');
	});
}
