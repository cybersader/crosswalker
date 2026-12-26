import { plural } from '../utils/plural';

/**
 * Pure matching and plain-language formatting for controls that left the source
 * during a framework refresh.
 *
 * Read-only by design: this module never modifies notes or evidence links (the
 * engine records that a control left; see removed-controls.ts). Every suggestion
 * is phrased as a possibility for a person
 * to verify by reading both notes.
 */

export interface LeftControlInput {
	curie: string;
	path: string;
	title?: string | null;
}

export interface SourceControlInput {
	curie: string;
	/** Vault path where this control lives, or null when a row was refused before write. */
	path?: string | null;
	title?: string | null;
	/** True when this import set already owned a note for this curie before this run started. */
	existedBeforeRun: boolean;
}

/**
 * Structured record carried directly from an identity-mismatch refusal when a
 * new control in the source wants the same file name as an existing control of
 * the same import set.
 */
export interface SameFilenameRefusal {
	oldCurie: string;
	oldPath: string;
	oldTitle?: string | null;
	newCurie: string;
	newTitle?: string | null;
	desiredPath: string;
}

export type LeftControlMatchReason =
	| 'same-title-and-number'
	| 'same-title'
	| 'same-number-different-title'
	| 'same-filename-refusal';

export interface LeftControlCandidate {
	curie: string;
	path?: string | null;
	title?: string | null;
}

export type LeftControlMatchStatus = 'match' | 'multiple' | 'none';

export interface LeftControlEntry {
	curie: string;
	path: string;
	title?: string | null;
	status: LeftControlMatchStatus;
	reason?: LeftControlMatchReason;
	match?: LeftControlCandidate;
	candidates?: LeftControlCandidate[];
	candidateCount?: number;
	/** No match is suggested, but this control has the same number and was here before the run. */
	similar?: LeftControlCandidate;
	/** Why this run cannot say the control left the source and was taken out of coverage. Absent when it can. */
	doubt?: LeftControlDoubt;
}

/**
 * `unproven`: its ID cannot be looked up in the file, so not finding it says nothing.
 * `unreadable`: part of the file could not be read. `unchecked`: the run had errors. `unrecorded`: it left, and its note
 * could not be marked. Those still count. `earlier`: an earlier refresh took
 * it out, and this one cannot tell whether it is back.
 */
export type LeftControlDoubt = 'unproven' | 'unreadable' | 'unchecked' | 'unrecorded' | 'earlier';

/** Notes the run did not make again for a reason other than a control leaving the source. */
export interface OtherLeftNotes {
	/** Controls whose IDs are in the source, although this run made no note for them. */
	leftOut?: { curie: string; path: string; title: string | null }[];
	/** Notes Crosswalker made to group controls and no longer makes. Never controls. */
	groups?: { path: string }[];
}

export interface MatchLeftControlsInput {
	leftControls: readonly LeftControlInput[];
	sourceControls: readonly SourceControlInput[];
	sameFilenameRefusals?: readonly SameFilenameRefusal[];
}

export const LEFT_CONTROLS_DISPLAY_LIMIT = 20;
const MAX_AMBIGUOUS_CANDIDATES = 3;

/**
 * Read a control's display title from note frontmatter.
 * Checks `title` first (returning null when explicitly blank), then `name`, then names such as `control_name`.
 * Never falls back to a file path or file name.
 */
export function extractControlTitle(frontmatter: Record<string, unknown> | undefined | null): string | null {
	if (!frontmatter || typeof frontmatter !== 'object') return null;
	if ('title' in frontmatter) {
		return cleanTitle(frontmatter.title);
	}
	if ('name' in frontmatter) {
		return cleanTitle(frontmatter.name);
	}
	// A source headed `Control Name` keeps that name as `control_name`. Only words
	// that mean the entry itself count, so `family_name` or `owner_name` never do.
	const key = Object.keys(frontmatter).find((candidate) => ENTRY_TITLE_KEY.test(candidate));
	return key ? cleanTitle(frontmatter[key]) : null;
}

const ENTRY_TITLE_KEY = /^(?:title|name|(?:control|subcontrol|requirement|subcategory|safeguard|practice|clause|policy)[ _-]?(?:title|name))$/i;

