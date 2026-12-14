// Shared evidence for Jest and the real desktop. Snapshot each generation BEFORE
// the next one: a receipt fingerprints the bytes at write time, not future edits.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'expect';
import { unzipSync, zipSync } from 'fflate';
import { JSON_SCHEMA, load } from 'js-yaml';
import Papa from 'papaparse';
import Ajv from 'ajv';
import Ajv2019 from 'ajv/dist/2019';
import addFormats from 'ajv-formats';
import { managedContentEquivalent } from '../src/generation/managed-equivalence';
import { splitNoteText } from '../src/generation/note-text';
import { validateTier1Frontmatter } from '../src/validation/validator';
import { normalizeRecipe } from '../src/import/recipe-document';
import { sha256CanonicalJson } from '../src/audit/contracts/canonical-json';
import { validateExecutionRecord, validatePackageManifest } from '../src/audit/contracts/validators';
import type { ExecutionRecord, PackageManifest, PackageArtifact } from '../src/audit/contracts/types';

export const destination = 'Frameworks/Release demo';
export const mappings = '_crosswalker/mappings/demo-a-to-demo-b';
export const trail = '_crosswalker/executions';
export const recipePath = '_crosswalker/import-recipes/release-demo.json';
export const csv = 'demo-a.csv';
export const bridge = 'bridge.sssom.tsv';
export const reviewed = `${destination}/Coral/s.md`;
export const exportsAt = [`${mappings}.export.tsv`, `${mappings}.export.oscal.json`];
const fixture = (name: string) => readFileSync(join('tests/fixtures', name), 'utf8');
export const inputs = {
	[recipePath]: fixture('release-scenario/release-demo.json'),
	[bridge]: fixture(`release-scenario/${bridge}`),
	...Object.fromEntries(['source.json', 'target.json', 'bindings.json'].map(name => [name, fixture(`oscal-1.2.3/${name}`)])),
};
export const original = fixture(`release-scenario/${csv}`);
export const changed = original.replace('Confirm measure s.', 'Confirm revised measure s.');
export const annotate = (note: string) => note.replace(/^---\n/, '---\nreview_status: approved\nreviewer: Example\n') + '\nOwner prose.\n';
export const hash = (data: string | Uint8Array) => `sha256-${createHash('sha256').update(data).digest('hex')}`;
const recipe = JSON.parse(inputs[recipePath]);
const recipeDigest = 'sha256-a9651f75883a06bcab2fa51ac45d155ececa07839cd075b0664b734704e345a7';
const mappingRecipeDigest = 'sha256-b6ff504aeaf011642c692a7eabd271ce920d9820820914f697da6e7610fc8532';
const pluginVersion = JSON.parse(readFileSync('manifest.json', 'utf8')).version;
const release = {
	mapping_set_id: 'urn:example:synthetic', mapping_set_version: '1', id_origin: 'declared', assertion_count: 1,
	membership_digest: 'sha256-5ef45a3e8b0dcb7b8d07ec200521731b7ec599778e814ee1d41a0e17e26c3108',
	content_digest: 'sha256-07d53a71185035e78289c0e82889225092f0fe5cd0d89fb0eeab08eaa2bd6e0b',
};
const yaml = (s: string) => load(s, { schema: JSON_SCHEMA });
const front = (s: string) => yaml(splitNoteText(s).frontmatterText) as Record<string, any>;
const read = (vault: string, path: string) => readFileSync(join(vault, path), 'utf8');
export function receiptIds(vault: string) {
	return existsSync(join(vault, trail)) ? readdirSync(join(vault, trail)).filter(f => /^exec-.*\.json$/.test(f)).map(f => f.slice(0, -5)) : [];
}
export type Notes = Record<string, string>;
export function notes(vault: string, folder: string): Notes {
	const paths = readdirSync(join(vault, folder), { recursive: true, encoding: 'utf8' })
		.filter(f => f.endsWith('.md')).map(f => `${folder}/${f.replace(/\\/g, '/')}`).sort();
	return Object.fromEntries(paths.map(p => [p, read(vault, p)]));
}
export class Scenario {
	readonly stages: Notes[] = [];
	readonly receipts: ExecutionRecord[] = [];
	beforeRefresh: Notes = {};
	private readonly previous: Set<string>;
	constructor(readonly vault: string) {
		this.previous = new Set(receiptIds(vault));
		for (const path of [destination, mappings, ...exportsAt]) expect(existsSync(join(vault, path))).toBe(false);
		expect(hash(original)).toBe('sha256-737c7b1d257ceaf88f95574ec79870bfbb9910dc906c64611d149f1db09bff60');
		expect(hash(inputs[bridge])).toBe('sha256-16c2000c84cf4a6e911f1ca3d4da0531c8ee7b42c46f89b05b5dd81a8bd5f29b');
	}
	get set() { return this.receipts[0].import_set_id!; }
	get ids() { return this.receipts.map(r => r.execution_id); }
	get pending() { return receiptIds(this.vault).filter(id => !this.previous.has(id)); }
	captureBeforeRefresh() {
		// Actual bytes after the owner's edits, before either surface starts writing.
		this.beforeRefresh = notes(this.vault, destination);
		expect(this.beforeRefresh).toEqual({ ...this.stages[1], [reviewed]: annotate(this.stages[1][reviewed]) });
	}
	capture(folder?: string) {
		const ids = this.pending;
		expect(ids).toHaveLength(1);
		const id = ids[0];
		this.previous.add(id);
		const r: ExecutionRecord = JSON.parse(read(this.vault, `${trail}/${id}.json`));
		expect(r.execution_id).toBe(id);
		this.receipts.push(r);
		if (folder) this.stages.push(notes(this.vault, folder));
		return r;
	}
}

