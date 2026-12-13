import { plural } from '../utils/plural';

/** A blank or proposed mapping awaits review. Count other recorded states
 * conservatively, including in-progress work and legacy table decisions. */
export function hasMappingReview(status: unknown): status is string {
	return typeof status === 'string' && status.trim() !== '' && status !== 'proposed';
}

interface Relationship {
	predicate_id?: unknown;
	predicate_modifier?: unknown;
}

export function sameRelationship(a: Relationship, b: Relationship): boolean {
	return a.predicate_id === b.predicate_id && (a.predicate_modifier === 'NOT') === (b.predicate_modifier === 'NOT');
}

function relationship(row: Relationship): string {
	return `${row.predicate_modifier === 'NOT' ? 'NOT ' : ''}${String(row.predicate_id)}`;
}

/** Mapping review annotations are user properties, not typed schema fields. */
function annotation(value: unknown): string {
	if (value == null) return '';
	if (value instanceof Date) return value.toISOString();
	return typeof value === 'string' ? value : JSON.stringify(value);
}

type ReviewedRelationship = Relationship & { review_status?: unknown; reviewer?: unknown; review_date?: unknown; review_notes?: unknown };

/** Call only after matching endpoints. Like membership_digest, compare the
 * normalized assertion, not its spelling, labels, provenance or confidence. */
export function resetReviewNotes(previous: ReviewedRelationship & { review_notes?: string }, next: Relationship, runStartedAt: number): string | undefined;
export function resetReviewNotes(previous: ReviewedRelationship, next: Relationship, runStartedAt: number): string | unknown[] | undefined;
export function resetReviewNotes(previous: ReviewedRelationship, next: Relationship, runStartedAt: number): string | unknown[] | undefined {
	if (!hasMappingReview(previous.review_status) || sameRelationship(previous, next)) return;
	const reviewer = annotation(previous.reviewer);
	const by = reviewer ? ` by ${reviewer}` : '';
	const date = annotation(previous.review_date);
	const on = date ? ` on ${date}` : '';
	const today = localCalendarDate(runStartedAt);
	const sentence = `Earlier decision: ${previous.review_status}${by}${on} when the relationship was ${relationship(previous)}. `
		+ `Reset on ${today} because the relationship changed to ${relationship(next)}.`;
	if (Array.isArray(previous.review_notes)) {
		const items: unknown[] = previous.review_notes;
		return [...items, sentence];
	}
	const notes = annotation(previous.review_notes);
	return notes ? `${notes}\n${sentence}` : sentence;
}

export interface MappingReviewResets {
	count: number;
	examples: string[];
}

export function recordReviewReset(summary: MappingReviewResets, example: string): void {
	summary.count++;
	if (summary.examples.length < 3) summary.examples.push(example);
}

export function reviewResetSummary(summary: MappingReviewResets | undefined, form: 'notes' | 'table' = 'notes'): string[] {
	if (!summary?.count) return [];
	const more = summary.count > summary.examples.length ? ` and ${summary.count - summary.examples.length} more` : '';
	const action = form === 'table' ? 'Run “Review a mapping table” to review the changes.' : 'Review the affected mapping notes again.';
	return [`Reset ${plural(summary.count, 'review')} because the relationship changed: ${summary.examples.join(', ')}${more}. ${action}`];
}

/** Local calendar date as YYYY-MM-DD, the form review dates already use. Not locale formatted, so notes read the same on every machine. */
export function localCalendarDate(time: number): string {
	const d = new Date(time);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
