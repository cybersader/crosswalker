/**
 * identity-column-choice.ts: which column of a person's own list names its entries.
 *
 * Shared by the wizard and `cw import`, so both start from the same choice. The
 * header has to say so clearly; a column that merely looks like identifiers is
 * offered in the wizard, never taken.
 */

import { statesBothEnds } from '../generation/curie';
import { identityColumnValue } from '../generation/identity-column';
import type { ColumnInfo, ParsedData } from '../types/config';
import { CONCEPT_NOUNS, headerWords, ID_DISTINCTNESS_MIN, PLAIN_DATE_RE } from './detection';

const OWN_ID_RE = new RegExp(`^(${CONCEPT_NOUNS})(id|identifier|idnumber|no|number|ref|refno|reference|referenceno|referencenumber|code)$`);
const TITLE_RE = new RegExp(`^(${CONCEPT_NOUNS})(?:name|title)$`);
/** Headers that name an ID without saying of what, most specific first. */
const PLAIN_ID_RANKS: Record<string, number> = { uniqueid: 3, uniqueidentifier: 3, uid: 3, id: 2, identifier: 2, idnumber: 2, code: 1 };

export interface IdentityColumnSuggestion {
	column: string | null;
	/** Columns headed like an ID whose values cannot tell the entries apart. */
	unsuitable: Array<{ column: string; reason: 'repeats' | 'blanks' | 'values' }>;
}

/**
 * Case, spaces and punctuation aside; `#` reads as "number". A header with letters
 * these rules cannot read answers nothing: dropping them would turn "owner ID" in
 * another language into plain "ID". The person can still choose it by hand.
 */
export function compactHeader(header: string): string {
	if (/[^\p{ASCII}]/u.test(header) && /\p{L}/u.test(header.replace(/\p{ASCII}/gu, ''))) return '';
	return headerWords(header.replace(/#/g, ' number ')).replace(/ /g, '');
}

/** How clearly a header names the entry's own ID, or null when it does not. */
function ownIdHeader(header: string): { noun: string | null; rank: number } | null {
	const compact = compactHeader(header);
	const match = OWN_ID_RE.exec(compact);
	if (match) return { noun: match[1], rank: match[2].startsWith('id') ? 12 : /^(?:no|number)$/.test(match[2]) ? 11 : 10 };
	const rank = Object.prototype.hasOwnProperty.call(PLAIN_ID_RANKS, compact) ? PLAIN_ID_RANKS[compact] : undefined;
	return rank === undefined ? null : { noun: null, rank };
}

/** The header names the entry's own ID, whether or not its values could. */
export function headsOwnId(header: string): boolean {
	return ownIdHeader(header) !== null;
}

/** Lists whose rows already state their identity another way keep doing so. */
export function statesIdentityItself(columns: readonly string[]): boolean {
	return columns.includes('curie') || statesBothEnds(columns);
}

/**
 * The column to record for a new import, by header first and then by its values:
 * at least 90% of the rows filled, and at least 90% of the values distinct. A
 * header naming something other than what the list's own title column names
 * ("Requirement ID" beside "Control Name") is not clear enough to take.
 *
 * Only columns headed like an ID are counted, so a wide file costs one pass over
 * at most a few of them. A one-shot stream is never consumed: it answers null.
 */
export async function suggestIdentityColumn(data: ParsedData): Promise<IdentityColumnSuggestion> {
	const none: IdentityColumnSuggestion = { column: null, unsuitable: [] };
	if (statesIdentityItself(data.columns)) return none;
	const titled = new Set(data.columns.map((column) => TITLE_RE.exec(compactHeader(column))?.[1]).filter((noun) => noun !== undefined));
	const candidates = data.columns.flatMap((column, index) => {
		const own = ownIdHeader(column);
		return own && (own.noun === null || titled.size === 0 || titled.has(own.noun))
			? [{ column, index, rank: own.rank, filled: 0, dates: 0, numbered: 0, values: new Set<string>() }] : [];
	});
	const rows = Array.isArray(data.rows) ? data.rows : data.reopenRows?.();
	if (candidates.length === 0 || !rows) return none;

	let total = 0;
	for await (const row of rows as Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>) {
		total++;
		for (const candidate of candidates) {
			const value = identityColumnValue(row, candidate.column);
			if (value === null) continue;
			candidate.filled++;
			candidate.values.add(value);
			if (PLAIN_DATE_RE.test(value)) candidate.dates++;
			if (/\d/.test(value)) candidate.numbered++;
		}
	}
	const unsuitable: IdentityColumnSuggestion['unsuitable'] = [];
	const usable = candidates.filter((candidate) => {
		const reason = candidate.filled === 0 || candidate.filled / total < ID_DISTINCTNESS_MIN ? 'blanks'
			: candidate.values.size / candidate.filled < ID_DISTINCTNESS_MIN ? 'repeats'
			// Dates, or a bare "Code" of letters such as Y and N, say nothing about which entry this is.
			: candidate.dates > candidate.filled / 2 || (candidate.rank === PLAIN_ID_RANKS.code && candidate.numbered === 0) ? 'values' : null;
		if (reason) unsuitable.push({ column: candidate.column, reason });
		return !reason;
	});
	usable.sort((a, b) => b.rank - a.rank || a.index - b.index);
	return { column: usable[0]?.column ?? null, unsuitable };
}

/** Longer values are prose; nobody recognizes a control by its description. */
const CHOICE_MAX_AVERAGE_LENGTH = 60;

/** Columns worth offering by hand: headed like an ID, or short and different on nearly every row. */
export function identityColumnChoices(columnInfos: readonly ColumnInfo[], rowCount: number, selected: string | null): string[] {
	const near = columnInfos.filter((info) => {
		if (info.name === selected || ownIdHeader(info.name)) return true;
		if (rowCount < 1 || info.uniqueCount < rowCount * ID_DISTINCTNESS_MIN) return false;
		const samples = info.sampleValues.map((value) => String(value).length);
		return samples.reduce((sum, length) => sum + length, 0) <= CHOICE_MAX_AVERAGE_LENGTH * samples.length;
	});
	return [...near.filter((info) => ownIdHeader(info.name)), ...near.filter((info) => !ownIdHeader(info.name))].map((info) => info.name);
}