export function checkNotes([first, again, refreshed, mapping]: Notes[]) {
	expect(again).toEqual(first);
	expect(Object.keys(refreshed)).toEqual(Object.keys(first));
	const rows = Papa.parse<Record<string, string>>(original, { header: true, skipEmptyLines: true }).data;
	expect(Object.keys(first)).toHaveLength(20);
	const changedContent: string[] = [];
	for (const { id, family, title, description } of rows) {
		const path = `${destination}/${family}/${id}.md`;
		expect(front(first[path])).toMatchObject({ curie: `demo-a:${id}`, family, title });
		expect(first[path]).toContain(description);
		expect(managedContentEquivalent(first[path], again[path], { parseYaml: yaml }).equal).toBe(true);
		// Each note records the fingerprint of the entire CSV, not its row.
		const { differences } = managedContentEquivalent(again[path], refreshed[path], {
			parseYaml: yaml, userPreserve: path === reviewed ? ['review_status', 'reviewer'] : [],
		});
		const sourceHash = 'frontmatter: _crosswalker.source_ref.source_hash';
		if (differences.some(d => d !== sourceHash)) changedContent.push(path);
		if (path !== reviewed) expect(differences).toEqual([sourceHash]);
	}
	expect(changedContent).toEqual([reviewed]);
	// JSON_SCHEMA rejects duplicate YAML keys. Match the entire body, including
	// the single user paragraph outside the managed region, without rendering it.
	expect(front(refreshed[reviewed])).toMatchObject({
		curie: 'demo-a:s', title: 'Control s', family: 'Coral', review_status: 'approved', reviewer: 'Example',
	});
	expect(splitNoteText(refreshed[reviewed]).body).toBe([
		'<!-- crosswalker:body:start v=1 -->', '# s', '', 'Confirm revised measure s.',
		'<!-- crosswalker:body:end -->', '', 'Owner prose.', '',
	].join('\n'));
	expect(Object.values(mapping).map(front)).toEqual(expect.arrayContaining([
		expect.objectContaining({ kind: 'mapping-set', ...release }),
		expect.objectContaining({ kind: 'crosswalk-edge', subject_id: 'demo-a:s', predicate_id: 'is_equivalent_to', object_id: 'demo-b:t', mapping_set_id: release.mapping_set_id }),
	]));
}

export function auditEvents(run: Scenario) {
	return read(run.vault, `${trail}/audit-events.ndjson`).trim().split('\n').map(s => JSON.parse(s)).filter(e => run.ids.includes(e.execution_id));
}

