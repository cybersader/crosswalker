/**
 * removed-reviews.ts — companion file preserving reviewed mapping table rows
 * that leave the source on refresh.
 *
 * Ownership comes from the recorded `import_set` header, never the file path.
 * The file uses a distinct suffix (`.removed-reviews.tsv`) and distinct format
 * (`crosswalker-removed-reviews-v1`) so no mapping table reader, exporter,
 * index, graph, review view or package classifier treats its rows as active
 * mappings.
 */

import Papa from 'papaparse';
import { TFile, normalizePath, type App } from 'obsidian';
import { recordVaultOutput } from '../audit/execution/vault-output';
import type { ExecutionRecorder } from '../audit/execution';
import { replaceIfUnchanged } from '../generation/existing-note';
import { createFolderEnsurer } from '../generation/generation-engine';
import { normalizeMappingSetId } from '../utils/mapping-provenance';
import {
	MAPPING_TABLE_COLUMNS,
	parseMappingTableRowCells,
	serializeMappingTableRowCells,
	type MappingTableRow,
} from './mapping-table';
import { MAPPING_TABLE_SUFFIX, type MappingTableFile } from './mapping-table-reader';
import { REVIEW_COLUMNS, refreshContentKey } from './mapping-table-writer';
import { hasMappingReview } from './mapping-review-refresh';

export const REMOVED_REVIEWS_SUFFIX = '.removed-reviews.tsv';
export const REMOVED_REVIEWS_FORMAT = 'crosswalker-removed-reviews-v1';

export const REMOVED_REVIEWS_COLUMNS = [
	...MAPPING_TABLE_COLUMNS,
	'removed_on',
	'removed_from',
] as const;

const HEADER_KEYS = [
	'crosswalker_format',
	'import_set',
	'mapping_set_id',
	'source_framework',
	'target_framework',
] as const;

const REQUIRED_COLUMNS = [
	'row_id',
	'subject_id',
	'predicate_id',
	'object_id',
	'removed_on',
	'removed_from',
] as const;

export interface RemovedReviewsHeader {
	crosswalker_format: typeof REMOVED_REVIEWS_FORMAT;
	import_set: string;
	mapping_set_id?: string;
	source_framework?: string;
	target_framework?: string;
}

export interface RemovedReviewEntry extends MappingTableRow {
	/** Local calendar date (YYYY-MM-DD) when the row left the table. */
	removed_on: string;
	/** Release id (with version if declared) or source the row left from. */
	removed_from: string;
}

export interface ParsedRemovedReviews {
	header: RemovedReviewsHeader;
	entries: RemovedReviewEntry[];
	errors: string[];
}

export function removedReviewsPathFor(tablePath: string): string {
	const normalized = normalizePath(tablePath);
	const stem = normalized.endsWith(MAPPING_TABLE_SUFFIX)
		? normalized.slice(0, -MAPPING_TABLE_SUFFIX.length)
		: normalized.replace(/\.tsv$/i, '');
	return `${stem}${REMOVED_REVIEWS_SUFFIX}`;
}

/** True when a row holds work a person recorded: a non-proposed review status, reviewer, notes, or custom fields. */
export function hasPersonWork(row: MappingTableRow): boolean {
	if (hasMappingReview(row.review_status)) return true;
	if (typeof row.reviewer === 'string' && row.reviewer.trim() !== '') return true;
	if (row.notes && Object.values(row.notes).some((value) => typeof value === 'string' && value.trim() !== '')) return true;
	if (row.extra && Object.keys(row.extra).length > 0) return true;
	return false;
}

/** Release or source label recorded in `removed_from` when a row leaves the table. */
export function removedFromLabel(existing: MappingTableFile, row: MappingTableRow): string {
	const setId = normalizeMappingSetId(row.mapping_set_id) || normalizeMappingSetId(existing.header.mapping_set_id);
	const release = existing.header.mapping_set;
	const version = release && typeof release.mapping_set_version === 'string' && release.mapping_set_version.trim()
		? release.mapping_set_version.trim()
		: '';
	if (setId) return version ? `${setId} (${version})` : setId;
	const sourceRef = existing.header.crosswalker_provenance?.source_ref;
	if (sourceRef && typeof sourceRef === 'object' && typeof (sourceRef as Record<string, unknown>).file === 'string') {
		const file = ((sourceRef as Record<string, unknown>).file as string).trim();
		if (file) return file;
	}
	return existing.path;
}

