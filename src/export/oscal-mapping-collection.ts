import type { App } from 'obsidian';
import type { MappingSetRecord } from '../mappings/mapping-set';
import { finishCooperatively, yieldToHost } from '../utils/cooperative';
import { ExportSnapshot } from './export-snapshot';
import { readImportSetId, recordOfExportedSet, releaseRecordBatches } from './exported-set-record';
import { bindCatalog, fields, OscalRefusal, readVaultJson, requiredText } from './oscal-catalog-binding';
import { explainSkippedNotes } from './mapping-skip-reasons';
import { OmittedFields, omissionLines, type ExportOmissions } from './omitted-fields';
import { readVaultTree, type CrosswalkEdgeRow, type SkippedNote } from './vault-reader';

// The canonical predicate is read from the subject's side. There is deliberately no fallback.
const relationships = new Map([
	['is_equivalent_to', ['equivalent-to', 'skos:exactMatch', 'exact']],
	['is_broader_than', ['superset-of', 'skos:narrowMatch', 'narrow']],
	['is_narrower_than', ['subset-of', 'skos:broadMatch', 'broad']],
	['intersects_with', ['intersects-with', 'skos:relatedMatch', 'related']],
	['no_relationship', ['no-relationship']],
]);
function relationship(edge: CrosswalkEdgeRow): string {
	const values = relationships.get(edge.predicate_id);
	const original = edge.frontmatter.sssom_predicate;
	if (edge.predicate_modifier || !values || (original && original !== values[1]) || (edge.match_type && edge.match_type !== values[2])) {
		throw new OscalRefusal(`Cannot represent ${[edge.predicate_modifier, edge.predicate_id, original, edge.match_type].filter(Boolean).join(' ')} for ${edge.subject_id} and ${edge.object_id}. Check the assertion or use a crosswalk mapping file instead.`);
	}
	return values[0];
}

// RFC 9562 UUIDv5, using the URL namespace. SHA-1 here names entities, not security claims.
const urlNamespace = [0x6b, 0xa7, 0xb8, 0x11, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0, 0xc0, 0x4f, 0xd4, 0x30, 0xc8];
async function nameUuid(role: string, name: string): Promise<string> {
	const text = new TextEncoder().encode(`https://crosswalker.dev/oscal/${role}/${name}`);
	const bytes = new Uint8Array(16 + text.length);
	bytes.set(urlNamespace); bytes.set(text, 16);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)).subarray(0, 16);
	digest[6] = (digest[6] & 15) | 80; digest[8] = (digest[8] & 63) | 128;
	const hex = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function choice(value: unknown, label: string, allowed: string[]): string {
	if (typeof value !== 'string' || !allowed.includes(value)) throw new OscalRefusal(`Set ${label} in the export bindings to one of: ${allowed.join(', ')}.`);
	return value;
}
function singleLine(value: unknown, label: string): string {
	const text = requiredText(value, label);
	if (/[\r\n\u2028\u2029]/.test(text)) throw new OscalRefusal(`Provide ${label} on one line in the release record or export bindings.`);
	return text;
}