export function checkReceipts(run: Scenario, surface: 'ui' | 'cli') {
	const ui = surface === 'ui';
	expect(run.receipts).toHaveLength(6);
	expect(run.set).not.toBe(run.receipts[3].import_set_id);
	const events = auditEvents(run);
	const sources = [original, original, changed, inputs[bridge]];
	for (const [i, r] of run.receipts.entries()) {
		expect(validateExecutionRecord(r).errors).toEqual([]);
		expect(r.status).toBe('succeeded');
		expect(r.operation).toBe(['import', 'replay', 'replay', 'crosswalk-import', 'export', 'export'][i]);
		const written = events.filter(e => e.execution_id === r.execution_id && e.event === 'record_written');
		expect(written).toHaveLength(1);
		expect(written[0].trace_id).toBe(r.trace_id);
		expect(written[0].path).toBe(`${trail}/${r.execution_id}.json`);
		if (r.outputs.state !== 'recorded') throw Error(`No outputs recorded for ${r.execution_id}`);
		const files = i < 4 ? run.stages[i] : { [exportsAt[i - 4]]: read(run.vault, exportsAt[i - 4]) };
		expect(r.outputs.items.map(o => o.path).sort()).toEqual(i === 1 ? [] : Object.keys(files).sort());
		for (const item of r.outputs.items) {
			const data = files[item.path];
			expect(item).toMatchObject({ sha256: hash(data), byte_length: Buffer.byteLength(data) });
			if (i < 4) expect(front(data)._crosswalker.execution_id).toBe(r.execution_id);
			if (i === 2) {
				expect(item.action).toBe('updated');
				expect(item.previous_sha256).toBe(hash(run.beforeRefresh[item.path]));
			} else {
				expect(item.action).toBe('created');
				expect(item).not.toHaveProperty('previous_sha256');
			}
		}
		expect(r.producer).toEqual(ui
			? { kind: 'plugin-engine', name: 'crosswalker-plugin', version: pluginVersion }
			: { kind: 'cli', name: 'crosswalker-cli' });
		if (i >= 4) {
			expect(r.mapping_set).toEqual({ ...release, import_set_id: run.receipts[3].import_set_id });
			expect(r.import_set_id).toBe(run.receipts[3].import_set_id);
			expect(r.recipe).toBeUndefined();
			expect(r.inputs).toEqual([]);
			expect(r.outputs.items[0].kind).toBe(i === 4 ? 'sssom-tsv' : 'oscal-json');
			expect(r.write_policy.overwrite_mode).toBe(ui && i === 5 ? 'error' : 'replace');
			expect(r.validation).toEqual({ status: 'skipped', checked_count: 0, passed_count: 0, failed_count: 0 });
			continue;
		}
		const mapping = i === 3;
		if (mapping || ui) expect(r.trace_id).toBeTruthy();
		else expect(r.trace_id).toBeUndefined();
		expect(r.inputs[0].path).toBe(mapping ? (ui ? bridge : undefined) : (ui ? undefined : csv));
		expect(r.inputs[0].selectors).toEqual(mapping ? { format: 'sssom-tsv' } : (ui ? undefined : { format: 'csv' }));
		expect(r.recipe?.source).toBe(ui && !mapping ? 'inline' : undefined);
		expect(r.write_policy.overwrite_mode).toBe(mapping && ui ? 'skip' : !i && !ui ? 'error' : 'replace');
		const source = sources[i];
		expect(r.inputs).toEqual([expect.objectContaining({ role: i === 3 ? 'mappings' : 'source', label: i === 3 ? bridge : csv, sha256: hash(source), byte_length: Buffer.byteLength(source) })]);
		const kept = JSON.parse(read(run.vault, `_crosswalker/import-sets/${r.import_set_id}/recipe-${r.recipe!.recipe_document_digest}.json`));
		const expectedDigest = mapping ? mappingRecipeDigest : recipeDigest;
		expect(r.recipe).toMatchObject({ id: kept.recipe, recipe_document_digest: expectedDigest });
		expect(sha256CanonicalJson(normalizeRecipe(kept))).toBe(expectedDigest);
		if (i < 3) {
			expect(kept).toEqual(recipe);
			expect(r.import_set_id).toBe(run.set);
		} else expect(r.mapping_set).toMatchObject({ ...release, import_set_id: r.import_set_id });
		const checked = i === 3 ? 1 : 20;
		expect(r.validation).toEqual({ status: 'passed', checked_count: checked, passed_count: checked, failed_count: 0, schema_ids: ['https://crosswalker.dev/spec/tier1.schema.json'] });
		for (const data of Object.values(files)) {
			const fm = front(data);
			expect(fm._crosswalker.import_set.id).toBe(r.import_set_id);
			expect(fm._crosswalker.recipe.recipe_document_digest).toBe(r.recipe!.recipe_document_digest);
			if (i < 3) expect(fm._crosswalker.source_ref.source_hash).toBe(hash(source));
			if (fm.kind !== 'mapping-set') expect(validateTier1Frontmatter(fm).errors).toEqual([]);
		}
	}
}