function cleanTitle(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/** Case- and whitespace-insensitive title comparison key. Returns null for blank titles. */
export function normalizeTitle(title: string | null | undefined): string | null {
	if (typeof title !== 'string') return null;
	const normalized = title.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
	return normalized.length > 0 ? normalized : null;
}

/**
 * Normalize a control's recorded identifier so numbers that differ only by
 * zero padding, punctuation, or case map to the same key, while keeping
 * separate numbers distinct (for example, `A-1.2` does not equal `A-12`).
 */
export function normalizeControlNumber(curie: string | null | undefined): string | null {
	if (typeof curie !== 'string') return null;
	const trimmed = curie.trim();
	if (trimmed.length === 0) return null;
	const colon = trimmed.indexOf(':');
	let local = colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
	// Strip injective escape suffix (`..<10 hex>`) appended for characters outside the CURIE charset.
	local = local.replace(/\.\.[0-9a-f]{10}$/, '');
	const rawTokens = local.normalize('NFC').toLowerCase().match(/[\p{L}]+|[0-9]+/gu);
	if (!rawTokens || rawTokens.length === 0) return null;

	const merged: string[] = [];
	for (const token of rawTokens) {
		if (/^[0-9]+$/.test(token)) {
			merged.push(token.replace(/^0+(?=\d)/, ''));
		} else if (merged.length > 0 && !/^[0-9]+$/.test(merged[merged.length - 1])) {
			// Punctuation between letters (e.g., GV.OC-01 vs GVOC-01) is ignored;
			// punctuation between digits (e.g., 1.2 vs 12) stays a boundary.
			merged[merged.length - 1] += token;
		} else {
			merged.push(token);
		}
	}
	return merged.join('#');
}

function toCandidate(control: { curie: string; path?: string | null; title?: string | null }): LeftControlCandidate {
	return {
		curie: control.curie,
		path: control.path ?? null,
		title: cleanTitle(control.title),
	};
}

function sortCandidates<T extends { curie: string; path?: string | null }>(items: readonly T[]): T[] {
	return [...items].sort((a, b) => a.curie.localeCompare(b.curie) || (a.path ?? '').localeCompare(b.path ?? ''));
}

function pushToMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const existing = map.get(key);
	if (existing) existing.push(value);
	else map.set(key, [value]);
}

/**
 * Compare controls that left the source with every control found in the source
 * for the same import set.
 *
 * Rules:
 * - Only one-to-one matches in both directions are suggested.
 * - Strongest reason wins:
 *   1. Same title and numbers differ only by zero padding, punctuation, or case.
 *   2. Same title (ignoring blank titles and titles shared by several controls).
 *   3. Numbers differ only by zero padding, punctuation, or case, but titles differ
 *      (never suggesting a control that already had a note before this run).
 * - Same-file-name refusals are listed as structured pairs whenever the occupying
 *   old control is absent from the source.
 */
