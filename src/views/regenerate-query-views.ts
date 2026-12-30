/**
 * regenerate-query-views.ts — Phase 4.6 (Layout B+)
 *
 * Scans the vault for canonical query state at `_crosswalker/queries/**\/index.md`
 * and regenerates each query's `view.base` from the frontmatter's recipe + params.
 * Idempotent — skips files whose generated content already matches what would
 * be written.
 *
 * Backward-compat detection: also flags legacy Phase 4.5 host-note frontmatter
 * (`crosswalker_query:` with schema_version 1) — these are NOT regenerated in
 * place; instead they're surfaced as `legacyDetected` count for the migration
 * command to handle.
 *
 * Two entry points:
 *   - `regenerateAll(app, debug)` — scan + regenerate every query
 *   - `regenerateOne(app, file, debug)` — single index.md
 *
 * Runs on plugin load (onLayoutReady) with `onlyUnchanged: true` to upgrade
 * unchanged views from older published templates and recreate missing
 * `view.base` files without overwriting manual edits, and as the explicit
 * `Crosswalker: Maintenance: refresh saved query views` command to rebuild all
 * saved views from `index.md`.
 */

import { parseYaml, type App, type TFile } from 'obsidian';
import { canonicalJsonString } from '../audit/contracts/canonical-json';
import type { DebugLog } from '../utils/debug';
import { plural } from '../utils/plural';
import type { MigrateResult } from './migrate-query-layout';
import { readQueryFrontmatter } from './query-frontmatter-io';
import { interpolate, renderPreviousRecipeTemplates, resolveQueryTemplate } from './recipe-templates';
import { buildBaseFileContent } from './apply-query-to-note';

const QUERY_FOLDER_PREFIX = '_crosswalker/queries/';

export interface RegenerateResult {
	scanned: number;
	regenerated: number;
	skipped: number;
	legacyDetected: number;
	errors: Array<{ note: string; reason: string }>;
}

function queryNotice(summary: string, errors: RegenerateResult['errors']): string {
	const lines = errors.slice(0, 5).map(({ reason }) => reason);
	const remaining = errors.length - lines.length;
	if (remaining) lines.push(`and ${remaining.toLocaleString()} more`);
	return [summary, ...lines].join('\n');
}

export function refreshNotice(result: RegenerateResult): string {
	const summary = `Refreshed ${plural(result.regenerated, 'view')}` +
		(result.skipped > 0 ? `; ${result.skipped} up-to-date` : '');
	return queryNotice(summary, result.errors);
}

export function migrationNotice(result: MigrateResult): string {
	const summary = `Migration scan: scanned ${plural(result.scanned, 'note')}, migrated ${result.migrated}, skipped ${result.skipped}`;
	return queryNotice(summary, result.errors);
}

/**
 * Scan the vault for canonical query state (`_crosswalker/queries/<slug>/index.md`)
 * and regenerate each one's view.base. Also detects legacy Phase 4.5 host-note
 * frontmatter for migration prompting.
 */
export async function regenerateAll(
	app: App,
	debug?: DebugLog,
	opts: { onlyUnchanged?: boolean } = {},
): Promise<RegenerateResult> {
	const result: RegenerateResult = {
		scanned: 0,
		regenerated: 0,
		skipped: 0,
		legacyDetected: 0,
		errors: [],
	};

	const allFiles = app.vault.getMarkdownFiles();
	for (const file of allFiles) {
		const isCanonical = file.path.startsWith(QUERY_FOLDER_PREFIX) && file.path.endsWith('/index.md');

		if (isCanonical) {
			result.scanned += 1;
			try {
				const subResult = await regenerateOne(app, file, debug, { _shared: true, onlyUnchanged: opts.onlyUnchanged });
				if (subResult === 'skipped') result.skipped += 1;
				else if (subResult === 'regenerated') result.regenerated += 1;
				else if (subResult === 'not-applicable') {
					// No crosswalker_query: block on a canonical index.md — odd, not an error
				} else {
					result.errors.push({ note: file.path, reason: subResult });
				}
			} catch (err) {
				debug?.warn('view', 'refresh-failed', `Could not refresh ${file.path}`, { error: String(err) });
				result.errors.push({ note: file.path, reason: `Could not refresh ${file.path}. Check read and write access and try again.` });
			}
		} else {
			// Legacy detection — host note with v1 crosswalker_query: frontmatter
			const fmResult = await readQueryFrontmatter(app, file);
			if (fmResult.unreadable) {
				result.errors.push({
					note: file.path,
					reason: fmResult.errors[0] ?? `Could not read ${file.path}. Check that the file is readable and its frontmatter is valid YAML, then try again.`,
				});
			} else if (fmResult.present) {
				result.legacyDetected += 1;
			}
		}
	}

	for (const { note, reason } of result.errors) debug?.warn('view', 'refresh-query-failed', reason, { note });
	debug?.info('view', 'regenerate-all-complete', `Regeneration scan complete`, {
		scanned: result.scanned,
		regenerated: result.regenerated,
		skipped: result.skipped,
		legacyDetected: result.legacyDetected,
		errorCount: result.errors.length,
	});

	return result;
}

