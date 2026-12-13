/**
 * mapping-table-writer.ts — write one table-form mapping set to the vault.
 *
 * Slice 3 of the mapping table form (2026-09-30). The only writer of a
 * `*.mapping-table.tsv`: the SSSOM importer's table branch builds a plan and
 * hands it here. A refresh preserves local fields and resets decisions on changed
 * relationships (`mergeReviewColumns`).
 *
 * Durability: a write is `vault.create` or `vault.modify`, then a read-back
 * compared byte for byte. Temp-and-rename is deliberately not used here: it is
 * reserved for the conversion job, where interruption is the normal case. A
 * table that fails verification is still discovered (slice 2) and is repaired
 * by the next refresh, and the thrown error tells the user so.
 */

import { TFile, normalizePath, type App } from 'obsidian';
import { createFolderEnsurer } from '../generation/generation-engine';
import { serializeMappingTable, type MappingTableHeader, type MappingTableRow } from './mapping-table';
import { normalizeMappingSetId } from '../utils/mapping-provenance';
import { hasMappingReview, recordReviewReset, resetReviewNotes, sameRelationship, type MappingReviewResets } from './mapping-review-refresh';
import { MAPPING_TABLE_SUFFIX } from './mapping-table-reader';

export interface MappingTableWritePlan {
	/** `<folder>/<stem>.mapping-table.tsv` */
	path: string;
	/** `crosswalker_provenance` set, `import_set` equal to its block's id. */
	header: MappingTableHeader;
	/** Ids already assigned (`assignMappingRowIds`). */
	rows: MappingTableRow[];
}

/** Custom fields are preserved separately and do not count as reviews. */
const REVIEW_COLUMNS = ['review_status', 'reviewer', 'notes'] as const;

/** A source may supply a custom value as a column or inside a JSON cell.
 * Only compare names; source metadata cannot inject review or identity keys. */
function incomingKeys(row: MappingTableRow, source?: Record<string, unknown>): Set<string> {
	const keys = new Set([...Object.keys(row.extra ?? {}), ...Object.keys(source ?? {})]);
	if (typeof source?.crosswalker_extra === 'string') {
		try {
			const extra: unknown = JSON.parse(source.crosswalker_extra);
			if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
				for (const key of Object.keys(extra)) keys.add(key);
			}
		} catch { /* A non-JSON source column supplies no nested keys. */ }
	}
	return keys;
}

