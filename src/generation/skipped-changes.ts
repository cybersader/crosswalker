/**
 * skipped-changes.ts: detect controls that differ in the incoming file when a
 * refresh runs in "Skip existing" mode.
 *
 * Failure mode prevented: refreshing a set with "Skip existing (safe)" silently
 * kept stale control wording while reporting only "Skipped: N existing notes",
 * leaving previously approved evidence counting as full coverage for an outdated
 * requirement.
 *
 * Read-only and pure: compares the fingerprints already recorded on the existing
 * note (`_crosswalker.review_cid` and `_crosswalker.concept_cid`) against the
 * fingerprints already computed for the incoming row (using the set's recorded
 * tracking columns). Never writes to notes, never matches by path, and never
 * guesses when a note has no recorded fingerprint.
 */

import { plural } from '../utils/plural';
import type { ImportSetReference } from './import-set';
import { extractControlTitle, formatControlLabel } from './left-controls';
import { isWithdrawnInSource } from './removed-controls';

export interface SkippedControlEntry {
	curie: string;
	title: string | null;
	path: string;
}

export type SkippedChangeReason = 'requirement' | 'every-column' | 'unclear-columns';

export interface SkippedChanges {
	/**
	 * Skipped controls whose requirement (or whole control, when the set has no
	 * recorded tracking columns) differs in the incoming file. Sorted by ID.
	 */
	changed: SkippedControlEntry[];
	/**
	 * Skipped controls whose review fingerprint matches, while their exact
	 * fingerprint differs (only tracking or formatting details changed). Never
	 * described as a requirement change. Sorted by ID.
	 */
	detailsOnly: SkippedControlEntry[];
	/**
	 * Skipped controls that could not be compared because the existing note has
	 * no recorded fingerprint, was not matched by recorded identity, or could
	 * not be read. Never guessed as changed or unchanged. Sorted by ID.
	 */
	uncomparable: SkippedControlEntry[];
	/** What the review fingerprint covers in this set, so messages stay truthful. */
	reason: SkippedChangeReason;
	/** Controls the publisher withdrew whose skipped notes do not say so, so they still count. Absent when none. */
	withdrawnKept?: number;
}

export interface SkippedControlObservation {
	curie: string;
	path: string;
	/** True only when the skipped note was matched by its recorded identity in this set. */
	matchedByIdentity: boolean;
	existingState: 'ok' | 'none' | 'unreadable';
	existingFrontmatter?: Record<string, unknown>;
	incomingFrontmatter: Record<string, unknown>;
}

type Properties = Record<string, unknown>;

function asObject(value: unknown): Properties {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Properties : {};
}

