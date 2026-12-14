import type { App, BasesConfigFile, BasesConfigFileFilter } from 'obsidian';
import { IMPORT_SET_ID_PATTERN } from '../generation/import-set-block';
import { conversionReadRule, importSetIdOf, readConversionReadState } from '../mappings/conversion-marker';
import { iterateTableEdges, MAPPING_TABLE_SUFFIX, readMappingTableFile } from '../mappings/mapping-table-reader';
import { yieldToHost } from '../utils/cooperative';
import type { PivotEntry } from './pivot-grid';

interface MatrixFilter {
	set: string;
	threshold: number;
	tactic?: string;
}

function alternatives(filter: BasesConfigFileFilter): BasesConfigFileFilter[] {
	return typeof filter === 'object' && 'or' in filter ? filter.or : [];
}

/** Recognize only the two shipped set-targeted filters in recipe-templates.ts.
 * Read the live serialized filter, not a second, potentially stale copy of the
 * parameters. This also works for views saved before a conversion. Never add
 * table rows behind a custom Bases filter that we cannot honor. */
export function matrixFilter(base: BasesConfigFile, viewName?: string): MatrixFilter | undefined {
	const view = viewName ? base.views?.find(v => v.name === viewName) : base.views?.[0];
	if (view?.type !== 'crosswalker-pivot' || view.filters || 'limit' in view) return;
	const filters = base.filters;
	if (!filters || typeof filters !== 'object' || !('and' in filters)) return;
	const clauses = filters.and;
	if (clauses.length !== 4 && clauses.length !== 5) return;
	if (typeof clauses[0] !== 'string') return;
	const set = /^note\._crosswalker\.import_set\.id == "([^"]+)"$/.exec(clauses[0])?.[1];
	if (!set || !IMPORT_SET_ID_PATTERN.test(set) || clauses[1] !== 'kind == "crosswalk-edge"') return;
	const confidence = alternatives(clauses[2]);
	const modifier = alternatives(clauses[3]);
	if (confidence.length !== 2 || confidence[0] !== 'match_confidence.isEmpty()' ||
		modifier.length !== 2 || modifier[0] !== 'predicate_modifier.isEmpty()' || modifier[1] !== 'predicate_modifier != "NOT"') return;
	if (typeof confidence[1] !== 'string') return;
	const threshold = Number(/^match_confidence >= ([-+\d.eE]+)$/.exec(confidence[1])?.[1]);
	if (!Number.isFinite(threshold)) return;
	const tactic = typeof clauses[4] === 'string' ? /^tactic == "([^"\\]+)"$/.exec(clauses[4])?.[1] : undefined;
	if (clauses.length === 5 && !tactic) return;
	return { set, threshold, tactic };
}

interface MatrixSource {
	entries: PivotEntry[];
	message?: string;
}

const empty = 'This mapping set is empty. Choose another set or import mappings first.';
const noMatch = 'No mappings match this query. Check the confidence threshold, tactic and negated mappings.';
const unreadable = 'Crosswalker could not read this set. Check the mapping table and its header, then reopen the query.';

/** Bases already filtered the notes. If none matched, distinguish an empty
 * release from a filter that excluded every edge, without trusting a cold cache. */
function noNotes(app: App, set: string): string {
	let release = false;
	let indexing = false;
	for (const file of app.vault.getMarkdownFiles()) {
		const cache = app.metadataCache.getFileCache(file);
		if (!cache) { indexing = true; continue; }
		const fm = cache.frontmatter;
		if (!fm || importSetIdOf(fm._crosswalker) !== set) continue;
		if (fm.kind === 'crosswalk-edge') return noMatch;
		if (fm.kind === 'mapping-set') release = true;
	}
	if (indexing) return 'Obsidian is still indexing notes. Wait for indexing to finish, then reopen the query.';
	return release ? empty : 'This mapping set was not found. Check the vault or choose another set.';
}

/** Respect the same conversion boundary as projection and export. Read at most
 * one table at a time and retain only the two axes for the shipped count grid. */
export async function mappingPivotSource(app: App, filter: MatrixFilter, notes: PivotEntry[], current: () => boolean): Promise<MatrixSource> {
	const files = app.vault.getFiles();
	const { markers, unusable } = await readConversionReadState(app, undefined, files);
	const reads = conversionReadRule(markers, unusable);
	const { set, threshold, tactic } = filter;
	const allowNotes = reads(set, 'notes');
	const allowTable = reads(set, 'table');
	if (!allowNotes && !allowTable) return { entries: [], message: 'Cannot verify the mapping conversion. Finish interrupted mapping conversions, then reopen the query.' };
	if (allowNotes && notes.length) return { entries: notes };

	let result: MatrixSource | undefined;
	let unknownOwner = false;
	if (allowTable) for (const file of files) {
		if (!current()) return { entries: [] };
		if (!file.path.endsWith(MAPPING_TABLE_SUFFIX)) continue;
		const table = await readMappingTableFile(app, file, true);
		const owner = importSetIdOf(table.header.crosswalker_provenance);
		if (!owner && table.errors.length) unknownOwner = true;
		if (owner !== set) continue;
		if (table.errors.length) return { entries: [], message: unreadable };
		if (result) return { entries: [], message: 'Several mapping tables claim this set. Keep one copy and reopen the query.' };
		const entries: PivotEntry[] = [];
		let visited = 0;
		for (const { frontmatter: edge } of iterateTableEdges(table)) {
			if (++visited % 256 === 0) {
				await yieldToHost();
				if (!current()) return { entries: [] };
			}
			if (edge.predicate_modifier === 'NOT' || (tactic && edge.tactic !== tactic)) continue;
			if (edge.match_confidence != null && Number(edge.match_confidence) < threshold) continue;
			entries.push({ subject_id: edge.subject_id, object_id: edge.object_id });
		}
		const message = table.rowErrors.length ? 'Incomplete matrix. Fix invalid rows in the mapping table and reopen the query.'
			: entries.length ? undefined : table.rows.length ? noMatch : empty;
		result = { entries, message };
	}
	return result ?? { entries: [], message: unknownOwner || !allowNotes ? unreadable : noNotes(app, set) };
}
