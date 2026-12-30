/**
 * import-set-recipes.ts — the exact recipe each import ran, kept per import set.
 *
 * Every import that runs a portable recipe writes that exact executed recipe
 * (sorted keys only, without inserting normalized defaults) to
 *
 *   `_crosswalker/import-sets/<import set id>/recipe-<recipe document digest>.json`
 *
 * Both keys come from identity: the minted import set id the run wrote into,
 * and the document digest the notes are stamped with. Never from a folder or a
 * file name. Each recipe revision gets its own file; a file is never deleted,
 * and never replaced by a different revision.
 *
 * Why: a recipe-aware CSV export inverts each note's recipe, found by id plus
 * digest in the saved library. A run from a never-saved workbench recipe
 * (`custom-<ontology>`), or one whose saved recipe was edited afterwards,
 * resolves nowhere there. This copy is the durable fallback, so export stays
 * lossless for those notes too.
 *
 * Pure apart from `vaultImportSetRecipeFiles()`, the Obsidian adapter. Nothing
 * here throws: failures come back as `{ ok: false }` for the caller to report.
 */

import type { App } from 'obsidian';
import type { CrosswalkerImportRecipe } from '../types/generated/recipe';
import { validateRecipe } from '../validation/validator';
import { canonicalStringify } from '../generation/hash';
import { recipeRunDigest } from './recipe-runs';

/** Vault-relative folder holding one subfolder per import set. Created on first write. */
export const IMPORT_SET_RECIPES_FOLDER = '_crosswalker/import-sets';

/** The file API this module needs. `RecipeLibraryFiles` satisfies it. */
export interface ImportSetRecipeFiles {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	/** Create or overwrite. */
	write(path: string, text: string): Promise<void>;
	mkdir(path: string): Promise<void>;
}

const SET_ID_RE = /^iset-[a-z0-9]{6}$/;
const DIGEST_RE = /^sha256-[a-f0-9]{64}$/;

/**
 * The path for one set's copy of one recipe revision, or null when either key
 * is malformed. Both keys can come from note frontmatter, so they are checked
 * against their schema patterns before they ever become a path.
 */
export function importSetRecipePath(importSetId: string, digest: string): string | null {
	if (!SET_ID_RE.test(importSetId) || !DIGEST_RE.test(digest)) return null;
	return `${IMPORT_SET_RECIPES_FOLDER}/${importSetId}/recipe-${digest}.json`;
}

export type KeepRecipeResult =
	| { ok: true; outcome: 'written' | 'unchanged'; path: string }
	/** Nothing to keep: the keys are malformed, the recipe does not hash to the digest, or the source named no columns. */
	| { ok: true; outcome: 'skipped'; reason: 'bad-key' | 'digest-differs' | 'no-columns' }
	| { ok: false; path: string; error: string };

/** Parse, validate, and check the digest. Null when the text is not this revision. */
function verifiedRecipe(text: string, digest: string): CrosswalkerImportRecipe | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== 'object' || !validateRecipe(parsed).valid) return null;
	const recipe = parsed as CrosswalkerImportRecipe;
	return recipeRunDigest(recipe) === digest ? recipe : null;
}

/**
 * Keep a copy of the recipe a run executed. Writes nothing when an identical
 * file is already there, or when a file that verifies as this revision is
 * there with other bytes (a reformat is not a new revision). Other revisions'
 * files are never touched: the path is unique per digest.
 */