/** Strict whole-release export. Neither surface writes a destination until this succeeds. */
export async function exportFolderAsOscal(app: App, folder: string, bindingsPath: string): Promise<{ json: string; rowCount: number; record: MappingSetRecord; skipped: SkippedNote[]; omissions: ExportOmissions; leftOut: string[] }> {
	const snapshot = new ExportSnapshot(app);
	const tree = await readVaultTree(app, folder, { snapshot, ignoreUnmanagedNotes: true });
	// Conversion deliberately skips a redundant form; all other unreadable input fails closed.
	const problem = tree.skipped.find(s => !/^mapping set is being converted; its (notes are|table is) read instead$/.test(s.reason));
	if (problem) throw new OscalRefusal(`Cannot export ${problem.path}: ${problem.reason}. Repair the input or choose a folder containing one readable mapping release.`);
	const edges = tree.crosswalkEdges;
	if (!edges.length) throw new OscalRefusal('No mappings found. Choose a folder containing a recorded mapping release.');
	const owner = readImportSetId(edges[0].frontmatter);
	if (!owner || edges.some(edge => readImportSetId(edge.frontmatter) !== owner)) throw new OscalRefusal('Choose one recorded mapping release. The selected rows do not all belong to one import set.');
	const record = await recordOfExportedSet(app, edges, snapshot);
	if (!record) throw new OscalRefusal('No release record found. Import the mappings as a recorded set before exporting.');
	const release = singleLine(record.mapping_set_id, 'release id');
	if (edges.some(edge => edge.mapping_set_id && edge.mapping_set_id !== release)) throw new OscalRefusal('Conflicting mapping release ids. Choose a folder containing just one release.');
	if (record.assertion_count !== edges.length || await finishCooperatively(releaseRecordBatches(record, edges)) !== 'recorded') throw new OscalRefusal('The folder does not contain the complete recorded membership. Choose the whole release or refresh its release record.');

	const binding = await readVaultJson(app, bindingsPath, 'export bindings');
	if (binding.mapping_set_id !== release || (record.mapping_set_version && binding.version !== undefined && binding.version !== record.mapping_set_version)) throw new OscalRefusal(`Choose export bindings for mapping release ${release}${record.mapping_set_version ? ` version ${record.mapping_set_version}` : ''}.`);
	const modified = requiredText(binding['last-modified'], 'last-modified UTC timestamp');
	if (!/^(?:19|2\d)\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(modified) || !Number.isFinite(Date.parse(modified)) || new Date(modified).toISOString().slice(0, 19) !== modified.slice(0, 19)) throw new OscalRefusal('Set last-modified to the actual revision time in UTC, such as 2026-01-01T12:00:00Z.');
	const metadata = { title: singleLine(record.mapping_set_title ?? binding.title, 'release title'), 'last-modified': modified, version: singleLine(record.mapping_set_version ?? binding.version, 'release version'), 'oscal-version': '1.2.3', 'document-ids': [{ identifier: release }] };
	const p = fields(binding.provenance);
	const provenance = { method: choice(p.method, 'method', ['human', 'automation', 'hybrid']), 'matching-rationale': choice(p['matching-rationale'], 'matching-rationale', ['syntactic', 'semantic', 'functional']), status: choice(p.status, 'status', ['complete', 'not-complete', 'draft', 'deprecated', 'superseded']), 'mapping-description': requiredText(p.description ?? record.mapping_set_description, 'mapping description') };
	const source = await bindCatalog(app, binding.source, 'source');
	const target = await bindCatalog(app, binding.target, 'target');
	const sameDocument = source.resource.uuid === target.resource.uuid;
	const sameUrl = source.resource.rlinks[0].href === target.resource.rlinks[0].href;
	if (sameDocument !== sameUrl || (sameDocument && source.resource.rlinks[0].hashes[0].value !== target.resource.rlinks[0].hashes[0].value)) {
		throw new OscalRefusal('The catalog identifiers, URLs or contents conflict. Bind each catalog revision to its own document identifier and URL.');
	}
	const resources = sameDocument ? [source.resource] : [source.resource, target.resource];
	const uuid = await nameUuid('mapping', JSON.stringify([release, source.resource.uuid, target.resource.uuid]));
	const mapLines: string[] = [];
	const omitted = new OmittedFields({ also: ['justifications', 'confidence scores', 'labels', 'mapping providers'] });
	for (let i = 0; i < edges.length; i += 128) {
		if (i) await yieldToHost();
		for (const edge of edges.slice(i, i + 128)) {
			omitted.add(edge);
			omitted.addExported(edge);
		}
		const lines = await Promise.all(edges.slice(i, i + 128).map(async edge => {
			const map = { relationship: relationship(edge), sources: [source.resolve(edge.subject_id)], targets: [target.resolve(edge.object_id)] };
			const id = await nameUuid('map', JSON.stringify([uuid, map]));
			return JSON.stringify({ uuid: id, ...map });
		}));
		mapLines.push(...lines);
	}
	mapLines.sort();
	if (mapLines.some((line, i) => i > 0 && mapLines[i - 1] === line)) throw new OscalRefusal('Several assertions resolve to the same control mapping. Check the endpoint bindings and duplicate assertions before exporting.');
	const mapping = { uuid, 'source-resource': { type: 'catalog', href: `#${source.resource.uuid}` }, 'target-resource': { type: 'catalog', href: `#${target.resource.uuid}` } };
	const contents = `"metadata":${JSON.stringify(metadata)},"provenance":${JSON.stringify(provenance)},"mappings":[${JSON.stringify(mapping).slice(0, -1)},"maps":[\n${mapLines.join(',\n')}\n]}],"back-matter":${JSON.stringify({ resources })}`;
	const collection = await nameUuid('collection', contents);
	const omissions = omitted.result();
	return { json: `{"mapping-collection":{"uuid":"${collection}",${contents}}}\n`, rowCount: edges.length, record, skipped: tree.skipped, omissions, leftOut: omissionLines(omissions, folder, explainSkippedNotes(tree.skipped)) };
}
