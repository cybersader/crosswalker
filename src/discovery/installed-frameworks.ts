/**
 * installed-frameworks.ts: which frameworks this vault holds, found by note
 * identity across the whole vault.
 *
 * One answer for every surface that reports frameworks: the status bar, the
 * workspace view's "Installed frameworks" list, and the graph color command.
 *
 * Two project rules shape it:
 * - Identity, never path. A framework is any group of producer-stamped
 *   concept notes sharing a curie prefix, wherever they live. Earlier
 *   discovery looked only under the output folder setting, so a vault built by
 *   the command line or the demo builder (which writes to its recipe's folder,
 *   with no plugin settings) reported "no frameworks yet".
 * - Cache lag is not absence. While any Markdown file has no metadata cache
 *   entry yet, the answer is "indexing", never an empty list.
 */

import type { App, TFile } from 'obsidian';
import { isRemovedFromSource } from '../generation/removed-controls';
import {
	countedOntologyIdForNote,
	deriveInstalledOntologiesFromNotes,
	identityFactsFromFrontmatter,
	type InstalledOntologySummary,
	type MinimalVaultNode,
} from '../views/workspace-view-helpers';

export type InstalledFrameworksResult =
	| { state: 'indexing'; pending: number }
	| { state: 'ready'; frameworks: InstalledOntologySummary[] };

export type FrameworkCountStatus =
	| { state: 'indexing'; pending: number }
	| { state: 'ready'; count: number };

export interface FrameworkCountFileRef {
	path: string;
	name: string;
}

export interface FrameworkCountVaultAccess<TFileRef extends FrameworkCountFileRef = FrameworkCountFileRef> {
	getMarkdownFiles(): readonly TFileRef[];
	getMarkdownFileByPath(path: string): TFileRef | null;
	getFileCache(file: TFileRef): DiscoveryCacheEntry | null | undefined;
}

/** The slice of a metadata cache entry discovery reads. */
export interface DiscoveryCacheEntry {
	frontmatter?: unknown;
	frontmatterLinks?: readonly unknown[];
}

/** Sentinel returned by `classifyNoteFramework` when a file has no cache entry yet. */
export const NOTE_INDEXING = Symbol('indexing');

/**
 * Classify one Markdown file's contribution to the installed framework count:
 * - `NOTE_INDEXING` when Obsidian has no metadata cache entry yet (null/undefined)
 * - trimmed ontology id when the note belongs to a counted framework
 * - `null` when the note does not belong to any counted framework
 *
 * Reuses `identityFactsFromFrontmatter` and `countedOntologyIdForNote` from
 * `workspace-view-helpers.ts` so full discovery and incremental tracking apply
 * identical rules.
 */
export function classifyNoteFramework(
	file: FrameworkCountFileRef,
	cache: DiscoveryCacheEntry | null | undefined,
): string | typeof NOTE_INDEXING | null {
	if (!cache) return NOTE_INDEXING;
	const facts = identityFactsFromFrontmatter(cache.frontmatter);
	return countedOntologyIdForNote({ path: file.path, name: file.name, ...facts });
}

function isMarkdownPath(path: string): boolean {
	return path.toLowerCase().endsWith('.md');
}

/**
 * Incremental tracker for the status bar's installed framework count.
 *
 * Keeps only contributing Crosswalker note paths (ordinary notes consume no
 * entries) and unindexed Markdown paths. Each vault/cache event marks only the
 * affected path(s) dirty; `flush` reconciles those paths against current vault
 * and cache state, so ordinary edits and same-framework edits cost O(1) while
 * matching `discoverInstalledFrameworks` after every transition. Folder-level
 * renames/deletes invalidate and fall back to one whole-vault rebuild.
 */
export class FrameworkCountTracker {
	private initialized = false;
	private needsFullRescan = true;
	private recheckUnindexed = false;
	private readonly frameworkByPath = new Map<string, string>();
	private readonly frameworkCounts = new Map<string, number>();
	private readonly unindexedPaths = new Set<string>();
	private readonly dirtyPaths = new Set<string>();

	/** Request a full baseline rebuild on the next flush. */
	invalidate(): void {
		this.needsFullRescan = true;
		this.dirtyPaths.clear();
	}

	/** Record a metadataCache `changed` event for one file path. */
	notePathChanged(path: string): boolean {
		if (!isMarkdownPath(path)) return false;
		if (!this.initialized || this.needsFullRescan) return true;
		this.dirtyPaths.add(path);
		return true;
	}

	/** Record a vault `create` event. Empty folders cannot add frameworks. */
	notePathCreated(path: string, isFolder: boolean): boolean {
		if (isFolder) return false;
		return this.notePathChanged(path);
	}

	/** Record a `deleted` / vault `delete` event. Folder deletes trigger a full rebuild. */
	notePathDeleted(path: string, isFolder: boolean): boolean {
		if (isFolder) {
			this.invalidate();
			return true;
		}
		return this.notePathChanged(path);
	}

	/** Record a vault `rename` event. Folder renames trigger a full rebuild. */
	notePathRenamed(newPath: string, oldPath: string, isFolder: boolean): boolean {
		if (isFolder) {
			this.invalidate();
			return true;
		}
		const oldMd = isMarkdownPath(oldPath);
		const newMd = isMarkdownPath(newPath);
		if (!oldMd && !newMd) return false;
		if (!this.initialized || this.needsFullRescan) return true;
		if (oldMd) this.dirtyPaths.add(oldPath);
		if (newMd) this.dirtyPaths.add(newPath);
		return true;
	}

