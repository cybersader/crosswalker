import type { ParsedData } from '../types/config';
import type { Recipe } from '../render';
import { interpolationColumn, parseTemplateSegments } from '../render/template';

export interface SpreadsheetRule {
	fill_down?: readonly string[];
	fill_down_groups?: readonly string[];
}

/** Source order determines parentage, never the order of the stored names. */
export function groupColumns(headers: readonly string[], repeat: readonly string[], folders: readonly string[]): string[] {
	const last = headers.reduce((end, name, index) => repeat.includes(name) ? index : end, -1);
	return headers.filter((name, index) => index < last && folders.includes(name) && !repeat.includes(name));
}

/** An explicit ID replaces the legacy fallback columns, but never a declared curie. */
export function spreadsheetIdentity(column: string, identityColumn?: string): boolean {
	return column === 'curie' || (identityColumn ? column === identityColumn : ['id', 'control_id', 'code'].includes(column));
}

/** A folder made from an ID prefix or several fields does not make every
 * change to its inputs a new group. Only an entire category is a boundary. */
export function folderColumns(recipe: Recipe, identityColumn?: string): string[] {
	return recipe.target.layout.flatMap(level => {
		if (level.mechanism !== 'folder') return [];
		const parts = parseTemplateSegments(level.template);
		if (parts.length !== 1 || parts[0].kind !== 'interp') return [];
		const { interp } = parts[0];
		if (interp.filters.some(filter => filter.name !== 'optional' && filter.name !== 'fs-safe')) return [];
		const { column } = interpolationColumn(interp);
		return spreadsheetIdentity(column, identityColumn) ? [] : [column];
	});
}

/** Only new spreadsheet concepts opt in. Mapping files and older sets keep
 * their own reading rules, including during a conversion to or from a table. */
export function newSpreadsheetRule(data: ParsedData, repeat: readonly string[] = [], recipe?: Recipe, identityColumn?: string): SpreadsheetRule {
	if (data.container?.kind !== 'workbook' && data.container?.kind !== 'flat') return {};
	if (recipe?.target.layout.find(level => level.mechanism === 'file')?.kind === 'crosswalk-edge') return {};
	const columns = repeat.filter(column => !spreadsheetIdentity(column, identityColumn));
	const groups = columns.length && recipe ? groupColumns(data.columns, columns, folderColumns(recipe, identityColumn)) : [];
	return { fill_down: columns.sort(), ...(groups.length ? { fill_down_groups: groups.sort() } : {}) };
}

type Row = Record<string, unknown>;

/** Start a new group only on a different, nonblank value. Clear every
 * lower level before reading that row's children, even if they are blank. */
function carry(headers: readonly string[], repeat: readonly string[], groups: readonly string[], counts?: Map<string, number>) {
	for (const column of repeat) counts?.set(column, 0);
	const ordered = headers.filter(name => repeat.includes(name) || groups.includes(name));
	const previous = new Map<string, unknown>();
	return (row: Row) => {
		let next = row;
		let reset = false;
		for (const column of ordered) {
			if (reset) previous.delete(column);
			const value = row[column];
			if (value != null && (typeof value !== 'string' || value.trim())) {
				if (value !== previous.get(column)) reset = true;
				previous.set(column, value);
			} else if (repeat.includes(column) && previous.has(column)) {
				if (next === row) next = { ...row };
				next[column] = previous.get(column);
				counts?.set(column, (counts.get(column) ?? 0) + 1);
			}
		}
		return next;
	};
}

export function repeatExample(data: ParsedData, column: string, boundaries: readonly string[]): { count: number; example: string } | null {
	if (!Array.isArray(data.rows)) return null;
	const apply = carry(data.columns, [column], boundaries);
	let example = '';
	let count = 0;
	for (const row of data.rows) {
		const filled = apply(row);
		if (filled !== row) {
			example ||= String(filled[column]).trim();
			count++;
		}
	}
	return count ? { count, example } : null;
}

/** Use before filters, joins, rendering and hashing. Always start from the
 * parser's rows so toggling a choice or selecting another set is reversible. */
export function spreadsheetRows(data: ParsedData, rule: SpreadsheetRule, counts?: Map<string, number>): ParsedData {
	const { fill_down: columns, fill_down_groups: groups = [] } = rule;
	if (!columns) return data.unmerged ? { ...data, rows: data.unmerged, rowCount: data.unmerged.length } : data;
	if (!columns.length) return data;
	for (const column of columns) {
		if (!data.columns.includes(column)) throw new Error(`This import repeats values in “${column}”, but that column is missing. Restore its original heading and try again.`);
	}
	for (const column of groups) {
		if (!data.columns.includes(column)) throw new Error(`This import starts a new group when “${column}” changes, but that column is missing. Restore its original heading and try again.`);
	}
	const fill = () => carry(data.columns, columns, groups, counts);
	async function* stream(rows: AsyncIterable<Row>) {
		const apply = fill();
		for await (const row of rows) yield apply(row);
	}
	return { ...data, rows: Array.isArray(data.rows) ? data.rows.map(fill()) : stream(data.rows),
		...(data.reopenRows ? { reopenRows: () => stream(data.reopenRows!()) } : {}) };
}
