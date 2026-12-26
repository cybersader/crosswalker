/**
 * removed-controls.ts: the mark on a control's note that says the control is no
 * longer in the source it was imported from.
 *
 * Failure mode prevented: a control the publisher dropped stays in the coverage
 * total forever, because only the results screen of one refresh ever said so.
 *
 * The mark sits inside the note's own `_crosswalker` block. Every producer that
 * writes the control again replaces that block, so a control that comes back loses
 * the mark whichever version refreshes it, including versions that never heard of it.
 */

import type { App, TFile } from 'obsidian';
import { readImportSetRecipe, vaultImportSetRecipeFiles } from '../import/import-set-recipes';
import type { Recipe } from '../render';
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
import type { ImportSetReference } from './import-set';

const MARK = 'removed_from_source';

function provenanceOf(frontmatter: unknown): Record<string, unknown> | null {
	const block = frontmatter && typeof frontmatter === 'object' ? (frontmatter as Record<string, unknown>)._crosswalker : null;
	return block && typeof block === 'object' && !Array.isArray(block) ? block as Record<string, unknown> : null;
}

/** Only the exact mark counts. Anything else, however close, leaves the control in the total. */
export function isRemovedFromSource(frontmatter: unknown): boolean {
	return provenanceOf(frontmatter)?.[MARK] === true;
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
export function withRemovedMark(source: string, removed: boolean): string | null {
	const text = withoutBom(source);
	const bom = source.slice(0, source.length - text.length);
	const { frontmatter, frontmatterText } = parseNoteText(text);
	const provenance = provenanceOf(frontmatter);
	if (!provenance) return null;
	const { [MARK]: _mark, ...rest } = provenance;
	const edited = removed
		// Straight before the block's first own line, wherever comments put it.
		? frontmatterText.replace(/^((["']?)_crosswalker\2:[ \t]*(?:#[^\r\n]*)?)(\r?\n)((?:[ \t]*(?:#[^\r\n]*)?\r?\n)*)([ \t]+)(?=[^\s#])/m, `$1$3$4$5${MARK}: true$3$5`)
		: frontmatterText.replace(new RegExp(`^((["']?)_crosswalker\\2:[^\\r\\n]*(?:\\r?\\n(?:[ \\t][^\\r\\n]*|#[^\\r\\n]*|))*?)\\r?\\n[ \\t]+${MARK}:[^\\r\\n]*`, 'm'), '$1');
	const at = text.indexOf(frontmatterText);
	const next = text.slice(0, at) + edited + text.slice(at + frontmatterText.length);
	const expected = { ...frontmatter, _crosswalker: removed ? { ...rest, [MARK]: true } : rest };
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
 */
export async function setRemovedMark(
	app: App, file: TFile, control: { curie: string; importSetId: string }, removed: boolean,
	onWritten: (next: string, frontmatter: Record<string, unknown>, previous: string) => Promise<void>,
): Promise<'written' | 'unchanged' | 'refused'> {
	for (let attempt = 1; ; attempt++) {
		const path = file.path;
		let text: string;
		let frontmatter: Record<string, unknown>;
		let next: string | null;
		try {
			text = await readNoteText(app, file);
			if (!removed && !text.includes(MARK)) return 'unchanged';
			frontmatter = parseNoteText(text).frontmatter;
			const set = provenanceOf(frontmatter)?.import_set as { id?: unknown } | undefined;
			if (frontmatter.curie !== control.curie || set?.id !== control.importSetId || isGeneratedGroup(frontmatter)
				|| isRemovedFromSource(frontmatter) === removed) return 'unchanged';
			next = withRemovedMark(text, removed);
		} catch (error) {
			if (!(error instanceof ExistingNoteReadError)) throw error;
			// A note that cannot be read may never have had the mark, and the run
			// already names it for the row it could not write.
			return !removed || noteRemovedSince(app, file, { path, text: '' }) ? 'unchanged' : 'refused';
		}
		if (next === null) return 'refused';
		let written = next;
		// Obsidian hides a byte order mark when reading, so the edit is made on what the file really holds.
		const write = await writeNoteIfUnchanged(app, file, { path, text }, (current) => written = withRemovedMark(current, removed) ?? next!);
		if (write.ok) {
			await onWritten(written, frontmatter, text);
			return 'written';
		}
		if (write.code === 'removed-during-import') return 'unchanged';
		if (attempt > 1) return 'refused';
	}
}

/**
 * Does this run read and name source records as the import that wrote a note did?
 *
 * Failure mode prevented: a refresh whose recipe reads fewer levels, looks in
 * another list or names records by another template never meets some records under
 * the names their notes have. They are still in the file, and would look removed.
 *
 * Asked only where the recipe decides that: records nested in others, and records
 * without a note whose name came from the recipe and that no note has.
 */
export class SourceReading {
	private readonly byDigest = new Map<string, Promise<string | null>>();
	private readonly own: string;

	constructor(
		private readonly app: App,
		private readonly importSet: ImportSetReference,
		recipe: Recipe,
		private readonly ownDigest: string | undefined,
		private readonly unknownName: boolean,
	) {
		this.own = readingOf(recipe);
	}

	async sameAs(frontmatter: Record<string, unknown> | null): Promise<boolean> {
		const stamp = provenanceOf(frontmatter)?.recipe as { recipe_document_digest?: unknown } | undefined;
		const digest = typeof stamp?.recipe_document_digest === 'string' ? stamp.recipe_document_digest : null;
		if (digest !== null && digest === this.ownDigest) return true;
		const nested = (reading: string): boolean => reading.startsWith('nested');
		const theirs = digest === null ? null : await this.kept(digest);
		if (theirs !== null && !nested(theirs) && !nested(this.own) && !this.unknownName) return true;
		if (theirs !== null) return theirs === this.own;
		// Nobody kept that recipe. A flat list with every record accounted for needs none.
		return !nested(this.own) && !this.importSet.nest_identity && !this.importSet.outline_identity && !this.unknownName;
	}

	private kept(digest: string): Promise<string | null> {
		let reading = this.byDigest.get(digest);
		if (!reading) {
			const files = vaultImportSetRecipeFiles(this.app);
			reading = files ? readImportSetRecipe(files, this.importSet.id, digest)
				.then((recipe) => recipe ? readingOf(recipe as unknown as Recipe) : null) : Promise.resolve(null);
			this.byDigest.set(digest, reading);
		}
		return reading;
	}
}

/** What decides which records a recipe meets and what it calls them. Filters are not part of it: what they drop is named. */
function readingOf(recipe: Recipe): string {
	const { nest, outline, joins } = recipe.source ?? {};
	if (!nest?.length && !outline) {
		return `flat ${canonicalStringify({ joins, name: recipe.target.layout.find((entry) => entry.mechanism === 'file')?.template })}`;
	}
	return `nested ${canonicalStringify({ outline, nest: nest?.map(({ level, id, identity, children, parent_key }) => ({
		level, id, identity: identity ?? 'global', parent_key,
		children: children && typeof children === 'object' ? { ...children, where: undefined } : children,
	})) })}`;
}