	/**
	 * Record a metadataCache `resolved` event. Only schedules work when the
	 * baseline has not been built yet or when previously unindexed notes may
	 * now have cache entries.
	 */
	noteResolved(): boolean {
		if (!this.initialized || this.needsFullRescan) return true;
		if (this.unindexedPaths.size > 0) {
			this.recheckUnindexed = true;
			return true;
		}
		return false;
	}

	/** Reconcile pending path updates (or rebuild if invalidated) and return current status. */
	flush<TFileRef extends FrameworkCountFileRef>(access: FrameworkCountVaultAccess<TFileRef>): FrameworkCountStatus {
		if (!this.initialized || this.needsFullRescan) {
			this.rebuildFromVault(access);
		} else {
			if (this.recheckUnindexed) {
				this.recheckUnindexed = false;
				for (const path of this.unindexedPaths) this.dirtyPaths.add(path);
			}
			if (this.dirtyPaths.size > 0) {
				const paths = Array.from(this.dirtyPaths);
				this.dirtyPaths.clear();
				for (const path of paths) {
					this.reconcilePath(path, access);
				}
			}
		}
		if (this.unindexedPaths.size > 0) {
			return { state: 'indexing', pending: this.unindexedPaths.size };
		}
		return { state: 'ready', count: this.frameworkCounts.size };
	}

	private rebuildFromVault<TFileRef extends FrameworkCountFileRef>(access: FrameworkCountVaultAccess<TFileRef>): void {
		this.frameworkByPath.clear();
		this.frameworkCounts.clear();
		this.unindexedPaths.clear();
		this.dirtyPaths.clear();
		this.needsFullRescan = false;
		this.recheckUnindexed = false;

		for (const file of access.getMarkdownFiles()) {
			const classification = classifyNoteFramework(file, access.getFileCache(file));
			if (classification === NOTE_INDEXING) {
				this.unindexedPaths.add(file.path);
			} else if (classification !== null) {
				this.frameworkByPath.set(file.path, classification);
				this.frameworkCounts.set(classification, (this.frameworkCounts.get(classification) ?? 0) + 1);
			}
		}
		this.initialized = true;
	}

	private reconcilePath<TFileRef extends FrameworkCountFileRef>(path: string, access: FrameworkCountVaultAccess<TFileRef>): void {
		const file = access.getMarkdownFileByPath(path);
		if (!file) {
			this.unindexedPaths.delete(path);
			this.setPathFramework(path, null);
			return;
		}
		const classification = classifyNoteFramework(file, access.getFileCache(file));
		if (classification === NOTE_INDEXING) {
			this.setPathFramework(path, null);
			this.unindexedPaths.add(path);
			return;
		}
		this.unindexedPaths.delete(path);
		this.setPathFramework(path, classification);
	}

	private setPathFramework(path: string, nextId: string | null): void {
		const prevId = this.frameworkByPath.get(path) ?? null;
		if (prevId === nextId) return;
		if (prevId !== null) {
			const remaining = (this.frameworkCounts.get(prevId) ?? 0) - 1;
			if (remaining <= 0) this.frameworkCounts.delete(prevId);
			else this.frameworkCounts.set(prevId, remaining);
		}
		if (nextId !== null) {
			this.frameworkByPath.set(path, nextId);
			this.frameworkCounts.set(nextId, (this.frameworkCounts.get(nextId) ?? 0) + 1);
		} else {
			this.frameworkByPath.delete(path);
		}
	}
}

/**
 * Pure core: discovery over a file list and a cache lookup. A file whose cache
 * lookup returns null or undefined is not indexed yet.
 */
export function discoverFrameworksFromCache(
	files: readonly { path: string; name: string }[],
	getCache: (file: { path: string; name: string }) => DiscoveryCacheEntry | null | undefined,
): InstalledFrameworksResult {
	const notes: MinimalVaultNode[] = [];
	const crosswalks = new Map<string, number>();
	let pending = 0;
	for (const file of files) {
		const cache = getCache(file);
		if (!cache) {
			pending += 1;
			continue;
		}
		const fm = (cache.frontmatter && typeof cache.frontmatter === 'object'
			? cache.frontmatter : {}) as Record<string, unknown>;
		if (fm.kind === 'crosswalk-edge') {
			// One crosswalk counts once for each framework on either side.
			const sides = new Set([prefixOf(fm.subject_id), prefixOf(fm.object_id)]);
			for (const side of sides) if (side) crosswalks.set(side, (crosswalks.get(side) ?? 0) + 1);
			continue;
		}
		const facts = identityFactsFromFrontmatter(cache.frontmatter);
		if (!facts.producerKind || !facts.ontologyId) continue;
		notes.push({
			path: file.path,
			name: file.name,
			...facts,
			linkCount: cache.frontmatterLinks?.length ?? 0,
			...(typeof fm.curie === 'string' ? { curie: fm.curie } : {}),
			...(isRemovedFromSource(fm) ? { removed: true } : {}),
			hasParent: Boolean(fm.parent_curie || fm.parent),
			propertyKeys: Object.keys(fm),
		});
	}
	if (pending > 0) return { state: 'indexing', pending };
	const frameworks = deriveInstalledOntologiesFromNotes(notes)
		.map((summary) => ({ ...summary, crosswalkCount: crosswalks.get(summary.id) ?? 0 }));
	return { state: 'ready', frameworks };
}

function prefixOf(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const colon = value.indexOf(':');
	return colon > 0 ? value.slice(0, colon) : undefined;
}

/** Discover the frameworks in this vault from Obsidian's metadata cache. */
export function discoverInstalledFrameworks(app: App): InstalledFrameworksResult {
	const files = app.vault.getMarkdownFiles();
	return discoverFrameworksFromCache(files, (file) => app.metadataCache.getFileCache(file as TFile));
}