export function matchLeftControls(input: MatchLeftControlsInput): LeftControlEntry[] {
	const sourceByCurie = new Map<string, SourceControlInput>();
	for (const source of input.sourceControls) {
		if (!sourceByCurie.has(source.curie)) {
			sourceByCurie.set(source.curie, source);
		}
	}
	const sources = [...sourceByCurie.values()];

	const entriesByCurie = new Map<string, LeftControlEntry>();
	const claimedSourceCuries = new Set<string>();
	const resolvedLeftCuries = new Set<string>();

	// Same-file-name refusals where the occupying control genuinely left the source.
	const refusalsByOld = new Map<string, SameFilenameRefusal[]>();
	for (const refusal of input.sameFilenameRefusals ?? []) {
		if (sourceByCurie.has(refusal.oldCurie)) continue;
		pushToMap(refusalsByOld, refusal.oldCurie, refusal);
	}
	for (const [oldCurie, refusals] of refusalsByOld) {
		const uniqueNew = new Map<string, SameFilenameRefusal>();
		for (const refusal of refusals) uniqueNew.set(refusal.newCurie, refusal);
		const list = [...uniqueNew.values()].sort((a, b) => a.newCurie.localeCompare(b.newCurie));
		const first = list[0];
		if (list.length === 1) {
			entriesByCurie.set(oldCurie, {
				curie: oldCurie,
				path: first.oldPath,
				title: cleanTitle(first.oldTitle),
				status: 'match',
				reason: 'same-filename-refusal',
				match: {
					curie: first.newCurie,
					path: null,
					title: cleanTitle(first.newTitle),
				},
			});
			claimedSourceCuries.add(first.newCurie);
		} else {
			entriesByCurie.set(oldCurie, {
				curie: oldCurie,
				path: first.oldPath,
				title: cleanTitle(first.oldTitle),
				status: 'multiple',
				candidates: list.slice(0, MAX_AMBIGUOUS_CANDIDATES).map((r) => ({
					curie: r.newCurie,
					path: null,
					title: cleanTitle(r.newTitle),
				})),
				candidateCount: list.length,
			});
		}
		resolvedLeftCuries.add(oldCurie);
	}

	// Deduplicate left controls by curie, skipping any already handled as a same-file-name refusal.
	const leftControls: LeftControlInput[] = [];
	const seenLeft = new Set<string>(resolvedLeftCuries);
	for (const left of input.leftControls) {
		if (seenLeft.has(left.curie)) continue;
		seenLeft.add(left.curie);
		leftControls.push(left);
	}

	// Precompute normalized keys and maps once for O(N) lookups.
	interface IndexedLeft {
		control: LeftControlInput;
		normTitle: string | null;
		normNum: string | null;
	}
	interface IndexedSource {
		control: SourceControlInput;
		normTitle: string | null;
		normNum: string | null;
	}

	const indexedLeft: IndexedLeft[] = leftControls.map((control) => ({
		control,
		normTitle: normalizeTitle(control.title),
		normNum: normalizeControlNumber(control.curie),
	}));
	const indexedSource: IndexedSource[] = sources.map((control) => ({
		control,
		normTitle: normalizeTitle(control.title),
		normNum: normalizeControlNumber(control.curie),
	}));

	const sourceTitleCount = new Map<string, number>();
	const sourceByTitle = new Map<string, IndexedSource[]>();
	const sourceByNum = new Map<string, IndexedSource[]>();
	const sourceByTitleAndNum = new Map<string, IndexedSource[]>();

	for (const item of indexedSource) {
		if (item.normTitle !== null) {
			sourceTitleCount.set(item.normTitle, (sourceTitleCount.get(item.normTitle) ?? 0) + 1);
			pushToMap(sourceByTitle, item.normTitle, item);
		}
		if (item.normNum !== null) {
			pushToMap(sourceByNum, item.normNum, item);
		}
		if (item.normTitle !== null && item.normNum !== null) {
			pushToMap(sourceByTitleAndNum, `${item.normTitle}\0${item.normNum}`, item);
		}
	}

	const leftTitleCount = new Map<string, number>();
	const leftByNum = new Map<string, IndexedLeft[]>();
	const leftByTitleAndNum = new Map<string, IndexedLeft[]>();

	for (const item of indexedLeft) {
		if (item.normTitle !== null) {
			leftTitleCount.set(item.normTitle, (leftTitleCount.get(item.normTitle) ?? 0) + 1);
		}
		if (item.normNum !== null) {
			pushToMap(leftByNum, item.normNum, item);
		}
		if (item.normTitle !== null && item.normNum !== null) {
			pushToMap(leftByTitleAndNum, `${item.normTitle}\0${item.normNum}`, item);
		}
	}

	const contestedSourceCuries = new Set<string>();

	// Tier 1: same title AND control numbers differ only by zero padding, punctuation, or case.
	for (const left of indexedLeft) {
		if (left.normTitle === null || left.normNum === null) continue;
		const key = `${left.normTitle}\0${left.normNum}`;
		const srcMatches = (sourceByTitleAndNum.get(key) ?? [])
			.filter((s) => !claimedSourceCuries.has(s.control.curie));
		if (srcMatches.length === 0) continue;
		const leftMatches = leftByTitleAndNum.get(key) ?? [];
		if (srcMatches.length === 1 && leftMatches.length === 1) {
			const target = srcMatches[0].control;
			entriesByCurie.set(left.control.curie, {
				curie: left.control.curie,
				path: left.control.path,
				title: cleanTitle(left.control.title),
				status: 'match',
				reason: 'same-title-and-number',
				match: toCandidate(target),
			});
			claimedSourceCuries.add(target.curie);
			resolvedLeftCuries.add(left.control.curie);
		} else if (srcMatches.length > 1) {
			const sorted = sortCandidates(srcMatches.map((s) => s.control));
			entriesByCurie.set(left.control.curie, {
				curie: left.control.curie,
				path: left.control.path,
				title: cleanTitle(left.control.title),
				status: 'multiple',
				candidates: sorted.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(toCandidate),
				candidateCount: sorted.length,
			});
			resolvedLeftCuries.add(left.control.curie);
		} else {
			// Many-to-one on both title and number: not one-to-one in both directions.
			contestedSourceCuries.add(srcMatches[0].control.curie);
			resolvedLeftCuries.add(left.control.curie);
		}
	}

	// Tier 2: same title (ignoring blank titles and titles shared by several controls).
	for (const left of indexedLeft) {
		if (resolvedLeftCuries.has(left.control.curie)) continue;
		if (left.normTitle === null) continue;
		if ((sourceTitleCount.get(left.normTitle) ?? 0) !== 1) continue;
		if ((leftTitleCount.get(left.normTitle) ?? 0) !== 1) continue;
		const target = sourceByTitle.get(left.normTitle)![0].control;
		if (claimedSourceCuries.has(target.curie) || contestedSourceCuries.has(target.curie)) continue;
		entriesByCurie.set(left.control.curie, {
			curie: left.control.curie,
			path: left.control.path,
			title: cleanTitle(left.control.title),
			status: 'match',
			reason: 'same-title',
			match: toCandidate(target),
		});
		claimedSourceCuries.add(target.curie);
		resolvedLeftCuries.add(left.control.curie);
	}

	const similarByCurie = new Map<string, LeftControlCandidate>();

	// Tier 3: control numbers differ only by zero padding, punctuation, or case, but titles differ.
	// Never suggest a control that already had a note before this run under this reason alone.
	for (const left of indexedLeft) {
		if (resolvedLeftCuries.has(left.control.curie)) continue;
		if (left.normNum === null) continue;
		const allNumSources = sourceByNum.get(left.normNum) ?? [];
		if (allNumSources.length === 0) continue;
		const unclaimedNumSources = allNumSources.filter(
			(s) => !claimedSourceCuries.has(s.control.curie) && !contestedSourceCuries.has(s.control.curie),
		);
		if (unclaimedNumSources.length === 0) continue;
		// If any unclaimed control with this normalized number already existed before this run,
		// choose silence: suggesting a replacement by number alone could mislead on shifted numbers.
		// A repeated refresh looks the same as a shift, so name the control and say so.
		if (unclaimedNumSources.some((s) => s.control.existedBeforeRun)) {
			if (allNumSources.length === 1) similarByCurie.set(left.control.curie, toCandidate(allNumSources[0].control));
			continue;
		}
		const unresolvedLeftsForNum = (leftByNum.get(left.normNum) ?? [])
			.filter((l) => !resolvedLeftCuries.has(l.control.curie));
		if (unresolvedLeftsForNum.length > 1) {
			// Many-to-one on normalized number: not one-to-one in both directions.
			continue;
		}
		if (unclaimedNumSources.length === 1) {
			// If another control in the source also shares this normalized number (even if claimed
			// by another left control), the framework distinguishes punctuation/zero-padding, so stay silent.
			if (allNumSources.length > 1) continue;
			const target = unclaimedNumSources[0].control;
			entriesByCurie.set(left.control.curie, {
				curie: left.control.curie,
				path: left.control.path,
				title: cleanTitle(left.control.title),
				status: 'match',
				reason: 'same-number-different-title',
				match: toCandidate(target),
			});
			claimedSourceCuries.add(target.curie);
			resolvedLeftCuries.add(left.control.curie);
		} else {
			const sorted = sortCandidates(unclaimedNumSources.map((s) => s.control));
			entriesByCurie.set(left.control.curie, {
				curie: left.control.curie,
				path: left.control.path,
				title: cleanTitle(left.control.title),
				status: 'multiple',
				candidates: sorted.slice(0, MAX_AMBIGUOUS_CANDIDATES).map(toCandidate),
				candidateCount: sorted.length,
			});
			resolvedLeftCuries.add(left.control.curie);
		}
	}

	// Remaining left controls, with no likely match.
	for (const left of leftControls) {
		if (entriesByCurie.has(left.curie)) continue;
		entriesByCurie.set(left.curie, {
			curie: left.curie,
			path: left.path,
			title: cleanTitle(left.title),
			status: 'none',
			...(similarByCurie.has(left.curie) ? { similar: similarByCurie.get(left.curie) } : {}),
		});
	}

	return [...entriesByCurie.values()].sort(
		(a, b) => a.curie.localeCompare(b.curie) || a.path.localeCompare(b.path),
	);
}

