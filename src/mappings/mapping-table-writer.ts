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

import { recordVaultOutput } from '../audit/execution/vault-output';
import type { ExecutionRecorder } from '../audit/execution';
import { TFile, normalizePath, type App } from 'obsidian';
import { createFolderEnsurer } from '../generation/generation-engine';
import { replaceIfUnchanged } from '../generation/existing-note';
import { OCCURRENCE_KEY_FIELDS, serializeMappingTable, type MappingTableHeader, type MappingTableRow } from './mapping-table';
import { normalizeMappingSetId } from '../utils/mapping-provenance';
import { hasMappingReview, recordReviewReset, resetReviewNotes, type MappingReviewResets } from './mapping-review-refresh';
import { mappingEvidence } from './mapping-set';
import { MAPPING_TABLE_SUFFIX } from './mapping-table-reader';

export interface MappingTableWritePlan {
	/** `<folder>/<stem>.mapping-table.tsv` */
	path: string;
	/** `crosswalker_provenance` set, `import_set` equal to its block's id. */
	header: MappingTableHeader;
	/** Ids already assigned (`assignMappingRowIds`). */
	rows: MappingTableRow[];
	/** The table's text this plan was worked out from. Required to replace a table a person may be editing. */
	expected?: string;
}

/** Custom fields are preserved separately and do not count as reviews. */
export const REVIEW_COLUMNS = ['review_status', 'reviewer', 'notes'] as const;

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

/** Equal-sized groups with identical claim and evidence, both in id order.
 * Reserve unchanged source facts (including labels) before filling the gaps
 * in id order. A label edit can otherwise swap two decisions. */
function alignCopies(old: MappingTableRow[], incoming: MappingTableRow[]): MappingTableRow[] {
	const facts = (row: MappingTableRow) => JSON.stringify(OCCURRENCE_KEY_FIELDS.map(field => row[field]));
	const copies = new Map<string, MappingTableRow[]>();
	for (const row of [...old].reverse()) {
		const key = facts(row);
		const group = copies.get(key);
		if (group) group.push(row);
		else copies.set(key, [row]);
	}
	const exact = incoming.map(row => copies.get(facts(row))?.pop());
	const used = new Set(exact);
	const rest = old.filter(row => !used.has(row));
	let i = 0;
	return exact.map(row => row ?? rest[i++]);
}

/** Strictest refresh matching key (`content` level): release, endpoints, relationship, negation, and all evidence. */
export function refreshContentKey(row: MappingTableRow, defaultSetId?: string): string {
	const fallback = normalizeMappingSetId(defaultSetId);
	const [why, confidence, provider] = mappingEvidence(row);
	return JSON.stringify([
		normalizeMappingSetId(row.mapping_set_id) || fallback,
		row.subject_id,
		row.object_id,
		row.predicate_id,
		row.predicate_modifier === 'NOT' ? 'NOT' : '',
		why,
		provider,
		confidence,
	]);
}

/** A row id is an address in one snapshot, not proof of continuity. Reserve
 * exact claims and evidence first, then relax confidence, provider and finally
 * justification for unique matches. Last, a single old
 * and new row for a directed pair can be compared for a relationship reset. */