export async function keepImportSetRecipe(
	files: ImportSetRecipeFiles,
	importSetId: string,
	recipe: CrosswalkerImportRecipe,
	digest: string,
): Promise<KeepRecipeResult> {
	const path = importSetRecipePath(importSetId, digest);
	if (!path) return { ok: true, outcome: 'skipped', reason: 'bad-key' };
	let text: string;
	try {
		// The document digest normalizes defaults, but the historical target hash
		// does not. Inserting defaults into the kept copy would change that hash
		// on replay even though the recipe revision is unchanged.
		text = `${JSON.stringify(JSON.parse(canonicalStringify(recipe)), null, 2)}\n`;
	} catch (err) {
		return { ok: false, path, error: err instanceof Error ? err.message : String(err) };
	}
	// The copy must resolve to the digest the notes carry, or it is useless to
	// the exporter. A recipe whose canonical form hashes differently is a caller
	// bug; keeping it under this name would be a file that lies about its key.
	if (recipeRunDigest(JSON.parse(text) as CrosswalkerImportRecipe) !== digest) {
		return { ok: true, outcome: 'skipped', reason: 'digest-differs' };
	}
	try {
		if (await files.exists(path)) {
			const existing = await files.read(path);
			if (existing === text || verifiedRecipe(existing, digest)) return { ok: true, outcome: 'unchanged', path };
			// A file at this name that is not this revision (damaged or hand-edited)
			// is replaced: the name promises this digest's content.
		} else {
			await ensureParentFolders(files, path);
		}
		await files.write(path, text);
		// A write can resolve and still leave a cut-off file, and notes stamped with
		// this digest would then point at a recipe nobody can read.
		if (!verifiedRecipe(await files.read(path), digest)) return { ok: false, path, error: 'the saved recipe copy could not be read back' };
		return { ok: true, outcome: 'written', path };
	} catch (err) {
		return { ok: false, path, error: err instanceof Error ? err.message : String(err) };
	}
}

async function ensureParentFolders(files: ImportSetRecipeFiles, path: string): Promise<void> {
	const parts = path.split('/').slice(0, -1);
	for (let i = 1; i <= parts.length; i++) {
		const folder = parts.slice(0, i).join('/');
		if (!(await files.exists(folder))) await files.mkdir(folder);
	}
}

// ---------------------------------------------------------------------------
// Source column order
// ---------------------------------------------------------------------------
//
// A recipe names the columns it reads, in the order its layout and properties
// mention them, but not the order the source file lists them in. That order
// is a fact about the source, not the recipe, so the run records it next to
// the recipe copy:
//
//   `_crosswalker/import-sets/<import set id>/source-columns.json`
//
// The CSV export lays its recipe columns out in this order, so a round trip
// gives back the source's own header. It records the latest run into the set:
// a refresh from a reordered file reorders the export to match.

/** Only the unresolved whole-source check, never a second list of removed controls. */
export interface SourceCheckProblem {
	/** Without a specific cause, the import stopped before the check could finish. */
	reason?: 'empty' | 'unreadable' | 'unproven' | 'unrecorded';
	/** Count at check time, never a list of controls or a basis for changing the total. */
	still_counted?: number;
	missing?: boolean;
}

export interface IncompleteSourceCheck extends SourceCheckProblem {
	kind: 'import' | 'refresh';
	started_at: string;
	set_id: string;
}

export interface SourceColumnsRecord {
	kind: 'source-columns';
	columns: string[];
	incomplete?: IncompleteSourceCheck;
}

/** The path for one set's source column order, or null when the set id is malformed. */
export function importSetSourceColumnsPath(importSetId: string): string | null {
	if (!SET_ID_RE.test(importSetId)) return null;
	return `${IMPORT_SET_RECIPES_FOLDER}/${importSetId}/source-columns.json`;
}

function serializeSourceColumns(columns: string[], incomplete?: IncompleteSourceCheck): string {
	const record: SourceColumnsRecord = { kind: 'source-columns', columns, incomplete };
	return `${JSON.stringify(record, null, 2)}\n`;
}

/** Null unless `text` is a source column record with a list of distinct names. */
function parseSourceColumns(text: string): SourceColumnsRecord | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
	const record = parsed as Partial<SourceColumnsRecord>;
	if (record.kind !== 'source-columns' || !Array.isArray(record.columns)) return null;
	const columns = record.columns;
	if (!columns.every((c) => typeof c === 'string')) return null;
	if (new Set(columns).size !== columns.length) return null;
	return record as SourceColumnsRecord;
}

/**
 * Record the source's column order and clear a previous warning even on a
 * byte-identical refresh. A run retaining no notes can update just the check
 * by passing no columns. Never advance the export order on an all-row
 * failure. Blank headers are dropped and duplicates keep their first position.
 */