// ============================================================================
// Shared plain-language wording (used by both the Obsidian plugin and `cw`)
// ============================================================================

export function formatControlLabel(control: { curie: string; title?: string | null }): string {
	const title = cleanTitle(control.title);
	return title ? `${control.curie} (${title})` : control.curie;
}

export const LEFT_CONTROLS_HEADING = 'Controls no longer in the source';

const DOUBT_TEXT: Record<LeftControlDoubt, string> = {
	unproven: 'It still counts in the coverage report.',
	unreadable: 'It still counts in the coverage report.',
	unchecked: 'This run could not check whether it left the source, so it still counts in the coverage report.',
	unrecorded: 'Crosswalker could not record this in its note, so it still counts in the coverage report.',
	earlier: 'An earlier refresh took it out of the coverage report. This run could not tell whether it is back.',
};

/** Said only of a control the guidance does not already describe. */
export function leftControlDoubtText(entry: LeftControlEntry): string | null {
	return entry.doubt ? DOUBT_TEXT[entry.doubt] : null;
}

/** The heading and the explanation, in the words that are true of THIS list. */
export function leftControlsIntro(entries: readonly LeftControlEntry[]): { heading: string; guidance: string } {
	const recorded = entries.filter((entry) => !entry.doubt).length;
	const all = recorded === entries.length;
	return {
		heading: recorded > 0 ? LEFT_CONTROLS_HEADING : 'Controls that may have left the source',
		guidance: [
			'Nothing was moved or deleted, and your own text, properties and evidence links stay as they are.',
			...(recorded > 0 ? [`Crosswalker recorded in ${all ? 'each' : 'the'} note that its control left the source. The coverage report no longer counts these controls${all ? ' and' : ', unless the list says otherwise, and'} shows them separately.`] : []),
			...(entries.some((entry) => entry.doubt === 'unreadable') ? [UNREADABLE_TEXT] : []),
			...(entries.some((entry) => entry.doubt === 'unproven') ? [UNPROVEN_TEXT] : []),
			'To carry work over by hand, open both notes, compare the wording, copy your notes across, and then use '
			+ '"Evidence: link evidence to a control" for each document that still applies. Refresh again with the same file to see this list later.',
		].join(' '),
	};
}

