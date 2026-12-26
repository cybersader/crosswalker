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
import { findIdentityHeader } from './identity-column';

/** Never throws: a damaged list is reported and read as "no tracking columns". */
export function readTrackingColumns(value: unknown): { columns: string[] | null; damaged: boolean } {
	if (value === undefined) return { columns: null, damaged: false };
	const entries: unknown[] = Array.isArray(value) ? value : [];
	const columns = entries.filter((column): column is string => typeof column === 'string' && column.trim() !== '');
	return columns.length > 0 && new Set(columns).size === entries.length ? { columns, damaged: false } : { columns: null, damaged: true };
}

/** The recorded columns as this file spells them, and those it does not clearly have. */
export function trackedHeaders(
	recorded: readonly string[] | undefined, columns: readonly string[],
): { headers: Set<string>; missing: string[] } {
	const headers = new Set<string>();
	const missing: string[] = [];
	for (const column of recorded ?? []) {
		const found = findIdentityHeader(column, columns);
		if ('header' in found) headers.add(found.header);
		else missing.push(column);
	}
	return { headers, missing };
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

/** What a new set may record: columns the file has, without the ID, title and body columns. */
export function recordableTrackingColumns(
	proposed: readonly string[] | undefined,
	columns: readonly string[],
	recipe: Pick<Recipe, 'target'>,
	identityColumn: string | undefined,
): string[] {
	if (!proposed?.length) return [];
	const requirement = requirementColumns(recipe);
	// Read as identifiers whether or not a column is recorded.
	for (const column of ['curie', 'id', 'control_id', 'code']) requirement.add(column);
	const id = identityColumn ? findIdentityHeader(identityColumn, columns) : null;
	if (id && 'header' in id) requirement.add(id.header);
	return [...new Set(proposed)].filter((column) => columns.includes(column) && !requirement.has(column));
}