export function matchRefreshRows(next: MappingTableRow[], existing: MappingTableRow[], defaultSetId?: string) {
	const fallback = normalizeMappingSetId(defaultSetId);
	const remaining = new Map(existing.map(row => [row.row_id, row]));
	const matches = new Map<string, MappingTableRow>();
	const unmatched = new Map(next.map(row => [row.row_id, row]));
	const byId = (a: MappingTableRow, b: MappingTableRow) => a.row_id.localeCompare(b.row_id);

	for (const level of ['content', 'provider', 'justification', 'relationship', 'pair'] as const) {
		if (!unmatched.size || !remaining.size) break;
		const groups = new Map<string, { old: MappingTableRow[]; incoming: MappingTableRow[] }>();
		function group(row: MappingTableRow) {
			let key: string;
			if (level === 'content') {
				key = refreshContentKey(row, fallback);
			} else {
				const fields = [normalizeMappingSetId(row.mapping_set_id) || fallback, row.subject_id, row.object_id];
				if (level !== 'pair') fields.push(row.predicate_id, row.predicate_modifier === 'NOT' ? 'NOT' : '');
				if (level !== 'pair' && level !== 'relationship') {
					const [why, , provider] = mappingEvidence(row);
					fields.push(why);
					if (level !== 'justification') fields.push(provider);
				}
				key = JSON.stringify(fields);
			}
			let bucket = groups.get(key);
			if (!bucket) {
				bucket = { old: [], incoming: [] };
				groups.set(key, bucket);
			}
			return bucket;
		}
		for (const row of remaining.values()) group(row).old.push(row);
		for (const row of unmatched.values()) group(row).incoming.push(row);
		for (const { old, incoming } of groups.values()) {
			if (old.length !== incoming.length) continue;
			if (old.length > 1 && level !== 'content') continue;
			const previous = old.length === 1 ? old : alignCopies(old.sort(byId), incoming.sort(byId));
			incoming.forEach((row, i) => {
				matches.set(row.row_id, previous[i]);
				remaining.delete(previous[i].row_id);
				unmatched.delete(row.row_id);
			});
		}
	}
	return { matches, remaining };
}

/** Managed columns come from the source. Carry user properties separately
 * from active reviews so resets and removals never count as reviews carried. */
export function mergeReviewColumns(
	next: MappingTableRow[],
	existing: MappingTableRow[],
	runStartedAt: number,
	defaultSetId?: string,
) {
	const { matches, remaining } = matchRefreshRows(next, existing, defaultSetId);
	const resets: MappingReviewResets = { count: 0, examples: [] };
	let carried = 0;
	const rows = next.map((row) => {
		const previous = matches.get(row.row_id);
		if (!previous) return row;
		const merged: MappingTableRow = { ...row };
		if (previous.extra) merged.extra = { ...row.extra, ...previous.extra };
		for (const column of REVIEW_COLUMNS) delete merged[column];
		const notes = resetReviewNotes({
			...previous, review_date: previous.extra?.review_date, review_notes: previous.notes?.review_notes,
		}, row, runStartedAt);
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
	const droppedRows = [...remaining.values()];
	const unmatchedIncomingIds = new Set(next.filter((row) => !matches.has(row.row_id)).map((row) => row.row_id));
	for (const row of droppedRows) if (hasMappingReview(row.review_status)) reviewsDropped++;
	return { rows, carried, dropped: remaining.size, reviewsDropped, resets, droppedRows, unmatchedIncomingIds };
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
export async function writeMappingTable(app: App, plan: MappingTableWritePlan, recorder?: ExecutionRecorder): Promise<{ bytes: number; created: boolean }> {
	const path = normalizePath(plan.path);
	const content = serializeMappingTable(plan.header, plan.rows);
	const existing = app.vault.getAbstractFileByPath(path);
	if (!existing && plan.expected !== undefined) await replaceIfUnchanged(app, null, path, plan.expected, content);
	const parent = parentOf(path);
	if (parent) await createFolderEnsurer(app)(parent);
	if (existing && !(existing instanceof TFile)) {
		throw new Error(`Could not write the mapping table because a folder already exists at ${path}. Rename or move that folder, then run the import again.`);
	}
	let file: TFile;
	let created: boolean;
	let previousBytes: Uint8Array | undefined;
	if (existing) {
		if (recorder) previousBytes = new Uint8Array(await app.vault.readBinary(existing));
		if (plan.expected === undefined) await app.vault.modify(existing, content);
		else await replaceIfUnchanged(app, existing, path, plan.expected, content);
		file = existing;
		created = false;
	} else {
		file = await app.vault.create(path, content);
		created = true;
	}
	if (recorder) {
		await recordVaultOutput(app, recorder, { path, action: created ? 'created' : 'updated', previousBytes, kind: 'mapping-table' }, content);
		return { bytes: utf8Length(content), created };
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
