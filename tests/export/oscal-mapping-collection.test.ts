/** @jest-environment node */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, webcrypto } from 'node:crypto';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { runCli } from '../../cli/crosswalker';
import { computeMappingSetDigests } from '../../src/mappings/mapping-set';
import { MAPPING_TABLE_FORMAT, serializeMappingTable, type MappingTableRow } from '../../src/mappings/mapping-table';
import { captureIo, tempDir } from '../cli/helpers';

const fixtures = path.resolve(__dirname, '../fixtures/oscal-1.2.3');
const schemaBytes = fs.readFileSync(path.join(fixtures, 'oscal_mapping_schema.json'));
const validate = addFormats(new Ajv({ strict: false })).compile(JSON.parse(schemaBytes.toString()));
const release = 'urn:example:synthetic';
const row = { row_id: 's-to-t', subject_id: 'demo-a:s', predicate_id: 'no_relationship', object_id: 'demo-b:t-stmt' };
const originalBindings = () => JSON.parse(fs.readFileSync(path.join(fixtures, 'bindings.json'), 'utf8'));
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
let vault: string;
beforeEach(() => {
	vault = tempDir('oscal');
	fs.mkdirSync(path.join(vault, 'Maps'));
	for (const name of ['source.json', 'target.json', 'bindings.json']) fs.copyFileSync(path.join(fixtures, name), path.join(vault, name));
});
afterEach(() => fs.rmSync(vault, { recursive: true, force: true }));
function writeSet(rows: MappingTableRow[], id = 'iset-demo12', overrides = {}) {
	const record = { kind: 'mapping-set', id_origin: 'declared', mapping_set_id: release, ...computeMappingSetDigests(rows), ...overrides };
	fs.writeFileSync(path.join(vault, `Maps/${id}.mapping-table.tsv`), serializeMappingTable({ crosswalker_format: MAPPING_TABLE_FORMAT, mapping_set: record, crosswalker_provenance: { import_set: { id, scheme: 'endpoint-v1', mapping_form: 'table' } } }, rows));
}
async function run(out = 'export.json') {
	const io = captureIo();
	const status = await runCli(['export', '--format', 'oscal', '--vault', vault, '--folder', 'Maps', '--bindings', 'bindings.json', '--out', path.join(vault, out)], io.io);
	return { status, error: io.err.join('\n') };
}
it('validates emitted CLI bytes against the pinned official schema, resolves resources and typed endpoints, and preserves disjointness', async () => {
	expect(createHash('sha256').update(schemaBytes).digest('hex')).toBe('ed28b68c8e56cc7d39f0c6076a5d7da3e8100fbe25abf5bb731120bd34f8817e');
	writeSet([row, { ...row, row_id: 'other', subject_id: 'demo-a:alias', object_id: 'demo-b:t', predicate_id: 'is_narrower_than' }]);
	const bindings = originalBindings();
	bindings.source.ids = { 'demo-a:alias': 's-stmt' };
	fs.writeFileSync(path.join(vault, 'bindings.json'), JSON.stringify(bindings));
	expect(await run()).toEqual({ status: 0, error: '' });
	const read = () => fs.readFileSync(path.join(vault, 'export.json'), 'utf8');
	const bytes = read();
	const doc = JSON.parse(bytes);
	expect(validate(doc) ? [] : validate.errors).toEqual([]);
	const collection = doc['mapping-collection'];
	const [mapping] = collection.mappings;
	for (const side of ['source', 'target']) {
		const catalog = JSON.parse(fs.readFileSync(path.join(vault, bindings[side].catalog), 'utf8')).catalog;
		const uuid = mapping[`${side}-resource`].href.slice(1);
		expect(catalog.uuid).toBe(uuid);
		expect(collection['back-matter'].resources).toContainEqual({ uuid, rlinks: [{ href: bindings[side].href, 'media-type': 'application/oscal.catalog+json', hashes: [{ algorithm: 'SHA-256', value: createHash('sha256').update(fs.readFileSync(path.join(vault, bindings[side].catalog))).digest('hex') }] }] });
		for (const map of mapping.maps) {
			const endpoint = map[`${side}s`][0];
			const control = catalog.groups[0].controls[0];
			expect(endpoint.type === 'control' ? control.id : control.parts.find((p: {name: string}) => p.name === 'statement').id).toEqual(endpoint['id-ref']);
		}
	}
	expect(mapping.maps).toContainEqual(expect.objectContaining({ relationship: 'no-relationship', sources: [{ type: 'control', 'id-ref': 's' }], targets: [{ type: 'statement', 'id-ref': 't-stmt' }] }));
	expect(mapping.maps).toContainEqual(expect.objectContaining({ relationship: 'subset-of' }));
	expect(await run()).toEqual({ status: 0, error: '' });
	expect(read()).toBe(bytes);
});
it.each([
	[{ ...row, predicate_modifier: 'NOT' }, /cannot represent NOT/i],
	[{ ...row, predicate_id: 'is_approximate_to' }, /cannot represent is_approximate_to/i],
	[{ ...row, predicate_id: 'superseded_by' }, /cannot represent superseded_by/i],
	[{ ...row, object_id: 'demo-b:t-guidance' }, /resolve target endpoint/i],
	[{ ...row, mapping_set_id: 'other' }, /conflicting mapping release/i],
] as const)('refuses an ineligible assertion without clobbering a prior export: %j', async (edge, error) => {
	writeSet([edge]);
	fs.writeFileSync(path.join(vault, 'export.json'), 'prior');
	expect(await run()).toEqual({ status: 1, error: expect.stringMatching(error) });
	expect(fs.readFileSync(path.join(vault, 'export.json'), 'utf8')).toBe('prior');
});
it('refuses missing bindings, missing provenance, unresolvable resources, and version conflicts', async () => {
	writeSet([row], undefined, { mapping_set_version: '1' });
	const file = path.join(vault, 'bindings.json');
	fs.unlinkSync(file);
	expect((await run()).error).toMatch(/find export bindings/i);
	for (const [change, expected] of [[{ provenance: {} }, /set method/i], [{ target: { href: '#unknown' } }, /absolute HTTP/i], [{ version: '2' }, /bindings for mapping release/i]] as const) {
		fs.writeFileSync(file, JSON.stringify({ ...originalBindings(), ...change }));
		expect((await run()).error).toMatch(expected);
	}
	expect(fs.existsSync(path.join(vault, 'export.json'))).toBe(false);
});
it('refuses no rows, partial membership and two import sets before creating a destination', async () => {
	expect((await run('new/out.json')).error).toMatch(/no mappings found/i);
	writeSet([row], undefined, { assertion_count: 2 });
	expect((await run('new/out.json')).error).toMatch(/complete recorded membership/i);
	writeSet([row], 'iset-demo34');
	expect((await run('new/out.json')).error).toMatch(/one import set/i);
	expect(fs.existsSync(path.join(vault, 'new'))).toBe(false);
});
it('says what the collection leaves out without changing its bytes', async () => {
	const read = () => fs.readFileSync(path.join(vault, 'export.json'), 'utf8');
	const plain = { ...row, mapping_justification: 'semapv:ManualMappingCuration', confidence: '0.8' };
	writeSet([plain]);
	expect((await run()).error).toMatch(/^warning: Not in this file: justifications on 1 mapping, confidence scores on 1\. /);
	const bytes = read();
	writeSet([{ ...plain, subject_label: 'Source', mapping_provider: 'https://example.test/team', review_status: 'approved', reviewer: 'demo-a:reviewer', extra: { ticket: 'T-1' } }]);
	expect(await run()).toEqual({ status: 0, error: 'warning: Not in this file: review decisions on 1 mapping, reviewer names on 1, justifications on 1, confidence scores on 1, labels on 1, mapping providers on 1, your own fields on 1 (ticket). These stay in your vault. If the recipient should have them too, share a copy of the folder “Maps”, which keeps them.' });
	expect(read()).toBe(bytes);
	writeSet([{ ...row, review_status: 'proposed' }]);
	expect((await run()).error).toBe('warning: The only mapping in this file is not approved: 1 proposed. The file does not say so. Check it before you send the file.');
});
