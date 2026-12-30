/**
 * existing-note.ts — THE ONE existing-note reader and body merger.
 *
 * There must be exactly one place in the codebase that decides what happens to
 * an existing note. A previous attempt at this behaviour fixed one generation
 * entry point and not the other, so a "removed" behaviour came back from the
 * second call site. `mergeExistingNote` is that one place; `generateNotes`
 * (wizard/workbench path), `generateFromRecipe` (native recipe path), and
 * `applyEnrichment`'s facet-hub branch all call it.
 *
 * Two live bugs are fixed here, not merely designed around:
 *
 * 1. `readExistingFrontmatter` returned `{}` on a metadata-cache MISS, which
 *    then failed the callers' `Object.keys(existingFm).length > 0` guard, so
 *    the merge was skipped and every user_preserve key on that note was
 *    overwritten. Cache lag is not absence — the same class as the three bugs
 *    recorded in `project_cache_lag_is_not_absence.md`. This reader reads the
 *    file and parses the YAML itself, and FAILS rather than degrading.
 * 2. Both write sites wrapped the frontmatter merge in
 *    `catch { debug.warn(...); /* use new frontmatter as-is *\/ }`. That catch
 *    IS a silent user-frontmatter-loss path: it discarded preserved keys and
 *    continued. It is now a conflict.
 *
 * DO NOT reuse `export/vault-reader.readNoteFrontmatter` here. Its `return null`
 * on failure is correct for export (one bad note must not abort an export) and
 * exactly wrong for generation (one unreadable note must not be overwritten).
 */

import { App, TFile, parseYaml } from 'obsidian';
import { resetReviewNotes } from '../mappings/mapping-review-refresh';
import { mergeFrontmatter } from './frontmatter-merge';
import { splitNoteText } from './note-text';
import {
	adoptLegacyBody,
	findSpan,
	replaceRegion,
	scanRegions,
	wrapRegion,
	type CorruptionCode,
} from './managed-body';

/** Reasons a note is refused, beyond the marker corruption codes. */
export type ExistingNoteConflictCode =
	| CorruptionCode
	| 'legacy-body-differs'
	| 'frontmatter-unreadable'
	| 'frontmatter-merge-failed';

export class ExistingNoteReadError extends Error {
	readonly code: ExistingNoteConflictCode;
	readonly detail: string;
	constructor(code: ExistingNoteConflictCode, detail: string) {
		super(detail);
		this.name = 'ExistingNoteReadError';
		this.code = code;
		this.detail = detail;
	}
}

export interface ExistingNote {
	frontmatter: Record<string, unknown>;
	/** Body text with the frontmatter block removed. Raw bytes, unnormalised. */
	body: string;
	/**
	 * The properties block's YAML as it is written on disk, between the fences,
	 * unparsed and unnormalised ('' when the note has no block).
	 *
	 * Carried so a writer that must keep a user's key BYTE-FOR-BYTE can copy the
	 * lines rather than re-serialise a parsed value. Round-tripping through a
	 * parser and back is how a quoted string loses its quotes, a date becomes a
	 * timestamp, and a comment disappears: all invisible to the merge, all visible
	 * to the person whose note it is.
	 */
	frontmatterText: string;
	/**
	 * The whole file as this read returned it, without a leading byte order mark. A
	 * writer that decides from this read hands it to `writeNoteIfUnchanged` as the
	 * text it expects, so a note edited after the read is never overwritten.
	 */
	text: string;
}

/**
 * H3 (2026-12-18). What a writer read before deciding what to write: the note's
 * path at that moment and its exact text. The write goes through only when the
 * note is still at that path and still holds exactly that text.
 */
export interface NoteSnapshot {
	path: string;
	text: string;
}

/**
 * H3. Per-note conflict codes for a note that changed between the read a write
 * was decided from and the write itself.
 *
 * `changed-during-import` — the bytes differ (the person edited it, sync applied a
 *   remote edit, or another plugin rewrote it).
 * `removed-during-import` — the note is no longer at the path that was read
 *   (moved, renamed or deleted).
 */
export type NoteWriteConflictCode = 'changed-during-import' | 'removed-during-import';

export type GuardedWriteOutcome =
	| { ok: true }
	| { ok: false; code: NoteWriteConflictCode; detail: string };

const CHANGED_DETAIL = 'Your version was kept. Import again to update it.';
const REMOVED_DETAIL = 'Crosswalker did not write it. Import again to update it.';

/**
 * `Vault.read` strips a leading byte order mark and `Vault.process` may hand it
 * over, so an unedited note would look changed. Every comparison ignores it.
 */
