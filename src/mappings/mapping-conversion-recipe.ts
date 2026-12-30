/** Closed table transport projection of a verified complete original. Never retained. */
import { render, type Recipe } from '../render';
import { buildDefaultBody } from '../generation/generation-engine';
import { edgeBodyOf } from '../generation/edge-endpoints';
import { MAPPING_TABLE_FORMAT, derivedEdgeCurie, edgeFrontmatterToTableRow, type MappingTableHeader, type MappingTableRowFacts } from './mapping-table';
import type { CrosswalkerProvenance } from '../generation/import-set-block';
import type { SelectedMappingRecipe } from './mapping-recipe';

const INPUTS = new Set(['subject_id', 'predicate_id', 'object_id', 'sssom_predicate', 'predicate_modifier', 'mapping_justification', 'confidence', 'subject_label', 'object_label', 'subject_note', 'object_note', 'mapping_provider', 'mapping_set_id', 'review_status', 'reviewer', 'edge_body', '_crosswalker_curie_local_part']);
function unsupported(reason: string): never {
 throw new Error(`The original mapping recipe cannot be converted with the recorded table inputs: ${reason}. Keep the current form, or import into a new set. Nothing was changed.`);
}
export function conversionManagedKeys(selected: Pick<SelectedMappingRecipe, 'original'>): Set<string> {
 return new Set([...Object.keys(selected.original.target.also_emit?.frontmatter?.managed ?? {}), 'review_status', 'reviewer']);
}
export function conversionRecipe(selected: Pick<SelectedMappingRecipe, 'original'>, carried = new Map<string, string>(), tags?: string[]): Recipe {
 const base = JSON.parse(JSON.stringify(selected.original)) as Recipe;
 const source = selected.original.source;
 if (Object.keys(source).some(key => !['ontology', 'version', 'levels'].includes(key)) || source.levels.length !== 1 || source.levels[0] !== 'mapping') unsupported('source shaping or multiple levels require unavailable source data');
 if (Object.keys(base.target).some(key => !['layout', 'also_emit', 'linkStyle', 'auto_heading'].includes(key))) unsupported('graph or enrichment dependencies are not represented');
 if (base.target.layout.length !== 1 || base.target.layout[0].mechanism !== 'file' || base.target.layout[0].kind !== 'crosswalk-edge' || Object.keys(base.target.layout[0]).some(key => !['level', 'mechanism', 'template', 'kind'].includes(key))) unsupported('only one mapping file per row is currently reproducible');
 // Even optional placeholders must be source-backed. Successful rendering alone
 // would otherwise hide missing dependencies behind an optional filter.
 const check = (value: unknown): void => {
  if (typeof value === 'string') {
   for (const match of value.matchAll(/\{([^{}]+)\}/g)) {
    const column = match[1].split('|')[0];
    if (!INPUTS.has(column)) unsupported('a template needs a column not carried by the table');
   }
  } else if (Array.isArray(value)) value.forEach(check);
  else if (value && typeof value === 'object') Object.values(value).forEach(check);
 };
 check(base.target);
 const emissions = base.target.also_emit ??= {};
 const frontmatter = emissions.frontmatter ??= {};
 const identity = new Set(['subject_id', 'object_id', 'predicate_id']);
 const managed = { ...frontmatter.managed };
 for (const [key, template] of Object.entries(managed)) {
  const match = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(template);
  if (match && !identity.has(match[1])) managed[key] = `{${match[1]}|optional}`;
 }
 managed.review_status = '{review_status|optional}';
 managed.reviewer = '{reviewer|optional}';
 for (const [key, column] of carried) managed[key] = `{${column}|optional}`;
 frontmatter.managed = managed;
 frontmatter.user_preserve = [];
 if (tags !== undefined) emissions.tags = [...tags];
 return base;
}
export function conversionRow(row: MappingTableRowFacts, carried = new Map<string, string>()): Record<string, unknown> {
 const record: Record<string, unknown> = {};
 for (const key of INPUTS) if (!['edge_body', '_crosswalker_curie_local_part'].includes(key)) record[key] = (row as unknown as Record<string, unknown>)[key] ?? '';
 record.edge_body = edgeBodyOf(row.subject_id, row.predicate_id, row.object_id, row.subject_note ?? '', row.object_note ?? '');
 for (const [key, value] of [...Object.entries(row.notes ?? {}), ...Object.entries(row.extra ?? {})]) {
  const column = carried.get(key);
  if (column) record[column] = value;
 }
 return record;
}
/** Selected-recipe render, not a hardcoded title or a bundled-builder guess. */
export function expectedConvertedNote(selected: Pick<SelectedMappingRecipe, 'original'>, header: MappingTableHeader, row: MappingTableRowFacts) {
 const recipe = conversionRecipe(selected, new Map(), header.tags);
 const curie = derivedEdgeCurie(row, header);
 if (!curie) unsupported('the row identity cannot be established');
 const scope = { ...conversionRow(row), _crosswalker_curie_local_part: curie.slice(curie.indexOf(':') + 1) };
 const address = render(recipe, { curie, scope });
 const frontmatter: Record<string, unknown> = { ...address.frontmatter, curie, kind: 'crosswalk-edge' };
 return { address, frontmatter, body: buildDefaultBody(frontmatter, address, recipe, scope) };
}
/** The table header one note stands for on its own. */
export function noteTableHeader(fm: Record<string, unknown>): MappingTableHeader {
 return { crosswalker_format: MAPPING_TABLE_FORMAT, source_framework: String(fm.source_framework), target_framework: String(fm.target_framework), crosswalker_provenance: fm._crosswalker as CrosswalkerProvenance, tags: fm.tags as string[] };
}
/** The first recipe-managed property that is not what the recipe renders. Reviews belong to the person. */
export function changedManagedKey(fm: Record<string, unknown>, expected: Record<string, unknown>): string | undefined {
 // Notes from 0.1.3 to 0.1.6 hold sssom_confidence as text or as a number, depending on the form they came from.
 const stored = (key: string, value: unknown) => JSON.stringify(key === 'sssom_confidence' ? String(value) : value);
 return Object.keys(expected).find(key => !['review_status', 'reviewer'].includes(key) && stored(key, fm[key]) !== stored(key, expected[key]));
}