// Same pinned upstream schemas and typed TSV cells as sssom-conformance and export-oscal.
export function checkExports([tsv, json]: string[]) {
	const lines = tsv.trimEnd().split('\n');
	const header = yaml(lines.filter(s => s.startsWith('# ')).map(s => s.slice(2)).join('\n')) as Record<string, unknown>;
	const rows = Papa.parse<Record<string, string>>(lines.filter(s => !s.startsWith('# ')).join('\n'), { header: true, delimiter: '\t' });
	expect(rows.errors).toEqual([]);
	const assertions = rows.data.map(row => Object.fromEntries(Object.entries(row).filter(([,v]) => v).map(([k,v]) => [k, k === 'confidence' ? Number(v) : v])));
	const ajv = addFormats(new Ajv2019({ strict: false })).addSchema(JSON.parse(fixture('sssom-1.0.0/sssom_schema.schema.json')));
	const validate = ajv.compile({ $ref: 'https://w3id.org/sssom/schema/#/$defs/MappingSet' });
	expect(validate({ ...header, mappings: assertions }) ? [] : validate.errors).toEqual([]);
	expect(header).toMatchObject({ mapping_set_id: release.mapping_set_id, mapping_set_version: release.mapping_set_version });
	expect(assertions).toEqual([expect.objectContaining({ subject_id: 'demo-a:s', predicate_id: 'skos:exactMatch', object_id: 'demo-b:t' })]);
	const oscal = JSON.parse(json);
	const valid = addFormats(new Ajv({ strict: false })).compile(JSON.parse(fixture('oscal-1.2.3/oscal_mapping_schema.json')));
	expect(valid(oscal) ? [] : valid.errors).toEqual([]);
	const collection = oscal['mapping-collection'];
	expect(collection.metadata).toMatchObject({ 'document-ids': [{ identifier: release.mapping_set_id }], version: release.mapping_set_version });
	expect(collection.mappings.flatMap((m: any) => m.maps)).toEqual([expect.objectContaining({ relationship: 'equivalent-to', sources: [{ type: 'control', 'id-ref': 's' }], targets: [{ type: 'control', 'id-ref': 't' }] })]);
}

export function variants(zip: Uint8Array) {
	const files = unzipSync(zip);
	files[reviewed][0] ^= 1;
	const corrupt = zipSync(files);
	delete files[reviewed];
	return [zip, corrupt, zipSync(files)];
}

export function packageManifest(files: Record<string, Uint8Array>): PackageManifest {
	const manifest = JSON.parse(Buffer.from(files['package-manifest.json']).toString());
	expect(validatePackageManifest(manifest).errors).toEqual([]);
	return manifest;
}

export function inventory(run: Scenario, zip: Uint8Array) {
	const files = unzipSync(zip);
	const manifest = packageManifest(files);
	const expected = [...Object.keys(run.stages[2]), ...Object.keys(run.stages[3]), ...run.ids.slice(0, 4).map(id => `${trail}/${id}.json`)].sort();
	expect(manifest.executions.slice().sort()).toEqual(run.ids.slice(0, 4).sort());
	expect(manifest.artifacts.map(a => a.path).sort()).toEqual(expected);
	for (const a of manifest.artifacts) {
		const bytes = readFileSync(join(run.vault, a.path));
		expect(hash(files[a.path])).toBe(hash(bytes));
		expect(a).toMatchObject({ sha256: hash(bytes), byte_length: bytes.length });
	}
	return manifest.artifacts;
}

