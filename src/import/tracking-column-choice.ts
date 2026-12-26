/**
 * tracking-column-choice.ts: which columns of a person's own list only track upkeep.
 *
 * Shared by the wizard and `cw import`, so both start from the same list. A wrong
 * guess here could keep an approval after a requirement changed, so a column is
 * suggested only when its header says so plainly and none of its values disagree.
 */

import { statesBothEnds } from '../generation/curie';
import type { ParsedData } from '../types/config';
import { CONCEPT_NOUNS } from './detection';
import { compactHeader, headsOwnId } from './identity-column-choice';

type Kind = 'person' | 'date' | 'status';

const HEADERS: ReadonlyArray<[Kind, RegExp]> = [
	['person', /^(?:(?:control|requirement|task|action)?owner(?:name|email)?|assignedto|assignee|responsibleperson|personresponsible|reviewer(?:name)?|(?:last)?reviewedby|last(?:updated|modified)by)$/],
	['date', /^(?:last(?:review(?:ed)?|updated?|modified)(?:date|on)?|datelastreviewed|reviewdate|datereviewed|nextreview(?:date)?|duedate)$/],
	['status', /^(?:implementation|remediation|review|assessment|task|work|progress|completion)?status$/],
];

/** Left blank, or a placeholder a person types until they know. */
const EMPTY_RE = /^(?:|-+|n\/?a|tbd|none|unassigned|never)$/i;
/** How often something must happen is part of a requirement. */
const FREQUENCY_RE = /\b(?:(?:bi|semi)?-?annual(?:ly)?|years?|yearly|quarters?|quarterly|months?|monthly|weeks?|weekly|days?|daily|hours?|hourly|every|each|once|twice|per|ongoing|continuous(?:ly)?|periodic(?:ally)?)\b/i;
/** So is the word that a requirement no longer applies. */
const WITHDRAWN_RE = /\b(?:withdrawn|deprecated|retired|superseded|replaced|obsolete|removed|rescinded|revoked)\b/i;
/** And so is which side of a contract must meet it. */
const SHARED_DUTY_RE = /^(?:customer|provider|shared|vendor|supplier|csp|inherited|hybrid|common)$/i;
const DATE_RE = new RegExp([
	String.raw`\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[T ][\d:.]+\s*(?:Z|[-+]\d{2}:?\d{2})?)?`,
	String.raw`\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})`,
	String.raw`\d{1,2}[- ][a-z]{3,9}\.?,?[- ]\d{4}`,
	String.raw`[a-z]{3,9}\.? \d{1,2},? \d{4}`,
	// A spreadsheet's own number for a day between 1954 and 2119.
	String.raw`[2-7]\d{4}(?:\.\d+)?`,
].map((pattern) => `^${pattern}$`).join('|'), 'i');
/** Where a person's own work stands. Anything else might describe the requirement. */
const WORK_RE = /^(?:not started|to ?do|open|planned|pending|in[- ]progress|started|on hold|blocked|overdue|done|completed?|closed|resolved|(?:partially |partly |not |fully )?implemented|not (?:done|complete))$/i;
const REVIEW_RE = /^(?:(?:not )?reviewed|needs review|in review|under review)$/i;
const PERSON_MAX_LENGTH = 60;

function fits(kind: Kind, compact: string, value: string): boolean {
	if (kind === 'status') return WORK_RE.test(value) || (compact === 'reviewstatus' && REVIEW_RE.test(value));
	if (EMPTY_RE.test(value)) return true;
	if (kind === 'date') return DATE_RE.test(value);
	return value.length <= PERSON_MAX_LENGTH && !/^[\d\s.,/:-]*$/.test(value) && !/^(?:yes|no)$/i.test(value)
		&& !FREQUENCY_RE.test(value) && !WITHDRAWN_RE.test(value) && !SHARED_DUTY_RE.test(value);
}

/** Every row is read, because one withdrawn requirement near the end is enough. A one-shot stream answers nothing. */
export async function suggestTrackingColumns(data: ParsedData): Promise<string[]> {
	if (statesBothEnds(data.columns)) return [];
	const candidates = data.columns.flatMap((column) => {
		const compact = compactHeader(column);
		const kind = HEADERS.find(([, header]) => header.test(compact))?.[0];
		return kind ? [{ column, compact, kind, filled: false, fits: true }] : [];
	});
	const rows = Array.isArray(data.rows) ? data.rows : data.reopenRows?.();
	if (candidates.length === 0 || !rows) return [];
	for await (const row of rows as Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>) {
		for (const candidate of candidates) {
			const raw = row[candidate.column];
			if (raw === undefined || raw === null) continue;
			const value = raw instanceof Date ? raw.toISOString() : typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : null;
			if (value === '') continue;
			candidate.filled = true;
			if (value === null || !fits(candidate.kind, candidate.compact, value)) candidate.fits = false;
		}
	}
	// A blank owner or date still says what it is for. A blank status does not.
	return candidates.filter((candidate) => candidate.fits && (candidate.filled || candidate.kind !== 'status')).map((candidate) => candidate.column);
}

const REQUIREMENT_RE = new RegExp(`^(?:curie|title|name|(?:${CONCEPT_NOUNS})?(?:title|name|description|statement|text|wording)|${CONCEPT_NOUNS})$`);

/** The header names, identifies or words the control itself, so it can never be a tracking detail. */
export function headsRequirement(header: string): boolean {
	return headsOwnId(header) || REQUIREMENT_RE.test(compactHeader(header));
}