/**
 * Edge-note fields the engine writes as text but YAML can hand back typed
 * (an older note's `sssom_confidence: 0.9` reads as a number; the current
 * `match_confidence` is a number on purpose and is not listed). Put back to text before the
 * codec routes them, so a typed read does not move a managed fact into
 * `extra` and fail the parity check.
 */
const TEXT_FIELDS = [
	'subject_label', 'object_label', 'mapping_justification', 'mapping_provider', 'mapping_set_id',
	'sssom_predicate', 'predicate_modifier', 'subject_note', 'object_note', 'review_status', 'reviewer',
	'sssom_confidence',
] as const;

/**
 * One edge note as table row facts, through the shared codec. The fields the
 * table header or the notes form regenerates (`kind`, the framework pair) are
 * dropped from `extra` when they agree with the header, so a converted table
 * matches one the importer would write. A `curie` the set derives is already
 * dropped by the codec itself (`derivedEdgeCurie`).
 */
export function noteToRowFacts(frontmatter: Record<string, unknown>, header: MappingTableHeader): MappingTableRowFacts {
	const normalized: Record<string, unknown> = { ...frontmatter };
	for (const key of TEXT_FIELDS) {
		const value = normalized[key];
		if (typeof value === 'number' || typeof value === 'boolean') normalized[key] = String(value);
	}
	const converted = edgeFrontmatterToTableRow(normalized, header);
	if (!converted.row) throw new Error(converted.error ?? 'A mapping note could not be read as a table row.');
	const row = converted.row;
	if (row.extra) {
		if (row.extra.kind === 'crosswalk-edge') delete row.extra.kind;
		if (row.extra.source_framework === header.source_framework) delete row.extra.source_framework;
		if (row.extra.target_framework === header.target_framework) delete row.extra.target_framework;
		delete row.extra._crosswalker_managed_keys;
		if (!Object.keys(row.extra).length) delete row.extra;
	}
	return row;
}