export async function keepImportSetSourceColumns(
	files: ImportSetRecipeFiles,
	importSetId: string,
	columns: readonly string[],
	incomplete?: IncompleteSourceCheck,
): Promise<KeepRecipeResult> {
	const path = importSetSourceColumnsPath(importSetId);
	if (!path) return { ok: true, outcome: 'skipped', reason: 'bad-key' };
	const distinct = Array.from(new Set(columns.filter((c) => typeof c === 'string' && c !== '')));

	try {
		const exists = await files.exists(path);
		const recorded = exists ? parseSourceColumns(await files.read(path)) : null;
		const order = distinct.length ? distinct : recorded?.columns ?? (incomplete ? [] : null);
		if (!order) return { ok: true, outcome: 'skipped', reason: 'no-columns' };
		const previous = validCheck(recorded?.incomplete, importSetId);
		// A failed retry does not establish that the first import ever finished.
		if (incomplete?.kind === 'refresh' && (previous?.kind === 'import' || previous?.missing)) {
			incomplete = { ...incomplete, missing: true };
		}
		const text = serializeSourceColumns(order, incomplete);
		if (recorded && serializeSourceColumns(recorded.columns, recorded.incomplete) === text) return { ok: true, outcome: 'unchanged', path };
		if (!exists) await ensureParentFolders(files, path);
		await files.write(path, text);
		return { ok: true, outcome: 'written', path };
	} catch (err) {
		return { ok: false, path, error: err instanceof Error ? err.message : String(err) };
	}
}

async function readSourceRecord(
	files: Pick<ImportSetRecipeFiles, 'exists' | 'read'>,
	importSetId: string,
): Promise<SourceColumnsRecord | null> {
	const path = importSetSourceColumnsPath(importSetId);
	if (!path) return null;
	try {
		if (!(await files.exists(path))) return null;
		return parseSourceColumns(await files.read(path));
	} catch {
		return null;
	}
}

/** Read a set's source column order. Null when absent or not a valid record. */
export async function readImportSetSourceColumns(files: Pick<ImportSetRecipeFiles, 'exists' | 'read'>, importSetId: string): Promise<string[] | null> {
	const columns = (await readSourceRecord(files, importSetId))?.columns;
	return columns?.length ? columns : null;
}

/** Unknown is quiet. Never promote a damaged, copied or older record to a warning. */
export async function readIncompleteSourceCheck(files: Pick<ImportSetRecipeFiles, 'exists' | 'read'>, importSetId: string): Promise<IncompleteSourceCheck | null> {
	return validCheck((await readSourceRecord(files, importSetId))?.incomplete, importSetId);
}

function validCheck(check: IncompleteSourceCheck | undefined, importSetId: string): IncompleteSourceCheck | null {
	if (!check || check.set_id !== importSetId || (check.kind !== 'import' && check.kind !== 'refresh')) return null;
	if (check.reason !== undefined && !['empty', 'unproven', 'unreadable', 'unrecorded'].includes(check.reason)) return null;
	if (check.still_counted !== undefined && (!Number.isSafeInteger(check.still_counted) || check.still_counted < 0)) return null;
	if (check.missing !== undefined && typeof check.missing !== 'boolean') return null;
	const time = check.started_at;
	return typeof time === 'string' && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time ? check : null;
}

/**
 * Read one set's copy of one recipe revision. Null when it is absent, not a
 * valid recipe, or not the revision its name claims.
 */
export async function readImportSetRecipe(
	files: Pick<ImportSetRecipeFiles, 'exists' | 'read'>,
	importSetId: string,
	digest: string,
): Promise<CrosswalkerImportRecipe | null> {
	const path = importSetRecipePath(importSetId, digest);
	if (!path) return null;
	try {
		if (!(await files.exists(path))) return null;
		return verifiedRecipe(await files.read(path), digest);
	} catch {
		return null;
	}
}

/**
 * The file API over the vault adapter, the same route the recipe library writes
 * through and the CSV export reads through, so the copy lands even where the
 * vault index lags. Null when the vault has no adapter (only in test doubles;
 * Obsidian always has one): the caller then keeps no copy, which costs export
 * fidelity, never the import.
 */
export function vaultImportSetRecipeFiles(app: App): ImportSetRecipeFiles | null {
	const adapter = (app.vault as { adapter?: Partial<App['vault']['adapter']> }).adapter;
	if (
		!adapter
		|| typeof adapter.exists !== 'function'
		|| typeof adapter.read !== 'function'
		|| typeof adapter.write !== 'function'
		|| typeof adapter.mkdir !== 'function'
	) return null;
	return {
		exists: (path) => adapter.exists!(path),
		read: (path) => adapter.read!(path),
		write: (path, text) => adapter.write!(path, text),
		mkdir: (path) => adapter.mkdir!(path),
	};
}
