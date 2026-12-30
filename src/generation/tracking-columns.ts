/**
 * tracking-columns.ts: the columns of a person's own list that only track upkeep.
 *
 * A set records them when it is made (`import_set.tracking_columns`). Their values
 * are left out of the fingerprint an approval is compared with (`review_cid` and
 * its three groups) and out of nothing else: `concept_cid`, the note's properties
 * and its text still follow the file.
 *
 * Every doubt resolves the same way. A column that is missing, renamed, ambiguous
 * or recorded in a damaged list counts as part of the requirement, which can only
 * ask for another look and can never keep an approval that should have lapsed.
 *
 * Pure: no `obsidian` import, not even a type.
 */

import type { Recipe } from '../render';
import { interpolationColumn, parseTemplateSegments } from '../render/template';
import { CONCEPT_NOUNS } from '../import/detection';
import { compactHeader, headsOwnId } from '../import/identity-column-choice';
import { statesBothEnds } from './curie';
import { findIdentityHeader } from './identity-column';

type TrackedRecipe = Pick<Recipe, 'target' | 'source'>;

/** Never throws: a damaged list is reported and read as "no tracking columns". */
export function readTrackingColumns(value: unknown): { columns: string[] | null; damaged: boolean } {
	if (value === undefined) return { columns: null, damaged: false };
	const entries: unknown[] = Array.isArray(value) ? value : [];
	const columns = entries.filter((column): column is string => typeof column === 'string' && column.trim() !== '');
	return columns.length > 0 && new Set(columns).size === entries.length ? { columns, damaged: false } : { columns: null, damaged: true };
}

/**
 * The recorded columns as this file spells them, and those it does not clearly have.
 * A recorded column that names, identifies or words the control in this file is
 * never tracked, whoever put it in the list: a hand edit, another producer, or a
 * refresh that now uses it as the title or body.
 */
export function trackedHeaders(
	recorded: readonly string[] | undefined, columns: readonly string[], recipe: TrackedRecipe, identityColumn: string | undefined,
): { headers: Set<string>; missing: string[] } {
	const found: string[] = [];
	const missing: string[] = [];
	for (const column of recorded ?? []) {
		const match = findIdentityHeader(column, columns);
		if ('header' in match) found.push(match.header);
		else missing.push(column);
	}
	return { headers: new Set(recordableTrackingColumns(found, columns, recipe, identityColumn)), missing };
}

/** The row an approval is about. The same object when there is nothing to leave out, so older sets hash as before. */
export function requirementScope(row: Record<string, unknown>, tracked: ReadonlySet<string>): Record<string, unknown> {
	if (tracked.size === 0) return row;
	return Object.fromEntries(Object.entries(row).filter(([column]) => !tracked.has(column)));
}

/** Every column a template reads. */
export function templateColumns(template: string): string[] {
	return parseTemplateSegments(template).flatMap((segment) =>
		segment.kind === 'interp' ? [segment.interp.rawPath.trim(), interpolationColumn(segment.interp).column] : []);
}

/** The columns that name a control or hold its text in this recipe. They are the requirement itself. */
export function requirementColumns(recipe: Pick<Recipe, 'target'>): Set<string> {
	const { layout, auto_heading: heading, also_emit: emit } = recipe.target;
	const title = emit?.frontmatter?.managed?.title;
	return new Set([
		...layout.filter((level) => level.mechanism === 'file' || level.mechanism === 'heading').map((level) => level.template),
		...(emit?.body ?? []).map((entry) => entry.template),
		...(typeof heading === 'string' ? [heading] : []),
		...(typeof title === 'string' ? [title] : []),
	].flatMap(templateColumns));
}

const REQUIREMENT_RE = new RegExp(`^(?:curie|title|name|(?:${CONCEPT_NOUNS})?(?:title|name|description|statement|text|wording)|${CONCEPT_NOUNS})$`);

/** The header names, identifies or words the control itself, so it can never be a tracking detail. */
function headsRequirement(header: string): boolean {
	return headsOwnId(header) || REQUIREMENT_RE.test(compactHeader(header));
}

/** Mapping files and nested or outline sources have no tracking columns: a row there is not one control of a flat list. */
export function takesTrackingColumns(columns: readonly string[], recipe: TrackedRecipe): boolean {
	return !statesBothEnds(columns) && !recipe.source?.nest?.length && !recipe.source?.outline;
}

/** Columns in the recipe's layout or graph edges, which can never render as empty when missing. */
function structuralColumns(recipe: Pick<Recipe, 'target'>): Set<string> {
	const { layout, graph_edges: edges } = recipe.target;
	return new Set([
		...layout.flatMap((level) => [
			level.template,
			...(typeof level.implied_concept === 'object' && level.implied_concept?.identity ? [level.implied_concept.identity] : []),
		]),
		...(edges ?? []).flatMap((edge) => [edge.from, edge.via, edge.to]),
	].flatMap(templateColumns));
}

/**
 * Recorded tracking columns absent from this file that may render as empty.
 * Excludes every requirement, identity, layout (folder, file or heading), body
 * and graph-edge column, and any header that matches a column this file still has.
 */
export function missingTrackingColumns(
	recorded: readonly string[] | undefined,
	columns: readonly string[],
	recipe: TrackedRecipe,
	identityColumn: string | undefined,
): Set<string> {
	if (!recorded?.length || !takesTrackingColumns(columns, recipe)) return new Set();
	const forbidden = requirementColumns(recipe);
	for (const column of structuralColumns(recipe)) forbidden.add(column);
	for (const column of ['curie', 'id', 'control_id', 'code']) forbidden.add(column);
	if (identityColumn) forbidden.add(identityColumn);
	const id = identityColumn ? findIdentityHeader(identityColumn, columns) : null;
	if (id && 'header' in id) forbidden.add(id.header);
	const out = new Set<string>();
	for (const column of recorded) {
		if (!('missing' in findIdentityHeader(column, columns))) continue;
		if (identityColumn && 'header' in findIdentityHeader(column, [identityColumn])) continue;
		if (forbidden.has(column) || headsRequirement(column)) continue;
		out.add(column);
	}
	return out;
}

/** Of these columns, the ones that may be tracking details: columns the file has, never the ID, title or body. */
export function recordableTrackingColumns(
	proposed: readonly string[] | undefined,
	columns: readonly string[],
	recipe: TrackedRecipe,
	identityColumn: string | undefined,
): string[] {
	if (!proposed?.length || !takesTrackingColumns(columns, recipe)) return [];
	const requirement = requirementColumns(recipe);
	// Read as identifiers whether or not a column is recorded.
	for (const column of ['curie', 'id', 'control_id', 'code']) requirement.add(column);
	const id = identityColumn ? findIdentityHeader(identityColumn, columns) : null;
	if (id && 'header' in id) requirement.add(id.header);
	return [...new Set(proposed)].filter((column) => columns.includes(column) && !requirement.has(column) && !headsRequirement(column));
}