export function checkNewRecord(r: ExecutionRecord) {
	if (r.outputs.state !== 'recorded') throw Error('Missing mapping outputs');
	expect(r.outputs.items.find(item => item.kind === 'mapping-set')?.action).toBe('created');
}

export function checkMappingRole(mapping: Notes, artifacts: PackageArtifact[]) {
	const path = Object.keys(mapping).find(p => front(mapping[p]).kind === 'mapping-set');
	expect(artifacts.find(a => a.path === path)?.role).toBe('mapping-set');
}

// Independent vaults mint different ownership IDs. Match these by the run that
// introduced them, not by folder; execution IDs and timestamps are per write
// (consistency-models, import-ownership-and-refresh). No YAML reserialization:
// a new or reordered field or any changed body byte is still a difference.
function withoutRunStamps(text: string) {
	const { frontmatterText } = splitNoteText(text);
	const parsed = front(text);
	const cw = parsed._crosswalker;
	// Only mask the scalar bytes read at these three property paths. Reparse
	// and verify the exact edit: an ambiguous match elsewhere must fail closed.
	const masked = frontmatterText.replace(cw.produced_at, 'TIME')
		.replace(cw.execution_id, 'EXECUTION').replace(cw.import_set.id, 'SET');
	cw.produced_at = 'TIME';
	cw.execution_id = 'EXECUTION';
	cw.import_set.id = 'SET';
	expect(yaml(masked)).toStrictEqual(parsed);
	return text.replace(frontmatterText, () => masked);
}

export function comparableNotes(stages: Notes[]) {
	return stages.map(stage => Object.fromEntries(Object.entries(stage).map(([path, text]) => [path, withoutRunStamps(text)])));
}

// Digests/lengths are checked against each actual file before comparison.
// Preserve all other inventory fields, including the execution-to-file links.
export function comparableInventory(items: PackageArtifact[], receipts: ExecutionRecord[]) {
	const alias = (id: string) => {
		const index = receipts.slice(0, 4).findIndex(r => r.execution_id === id);
		expect(index).not.toBe(-1);
		return `run-${index}`;
	};
	return items.map(({ sha256, byte_length, path, identity, execution_id, ...item }) => ({
		...item,
		path: item.role === 'execution-record' && identity && path === `${trail}/${identity}.json` ? `${trail}/${alias(identity)}.json` : path,
		identity: item.role === 'execution-record' && identity ? alias(identity) : identity,
		execution_id: execution_id && alias(execution_id),
	}))
		.sort((a, b) => a.path.localeCompare(b.path));
}

// Paths and selectors on source inputs and trace IDs are optional in the
// execution-record schema. Check their actual presence per surface separately.
export function comparableReceipts(receipts: ExecutionRecord[]) {
	return receipts.map(({ execution_id, started_at, finished_at, trace_id, import_set_id, producer,
		inputs, recipe, mapping_set, outputs, write_policy, ...common }, stage) => ({
		...common,
		// checkReceipts checks these three fields exactly against each surface.
		producer: { ...producer, kind: '<surface>', name: '<surface>', version: '<surface>' },
		inputs: inputs.map(({ path, selectors, ...bytes }) => bytes),
		recipe: { ...recipe, source: '<surface>' },
		mapping: mapping_set && { ...mapping_set, import_set_id: '<set>' },
		policy: { ...write_policy, overwrite_mode: '<surface default>' },
		outputs: outputs.state === 'recorded' && outputs.items.map(item => {
			if (item.action === 'deleted') return item;
			const { sha256, byte_length, ...facts } = item;
			return stage === 2 && facts.previous_sha256 ? { ...facts, previous_sha256: '<verified pre-write bytes>' } : facts;
		}).sort((a, b) => a.path.localeCompare(b.path)),
	}));
}