export function serializeRemovedReviews(header: RemovedReviewsHeader, entries: readonly RemovedReviewEntry[]): string {
	const lines = HEADER_KEYS.flatMap((key) => {
		const value = header[key];
		return value === undefined ? [] : [`# ${key}: ${JSON.stringify(value)}`];
	});
	const records = entries.map((entry) => ({
		...serializeMappingTableRowCells(entry),
		removed_on: entry.removed_on,
		removed_from: entry.removed_from,
	}));
	const body = records.length
		? Papa.unparse(records, { columns: [...REMOVED_REVIEWS_COLUMNS], delimiter: '\t', newline: '\n' })
		: REMOVED_REVIEWS_COLUMNS.join('\t');
	return `${lines.join('\n')}\n${body}\n`;
}

export function parseRemovedReviews(text: string, expectedImportSetId: string, path: string): ParsedRemovedReviews {
	// People open this file in a spreadsheet, which may save Windows line endings.
	const tsv = text.replace(/\r\n/g, '\n');
	const errors: string[] = [];
	const header: RemovedReviewsHeader = { crosswalker_format: REMOVED_REVIEWS_FORMAT, import_set: '' };
	let offset = 0;
	let lineNumber = 0;
	let formatSeen = false;
	while (tsv.startsWith('# ', offset)) {
		const end = tsv.indexOf('\n', offset);
		const line = tsv.slice(offset, end === -1 ? undefined : end).replace(/\r$/, '');
		lineNumber++;
		const match = /^# ([a-z_]+): (.*)$/.exec(line);
		if (match && (HEADER_KEYS as readonly string[]).includes(match[1])) {
			try {
				const value: unknown = JSON.parse(match[2]);
				if (typeof value !== 'string') throw new Error('expected a JSON-quoted string');
				if (match[1] === 'crosswalker_format') {
					formatSeen = value === REMOVED_REVIEWS_FORMAT;
				} else {
					(header as unknown as Record<string, unknown>)[match[1]] = value;
				}
			} catch {
				errors.push(`Removed reviews file ${path} has an invalid header ${match[1]} on line ${lineNumber}. Fix or move that file, then run the import again.`);
			}
		}
		offset = end === -1 ? tsv.length : end + 1;
	}
	if (!formatSeen) {
		errors.push(`${path} is not a Crosswalker removed reviews file. Rename or move that file, then run the import again.`);
	}
	const recordedSet = header.import_set.trim();
	if (!recordedSet) {
		errors.push(`Removed reviews file ${path} does not record an import set id, so Crosswalker cannot confirm who owns it. Fix or move that file, then run the import again.`);
	} else if (recordedSet !== expectedImportSetId) {
		errors.push(`Removed reviews file ${path} belongs to import set ${recordedSet}, not ${expectedImportSetId}. Rename or move that file, then run the import again.`);
	}
	if (errors.length) return { header, entries: [], errors };

	const body = tsv.slice(offset);
	const parsed = Papa.parse<Record<string, string>>(body, {
		header: true,
		delimiter: '\t',
		newline: '\n',
		skipEmptyLines: true,
	});
	const columns = parsed.meta.fields ?? [];
	for (const key of REQUIRED_COLUMNS) {
		if (!columns.includes(key)) {
			errors.push(`Removed reviews file ${path} is missing required column ${key}. Fix or move that file, then run the import again.`);
		}
	}
	for (const problem of parsed.errors) {
		errors.push(`Removed reviews file ${path} could not be parsed near row ${(problem.row ?? 0) + 1}: ${problem.message}. Fix or move that file, then run the import again.`);
	}
	if (errors.length) return { header, entries: [], errors };

	const entries: RemovedReviewEntry[] = [];
	for (const [index, record] of parsed.data.entries()) {
		const rowNumber = index + 1;
		const parsedRow = parseMappingTableRowCells(record, rowNumber);
		if (parsedRow.errors.length || !parsedRow.row) {
			errors.push(`Removed reviews file ${path} has an unreadable row on line ${rowNumber}: ${parsedRow.errors[0]}. Fix or move that file, then run the import again.`);
			continue;
		}
		const removedOn = typeof record.removed_on === 'string' ? record.removed_on.trim() : '';
		const removedFrom = typeof record.removed_from === 'string' ? record.removed_from.trim() : '';
		if (!removedOn || !removedFrom) {
			errors.push(`Removed reviews file ${path} is missing removed_on or removed_from on row ${rowNumber}. Fix or move that file, then run the import again.`);
			continue;
		}
		entries.push({ ...parsedRow.row, removed_on: removedOn, removed_from: removedFrom });
	}
	if (errors.length) return { header, entries: [], errors };
	return { header, entries, errors: [] };
}

function canonicalValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalValue);
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.keys(value as Record<string, unknown>)
				.sort((a, b) => a.localeCompare(b))
				.map((key) => [key, canonicalValue((value as Record<string, unknown>)[key])]),
		);
	}
	return value;
}

/** Canonical dedup key for an entry: identical claim, review work, and origin never duplicate. */
export function removedReviewIdentityKey(entry: RemovedReviewEntry): string {
	return JSON.stringify(canonicalValue({
		subject_id: entry.subject_id,
		predicate_id: entry.predicate_id,
		object_id: entry.object_id,
		sssom_predicate: entry.sssom_predicate ?? '',
		predicate_modifier: entry.predicate_modifier ?? '',
		mapping_justification: entry.mapping_justification ?? '',
		confidence: entry.confidence ?? '',
		subject_label: entry.subject_label ?? '',
		object_label: entry.object_label ?? '',
		subject_note: entry.subject_note ?? '',
		object_note: entry.object_note ?? '',
		mapping_provider: entry.mapping_provider ?? '',
		mapping_set_id: entry.mapping_set_id ?? '',
		review_status: entry.review_status ?? '',
		reviewer: entry.reviewer ?? '',
		notes: entry.notes ?? {},
		extra: entry.extra ?? {},
		removed_from: entry.removed_from,
	}));
}

export function sortRemovedCandidates<T extends MappingTableRow>(rows: readonly T[]): T[] {
	return [...rows].sort((a, b) =>
		a.subject_id.localeCompare(b.subject_id)
		|| a.object_id.localeCompare(b.object_id)
		|| a.predicate_id.localeCompare(b.predicate_id)
		|| a.row_id.localeCompare(b.row_id),
	);
}

const reviewWorkKey = (row: MappingTableRow): string =>
	JSON.stringify(canonicalValue([row.review_status ?? '', row.reviewer ?? '', row.notes ?? {}, row.extra ?? {}]));

/**
 * What the file already says about rows of a refresh, for claims that carry the
 * same evidence. `earlier` rows have an entry, so a decision made since must be
 * recorded beside it when they leave, or the older one would come back alone.
 * `settled` entries repeat what an active row holds: a cleanup that failed.
 */
export function compareRemovedReviews(rows: readonly MappingTableRow[], entries: readonly RemovedReviewEntry[], rowSetId?: string, entrySetId?: string): { earlier: Set<MappingTableRow>; settled: number[] } {
	const byClaim = new Map<string, Set<string>>();
	const claims = new Set(entries.map((entry) => refreshContentKey(entry, entrySetId)));
	const earlier = new Set<MappingTableRow>();
	if (claims.size) for (const row of rows) {
		const key = refreshContentKey(row, rowSetId);
		if (!claims.has(key)) continue;
		earlier.add(row);
		if (hasPersonWork(row)) byClaim.set(key, (byClaim.get(key) ?? new Set()).add(reviewWorkKey(row)));
	}
	return { earlier, settled: entries.flatMap((entry, index) => byClaim.get(refreshContentKey(entry, entrySetId))?.has(reviewWorkKey(entry)) ? [index] : []) };
}

/** Claims for which the file holds different decisions. None is restored until a person settles it, so name them. */
export function conflictingReviewsSummary(rows: readonly MappingTableRow[], entries: readonly RemovedReviewEntry[], path: string, rowSetId?: string, entrySetId?: string): string[] {
	const work = new Map<string, Set<string>>();
	for (const entry of entries) {
		const key = refreshContentKey(entry, entrySetId);
		work.set(key, (work.get(key) ?? new Set()).add(reviewWorkKey(entry)));
	}
	const unsettled = rows.filter((row) => (work.get(refreshContentKey(row, rowSetId))?.size ?? 0) > 1);
	if (!unsettled.length) return [];
	const named = unsettled.slice(0, 3).map((row) => `${row.subject_id} to ${row.object_id}`).join(', ');
	const more = unsettled.length > 3 ? ` and ${unsettled.length - 3} more` : '';
	return [`${path} holds more than one decision for ${unsettled.length === 1 ? '1 mapping' : `${unsettled.length} mappings`}: ${named}${more}. Crosswalker does not restore any of them by itself. Delete the lines that no longer apply, and review the mapping again if it is in the table.`];
}

/**
 * Take back only the entries one refresh added, whatever else changed in the
 * file since. Throws when that cannot be done.
 */
