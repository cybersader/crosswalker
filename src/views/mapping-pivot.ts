import type { App, BasesConfigFile, BasesConfigFileFilter, TFile } from 'obsidian';
import { readNoteFrontmatterState } from '../export/note-frontmatter';
import { IMPORT_SET_ID_PATTERN } from '../generation/import-set-block';
import { conversionReadRule, importSetIdOf, readConversionReadState } from '../mappings/conversion-marker';
import { inspectMappingTable, iterateTableEdges, MAPPING_TABLE_SUFFIX } from '../mappings/mapping-table-reader';
import { yieldToHost } from '../utils/cooperative';
import type { PivotEntry } from './pivot-grid';

interface MatrixCriteria { threshold: number; tactic?: string }
type MatrixFilter = { set: string } & (MatrixCriteria | { custom: true });

/** The saved matrix uses the same predicate for notes as for table rows. */
function matchesMatrix(edge: PivotEntry, filter: MatrixCriteria): boolean {
	if (edge.predicate_modifier === 'NOT' || (filter.tactic && edge.tactic !== filter.tactic)) return false;
	const score = edge.match_confidence != null && edge.match_confidence !== ''
		? edge.match_confidence
		: edge.sssom_confidence;
	if (score == null || score === '') return true;
	const value = typeof score === 'string' ? score.trim() : score;
	if (value === '') return false;
	const numeric = Number(value);
	return Number.isFinite(numeric) && numeric >= filter.threshold;
}

/** Only a required equality scopes the whole query to one set. A set named
 * inside an OR or NOT need not own the matching notes. */
export function setClause(clause: BasesConfigFileFilter): string | undefined {
	if (typeof clause !== 'string') return 'and' in clause ? clause.and.map(setClause).find(Boolean) : undefined;
	const id = /^\s*note\s*\.\s*_crosswalker\s*\.\s*import_set\s*\.\s*id\s*==\s*"([^"]+)"\s*$/.exec(clause)?.[1];
	return id && IMPORT_SET_ID_PATTERN.test(id) ? id : undefined;
}

/** Match an unordered, two-branch OR. Never discard an extra alternative. */
function alternatives(clause: BasesConfigFileFilter, blank: RegExp, comparison: RegExp): RegExpExecArray | undefined {
	if (typeof clause === 'string' || !('or' in clause) || clause.or.length !== 2) return;
	const [a, b] = clause.or;
	if (typeof a !== 'string' || typeof b !== 'string') return;
	return (blank.test(a) ? comparison.exec(b) : blank.test(b) ? comparison.exec(a) : null) ?? undefined;
}

const NEW_CONFIDENCE_BLANK = /^\s*(?:match_confidence\s*\.\s*isEmpty\s*\(\s*\)\s*&&\s*sssom_confidence\s*\.\s*isEmpty\s*\(\s*\)|sssom_confidence\s*\.\s*isEmpty\s*\(\s*\)\s*&&\s*match_confidence\s*\.\s*isEmpty\s*\(\s*\))\s*$/;
const NEW_CONFIDENCE_SCORE = /^\s*number\s*\(\s*if\s*\(\s*match_confidence\s*\.\s*isEmpty\s*\(\s*\)\s*,\s*sssom_confidence\s*,\s*match_confidence\s*\)\s*\)\s*>=\s*([-+\d.eE]+)\s*$/;
const PREVIOUS_CONFIDENCE_BLANK = /^\s*match_confidence\s*\.\s*isEmpty\s*\(\s*\)\s*$/;
const PREVIOUS_CONFIDENCE_SCORE = /^\s*match_confidence\s*>=\s*([-+\d.eE]+)\s*$/;

/** Read the live filter, including queries saved before conversion. Identify
 * the set separately from recognizing the complete template: a custom clause
 * can be applied by Bases to notes but must never be ignored for a table. */
