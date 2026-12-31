/**
 * identity-column.ts: reading the one source column a set recognizes its entries by.
 *
 * Shared by planning, both generation entry points and the wizard's chooser, so
 * "blank" and "the same ID" mean one thing in the review and in the import.
 *
 * Pure: no `obsidian` import, not even a type.
 */

import { declaredIdentity, edgeShapeOf } from './curie';

/** Two headers are the same column when they differ only in case or spacing. */
function looseHeader(header: string): string {
	return header.toLowerCase().replace(/\s+/g, '');
}

/** The recorded column as this source spells it, or why it cannot be told. */
export function findIdentityHeader(
	recorded: string,
	columns: readonly string[],
): { header: string } | { missing: true } | { ambiguous: string[] } {
	if (columns.includes(recorded)) return { header: recorded };
	const loose = columns.filter((column) => looseHeader(column) === looseHeader(recorded));
	if (loose.length === 1) return { header: loose[0] };
	return loose.length === 0 ? { missing: true } : { ambiguous: loose };
}

/** Why a set cannot read this source at all, in words for the person refreshing it, or null. */
export function identityColumnProblem(recorded: string | undefined, columns: readonly string[]): string | null {
	if (!recorded) return null;
	const found = findIdentityHeader(recorded, columns);
	if ('header' in found) return null;
	if ('ambiguous' in found) {
		return `This import recognizes each control by its "${recorded}" column, but your file has more than one column with that name: ${found.ambiguous.map((name) => `"${name}"`).join(', ')}. `
			+ 'Nothing was changed. Keep one of them in your file, then refresh again.';
	}
	return `This import recognizes each control by its "${recorded}" column, but your file has no column with that name. `
		+ `Nothing was changed. Rename the matching column in your file back to "${recorded}" and refresh again, or import the file as a new set.`;
}

/**
 * The identifier a row states in that column, or null when it states none.
 *
 * Surrounding spaces are not part of an identifier: they are invisible in a
 * spreadsheet, and one added by an export would otherwise make a new control.
 * Everything inside the value is kept exactly.
 */
export function identityColumnValue(row: Record<string, unknown>, recorded: string): string | null {
	let value = Object.prototype.hasOwnProperty.call(row, recorded) ? row[recorded] : undefined;
	if (value === undefined) {
		const found = findIdentityHeader(recorded, Object.keys(row));
		if ('header' in found) value = row[found.header];
	}
	const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
	return text === '' ? null : text;
}

/**
 * Does the column decide this row? An exact `curie` is a stated identity, honoured
 * or refused as written, and a row with both ends of a mapping is identified by
 * them together. Both behave as they do in every other set.
 */
export function columnNamesRow(row: Record<string, unknown>): boolean {
	const declared = declaredIdentity(row);
	return !(declared?.kind === 'column' && declared.column === 'curie') && edgeShapeOf(row) === null;
}

/** A row that leaves the ID column blank. Refused by name, never identified by its title. */
export class BlankIdentityError extends Error {
	constructor(public readonly column: string, name: string | null) {
		super(
			`${name ? `"${name}"` : 'This row'} has no value in the "${column}" column, so no note was written for it. `
			+ 'Give it an ID in your file, then import again.',
		);
		this.name = 'BlankIdentityError';
	}
}

/** The second row that states an ID an earlier row already used. */
export function repeatedIdentityMessage(input: {
	column: string; value: string; name: string | null; firstRow: number; firstPath: string;
}): string {
	return `${input.name ? `"${input.name}"` : 'This row'} uses the ${input.column} "${input.value}", which row ${input.firstRow} already uses (${input.firstPath}). `
		+ 'No note was written for it. Give it its own ID in your file, then import again.';
}

/** A source row the import will refuse, as planning reports it. */
export interface RefusedRow {
	row: number;
	/** What a person calls the row: its title, or the note name it would get. */
	name: string | null;
	reason: 'blank' | 'repeated' | 'same-name' | 'same-identity' | 'unnamed';
	/** The repeated ID. */
	value?: string;
	/** The earlier row that already has the ID or the note name. */
	firstRow?: number;
}

/** One refused row, as the review lists it before anything is written. */
export function refusedRowLine(refused: RefusedRow, column: string): string {
	const row = `Row ${refused.row}${refused.name ? `, "${refused.name}",` : ''}`;
	switch (refused.reason) {
		case 'blank': return `${row} has no ${column}.`;
		case 'repeated': return `${row} repeats the ${column} "${refused.value}" from row ${refused.firstRow}.`;
		case 'unnamed': return `${row} has no value to name its note by.`;
		case 'same-identity': return `${row} would have the same identifier as row ${refused.firstRow}.`;
		case 'same-name': return `${row} would get the same note name as row ${refused.firstRow}.`;
	}
}
