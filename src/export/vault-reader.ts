/**
 * vault-reader.ts — v0.1.7 exporters, the read half of round-trip.
 *
 * Walks a chosen vault folder and reconstructs the canonical Tier 1 rows
 * (per spec/tier1.schema.json) from whatever Crosswalker (or any other
 * Tier-1-conformant producer, per the schema-as-primitive commitment —
 * see .claude/CLAUDE.md "v0.1 architectural commitments" #1) already wrote
 * there. This is deliberately the mirror image of the import path: import
 * turns external data into Tier 1 notes; this turns Tier 1 notes back into
 * structured rows that the exporters in this folder serialize to a wire
 * format (SSSOM TSV, plain CSV, STRM/OLIR TSV, ...).
 *
 * Frontmatter read strategy mirrors `producerKindOf` in
 * src/views/workspace-view.ts: prefer `app.metadataCache.getFileCache()`
 * (fast, already-parsed), falling back to a direct `cachedRead` + regex +
 * `parseYaml` when the cache hasn't resolved yet (observed lag right after
 * bulk `vault.create()` batches — see that file's doc comment for the
 * concrete repro). Never throws on an unreadable/malformed note; such notes
 * land in `skipped` with a reason instead, so one bad file never aborts an
 * export.
 *
 * Classification follows spec/tier1.schema.json's own discriminator: a
 * note's `kind` field selects the crosswalk-edge / junction-note branch;
 * absent `kind` is a concept note. `kind: 'hub'` and `kind: 'facet'` are
 * Crosswalker-specific extensions (src/generation/enrich.ts's synthetic
 * hierarchy-MOC and facet-membership notes) layered on top of the same
 * `additionalProperties: true` concept-note shape — they get their own
 * bucket here because they're graph scaffolding, not source-of-truth rows,
 * and most exporters should skip them.
 */

import type { App, TFile } from 'obsidian';
import { ExportSnapshot } from './export-snapshot';
import { yieldToHost } from '../utils/cooperative';
export { readNoteFrontmatter, readNoteFrontmatterState, type NoteFrontmatterRead } from './note-frontmatter';
import { normalizeMappingSetId, readStoredPredicateModifier } from '../utils/mapping-provenance';
import { iterateTableEdges } from '../mappings/mapping-table-reader';
import { conversionReadRule, importSetIdOf, unusableMarkerMessage } from '../mappings/conversion-marker';

export type VaultNoteKind = 'concept' | 'crosswalk-edge' | 'junction-note' | 'hub' | 'facet';

/** A skipped file + why. Never fatal — export continues past bad notes. */
export interface SkippedNote {
	path: string;
	reason: string;
}

/** Reconstructed concept-note row (spec's `concept_note_frontmatter`). */
export interface ConceptRow {
	kind: 'concept';
	path: string;
	curie: string;
	title?: string;
	aliases: string[];
	tags: string[];
	/** Wikilink target(s), string or array (polyhierarchy) — verbatim from frontmatter. */
	parent?: string | string[];
	parent_curie?: string;
	children: string[];
	/** Full raw frontmatter (incl. recipe-specific domain fields), minus nothing — callers pick what they need. */
	frontmatter: Record<string, unknown>;
}

/** Reconstructed crosswalk-edge row (spec's `crosswalk_edge_frontmatter`). */
export interface CrosswalkEdgeRow {
	kind: 'crosswalk-edge';
	path: string;
	curie: string;
	subject_id: string;
	predicate_id: string;
	object_id: string;
	mapping_set_id?: string;
	predicate_modifier?: 'NOT';
	match_type?: string;
	match_confidence?: number;
	mapping_justification?: string;
	mapping_provider?: string;
	mapping_date?: string;
	creator_id?: string;
	review_status?: string;
	tags: string[];
	frontmatter: Record<string, unknown>;
}