function nonEmptyString(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function sortById(entries: Iterable<SkippedControlEntry>): SkippedControlEntry[] {
	return [...entries].sort((a, b) =>
		a.curie.localeCompare(b.curie, undefined, { numeric: true }) || a.path.localeCompare(b.path));
}

/** Collects skipped control comparisons during a skip-mode generation run. */
export class SkippedChangeTracker {
	private readonly reason: SkippedChangeReason;
	private readonly changed = new Map<string, SkippedControlEntry>();
	private readonly detailsOnly = new Map<string, SkippedControlEntry>();
	private readonly uncomparable = new Map<string, SkippedControlEntry>();
	private readonly withdrawnKept = new Set<string>();

	constructor(set: Pick<ImportSetReference, 'tracking_columns' | 'trackingColumnsUnclear'>) {
		this.reason = set.trackingColumnsUnclear
			? 'unclear-columns'
			: set.tracking_columns?.length
				? 'requirement'
				: 'every-column';
	}

	/** Record one existing note skipped during this run. */
	record(obs: SkippedControlObservation): void {
		const { incomingFrontmatter } = obs;
		if (incomingFrontmatter.kind === 'junction-note' || incomingFrontmatter.kind === 'crosswalk-edge') {
			return;
		}
		const makeEntry = (): SkippedControlEntry => ({
			curie: obs.curie,
			title: extractControlTitle(incomingFrontmatter)
				?? (obs.existingFrontmatter ? extractControlTitle(obs.existingFrontmatter) : null),
			path: obs.path,
		});

		if (!obs.matchedByIdentity || obs.existingState !== 'ok' || !obs.existingFrontmatter) {
			this.uncomparable.set(obs.curie, makeEntry());
			return;
		}

		if (isWithdrawnInSource(incomingFrontmatter) && !isWithdrawnInSource(obs.existingFrontmatter)) this.withdrawnKept.add(obs.curie);

		const existingCw = asObject(obs.existingFrontmatter._crosswalker);
		const incomingCw = asObject(incomingFrontmatter._crosswalker);
		const existingReviewCid = nonEmptyString(existingCw.review_cid);
		const existingConceptCid = nonEmptyString(existingCw.concept_cid);
		const incomingReviewCid = nonEmptyString(incomingCw.review_cid);
		const incomingConceptCid = nonEmptyString(incomingCw.concept_cid);

		if (!existingReviewCid && !existingConceptCid) {
			this.uncomparable.set(obs.curie, makeEntry());
			return;
		}

		if (existingReviewCid) {
			if (!incomingReviewCid) {
				this.uncomparable.set(obs.curie, makeEntry());
				return;
			}
			if (existingReviewCid !== incomingReviewCid) {
				this.changed.set(obs.curie, makeEntry());
				return;
			}
			if (!existingConceptCid || !incomingConceptCid) {
				this.uncomparable.set(obs.curie, makeEntry());
				return;
			}
			if (existingConceptCid !== incomingConceptCid) {
				this.detailsOnly.set(obs.curie, makeEntry());
			}
			return;
		}

		// Existing note records concept_cid only (no review_cid).
		if (!incomingConceptCid) {
			this.uncomparable.set(obs.curie, makeEntry());
			return;
		}
		if (existingConceptCid === incomingConceptCid) {
			return;
		}
		// When tracking columns are recorded, concept_cid alone cannot separate a
		// requirement change from a tracking-only edit, so report as uncomparable
		// rather than guessing.
		if (this.reason === 'requirement') {
			this.uncomparable.set(obs.curie, makeEntry());
		} else {
			this.changed.set(obs.curie, makeEntry());
		}
	}

	/** Final sorted summary, or undefined when every skipped control was unchanged. */
	finish(): SkippedChanges | undefined {
		if (this.changed.size === 0 && this.detailsOnly.size === 0 && this.uncomparable.size === 0 && this.withdrawnKept.size === 0) {
			return undefined;
		}
		return {
			changed: sortById(this.changed.values()),
			detailsOnly: sortById(this.detailsOnly.values()),
			uncomparable: sortById(this.uncomparable.values()),
			reason: this.reason,
			...(this.withdrawnKept.size > 0 ? { withdrawnKept: this.withdrawnKept.size } : {}),
		};
	}
}

// ============================================================================
// Shared plain-language wording (the results screen and `cw import`)
// ============================================================================

export const SKIPPED_CHANGES_DISPLAY_LIMIT = 20;

export interface SkippedChangesSurfaceOptions {
	surface?: 'ui' | 'cli';
	setId?: string;
	limit?: number;
}

export function skippedChangedHeading(reason: SkippedChangeReason): string {
	return reason === 'requirement'
		? 'Skipped controls whose requirement changed'
		: 'Skipped controls that differ in the new file';
}

export function skippedDetailsOnlyHeading(reason: SkippedChangeReason): string {
	return reason === 'requirement'
		? 'Skipped controls with only tracking or formatting differences'
		: 'Skipped controls with only formatting differences';
}

export const SKIPPED_UNCOMPARABLE_HEADING = 'Skipped controls that could not be compared';

export function skippedChangedSummaryText(changes: SkippedChanges): string | null {
	const count = changes.changed.length;
	if (count === 0) return null;
	return changes.reason === 'requirement'
		? `Skipped ${plural(count, 'control')} whose requirement changed in the new file.`
		: `Skipped ${plural(count, 'control')} that ${count === 1 ? 'differs' : 'differ'} in the new file.`;
}

export function skippedDetailsOnlySummaryText(changes: SkippedChanges): string | null {
	const count = changes.detailsOnly.length;
	if (count === 0) return null;
	const pronoun = count === 1 ? 'Its requirement' : 'Their requirements';
	return changes.reason === 'requirement'
		? `Only tracking or formatting details differ on ${plural(count, 'skipped control')}. ${pronoun} did not change.`
		: `Only formatting differs on ${plural(count, 'skipped control')}. ${pronoun} did not change.`;
}

export function skippedUncomparableSummaryText(changes: SkippedChanges): string | null {
	const count = changes.uncomparable.length;
	if (count === 0) return null;
	return `Could not compare ${plural(count, 'skipped control')} with the new file.`;
}

/** One-line summary for the completion Notice. */
export function skippedChangesNoticeText(changes: SkippedChanges): string {
	return [
		skippedChangedSummaryText(changes),
		skippedDetailsOnlySummaryText(changes),
		skippedUncomparableSummaryText(changes),
		changes.withdrawnKept ? `${plural(changes.withdrawnKept, 'withdrawn control')} still ${changes.withdrawnKept === 1 ? 'counts' : 'count'} in the coverage report.` : null,
	].filter((line): line is string => line !== null).join(' ');
}

export function skippedChangedGuidance(options: SkippedChangesSurfaceOptions = {}): string {
	if (options.surface === 'cli') {
		const target = options.setId ? ` with --set ${options.setId}` : '';
		return 'Existing notes were left untouched because --skip-existing was passed, so their wording and any approved evidence stay as they were. '
			+ `To bring these controls up to date, run "cw import" again${target} without --skip-existing. Your own text and custom properties stay intact.`;
	}
	return 'Existing notes were left untouched because "Skip existing (safe)" was selected, so their wording and any approved evidence stay as they were. '
		+ 'To bring these controls up to date, refresh this import set again and choose "Replace existing" under "If files exist". Your own text and custom properties stay intact.';
}

export function skippedDetailsOnlyGuidance(reason: SkippedChangeReason, options: SkippedChangesSurfaceOptions = {}): string {
	const lead = reason === 'requirement'
		? 'These skipped notes differ only in tracking details or formatting, so their requirements did not change.'
		: 'These skipped notes differ only in formatting, so their requirements did not change.';
	if (options.surface === 'cli') {
		const target = options.setId ? ` with --set ${options.setId}` : '';
		return `${lead} To update these notes to match the new file, run "cw import" again${target} without --skip-existing.`;
	}
	return `${lead} To update these notes to match the new file, refresh this import set again and choose "Replace existing" under "If files exist".`;
}

export function skippedUncomparableGuidance(options: SkippedChangesSurfaceOptions = {}): string {
	const lead = 'Crosswalker could not tell whether these skipped notes match the new file because they have no recorded fingerprint, were not matched by recorded identity, or their properties could not be read.';
	if (options.surface === 'cli') {
		const target = options.setId ? ` with --set ${options.setId}` : '';
		return `${lead} Run "cw import" again${target} without --skip-existing to update them and record fingerprints for future comparisons.`;
	}
	return `${lead} Refresh this import set again and choose "Replace existing" under "If files exist" to update them and record fingerprints for future comparisons.`;
}

/** Sections ready for both the results screen and `cw import`, ordered by importance. */
export function skippedChangeSections(
	changes: SkippedChanges,
	options: SkippedChangesSurfaceOptions = {},
): Array<{
	kind: 'changed' | 'details-only' | 'uncomparable';
	heading: string;
	guidance: string;
	items: SkippedControlEntry[];
}> {
	const sections: Array<{
		kind: 'changed' | 'details-only' | 'uncomparable';
		heading: string;
		guidance: string;
		items: SkippedControlEntry[];
	}> = [];
	if (changes.changed.length > 0) {
		sections.push({
			kind: 'changed',
			heading: skippedChangedHeading(changes.reason),
			guidance: skippedChangedGuidance(options),
			items: changes.changed,
		});
	}
	if (changes.detailsOnly.length > 0) {
		sections.push({
			kind: 'details-only',
			heading: skippedDetailsOnlyHeading(changes.reason),
			guidance: skippedDetailsOnlyGuidance(changes.reason, options),
			items: changes.detailsOnly,
		});
	}
	if (changes.uncomparable.length > 0) {
		sections.push({
			kind: 'uncomparable',
			heading: SKIPPED_UNCOMPARABLE_HEADING,
			guidance: skippedUncomparableGuidance(options),
			items: changes.uncomparable,
		});
	}
	return sections;
}

/** Lines printed by `cw import` when skipped controls differ or cannot be compared. */
export function skippedChangeLines(
	changes: SkippedChanges,
	options: SkippedChangesSurfaceOptions = {},
): string[] {
	const limit = options.limit ?? SKIPPED_CHANGES_DISPLAY_LIMIT;
	const surfaceOptions: SkippedChangesSurfaceOptions = { surface: 'cli', ...options };
	const lines: string[] = [];
	for (const section of skippedChangeSections(changes, surfaceOptions)) {
		lines.push('', `${section.heading} (${section.items.length}):`, section.guidance);
		for (const control of section.items.slice(0, limit)) {
			lines.push(`- ${formatControlLabel(control)} [${control.path}]`);
		}
		const rest = section.items.length - limit;
		if (rest > 0) {
			lines.push(`And ${plural(rest, 'more control')}.`);
		}
	}
	return lines;
}