type SingleResult = 'regenerated' | 'skipped' | 'not-applicable' | string;

/**
 * Regenerate a single canonical index.md's view.base sibling.
 */
export async function regenerateOne(
	app: App,
	file: TFile,
	debug?: DebugLog,
	opts: { _shared?: boolean; onlyUnchanged?: boolean } = {},
): Promise<SingleResult> {
	const fm = await readQueryFrontmatter(app, file);

	if (fm.unreadable) {
		return fm.errors[0] ?? `Could not read ${file.path}. Check that the file is readable and its frontmatter is valid YAML, then try again.`;
	}
	if (!fm.present) {
		return 'not-applicable';
	}
	if (!fm.data) {
		const err = `The saved settings in ${file.path} are invalid. Check the crosswalker_query properties before refreshing.`;
		if (!opts._shared) {
			debug?.warn('view', 'regenerate-malformed-frontmatter', `Skipping query with malformed frontmatter`, {
				note: file.path,
				errors: fm.errors,
			});
		}
		return err;
	}

	const { recipe, params, view_file: viewFile, query_id: queryId, slug } = fm.data;

	// Re-render the template
	const resolved = resolveQueryTemplate({ id: recipe, title: slug, params });
	if (!resolved.ok) return resolved.message;
	const baseBody = interpolate(resolved.template, params);
	const newContent = buildBaseFileContent(baseBody, {
		recipeId: recipe,
		queryId,
		slug,
		sourceNotePath: file.path,
	});

	// Idempotent check — compare semantic YAML body, skip if identical
	const writeError = `Could not refresh “${slug}”. Check read and write access to ${viewFile} and try again.`;
	const existing = app.vault.getAbstractFileByPath(viewFile);
	if (existing && 'path' in existing && typeof (existing as { extension?: string }).extension === 'string') {
		const existingFile = existing as TFile;
		try {
			const existingContent = await app.vault.read(existingFile);
			if (yamlBodyMatches(existingContent, newContent) || yamlSemanticallyMatches(existingContent, baseBody)) {
				return 'skipped';
			}
			if (opts.onlyUnchanged) {
				const matchesPrevious = renderPreviousRecipeTemplates(recipe, params)
					.some((prev) => yamlBodyMatches(existingContent, prev) || yamlSemanticallyMatches(existingContent, prev));
				if (!matchesPrevious) {
					debug?.info('view', 'regenerate-skipped-edited', `Preserving edited view.base: ${viewFile}`, {
						note: file.path,
						viewFile,
						queryId,
						slug,
						recipe,
					});
					return 'skipped';
				}
			}
			await app.vault.modify(existingFile, newContent);
		} catch {
			return writeError;
		}
	} else {
		// view.base missing — create it
		const parentPath = viewFile.split('/').slice(0, -1).join('/');
		if (parentPath && !app.vault.getAbstractFileByPath(parentPath)) {
			try {
				await app.vault.createFolder(parentPath);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				if (!msg.includes('already exists')) {
					return writeError;
				}
			}
		}
		try {
			await app.vault.create(viewFile, newContent);
		} catch {
			return writeError;
		}
	}

	if (!opts._shared) {
		debug?.info('view', 'query-regenerated', `Regenerated view.base: ${viewFile}`, {
			note: file.path,
			viewFile,
			queryId,
			slug,
			recipe,
		});
	}

	return 'regenerated';
}

/**
 * Compare two `.base` file contents by their YAML body (strips the header
 * comment block which always contains a timestamp). Exported for testing.
 */
export function yamlBodyMatches(a: string, b: string): boolean {
	return stripHeaderComments(a) === stripHeaderComments(b);
}

function yamlSemanticallyMatches(a: string, b: string): boolean {
	try {
		const left = parseYaml(a) as unknown;
		const right = parseYaml(b) as unknown;
		if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
		return canonicalJsonString(left) === canonicalJsonString(right);
	} catch {
		return false;
	}
}

function stripHeaderComments(content: string): string {
	const lines = content.split('\n');
	let i = 0;
	while (i < lines.length && (lines[i].startsWith('#') || lines[i].trim() === '')) {
		i += 1;
	}
	return lines.slice(i).join('\n').trim();
}