/** Reconstructed junction-note row (spec's `junction_note_frontmatter`, the evidence-link shape). */
export interface JunctionNoteRow {
	kind: 'junction-note';
	path: string;
	curie: string;
	subject: string;
	subject_curie?: string;
	predicate: string;
	object: string;
	object_curie?: string;
	coverage?: string;
	reviewer?: string;
	review_date?: string;
	status?: string;
	confidence?: number;
	scope?: string;
	expires_at?: string;
	notes?: string;
	tags: string[];
	frontmatter: Record<string, unknown>;
}

/** Synthetic hierarchy/facet hub notes (src/generation/enrich.ts). Not part of Tier 1's discriminator but common in real vaults. */
export interface HubRow {
	kind: 'hub' | 'facet';
	path: string;
	curie: string;
	tags: string[];
	/** `children` (hub) or `members` (facet) — normalized to one field. */
	children: string[];
	frontmatter: Record<string, unknown>;
}

export type VaultRow = ConceptRow | CrosswalkEdgeRow | JunctionNoteRow | HubRow;

export interface ReadVaultTreeResult {
	concepts: ConceptRow[];
	crosswalkEdges: CrosswalkEdgeRow[];
	junctionNotes: JunctionNoteRow[];
	hubs: HubRow[];
	skipped: SkippedNote[];
}

/** Strip a leading/trailing slash so folder-path comparisons are exact. */
function normalizeFolderPath(p: string): string {
	return p.replace(/\\/g, '/').replace(/\/+$/g, '').replace(/^\/+/, '');
}

/**
 * Every markdown file under `rootPath` (inclusive of the root itself, for the
 * degenerate case of a single note passed as "folder"), sorted by path for
 * determinism. `rootPath: ''` scopes to the whole vault.
 *
 * Uses `vault.getMarkdownFiles()` + a path-prefix filter rather than walking
 * `TFolder.children` — this is deliberately identical to the filter
 * `VaultImportFilePicker` uses for the importable-files list (src/ui/
 * vault-file-picker.ts), which sidesteps any question of whether a TFolder's
 * `children` array is fully populated, and works uniformly against both the
 * real Obsidian vault and a flat mock vault in tests.
 */
export function listMarkdownFilesUnder(app: App, rootPath: string): TFile[] {
	const root = normalizeFolderPath(rootPath);
	const all = app.vault.getMarkdownFiles();
	const inScope = root === '' ? all : all.filter((f) => f.path === root || f.path.startsWith(`${root}/`));
	return [...inScope].sort((a, b) => a.path.localeCompare(b.path));
}

/** Discriminate a note's Tier 1 kind from its frontmatter (see module doc comment). */
export function classifyFrontmatterKind(fm: Record<string, unknown>): VaultNoteKind {
	const kind = typeof fm.kind === 'string' ? fm.kind : undefined;
	if (kind === 'crosswalk-edge') return 'crosswalk-edge';
	if (kind === 'junction-note') return 'junction-note';
	if (kind === 'hub') return 'hub';
	if (kind === 'facet') return 'facet';
	return 'concept';
}

