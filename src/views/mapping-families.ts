import type { App, BasesConfigFile } from 'obsidian';
import { curiePrefix } from '../import/sssom-parser';
import { importSetIdOf } from '../mappings/conversion-marker';
import { plural } from '../utils/plural';
import { mappingPivotSource, setClause } from './mapping-pivot';
import type { PivotEntry } from './pivot-grid';
import { RELATIONSHIP_NOTE_KINDS } from './workspace-view-helpers';

const FAMILY_HELP = 'Controls use their top-level parent or recorded family. In a grouped framework, other controls form their own families. For ATT&CK, a family is a technique and its sub-techniques.';
const NO_FAMILIES = 'No parent groups or family values were found for this side. Choose all families or import a framework with a hierarchy.';
export interface FamilyFilter { set: string; side: 'source' | 'target'; family: string }
interface Endpoint { id: string; title: string; path?: string }
interface Concept extends Endpoint { parent: string; family: string }
interface MappingRow { source: Endpoint; relationship: string; target: Endpoint; confidence: string; review: string }
export interface FamilyResult {
	groups: { id: string; label: string }[];
	rows: MappingRow[];
	negated: MappingRow[];
	message?: string;
	duplicates?: number;
	indexing?: boolean;
	read?: number;
}

export function familyHelp(result: FamilyResult): string {
	if (result.duplicates) return `${plural(result.duplicates, 'identifier')} skipped. These controls exist in more than one imported copy of the framework, so they cannot be grouped.`;
	return result.groups.length ? FAMILY_HELP : NO_FAMILIES;
}

/** Never apply an unrecognized filter to notes and silently ignore it on tables. */
export function familyFilter(base: BasesConfigFile, name?: string): FamilyFilter | undefined {
	const view = base.views?.find(v => v.name === name);
	if (!view || view.type !== 'crosswalker-mappings' || view.filters || 'limit' in view) return;
	const filters = base.filters;
	if (!filters || typeof filters === 'string' || !('and' in filters) || filters.and.length !== 2) return;
	const set = filters.and.map(f => typeof f === 'string' ? setClause(f) : undefined).find(Boolean);
	if (!set || !filters.and.some(f => typeof f === 'string' && /^\s*kind\s*==\s*"crosswalk-edge"\s*$/.test(f))) return;
	const { side, family } = view as unknown as Record<string, unknown>;
	if ((side === 'source' || side === 'target') && typeof family === 'string') return { set, side, family };
}