const UNREADABLE_TEXT = 'Part of your file could not be read, for example because a quotation mark is never closed, so a control that seems to be missing may still be in it.';
const UNPROVEN_TEXT = 'Crosswalker could not look for every one of these controls in your file by its ID, so one listed as still counting may still be in it.';

/** The other notes a run did not make again, ready to show under their own headings. */
export function otherLeftSections({ leftOut = [], groups = [] }: OtherLeftNotes): { heading: string; guidance: string; noun: string; items: { label?: string; path: string }[] }[] {
	return [{
		heading: 'Controls this import leaves out',
		guidance: 'The IDs of these controls are still in your file, but this import made no notes for them. It may filter them out, show them inside another note, or find the ID only in another column. They still count in the coverage report.',
		noun: 'control',
		items: leftOut.map((control) => ({ label: formatControlLabel(control), path: control.path })),
	}, {
		heading: 'Group notes no longer in use',
		guidance: 'Crosswalker made these notes to group controls. They are not controls, and this import no longer needs them. '
			+ 'They were kept in case you wrote in them. Delete any you do not need.',
		noun: 'note',
		items: groups,
	}].filter((section) => section.items.length > 0);
}

export function leftControlsNotCheckedText(hasRefusalEntries: boolean): string {
	if (hasRefusalEntries) {
		return 'Missing controls were not checked across the whole set because this run had errors, so other notes may also have left the source. Below are the controls stopped by a same-file-name conflict.';
	}
	return 'Missing controls were not checked because this run could not confirm it read the whole source, so Crosswalker cannot say whether any notes left the source.';
}

export function leftControlsSummaryText(count: number, confirmed = true): string {
	return confirmed ? `No longer in the source: ${plural(count, 'note')}. Nothing was moved or deleted.`
		: `May have left the source: ${plural(count, 'note')}. Nothing was moved or deleted.`;
}

/** One line for a surface that shows no list. Null when this run confirmed none. */
export function removedControlsText(entries: readonly LeftControlEntry[]): string | null {
	const count = entries.filter((entry) => !entry.doubt).length;
	if (count === 0) return null;
	const them = count === 1 ? 'it' : 'them';
	return `${plural(count, 'control')} left the source. The coverage report no longer counts ${them} and lists ${them} separately.`;
}