function slugStem(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Where a new set's table goes: the same folder its notes would have used, so
 * the set's recorded `destination` still names where it lives. The stem is the
 * slug of `<source>-to-<target>` when both frameworks are known, else
 * `mappings`.
 *
 * `importSetId` qualifies the stem (`<stem>.<import-set-id>`). The caller asks
 * for it only when the default path is already taken by a file that is not
 * this set's table.
 */
export function mappingTablePath(folder: string, sourceFramework?: string, targetFramework?: string, importSetId?: string): string {
	const source = sourceFramework?.trim();
	const target = targetFramework?.trim();
	const pairStem = (source && target ? slugStem(`${source}-to-${target}`) : '') || 'mappings';
	const qualifier = importSetId?.trim() ? slugStem(importSetId) : '';
	const stem = qualifier ? `${pairStem}.${qualifier}` : pairStem;
	const base = (folder ?? '').trim() ? normalizePath(folder) : '';
	return base ? `${base}/${stem}${MAPPING_TABLE_SUFFIX}` : `${stem}${MAPPING_TABLE_SUFFIX}`;
}

/** A changed predicate or negation changes row_id. Reserve exact matches
 * first, then pair only a single unmatched old and new claim in the same
 * direction and release. Never assign a decision by input order. */
function matchRefreshRows(next: MappingTableRow[], existing: MappingTableRow[], defaultSetId?: string) {
	const pair = (row: MappingTableRow) => JSON.stringify([
		normalizeMappingSetId(row.mapping_set_id) || normalizeMappingSetId(defaultSetId), row.subject_id, row.object_id,
	]);
	const remaining = new Map(existing.map(row => [row.row_id, row]));
	const matches = new Map<string, MappingTableRow>();
	const unmatched = new Map<string, MappingTableRow | null>();
	for (const row of next) {
		const exact = remaining.get(row.row_id);
		const key = pair(row);
		if (exact && pair(exact) === key) {
			matches.set(row.row_id, exact);
			remaining.delete(row.row_id);
		} else unmatched.set(key, unmatched.has(key) ? null : row);
	}
	const old = new Map<string, MappingTableRow | null>();
	for (const row of remaining.values()) {
		const key = pair(row);
		old.set(key, old.has(key) ? null : row);
	}
	for (const [key, row] of unmatched) {
		const previous = old.get(key);
		if (!row || !previous) continue;
		if (sameRelationship(row, previous)) continue;
		matches.set(row.row_id, previous);
		remaining.delete(previous.row_id);
	}
	return { matches, remaining };
}

/** Managed columns come from the source. Carry user properties separately
 * from active reviews so resets and removals never count as reviews carried. */
export function mergeReviewColumns(
	next: MappingTableRow[],
	existing: MappingTableRow[],
	// Original columns, in the same order as assignMappingRowIds returns. Only
	// check for conflicts: arbitrary source columns must not become vault properties.
	sourceRows: readonly Record<string, unknown>[] = [],
	defaultSetId?: string,
) {
	const { matches, remaining } = matchRefreshRows(next, existing, defaultSetId);
	const resets: MappingReviewResets = { count: 0, examples: [] };
	let carried = 0;
	let extraCollisions = 0;
	const rows = next.map((row, index) => {
		const previous = matches.get(row.row_id);
		if (!previous) return row;
		const merged: MappingTableRow = { ...row };
		if (previous.extra) {
			merged.extra = { ...row.extra, ...previous.extra };
			const supplied = incomingKeys(row, sourceRows[index]);
			for (const key of Object.keys(previous.extra)) if (supplied.has(key)) extraCollisions++;
		}
		for (const column of REVIEW_COLUMNS) delete merged[column];
		const notes = resetReviewNotes({
			...previous, review_date: previous.extra?.review_date, review_notes: previous.notes?.review_notes,
		}, row);
		if (notes !== undefined) {
			merged.review_status = 'proposed';
			merged.notes = { ...previous.notes, review_notes: notes };
			if (merged.extra) delete merged.extra.review_date;
			recordReviewReset(resets, `${row.subject_id} to ${row.object_id}`);
			return merged;
		}
		if (previous.review_status !== undefined) merged.review_status = previous.review_status;
		if (previous.reviewer !== undefined) merged.reviewer = previous.reviewer;
		if (previous.notes !== undefined) merged.notes = { ...previous.notes };
		if (REVIEW_COLUMNS.some((column) => previous[column] !== undefined)) carried++;
		return merged;
	});
	let reviewsDropped = 0;
	for (const row of remaining.values()) if (hasMappingReview(row.review_status)) reviewsDropped++;
	return { rows, carried, dropped: remaining.size, reviewsDropped, extraCollisions, resets };
}

/** UTF-8 byte length without TextEncoder, which some test runtimes lack. */
function utf8Length(text: string): number {
	let bytes = 0;
	for (const char of text) {
		const code = char.codePointAt(0)!;
		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
	}
	return bytes;
}

function parentOf(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === -1 ? '' : path.slice(0, slash);
}

/**
 * Serialize and write one mapping table, then read it back and compare.
 *
 * Failure mode prevented: a sync tool (or any other writer) rewriting the file
 * while Crosswalker writes it, leaving a table that does not hold what the
 * import reported. The read-back mismatch is thrown, never swallowed, so a
 * half-written file is never reported as a success.
 */
export async function writeMappingTable(app: App, plan: MappingTableWritePlan): Promise<{ bytes: number; created: boolean }> {
	const path = normalizePath(plan.path);
	const content = serializeMappingTable(plan.header, plan.rows);
	const parent = parentOf(path);
	if (parent) await createFolderEnsurer(app)(parent);
	const existing = app.vault.getAbstractFileByPath(path);
	if (existing && !(existing instanceof TFile)) {
		throw new Error(`Could not write the mapping table because a folder already exists at ${path}. Rename or move that folder, then run the import again.`);
	}
	let file: TFile;
	let created: boolean;
	if (existing) {
		await app.vault.modify(existing, content);
		file = existing;
		created = false;
	} else {
		file = await app.vault.create(path, content);
		created = true;
	}
	let readBack: string | undefined;
	try {
		readBack = await app.vault.read(file);
	} catch {
		readBack = undefined;
	}
	if (readBack !== content) {
		throw new Error(`Could not verify the mapping table after writing ${path}. Check the folder is writable and not synced by another tool, then run the import again.`);
	}
	return { bytes: utf8Length(content), created };
}