export function withoutBom(text: string): string {
	return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

export function changedDuringImport(): GuardedWriteOutcome & { ok: false } {
	return { ok: false, code: 'changed-during-import', detail: CHANGED_DETAIL };
}

/**
 * H3. Is the note this snapshot describes still where it was read? `null` when
 * it is; the removed conflict when it is not.
 *
 * Path-based, never object identity: Obsidian mutates a renamed `TFile` in place
 * (so its `path` stops matching), and vault doubles and the `cw` adapter may hand
 * out a fresh object per lookup.
 */
export function noteRemovedSince(app: App, file: TFile, expected: NoteSnapshot): (GuardedWriteOutcome & { ok: false }) | null {
	if (file.path !== expected.path) return { ok: false, code: 'removed-during-import', detail: REMOVED_DETAIL };
	const live = app.vault.getAbstractFileByPath(expected.path);
	if (!(live instanceof TFile)) return { ok: false, code: 'removed-during-import', detail: REMOVED_DETAIL };
	return null;
}

/**
 * H3. Replace a note's text with `next` only if it still holds exactly
 * `expected.text` at `expected.path`. Compare-and-swap for one note.
 *
 * Through `Vault.process` whenever the vault has it (Obsidian since 1.1, and the
 * `cw` filesystem adapter): the comparison and the write happen inside one
 * atomic read-modify-write, so an edit cannot land between them. When the text
 * differs the callback hands the current text back untouched, which writes
 * nothing new, and the caller records a per-note conflict.
 *
 * A vault without `process` (only some unit-test doubles) gets a read, the same
 * comparison, and `modify` with no other await in between. That is narrower than
 * the atomic form, never weaker than the unguarded write it replaces, and is not
 * a path any shipped adapter takes.
 *
 * A failure is a conflict only when the note has gone; any other error is
 * rethrown so the row reports it, exactly as a failed `modify` did before.
 */
export async function writeNoteIfUnchanged(
	app: App,
	file: TFile,
	expected: NoteSnapshot,
	/** The new text, or how to make it from the text the note holds, which is `expected` with any byte order mark. */
	next: string | ((current: string) => string),
): Promise<GuardedWriteOutcome> {
	const nextFrom = (current: string): string => typeof next === 'string' ? next : next(current);
	const removed = noteRemovedSince(app, file, expected);
	if (removed) return removed;
	let differed = false;
	try {
		if (typeof app.vault.process === 'function') {
			await app.vault.process(file, (current) => {
				if (withoutBom(current) !== withoutBom(expected.text)) {
					differed = true;
					return current;
				}
				return nextFrom(current);
			});
		} else {
			const current = await app.vault.read(file);
			if (withoutBom(current) !== withoutBom(expected.text)) {
				differed = true;
			} else {
				await app.vault.modify(file, nextFrom(current));
			}
		}
	} catch (err) {
		const gone = noteRemovedSince(app, file, expected);
		if (gone) return gone;
		throw err;
	}
	return differed ? changedDuringImport() : { ok: true };
}

/**
 * Replace a whole mapping file only if it still holds the text the replacement
 * was worked out from. Failure mode prevented: a review saved, or a sync landing,
 * between the read and the write vanishing under an older copy.
 */
export async function replaceIfUnchanged(app: App, file: TFile | null, path: string, expected: string, next: string): Promise<void> {
	// Moved or deleted: writing it again would leave the set with two files.
	if (!file) throw new Error(`Could not replace ${path} because it was moved or deleted while Crosswalker was working on it, so it was not written.`);
	if (!(await writeNoteIfUnchanged(app, file, { path, text: expected }, next)).ok) {
		throw new Error(`Could not replace ${path} because it changed while Crosswalker was working on it, for example through a review or a sync. Nothing in it was overwritten.`);
	}
}

// Moved to the pure `note-text.ts` so node-side callers (tests, the
// equivalence helper) can split notes without importing obsidian.
export { splitNoteText };

/**
 * Read an existing note's frontmatter and body, failing closed.
 *
 * Frontmatter is parsed from the text this call just read, never taken from the
 * metadata cache: the cache can lag the file, and a merge built from its older
 * properties erases a newer edit while the text check still passes. A read
 * failure or unparseable YAML throws — it never degrades to `{}`, because `{}` is
 * indistinguishable from "this note has no properties" and that ambiguity is how
 * user_preserve keys were lost.
 *
 * The body is ALWAYS the raw file bytes minus the frontmatter block. Not
 * normalised: not line endings, not trailing whitespace, not blank-line runs.
 */
export async function readExistingNote(app: App, file: TFile): Promise<ExistingNote> {
	return parseNoteText(await readNoteText(app, file));
}

/** A note's text without a leading byte order mark. A failed read throws. */
export async function readNoteText(app: App, file: TFile): Promise<string> {
	try {
		return withoutBom(await app.vault.read(file));
	} catch (err) {
		throw new ExistingNoteReadError(
			'frontmatter-unreadable',
			`the file could not be read (${err instanceof Error ? err.message : String(err)}).`,
		);
	}
}

/** Properties and body of text already read. Throws on properties it cannot parse. */
export function parseNoteText(text: string): ExistingNote {
	const { frontmatterText, body } = splitNoteText(text);
	if (!frontmatterText) return { frontmatter: {}, body, frontmatterText, text };
	let parsed: unknown;
	try {
		parsed = parseYaml(frontmatterText);
	} catch (err) {
		throw new ExistingNoteReadError(
			'frontmatter-unreadable',
			`its properties block is not valid YAML (${err instanceof Error ? err.message : String(err)}).`,
		);
	}
	if (parsed === null || parsed === undefined) return { frontmatter: {}, body, frontmatterText, text };
	if (typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new ExistingNoteReadError('frontmatter-unreadable', 'its properties block is not a YAML mapping.');
	}
	return { frontmatter: parsed as Record<string, unknown>, body, frontmatterText, text };
}

/**
 * Do two texts read at one path belong to the same note? Sync can put another
 * import set's copy, or another control's note, where this run last saw its own.
 * Ownership was only checked against the first text, so merging into the second
 * would take that note over.
 */
export function sameNoteIdentity(before: string, after: string): boolean {
	const identity = (text: string): string => {
		const { frontmatter } = parseNoteText(text);
		const provenance = frontmatter._crosswalker as { import_set?: { id?: unknown } } | null | undefined;
		return JSON.stringify([frontmatter.curie ?? null, provenance?.import_set?.id ?? null]);
	};
	try { return identity(before) === identity(after); }
	catch { return false; }
}

/**
 * `note` — ordinary generated notes. Legacy adoption requires exact equality.
 * `facet-hub` — adoption replays `mergeHubBody`, which is already lossless,
 *               so a facet hub never conflicts on its body.
 * `implied-to-row` — only an observed implied concept whose generated H1
 *               matches its recorded title may transition; all following
 *               bytes, including user prose and the children region, survive.
 */
export type MergeExistingNoteArgs = {
	app: App;
	file: TFile;
	/** The frontmatter this run rendered, before merging. */
	freshFrontmatter: Record<string, any>;
	/** Keys generation owns; everything else on the existing note survives. */
	managedKeys: Set<string>;
	/** The managed body this run rendered, WITHOUT region markers. */
	freshManagedBody: string;
} & ({ kind: 'facet-hub' } | { kind: 'note' | 'implied-to-row'; runStartedAt: number });

export type MergeOutcome =
	| {
		ok: true;
		frontmatter: Record<string, any>;
		body: string;
		adopted: boolean;
		reviewReset?: string;
		/** The note's properties as this merge read them, before anything was replaced. */
		previous: Record<string, unknown>;
		/**
		 * H3. The note as this merge read it. The caller writes through
		 * `writeNoteIfUnchanged` against it, so an edit made between this read and
		 * the write (another await, a sync, the person typing) is a conflict rather
		 * than a silent overwrite with a merge of older bytes.
		 */
		snapshot: NoteSnapshot;
	}
	| { ok: false; code: ExistingNoteConflictCode | NoteWriteConflictCode; detail: string };

/**
 * Whether a file holds something other than the note this run chose it for. The
 * choice is made from Obsidian's cache, which can be behind a sync or a restore,
 * and only ever falls on a note this set owns. So the file must name that owner,
 * and that identity unless the cache knows of none either. Ids are compared
 * without surrounding spaces, as the identity index does. Hubs and implied
 * concepts may change identity by design, and a hub may still lack an owner.
 */
export function holdsAnotherNote(app: App, file: TFile, held: Record<string, any>, fresh: Record<string, any>, kind: MergeExistingNoteArgs['kind']): boolean {
	const id = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
	const owner = (note: Record<string, any>): string => id((note._crosswalker as { import_set?: { id?: unknown } } | undefined)?.import_set?.id);
	if (owner(held) !== owner(fresh) && (kind !== 'facet-hub' || owner(held))) return true;
	if (kind !== 'note' || id(held.curie) === id(fresh.curie)) return false;
	return !!id(held.curie) || !!id(app.metadataCache.getFileCache(file)?.frontmatter?.curie);
}

/**
 * Decide what an existing note becomes under `Replace`.
 *
 * The written note is:
 *
 *   --- <merged frontmatter> ---
 *   <every byte before the first region, verbatim>
 *   <region body, rebuilt>
 *   <every byte between regions, verbatim>
 *   <region children, rebuilt by Pass 1.5>
 *   <every byte after the last region, verbatim>
 *
 * A conflict blocks the FRONTMATTER write too, deliberately, even though the
 * frontmatter merge is itself safe: one write (`writeNoteIfUnchanged`) carries both halves, and
 * writing fresh `_crosswalker` provenance onto a note whose body is from an
 * older render manufactures exactly the "looks current, is stale" state that
 * breaks recipe-hash drift detection.
 *
 * A conflict is PER-NOTE. It never aborts the run: a mid-stream abort leaves a
 * half-written tree. `overwriteMode: 'error'` remains the run-level abort.
 */
export async function mergeExistingNote(args: MergeExistingNoteArgs): Promise<MergeOutcome> {
	const { app, file, freshFrontmatter, managedKeys, freshManagedBody, kind } = args;

	let existing: ExistingNote;
	// Captured with the read: the path is part of what was read.
	const readPath = file.path;
	try {
		existing = await readExistingNote(app, file);
	} catch (err) {
		const gone = noteRemovedSince(app, file, { path: readPath, text: '' });
		if (gone) return gone;
		if (err instanceof ExistingNoteReadError) return { ok: false, code: err.code, detail: err.detail };
		return {
			ok: false,
			code: 'frontmatter-unreadable',
			detail: err instanceof Error ? err.message : String(err),
		};
	}

	if (holdsAnotherNote(app, file, existing.frontmatter, freshFrontmatter, kind)) return changedDuringImport();

	const snapshot: NoteSnapshot = { path: readPath, text: existing.text };
	const scan = scanRegions(existing.body);
	if (!scan.ok) return { ok: false, code: scan.code, detail: scan.detail };

	let frontmatter: Record<string, any> = freshFrontmatter;
	let reviewReset: string | undefined;
	if (Object.keys(existing.frontmatter).length > 0) {
		try {
			frontmatter = mergeFrontmatter(existing.frontmatter, freshFrontmatter, managedKeys);
			if (args.kind !== 'facet-hub' && existing.frontmatter.kind === 'crosswalk-edge' && frontmatter.kind === 'crosswalk-edge') {
				const notes = resetReviewNotes(existing.frontmatter, frontmatter, args.runStartedAt);
				if (notes !== undefined) {
					frontmatter.review_status = 'proposed';
					frontmatter.review_notes = notes;
					delete frontmatter.reviewer;
					delete frontmatter.review_date;
					reviewReset = `${frontmatter.subject_id} to ${frontmatter.object_id}`;
				}
			}
		} catch (err) {
			// Was a `debug.warn` + "use new frontmatter as-is", i.e. a silent
			// user-frontmatter-loss path. Refusing the note is the only honest answer.
			return {
				ok: false,
				code: 'frontmatter-merge-failed',
				detail: err instanceof Error ? err.message : String(err),
			};
		}
	}

	if (findSpan(scan.spans, 'body')) {
		const body = replaceRegion(existing.body, scan.spans, 'body', wrapRegion('body', freshManagedBody));
		return { ok: true, frontmatter, body, reviewReset, adopted: false, previous: existing.frontmatter, snapshot };
	}

	if (kind === 'implied-to-row') {
		const title = existing.frontmatter.title;
		const firstLine = /^(#[^\r\n]*)(\r?\n|$)/.exec(existing.body);
		if (typeof title !== 'string' || firstLine?.[1] !== `# ${title}`) {
			return { ok: false, code: 'legacy-body-differs', detail: 'the implied concept heading differs from its recorded title, so its user prose cannot be separated safely.' };
		}
		const remainder = existing.body.slice(firstLine[0].length);
		// Replace only the generated heading. Leave every later byte, including
		// the managed children section and unmarked user prose, in place.
		return { ok: true, frontmatter, body: wrapRegion('body', freshManagedBody) + firstLine[2] + remainder, adopted: true, previous: existing.frontmatter, snapshot };
	}

	const adopted = adoptLegacyBody(existing.body, freshManagedBody, kind === 'facet-hub' ? 'replay-hub' : 'strict');
	if (!adopted.ok) return { ok: false, code: adopted.code, detail: adopted.detail };
	return { ok: true, frontmatter, body: adopted.body, reviewReset, adopted: true, previous: existing.frontmatter, snapshot };
}
