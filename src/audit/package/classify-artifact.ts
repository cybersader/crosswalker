import { splitNoteText } from '../../generation/note-text';
import { MAPPING_TABLE_FORMAT } from '../../mappings/mapping-table';
import { isValidExecutionId, validateExecutionRecord, type PackageArtifactRole } from '../contracts';
import { utf8DecodeBytes } from './archive';
import type { PackageArtifactInput } from './inventory';

function noteRole(kind: unknown, fallback: PackageArtifactRole): PackageArtifactRole {
	switch (kind) {
		case undefined: return fallback;
		case 'concept': case 'concept-note': case 'facet': case 'hub': return 'concept-note';
		case 'crosswalk-edge': case 'junction-note': case 'mapping-set': return kind;
		default: return 'other';
	}
}

/** Classify the bytes being packaged, never a potentially stale metadata cache.
 * Names are fallback conventions for carriers without a note discriminator. */
export function classifyArtifact(
	path: string, bytes: Uint8Array, parseYaml: (text: string) => unknown,
): PackageArtifactInput {
	const lower = path.toLowerCase();
	const markdown = lower.endsWith('.md');
	const query = lower.endsWith('.base') || lower.startsWith('_crosswalker/queries/');
	const license = /(?:^|\/)license(?:\.[^/]*)?$/.test(lower);
	const prefix = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
	if (markdown && bytes[prefix] === 45 && bytes[prefix + 1] === 45 && bytes[prefix + 2] === 45) {
		const media_type = 'text/markdown';
		try {
			const { frontmatterText } = splitNoteText(utf8DecodeBytes(bytes));
			const fm = parseYaml(frontmatterText) as Record<string, unknown> | undefined;
			const curie = typeof fm?.curie === 'string' && fm.curie.trim() ? fm.curie : undefined;
			const role = noteRole(fm?.kind, curie ? 'concept-note' : query ? 'query' : license ? 'license' : 'documentation');
			// Some YAML loaders resolve an unquoted calendar date to midnight UTC.
			const releaseId = fm?.mapping_set_id instanceof Date
				? fm.mapping_set_id.toISOString().slice(0, 10) : fm?.mapping_set_id;
			const id = (fm?._crosswalker as { execution_id?: unknown } | undefined)?.execution_id;
			return {
				path, role, media_type,
				...(curie ? { curie } : {}),
				...(role === 'mapping-set' && typeof releaseId === 'string' && releaseId.trim() ? { identity: releaseId } : {}),
				...(typeof id === 'string' && isValidExecutionId(id) ? { execution_id: id } : {}),
			};
		} catch {
			return { path, role: 'other', media_type };
		}
	}
	if (bytes[prefix] === 35) {
		let offset = prefix;
		while (bytes[offset] === 35) {
			const newline = bytes.indexOf(10, offset);
			const line = bytes.subarray(offset, newline === -1 ? bytes.length : newline);
			if (line.length < 128 && String.fromCharCode(...line).trimEnd() === `# crosswalker_format: "${MAPPING_TABLE_FORMAT}"`) {
				return { path, role: 'mapping-table', media_type: 'text/tab-separated-values' };
			}
			if (newline === -1) break;
			offset = newline + 1;
		}
	}
	if (lower.endsWith('.json')) {
		const media_type = 'application/json';
		try {
			const obj = JSON.parse(utf8DecodeBytes(bytes)) as Record<string, unknown> | null;
			if (obj?.kind === 'mapping-set') return { path, role: 'mapping-set', media_type };
			if (typeof obj?.execution_id === 'string' && validateExecutionRecord(obj).valid) {
				return { path, role: 'execution-record', media_type, identity: obj.execution_id };
			}
		} catch { /* Non-record JSON is still eligible for inclusion. */ }
		if (lower.endsWith('.stack.json')) return { path, role: 'stack', media_type };
		if (lower.endsWith('.mapping-set.json')) return { path, role: 'mapping-set', media_type };
		if (lower.startsWith('_crosswalker/import-recipes/') || /(?:^|\/)recipe-.*\.json$/.test(lower)) return { path, role: 'recipe', media_type };
	}
	if (lower.endsWith('.sssom.tsv') || lower.endsWith('.typed-mappings.tsv') || lower.endsWith('.mapping-table.tsv')) {
		return { path, role: 'mapping-table', media_type: 'text/tab-separated-values' };
	}
	if (query) return { path, role: 'query', media_type: markdown ? 'text/markdown' : 'text/yaml' };
	if (license) return { path, role: 'license', media_type: markdown ? 'text/markdown' : 'text/plain' };
	if (markdown) return { path, role: 'documentation', media_type: 'text/markdown' };
	return { path, role: 'asset', ...(lower.endsWith('.json') ? { media_type: 'application/json' } : {}) };
}