export function leftControlReasonText(entry: LeftControlEntry): string {
	switch (entry.reason) {
		case 'same-title-and-number':
			return 'Same title, and the control numbers differ only by zero padding, punctuation, or case.';
		case 'same-title':
			return 'Same title with a different control number.';
		case 'same-number-different-title': {
			const oldTitle = normalizeTitle(entry.title);
			const newTitle = normalizeTitle(entry.match?.title);
			if (oldTitle && newTitle) {
				return 'The control numbers differ only by zero padding, punctuation, or case, but the titles differ. Check carefully before copying anything.';
			}
			return 'The control numbers differ only by zero padding, punctuation, or case, and at least one control has no title to compare. Check carefully before copying anything.';
		}
		case 'same-filename-refusal': {
			const oldTitle = normalizeTitle(entry.title);
			const newTitle = normalizeTitle(entry.match?.title);
			if (oldTitle && newTitle && oldTitle !== newTitle) {
				return `This new control uses the same file name (${entry.path}), and the titles differ, so it was not created. Move the old note aside and refresh if you want Crosswalker to create the new note, then compare both notes.`;
			}
			return `This new control uses the same file name (${entry.path}), so it was not created yet. Move the old note aside and refresh to create it, then compare both notes.`;
		}
		default:
			return '';
	}
}

export function leftControlMultipleText(entry: LeftControlEntry, includePaths = false): string {
	const candidates = entry.candidates ?? [];
	const total = entry.candidateCount ?? candidates.length;
	const shown = candidates.map((candidate) => {
		const label = formatControlLabel(candidate);
		return includePaths && candidate.path ? `${label} [${candidate.path}]` : label;
	}).join(', ');
	const extra = total - candidates.length;
	const tail = extra > 0 ? `, and ${extra} more` : '';
	return `Several possible matches found, so Crosswalker cannot tell which one applies: ${shown}${tail}.`;
}

export const LEFT_CONTROL_NONE_TEXT = 'No likely match was found in the updated source.';

export function leftControlNoneText(entry: LeftControlEntry): string {
	return entry.similar
		? `${formatControlLabel(entry.similar)} has the same number written differently, but it was already in your vault before this refresh. Crosswalker cannot tell whether it replaced this control. Compare both notes.`
		: LEFT_CONTROL_NONE_TEXT;
}

/** Format left-control results for `cw import`, using the same plain wording as the plugin UI. */
export function formatLeftControlsCliLines(
	entries: readonly LeftControlEntry[],
	orphansChecked: boolean | undefined,
	other: OtherLeftNotes = {},
	limit = LEFT_CONTROLS_DISPLAY_LIMIT,
): string[] {
	const lines: string[] = [];
	if (orphansChecked === false) {
		lines.push(leftControlsNotCheckedText(entries.length > 0));
	}
	if (entries.length > 0) lines.push(...leftControlLines(entries, limit));
	for (const { heading, guidance, noun, items } of otherLeftSections(other)) {
		lines.push('', `${heading} (${items.length}):`, guidance);
		for (const item of items.slice(0, limit)) lines.push(item.label ? `- ${item.label} [${item.path}]` : `- ${item.path}`);
		if (items.length > limit) lines.push(`And ${plural(items.length - limit, `more ${noun}`)}.`);
	}
	return lines;
}

function leftControlLines(entries: readonly LeftControlEntry[], limit: number): string[] {
	const lines: string[] = [];
	lines.push('');
	const { heading, guidance } = leftControlsIntro(entries);
	lines.push(`${heading} (${entries.length}):`);
	lines.push(guidance);
	for (const entry of entries.slice(0, limit)) {
		lines.push(`- ${formatControlLabel(entry)} [${entry.path}]`);
		const doubt = leftControlDoubtText(entry);
		if (doubt) lines.push(`  ${doubt}`);
		if (entry.status === 'match' && entry.match) {
			const matchLocation = entry.match.path
				? ` [${entry.match.path}]`
				: entry.reason === 'same-filename-refusal'
					? ' (not created yet)'
					: '';
			lines.push(`  Possible match: ${formatControlLabel(entry.match)}${matchLocation}`);
			const reason = leftControlReasonText(entry);
			if (reason) lines.push(`  Reason: ${reason}`);
		} else if (entry.status === 'multiple') {
			lines.push(`  ${leftControlMultipleText(entry, true)}`);
		} else {
			lines.push(`  ${leftControlNoneText(entry)}`);
		}
	}
	if (entries.length > limit) {
		const remaining = entries.length - limit;
		lines.push(`And ${plural(remaining, 'more control')}${heading === LEFT_CONTROLS_HEADING ? ' no longer in the source' : ''}.`);
	}
	return lines;
}