export function matrixFilter(base: BasesConfigFile, viewName?: string): MatrixFilter | undefined {
	const view = base.views?.find(v => v.name === viewName);
	const filters = base.filters;
	const set = (filters && setClause(filters)) || (view?.filters && setClause(view.filters));
	if (!set) return;
	const custom = { set, custom: true } as const;
	if (!viewName || view?.type !== 'crosswalker-pivot' || view.filters || 'limit' in view) return custom;
	if (!filters || typeof filters === 'string' || !('and' in filters)) return custom;
	const clauses = filters.and;
	let threshold: number | undefined;
	let tactic: string | undefined;
	let hasKind = false, hasModifier = false, hasSet = false;
	for (const clause of clauses) {
		if (typeof clause === 'string') {
			const value = /^\s*tactic\s*==\s*"([^"\\]+)"\s*$/.exec(clause)?.[1];
			if (!hasSet && setClause(clause) === set) hasSet = true;
			else if (!hasKind && /^\s*kind\s*==\s*"crosswalk-edge"\s*$/.test(clause)) hasKind = true;
			else if (!tactic && value) tactic = value;
			else return custom;
		} else {
			const score = alternatives(clause, NEW_CONFIDENCE_BLANK, NEW_CONFIDENCE_SCORE)
				?? alternatives(clause, PREVIOUS_CONFIDENCE_BLANK, PREVIOUS_CONFIDENCE_SCORE);
			if (threshold === undefined && score) threshold = Number(score[1]);
			else if (!hasModifier && alternatives(clause, /^\s*predicate_modifier\s*\.\s*isEmpty\s*\(\s*\)\s*$/, /^\s*predicate_modifier\s*!=\s*"NOT"\s*$/)) hasModifier = true;
			else return custom;
		}
	}
	if (!hasKind || !hasModifier || threshold === undefined || !Number.isFinite(threshold)) return custom;
	return { set, threshold, tactic };
}

interface MatrixSource {
	/** Defined only for a complete read, including an empty selection. */
	read?: number;
	entries: PivotEntry[];
	message?: string;
}

export const customFilterMessage = 'This query has a custom filter that Crosswalker cannot apply to a mapping table. Run “Crosswalker: Explore data: create a query in the current note” to recreate the matrix, or convert the set to notes.';
const empty = 'This mapping set is empty. Choose another set or import mappings first.';
const unreadable = 'Crosswalker could not read this set. Check the mapping table and its header, then reopen the query.';
const indexing = 'Obsidian is still indexing notes. Wait for indexing to finish, then reopen the query.';

// Preflight before any fallback reads: opening a matrix during a vault-wide
// reindex must not read and parse thousands of files on every refresh.
const MAX_UNINDEXED_NOTES = 200;

/** Check ownership before filtering. Even a low-confidence note conflicts with
 * a table when there is no conversion marker to choose the authoritative form. */
async function noteState(app: App, set: string, current: () => boolean) {
	let release = false;
	const cold: TFile[] = [];
	function isEdge(fm?: Record<string, unknown>) {
		if (!fm || importSetIdOf(fm._crosswalker) !== set) return false;
		if (fm.kind === 'mapping-set') release = true;
		return fm.kind === 'crosswalk-edge';
	}
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) {
			cold.push(file);
			if (cold.length > MAX_UNINDEXED_NOTES) return 'indexing';
		} else if (isEdge(cache.frontmatter)) return 'edges';
	}
	let unknown = false;
	for (const file of cold) {
		if (!current()) return 'indexing';
		const read = await readNoteFrontmatterState(app, file);
		if (read.state === 'unreadable') unknown = true;
		if (read.state === 'ok' && isEdge(read.frontmatter)) return 'edges';
	}
	return unknown ? 'indexing' : release ? 'release' : 'missing';
}

/** Respect the same conversion boundary as projection and export. A notes
 * set needs only a header conflict check, never a table body parse. */
