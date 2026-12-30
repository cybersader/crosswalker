/**
 * removed-controls.ts: the marks on a control's note that take it out of the
 * coverage total: it is no longer in the source it was imported from, or it is
 * there and the recipe says the publisher marks it as withdrawn.
 *
 * Failure mode prevented: a control the publisher dropped stays in the coverage
 * total forever, because only the results screen of one refresh ever said so.
 *
 * A mark sits inside the note's own `_crosswalker` block. Every producer that
 * writes the control again replaces that block, so a control that comes back loses
 * the mark whichever version refreshes it, including versions that never heard of it.
 * It never sits in a property such as `status`, which belongs to the source or the person.
 */

import type { App, TFile } from 'obsidian';
import { isGeneratedGroup } from '../utils/generated-group';
import {
	ExistingNoteReadError,
	noteRemovedSince,
	parseNoteText,
	readNoteText,
	withoutBom,
	writeNoteIfUnchanged,
} from './existing-note';
import { canonicalStringify } from './hash';

const REMOVED = 'removed_from_source';
const WITHDRAWN = 'withdrawn_in_source';
type Mark = typeof REMOVED | typeof WITHDRAWN;

function provenanceOf(frontmatter: unknown): Record<string, unknown> | null {
	const block = frontmatter && typeof frontmatter === 'object' ? (frontmatter as Record<string, unknown>)._crosswalker : null;
	return block && typeof block === 'object' && !Array.isArray(block) ? block as Record<string, unknown> : null;
}

/** Only the exact mark counts. Anything else, however close, leaves the control in the total. */
export function isRemovedFromSource(frontmatter: unknown): boolean {
	return provenanceOf(frontmatter)?.[REMOVED] === true;
}

/** The same rule: only the exact mark a refresh writes, never a word in a property or in the text. */
export function isWithdrawnInSource(frontmatter: unknown): boolean {
	return provenanceOf(frontmatter)?.[WITHDRAWN] === true;
}

/** Asked of the file itself, because the metadata cache trails a mark written a moment ago. */
export async function hasRemovedMark(app: App, file: TFile): Promise<boolean> {
	try {
		return isRemovedFromSource(parseNoteText(await readNoteText(app, file)).frontmatter);
	} catch {
		return false;
	}
}

/**
 * The note's text with the mark's one line added or taken out, and every other
 * byte as it was, including comments, blank lines and a leading byte order mark.
 * Null when the block is written in a way that has no such line.
 */
export function withRemovedMark(source: string, removed: boolean, mark: Mark = REMOVED): string | null {
	const text = withoutBom(source);
	const bom = source.slice(0, source.length - text.length);
	const { frontmatter, frontmatterText } = parseNoteText(text);
	const provenance = provenanceOf(frontmatter);
	if (!provenance) return null;
	const { [mark]: _mark, ...rest } = provenance;
	const edited = removed
		// Straight before the block's first own line, wherever comments put it.
		? frontmatterText.replace(/^((["']?)_crosswalker\2:[ \t]*(?:#[^\r\n]*)?)(\r?\n)((?:[ \t]*(?:#[^\r\n]*)?\r?\n)*)([ \t]+)(?=[^\s#])/m, `$1$3$4$5${mark}: true$3$5`)
		: frontmatterText.replace(new RegExp(`^((["']?)_crosswalker\\2:[^\\r\\n]*(?:\\r?\\n(?:[ \\t][^\\r\\n]*|#[^\\r\\n]*|))*?)\\r?\\n[ \\t]+["']?${mark}["']?:[^\\r\\n]*`, 'm'), '$1');
	const at = text.indexOf(frontmatterText);
	const next = text.slice(0, at) + edited + text.slice(at + frontmatterText.length);
	const expected = { ...frontmatter, _crosswalker: removed ? { ...rest, [mark]: true } : rest };
	try {
		return canonicalStringify(parseNoteText(next).frontmatter) === canonicalStringify(expected) ? bom + next : null;
	} catch {
		return null;
	}
}

/**
 * Add or take out the mark on one note, if it still is this control of this set.
 * Decided from the file itself, never from the metadata cache, and written only
 * over the exact text it was decided from. `refused` means the note is there and
 * the mark is wrong; a note that has gone is `unchanged`.
 *
 * The withdrawn mark is only ever taken off here. Adding it is part of writing the
 * whole note, because a run that keeps notes as they are must not raise a percentage.
 */
export async function setRemovedMark(
	app: App, file: TFile, control: { curie: string; importSetId: string }, removed: boolean,
	onWritten: (next: string, frontmatter: Record<string, unknown>, previous: string) => Promise<void>,
	mark: Mark = REMOVED,
): Promise<'written' | 'unchanged' | 'refused'> {
	for (let attempt = 1; ; attempt++) {
		const path = file.path;
		let text: string;
		let frontmatter: Record<string, unknown>;
		let next: string | null;
		try {
			text = await readNoteText(app, file);
			if (!removed && !text.includes(mark)) return 'unchanged';
			frontmatter = parseNoteText(text).frontmatter;
			const set = provenanceOf(frontmatter)?.import_set as { id?: unknown } | undefined;
			if (frontmatter.curie !== control.curie || set?.id !== control.importSetId || isGeneratedGroup(frontmatter)
				|| (provenanceOf(frontmatter)?.[mark] === true) === removed) return 'unchanged';
			next = withRemovedMark(text, removed, mark);
		} catch (error) {
			if (!(error instanceof ExistingNoteReadError)) throw error;
			// A note that cannot be read may never have had the mark, and the run
			// already names it for the row it could not write.
			return !removed || noteRemovedSince(app, file, { path, text: '' }) ? 'unchanged' : 'refused';
		}
		if (next === null) return 'refused';
		let written = next;
		// Obsidian hides a byte order mark when reading, so the edit is made on what the file really holds.
		const write = await writeNoteIfUnchanged(app, file, { path, text }, (current) => written = withRemovedMark(current, removed, mark) ?? next!);
		if (write.ok) {
			await onWritten(written, frontmatter, text);
			return 'written';
		}
		if (write.code === 'removed-during-import') return 'unchanged';
		if (attempt > 1) return 'refused';
	}
}
