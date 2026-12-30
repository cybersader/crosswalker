/**
 * evidence-dates.ts: the one place that decides whether the dates on an evidence
 * link can be read, and what they say today.
 *
 * Failure mode prevented: evidence that nobody can date counting forever. Dates
 * used to be compared as text, so `31 Dec 2020` never expired and `12/31/2099`
 * always had. The report, the evidence view, its timer and the count after a
 * refresh all ask here, so they cannot disagree.
 *
 * Pure: the caller passes the time in, once per answer.
 */

/** Year first. A day alone, or with a time, or with a time and a zone. */
const SHAPE = /^(\d{4}-\d\d-\d\d)(?:[Tt ]((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(\.\d+)?)?([Zz]|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

/** A whole day on the reader's calendar, or one exact moment. */
export type EvidenceDate = { day: string } | { at: number };

/**
 * A stored date as text, or null when there is none. Empty is not unreadable: a
 * blank property, blank text or an emptied list says that nobody set a date.
 * Anything else that is not text keeps its own notation, so it can be shown to
 * the person and never passes for a date (a list with one date is still a list).
 */
export function evidenceDateText(value: unknown): string | null {
	if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return null;
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) return 'Invalid Date';
		// A YAML reader that turns dates into objects gives a bare day as midnight UTC.
		return value.toISOString().replace(/T00:00:00\.000Z$/, '');
	}
	const text = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
	return text.replace(/\s+/g, ' ').trim() || null;
}

/** Null when the text is not a date, or names a day that does not exist (2026-02-30). */
export function parseEvidenceDate(text: string): EvidenceDate | null {
	const [, day, time, seconds = '00', fraction = '', zone] = SHAPE.exec(text) ?? [];
	if (!day || addDays(day, 0) !== day) return null;
	if (!time) return { day };
	// Without a zone, a date with a time is read on the reader's own clock.
	const at = Date.parse(`${day}T${time}:${seconds}${fraction.slice(0, 4)}${zone ? zone.toUpperCase().replace(/^([+-]\d\d)(\d\d)$/, '$1:$2') : ''}`);
	return Number.isNaN(at) ? null : { at };
}

/** Calendar arithmetic, so a day with 23 or 25 hours is still one day. */
function addDays(day: string, days: number): string {
	const at = Date.parse(`${day}T00:00:00Z`);
	return Number.isNaN(at) ? '' : new Date(at + days * 86_400_000).toISOString().slice(0, 10);
}

/** Now, and the reader's own calendar day. Taken once per answer and passed on, so one answer never spans two days. */
export interface EvidenceClock { readonly now: number; readonly today: string }

export function evidenceClock(at: Date = new Date()): EvidenceClock {
	return { now: at.getTime(), today: localDay(at) };
}

function localDay(at: Date): string {
	return `${String(at.getFullYear()).padStart(4, '0')}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** Why a link's dates keep it from counting. Null from `evidenceDateVerdict` means they do not. */
export interface EvidenceDateVerdict {
	reason: 'unusable-date';
	/** Which date, as it was written. */
	problem: string;
}

/** `expires` and `reviewed` as `evidenceDateText` gives them. */
export function evidenceDateVerdict(expires: string | null, reviewed: string | null, clock: EvidenceClock): EvidenceDateVerdict | null {
	const expiry = expires === null ? null : parseEvidenceDate(expires);
	const review = reviewed === null ? null : parseEvidenceDate(reviewed);
	const problems: string[] = [];
	if (expires !== null && !expiry) problems.push(`expiry date “${expires}”`);
	if (reviewed !== null && !review) problems.push(`review date “${reviewed}”`);
	// A review that has not happened yet is no review, and a mistyped year would keep
	// the evidence fresh for decades. One day's grace: a reviewer east of here may
	// already be in tomorrow.
	else if (review && dayOf(review) > addDays(clock.today, 1)) problems.push(`review date “${reviewed}”, which is in the future`);
	return problems.length > 0 ? { reason: 'unusable-date', problem: problems.join(' and ') } : null;
}

function dayOf(date: EvidenceDate): string {
	return 'day' in date ? date.day : localDay(new Date(date.at));
}