export async function mappingPivotSource(app: App, filter: MatrixFilter | { set: string; details: true; expectedNotes: number; onTable?: (path: string) => void }, results: PivotEntry[] | undefined, current: () => boolean, requireComplete = results === undefined): Promise<MatrixSource> {
	const files = app.vault.getFiles();
	const { markers, unusable } = await readConversionReadState(app, undefined, files);
	const reads = conversionReadRule(markers, unusable);
	const { set } = filter;
	// The family table needs every assertion, including explicit denials. The
	// matrix still takes only the pair after its own confidence and tactic checks.
	const conversion = markers.some(marker => marker.import_set === set)
		? 'Conversion in progress. Showing the authoritative copy. Finish the conversion before editing mappings.' : undefined;
	const withNotice = (message?: string) => [conversion, message].filter(Boolean).join(' ') || undefined;
	const allowNotes = reads(set, 'notes');
	const allowTable = reads(set, 'table');
	if (!allowNotes && !allowTable) return { entries: [], message: 'Cannot verify the mapping conversion. Finish interrupted mapping conversions, then reopen the query.' };
	// Only confirmed edges can populate the grid or prove mixed storage. A
	// result without indexed properties is not evidence for either form.
	// Bases supplies prefiltered notes to the live view. An explicit snapshot
	// instead needs a complete set, including rows filtered out of the grid.
	const candidates = results ?? [];
	if (!results && allowNotes) for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache || (cache.frontmatterPosition && !cache.frontmatter)) return { entries: [], message: indexing };
		if (cache.frontmatter) candidates.push(cache.frontmatter);
	}
	const owned = allowNotes ? candidates.filter((note): note is PivotEntry => note?.kind === 'crosswalk-edge' && importSetIdOf(note._crosswalker) === set) : [];
	if (requireComplete && owned.some(edge => !edge.subject_id || !edge.object_id)) {
		return { entries: [], message: 'A mapping has no source or target. Fix the mapping and save again.' };
	}
	const notes = !results && 'threshold' in filter ? owned.filter(edge => matchesMatrix(edge, filter)) : owned;
	const state = !allowNotes ? 'missing' : notes.length ? 'edges' : await noteState(app, set, current);
	if (state === 'indexing') return { entries: [], message: indexing };
	let source: Awaited<ReturnType<typeof inspectMappingTable>>;
	let unknownOwner = false;
	if (allowTable) for (const file of files) {
		if (!current()) return { entries: [] };
		if (!file.path.endsWith(MAPPING_TABLE_SUFFIX)) continue;
		const candidate = await inspectMappingTable(app, file);
		const owner = importSetIdOf(candidate?.header.crosswalker_provenance);
		if (!owner) unknownOwner = true;
		if (!candidate || owner !== set) continue;
		if (state === 'edges' || state === 'release') return { entries: [], message: 'This mapping set is recorded as both notes and a table. Finish or roll back its conversion before refreshing.' };
		if (source) return { entries: [], message: 'Several mapping tables claim this set. Keep one copy and reopen the query.' };
		if ('details' in filter && current()) filter.onTable?.(file.path);
		source = candidate;
	}
	if (requireComplete && unknownOwner) return { entries: [], message: 'Crosswalker could not identify the set for a mapping table. Check the table headers and try again.' };
	const noMatch = 'tactic' in filter && filter.tactic
		? 'No mappings match this query. Check the confidence threshold, tactic and negated mappings.'
		: 'No mappings match this query. Check the confidence threshold and negated mappings.';
	if ('details' in filter && allowNotes && notes.length !== filter.expectedNotes) return { entries: [], message: indexing };
	if (state === 'edges') return { entries: notes, read: owned.length, message: withNotice(notes.length ? undefined : 'details' in filter ? indexing : noMatch) };
	if (state === 'release') return { entries: [], read: 0, message: withNotice(empty) };
	if (!source) return { entries: [], message: unknownOwner || !allowNotes ? unreadable : 'This mapping set was not found. Check the vault or choose another set.' };
	if ('custom' in filter) return { entries: [], message: customFilterMessage };
	if (!current()) return { entries: [] };
	const table = await source.readRows();
	if (table.errors.length) return { entries: [], message: unreadable };
	const entries: PivotEntry[] = [];
	let visited = 0;
	for (const { frontmatter: edge } of iterateTableEdges(table)) {
		if (++visited % 256 === 0) {
			await yieldToHost();
			if (!current()) return { entries: [] };
		}
		if ('details' in filter) {
			entries.push(edge);
			continue;
		}
		if (!matchesMatrix(edge, filter)) continue;
		entries.push({ subject_id: edge.subject_id, object_id: edge.object_id });
	}
	const message = table.rowErrors.length ? `Incomplete ${'details' in filter ? 'results' : 'matrix'}. Fix invalid rows in the mapping table and reopen the query.`
		: entries.length ? undefined : table.rows.length ? noMatch : empty;
	return { entries, message: withNotice(message), read: table.rowErrors.length ? undefined : table.rows.length };
}