export async function takeBackRemovedReviews(app: App, path: string, before: RemovedReviewsHeader | undefined, importSetId: string, added: readonly RemovedReviewEntry[], recorder?: ExecutionRecorder): Promise<void> {
	const current = await readRemovedReviewsFile(app, path, importSetId);
	if ('error' in current) throw new Error(current.error);
	const mine = new Set(added.map(removedReviewIdentityKey));
	const others = current.entries.filter((entry) => !mine.has(removedReviewIdentityKey(entry)));
	if (current.exists && others.length < current.entries.length) await writeRemovedReviewsFile(app, path, before ?? current.header, others, recorder, current.text);
}

/** Append new entries to earlier ones without losing or duplicating identical entries. */
export function appendRemovedReviews(
	existing: readonly RemovedReviewEntry[],
	incoming: readonly RemovedReviewEntry[],
): { entries: RemovedReviewEntry[]; added: RemovedReviewEntry[] } {
	const seen = new Set(existing.map(removedReviewIdentityKey));
	const ordered = [...incoming].sort((a, b) =>
		a.subject_id.localeCompare(b.subject_id)
		|| a.object_id.localeCompare(b.object_id)
		|| a.predicate_id.localeCompare(b.predicate_id)
		|| a.row_id.localeCompare(b.row_id)
		|| removedReviewIdentityKey(a).localeCompare(removedReviewIdentityKey(b)),
	);
	const added: RemovedReviewEntry[] = [];
	for (const entry of ordered) {
		const key = removedReviewIdentityKey(entry);
		if (seen.has(key)) continue;
		seen.add(key);
		added.push(entry);
	}
	return { entries: [...existing, ...added], added };
}

/**
 * Restore reviews for returning claims using only the strictest (`content`)
 * level of `matchRefreshRows`, unique matches only, and only for incoming rows
 * that matched nothing in the current table.
 */
export function restoreRemovedReviews(
	rows: MappingTableRow[],
	unmatchedIncomingIds: ReadonlySet<string>,
	droppedRows: readonly MappingTableRow[],
	companionEntries: readonly RemovedReviewEntry[],
	options: { nextSetId?: string; existingSetId?: string; companionSetId?: string } = {},
): {
	rows: MappingTableRow[];
	restoredCount: number;
	restoredReviewsCarried: number;
	restoredCompanionIndices: Set<number>;
} {
	if (!unmatchedIncomingIds.size || !companionEntries.length) {
		return { rows, restoredCount: 0, restoredReviewsCarried: 0, restoredCompanionIndices: new Set() };
	}
	const ambiguousDroppedKeys = new Set(droppedRows.map((row) => refreshContentKey(row, options.existingSetId)));
	const incomingByKey = new Map<string, MappingTableRow[]>();
	for (const row of rows) {
		if (!unmatchedIncomingIds.has(row.row_id)) continue;
		const key = refreshContentKey(row, options.nextSetId);
		const bucket = incomingByKey.get(key);
		if (bucket) bucket.push(row);
		else incomingByKey.set(key, [row]);
	}
	const companionByKey = new Map<string, Array<{ index: number; entry: RemovedReviewEntry }>>();
	companionEntries.forEach((entry, index) => {
		const key = refreshContentKey(entry, options.companionSetId ?? options.existingSetId);
		const bucket = companionByKey.get(key);
		if (bucket) bucket.push({ index, entry });
		else companionByKey.set(key, [{ index, entry }]);
	});

	const restoredByRowId = new Map<string, RemovedReviewEntry>();
	const restoredCompanionIndices = new Set<number>();
	for (const [key, incomingBucket] of incomingByKey) {
		if (incomingBucket.length !== 1) continue;
		if (ambiguousDroppedKeys.has(key)) continue;
		const companionBucket = companionByKey.get(key);
		if (!companionBucket || companionBucket.length !== 1) continue;
		restoredByRowId.set(incomingBucket[0].row_id, companionBucket[0].entry);
		restoredCompanionIndices.add(companionBucket[0].index);
	}
	if (!restoredByRowId.size) {
		return { rows, restoredCount: 0, restoredReviewsCarried: 0, restoredCompanionIndices };
	}

	let restoredReviewsCarried = 0;
	const updatedRows = rows.map((row) => {
		const entry = restoredByRowId.get(row.row_id);
		if (!entry) return row;
		const merged: MappingTableRow = { ...row };
		if (entry.extra) merged.extra = { ...row.extra, ...entry.extra };
		for (const column of REVIEW_COLUMNS) delete merged[column];
		if (entry.review_status !== undefined) merged.review_status = entry.review_status;
		if (entry.reviewer !== undefined) merged.reviewer = entry.reviewer;
		if (entry.notes !== undefined) merged.notes = { ...entry.notes };
		if (REVIEW_COLUMNS.some((column) => entry[column] !== undefined)) restoredReviewsCarried++;
		return merged;
	});
	return {
		rows: updatedRows,
		restoredCount: restoredByRowId.size,
		restoredReviewsCarried,
		restoredCompanionIndices,
	};
}

