/**
 * table-peek.ts: the header-only view of one table that every source parser can
 * produce cheaply and the vault scan consumes (spec 2026-09-21 §3.4).
 *
 * A leaf module on purpose: parsers (csv, xlsx, json) import it to build peeks,
 * and `vault-source-scan.ts` imports it to score them, so neither layer depends
 * on the other.
 */

/** How many leading rows a peek reads. Header probing stays inside this window. */
export const PEEK_ROWS = 12;

/**
 * One table's first rows with the header left uninterpreted.
 * `table` is the sheet name for a workbook, '' for CSV/TSV, and the iterator
 * path (for example `$.objects[*]`) for a JSON record list.
 */
export interface TablePeek {
	table: string;
	rows: string[][];
}

export interface HeaderSuggestion {
	/** Relative to the start of the sheet, numbered from one for display. */
	row: number;
	columns: string[];
	singleCellTitle: boolean;
}

/** Do not guess from a single wide row: look for distinct labels and
 * another populated record underneath, after a sparse title or preamble. */
export function likelyHeader(rows: string[][], chosen: number): HeaderSuggestion | undefined {
	const labels = (row: string[]) => row.map(cell => cell.trim()).filter(Boolean);
	const current = labels(rows[chosen] ?? []);
	const familiar = (name: string) => /(?:^|[ _-])(id|name|title|code|family|description|category|requirement|identifier)$/i.test(name);
	if (current.length > 2 || current.some(familiar)) return;
	for (let i = chosen + 1; i < rows.length - 1; i++) {
		const columns = labels(rows[i]);
		if (columns.length < Math.max(2, current.length * 2)) continue;
		// A wider record alone is not evidence of a header. Stop at the first
		// table-shaped row so a later data value cannot become the suggestion.
		if (!columns.some(familiar) || new Set(columns).size !== columns.length) return;
		if (!columns.every(name => name.length <= 100 && /\p{L}/u.test(name) && !/[-_]\d/.test(name))) return;
		const following = rows.slice(i + 1).find(row => labels(row).length >= 2);
		if (!following || rows[i].some((cell, index) => cell.trim() && cell.trim() === following[index]?.trim())) return;
		return { row: i + 1, columns, singleCellTitle: current.length === 1 };
	}
}

export function headerHint(chosen: number, suggestion: HeaderSuggestion): string {
	const names = suggestion.columns.slice(0, 6).join(', ') + (suggestion.columns.length > 6 ? '…' : '');
	return `Row ${chosen + 1} looks like a title. Row ${suggestion.row} has column names: ${names}.`;
}