function asString(v: unknown): string | undefined {
	return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function asNumber(v: unknown): number | undefined {
	if (typeof v === 'number' && Number.isFinite(v)) return v;
	if (typeof v === 'string' && v.trim() !== '') {
		const n = Number.parseFloat(v);
		if (Number.isFinite(n)) return n;
	}
	return undefined;
}

function asStringArray(v: unknown): string[] {
	if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
	if (typeof v === 'string' && v.length > 0) return [v];
	return [];
}

/**
 * Walk `rootPath` and bucket every note by Tier 1 kind. Never throws — a note
 * missing frontmatter, missing `curie`, or missing its kind's required fields
 * lands in `skipped` with a human-readable reason instead of aborting the
 * whole export. Every bucket is sorted by path (matches the file-list sort),
 * so exporters built on top of this are deterministic without re-sorting.
 */
export async function readVaultTree(app: App, rootPath: string, options: { ignoreUnmanagedNotes?: boolean; snapshot?: ExportSnapshot } = {}): Promise<ReadVaultTreeResult> {
	const result: ReadVaultTreeResult = {
		concepts: [],
		crosswalkEdges: [],
		junctionNotes: [],
		hubs: [],
		skipped: [],
	};

	// Slice 4. A set mid-conversion exports from one storage form only (see
	// `formToReadFor`). Markers are read vault-wide: a set's marker sits in its
	// destination, which need not be under the exported root.
	// A set whose marker cannot be read exports in neither form (reading both
	// would double it), and the marker itself is reported with its fix.
	const snapshot = options.snapshot ?? new ExportSnapshot(app);
	const conversionState = await snapshot.conversion;
	const reads = conversionReadRule(conversionState.markers, conversionState.unusable);
	const blockedSets = new Set(conversionState.unusable.flatMap((entry) => entry.setIds));
	const blockedReason = 'mapping set has a conversion marker Crosswalker cannot read, so neither of its forms is exported';
	for (const entry of conversionState.unusable) {
		result.skipped.push({ path: entry.path, reason: unusableMarkerMessage(entry, 'neither form of {sets} is exported.') });
	}
	const root = normalizeFolderPath(rootPath);
	const files = snapshot.markdown.filter(f => !root || f.path === root || f.path.startsWith(`${root}/`)).sort((a, b) => a.path.localeCompare(b.path));
	let visited = 0;
	for (const file of files) {
		if (++visited % 128 === 0) await yieldToHost();
		const read = await snapshot.note(file);
		if (options.ignoreUnmanagedNotes && read.state === 'none') continue;
		const fm = read.state === 'ok' ? read.frontmatter : null;
		if (!fm) {
			result.skipped.push({ path: file.path, reason: 'no parsable YAML frontmatter block' });
			continue;
		}
		// A mapping set's release record (Tier 1 `kind: mapping-set`) is a valid
		// Tier 1 note with no curie and no row of its own; the SSSOM exporter reads
		// it through the release record reader, not as an exported note.
		if (fm.kind === 'mapping-set') continue;
		const curie = asString(fm.curie);
		if (!curie) {
			if (options.ignoreUnmanagedNotes && !fm._crosswalker && fm.kind !== 'crosswalk-edge' && !fm.subject_id && !fm.object_id) continue;
			result.skipped.push({ path: file.path, reason: 'missing required `curie` field (not a Tier 1 note)' });
			continue;
		}

		const kind = classifyFrontmatterKind(fm);
		const tags = asStringArray(fm.tags);

		if (kind === 'crosswalk-edge') {
			if (!reads(importSetIdOf(fm._crosswalker), 'notes')) {
				result.skipped.push({ path: file.path, reason: blockedSets.has(importSetIdOf(fm._crosswalker) ?? '') ? blockedReason : 'mapping set is being converted; its table is read instead' });
				continue;
			}
			const edge = crosswalkEdgeRowOf(file.path, curie, fm);
			if ('reason' in edge) result.skipped.push(edge);
			else result.crosswalkEdges.push(edge);
			continue;
		}

		if (kind === 'junction-note') {
			const subject = asString(fm.subject);
			const predicate = asString(fm.predicate);
			const object = asString(fm.object);
			if (!subject || !predicate || !object) {
				result.skipped.push({
					path: file.path,
					reason: 'junction-note missing one of subject/predicate/object',
				});
				continue;
			}
			result.junctionNotes.push({
				kind: 'junction-note',
				path: file.path,
				curie,
				subject,
				subject_curie: asString(fm.subject_curie),
				predicate,
				object,
				object_curie: asString(fm.object_curie),
				coverage: asString(fm.coverage),
				reviewer: asString(fm.reviewer),
				review_date: asString(fm.review_date),
				status: asString(fm.status),
				confidence: asNumber(fm.confidence),
				scope: asString(fm.scope),
				expires_at: asString(fm.expires_at),
				notes: asString(fm.notes),
				tags,
				frontmatter: fm,
			});
			continue;
		}

		if (kind === 'hub' || kind === 'facet') {
			result.hubs.push({
				kind,
				path: file.path,
				curie,
				tags,
				children: asStringArray(fm.children ?? fm.members),
				frontmatter: fm,
			});
			continue;
		}

		// concept (default branch — absent/other `kind`, per the spec's discriminator).
		result.concepts.push({
			kind: 'concept',
			path: file.path,
			curie,
			title: asString(fm.title),
			aliases: asStringArray(fm.aliases),
			tags,
			parent: Array.isArray(fm.parent) ? asStringArray(fm.parent) : asString(fm.parent),
			parent_curie: asString(fm.parent_curie),
			children: asStringArray(fm.children),
			frontmatter: fm,
		});
	}

	// Slice 2 of the mapping table form. A table-form set has no notes, so the
	// walk above cannot see it; its rows join `crosswalkEdges` through the one
	// shared adapter and the same field mapping as an edge note, so every
	// exporter treats a table set exactly as it treats the same rows as notes.
	// A table that would not read, or has any bad row, is skipped whole, with its
	// errors as the reason.
	for (const table of await snapshot.tables(root)) {
		if (!reads(importSetIdOf(table.header.crosswalker_provenance), 'table')) {
			result.skipped.push({ path: table.path, reason: blockedSets.has(importSetIdOf(table.header.crosswalker_provenance) ?? '') ? blockedReason : 'mapping set is being converted; its notes are read instead' });
			continue;
		}
		// Row errors skip the table whole too: exporting the surviving rows would
		// ship a partial set that reads as complete.
		const problems = [...table.errors, ...table.rowErrors];
		if (problems.length) {
			result.skipped.push({ path: table.path, reason: problems.join(' ') });
			continue;
		}
		for (const record of iterateTableEdges(table)) {
			if (++visited % 128 === 0) await yieldToHost();
			const curie = asString(record.frontmatter.curie);
			if (!curie) {
				result.skipped.push({ path: record.source_path, reason: 'mapping table row has no derivable `curie` (its header records no usable import set)' });
				continue;
			}
			const edge = crosswalkEdgeRowOf(record.source_path, curie, record.frontmatter);
			if ('reason' in edge) result.skipped.push(edge);
			else result.crosswalkEdges.push(edge);
		}
	}
	result.crosswalkEdges.sort((a, b) => a.path.localeCompare(b.path));

	return result;
}

/**
 * One crosswalk edge from its frontmatter, whether it came from a note or a
 * mapping table row. One mapping for both sources, so the two storage forms
 * cannot drift into exporting different rows.
 */
function crosswalkEdgeRowOf(path: string, curie: string, fm: Record<string, unknown>): CrosswalkEdgeRow | SkippedNote {
	const subject_id = asString(fm.subject_id);
	const predicate_id = asString(fm.predicate_id);
	const object_id = asString(fm.object_id);
	let predicateModifier: '' | 'NOT';
	try {
		predicateModifier = readStoredPredicateModifier(fm);
	} catch (error) {
		return {
			path,
			reason: error instanceof Error ? error.message : 'invalid explicit predicate_modifier',
		};
	}
	if (!subject_id || !predicate_id || !object_id) {
		return {
			path,
			reason: 'crosswalk edge missing one of subject_id/predicate_id/object_id',
		};
	}
	return {
		kind: 'crosswalk-edge',
		path,
		curie,
		subject_id,
		predicate_id,
		object_id,
		mapping_set_id:
			typeof fm.mapping_set_id === 'string'
				? normalizeMappingSetId(fm.mapping_set_id) || undefined
				: undefined,
		predicate_modifier: predicateModifier || undefined,
		match_type: asString(fm.match_type),
		match_confidence: asNumber(fm.match_confidence),
		mapping_justification: asString(fm.mapping_justification),
		mapping_provider: asString(fm.mapping_provider),
		mapping_date: asString(fm.mapping_date),
		creator_id: asString(fm.creator_id),
		review_status: asString(fm.review_status),
		tags: asStringArray(fm.tags),
		frontmatter: fm,
	};
}