export type ReadRemovedReviewsOutcome =
	| { exists: false; entries: [] }
	| { exists: true; header: RemovedReviewsHeader; entries: RemovedReviewEntry[]; text: string }
	| { error: string };

export async function readRemovedReviewsFile(
	app: App,
	path: string,
	expectedImportSetId: string,
): Promise<ReadRemovedReviewsOutcome> {
	const normalized = normalizePath(path);
	const existing = app.vault.getAbstractFileByPath(normalized);
	if (!existing) return { exists: false, entries: [] };
	if (!(existing instanceof TFile)) {
		return { error: `Could not use removed reviews file ${normalized} because a folder already exists there. Rename or move that folder, then run the import again.` };
	}
	let content: string;
	try {
		content = await app.vault.read(existing);
	} catch {
		return { error: `Could not read removed reviews file ${normalized}. Check that the file is readable and not open in another program, then run the import again.` };
	}
	const parsed = parseRemovedReviews(content, expectedImportSetId, normalized);
	if (parsed.errors.length) return { error: parsed.errors[0] };
	return { exists: true, header: parsed.header, entries: parsed.entries, text: content };
}

function parentOf(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === -1 ? '' : path.slice(0, slash);
}

/**
 * Write the companion file and read it back byte-for-byte before returning. An
 * existing file is replaced only if it still holds `expected`, the text the
 * entries were worked out from. Returns the new text.
 */
export async function writeRemovedReviewsFile(
	app: App,
	path: string,
	header: RemovedReviewsHeader,
	entries: readonly RemovedReviewEntry[],
	recorder?: ExecutionRecorder,
	expected = '',
): Promise<string> {
	const normalized = normalizePath(path);
	const content = serializeRemovedReviews(header, entries);
	const existing = app.vault.getAbstractFileByPath(normalized);
	if (!existing && expected) await replaceIfUnchanged(app, null, normalized, expected, content);
	const parent = parentOf(normalized);
	if (parent) await createFolderEnsurer(app)(parent);
	if (existing && !(existing instanceof TFile)) {
		throw new Error(`Could not write removed reviews file ${normalized} because a folder already exists there. Rename or move that folder, then run the import again.`);
	}
	let file: TFile;
	let created: boolean;
	let previousBytes: Uint8Array | undefined;
	if (existing) {
		if (recorder) previousBytes = new Uint8Array(await app.vault.readBinary(existing));
		await replaceIfUnchanged(app, existing, normalized, expected, content);
		file = existing;
		created = false;
	} else {
		file = await app.vault.create(normalized, content);
		created = true;
	}
	if (recorder) {
		await recordVaultOutput(app, recorder, { path: normalized, action: created ? 'created' : 'updated', previousBytes, kind: 'removed-reviews' }, content);
		return content;
	}
	let readBack: string | undefined;
	try {
		readBack = await app.vault.read(file);
	} catch {
		readBack = undefined;
	}
	if (readBack !== content) {
		throw new Error(`Could not verify the removed reviews file after writing ${normalized}. Check the folder is writable and not synced by another tool, then run the import again.`);
	}
	return content;
}

/** Name the kept mappings, up to three of them, the file and the next step. A kept row may hold only notes or fields. */
export function keptReviewsSummary(kept: readonly Pick<MappingTableRow, 'subject_id' | 'object_id'>[], companionPath: string): string[] {
	if (kept.length === 0) return [];
	const examples = kept.slice(0, 3).map((row) => `${row.subject_id} to ${row.object_id}`).join(', ');
	const more = kept.length > 3 ? ` and ${kept.length - 3} more` : '';
	const [what, them] = kept.length === 1 ? ['1 mapping you worked on is', 'it'] : [`${kept.length} mappings you worked on are`, 'them'];
	return [`${what} no longer in the source. Crosswalker kept ${them}, with your reviews, notes and fields, in ${companionPath}: ${examples}${more}. If a control was renumbered, review the new mapping and copy anything you still need.`];
}

/** An approval that reappears must never do so silently. */
export function restoredReviewsSummary(count: number): string[] {
	if (!count) return [];
	return [count === 1
		? '1 mapping you worked on is in the source again, unchanged. Crosswalker restored your earlier review, notes and fields.'
		: `${count} mappings you worked on are in the source again, unchanged. Crosswalker restored your earlier reviews, notes and fields.`];
}