function text(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

/** Resolve exact identities only. A duplicate CURIE cannot tell us which release
 * owns the endpoint. Memoize complete paths, including broken or cyclic ones. */
export function familyIndex(notes: { path: string; fm: PivotEntry }[], duplicates = new Set<string>()): Map<string, Concept> {
	const concepts = new Map<string, Concept>();
	const grouped = new Set<string>();
	const parents = new Set<string>();
	for (const { path, fm } of notes) {
		const id = text(fm.curie);
		if (!id || fm.kind === 'hub' || fm.kind === 'facet' || RELATIONSHIP_NOTE_KINDS.has(text(fm.kind))) continue;
		if (concepts.has(id)) duplicates.add(id);
		const parent = text(fm.parent_curie);
		if (parent) parents.add(parent);
		const family = text(fm.family);
		const prefix = curiePrefix(id);
		if (prefix && (parent || family || (Array.isArray(fm.children) && fm.children.length))) grouped.add(prefix);
		concepts.set(id, { id, path, title: text(fm.title), parent, family: family && prefix ? `${prefix}:${family}` : '' });
	}
	for (const id of duplicates) concepts.delete(id);
	const resolved = new Set<string>();
	for (const concept of concepts.values()) {
		let current: Concept | undefined = concept;
		const chain = new Set<Concept>();
		while (current && current.parent && !resolved.has(current.id) && !chain.has(current)) {
			chain.add(current);
			current = concepts.get(current.parent);
		}
		let family = '';
		if (current && !chain.has(current)) {
			family = current.family;
			if (!current.parent && (parents.has(current.id) || (!family && grouped.has(curiePrefix(current.id) ?? '')))) family = current.id;
		}
		for (const child of chain) {
			child.family = family;
			resolved.add(child.id);
		}
		if (!concept.parent) concept.family = family;
	}
	return concepts;
}

const relationships: Record<string, string> = {
	is_equivalent_to: 'is equivalent to', is_narrower_than: 'is narrower than', is_broader_than: 'is broader than',
	is_approximate_to: 'is approximately equivalent to', intersects_with: 'overlaps', no_relationship: 'has no overlap with',
	supersedes: 'replaces', superseded_by: 'is replaced by',
};
const collator = new Intl.Collator(undefined, { numeric: true });
function compare(a: MappingRow, b: MappingRow): number {
	return collator.compare(a.target.id, b.target.id) || collator.compare(a.source.id, b.source.id)
		|| collator.compare(a.relationship, b.relationship) || collator.compare(a.confidence, b.confidence) || collator.compare(a.review, b.review);
}

/** In the picker there is no Bases query yet: offer cached note candidates to
 * the same ownership and conversion checks. The live view uses only its own
 * Bases results, never these candidates as a substitute for missing results. */
export async function familyQuery(app: App, filter: FamilyFilter, results: PivotEntry[] | undefined, current: () => boolean, onTable?: (path: string) => void, requireComplete = false): Promise<FamilyResult> {
	const answer: FamilyResult = { groups: [], rows: [], negated: [] };
	const notes: { path: string; fm: PivotEntry }[] = [];
	const edges: PivotEntry[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache || (requireComplete && cache.frontmatterPosition && !cache.frontmatter)) return { ...answer, indexing: true, message: 'Obsidian is still indexing notes. Wait for indexing to finish, then reopen the query.' };
		const fm = cache.frontmatter;
		if (!fm) continue;
		if (fm.kind === 'crosswalk-edge' && importSetIdOf(fm._crosswalker) === filter.set) edges.push(fm);
		else if (fm.curie) notes.push({ path: file.path, fm });
	}
	const source = await mappingPivotSource(app, { set: filter.set, details: true, expectedNotes: edges.length, onTable }, results ?? edges, current, requireComplete);
	answer.message = source.message;
	answer.read = source.read;
	if (!current() || !source.entries.length) return answer;
	const duplicates = new Set<string>();
	const concepts = familyIndex(notes, duplicates);
	const prefixes = new Set<string>();
	function endpoint(id: string, label: unknown): Endpoint {
		const concept = concepts.get(id);
		return { id, title: concept?.title || text(label), path: concept?.path };
	}
	let ungrouped = 0;
	for (const edge of source.entries) {
		const subject = text(edge.subject_id), object = text(edge.object_id);
		const id = filter.side === 'source' ? subject : object;
		const prefix = curiePrefix(id);
		if (prefix) prefixes.add(prefix);
		const family = concepts.get(id)?.family;
		if (!family && edge.predicate_modifier !== 'NOT') ungrouped++;
		if (filter.family && family !== filter.family) continue;
		const predicate = text(edge.predicate_id);
		const confidence = edge.match_confidence ?? edge.sssom_confidence;
		const list = edge.predicate_modifier === 'NOT' ? answer.negated : answer.rows;
		list.push({ source: endpoint(subject, edge.subject_label), target: endpoint(object, edge.object_label),
			relationship: Object.prototype.hasOwnProperty.call(relationships, predicate) ? relationships[predicate] : predicate || 'Unknown relationship',
			confidence: typeof confidence === 'number' ? String(confidence) : text(confidence), review: text(edge.review_status) });
	}
	answer.duplicates = [...duplicates].filter(id => prefixes.has(curiePrefix(id) ?? '')).length;
	const groups = new Map<string, string>();
	for (const concept of concepts.values()) {
		const id = concept.family;
		if (!id || !prefixes.has(curiePrefix(concept.id) ?? '')) continue;
		const title = concepts.get(id)?.title;
		const prefix = curiePrefix(id);
		const label = !concepts.has(id) && prefix ? `${id.slice(prefix.length + 1)} (${prefix})` : id;
		groups.set(id, title ? `${title} (${id})` : label);
	}
	answer.groups = [...groups].map(([id, label]) => ({ id, label })).sort((a, b) => collator.compare(a.label, b.label));
	answer.rows.sort(compare);
	answer.negated.sort(compare);
	const messages = [source.message];
	if (filter.family && !groups.has(filter.family)) messages.push('This family is no longer in the vault. Reopen the query picker to choose another.');
	else if (!answer.rows.length && !answer.negated.length) messages.push('No mappings in this family. Choose another family or all families.');
	if (filter.family && ungrouped) messages.push(`All families includes ${plural(ungrouped, 'mapping')} without a known ${filter.side} family.`);
	answer.message = messages.filter(Boolean).join(' ') || undefined;
	return answer;
}
