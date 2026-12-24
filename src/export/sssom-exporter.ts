/**
 * sssom-exporter.ts — v0.1.7 exporters: crosswalk-edge notes → SSSOM TSV.
 *
 * The write half of the round-trip whose read half is src/import/
 * sssom-importer.ts + src/import/sssom-parser.ts. Column set and header-block
 * shape mirror what `parseSssomTsv` consumes (required subject_id/predicate_id/
 * object_id; optional subject_label/object_label/mapping_justification/
 * confidence) and what `detectOntologyPair` reads back out of the header
 * (`subject_source`/`object_source`) — see tools/fixtures/realistic/*.sssom.tsv
 * for the canonical shape this mirrors.
 *
 * User-facing surfaces call this the "crosswalk mapping file" (ui-lexicon
 * convention, .claude/CLAUDE.md operational rules) — "SSSOM" is internal
 * vocabulary and must not leak into command names or notices.
 *
 * Known lossy fields (round-trip is NOT byte-identical — documented per the
 * v0.1.7 milestone's "document any legitimately-lossy fields loudly" note):
 *
 *   - `mapping_date`: importSssom's synthetic recipe (src/import/
 *     sssom-importer.ts's buildSyntheticRecipe) never writes mapping_date
 *     into the note's managed frontmatter, even though it flows through the
 *     row scope as a set-level default. A folder populated by an SSSOM
 *     import therefore has NO mapping_date to read back — this exporter
 *     omits the `# mapping_date:` header line unless the caller supplies one
 *     explicitly via `options.mappingDate`. tools/crosswalk-from-olir.ts's
 *     notes don't carry it either. Fixing this is an importer change, not an
 *     exporter one — flagged here rather than silently fabricating a date.
 *
 *   - `match_type` (the legacy exact/close/broad/narrow/related qualifier
 *     column): also never written to note frontmatter by importSssom's
 *     synthetic recipe (the template has no `match_type` field), so it is
 *     unrecoverable from the vault. `vault-reader.ts`'s `CrosswalkEdgeRow`
 *     surfaces `match_type` when a note DOES carry it (Tier 1 schema allows
 *     it via `additionalProperties`), but nothing in the current import path
 *     ever populates it.
 *
 *   - `predicate_id` (SSSOM/SKOS): the note's own `predicate_id` field is
 *     STRM, not SSSOM (see spec/tier1.schema.json's `crosswalk_edge_
 *     frontmatter.predicate_id` enum + sssom-importer.ts's SKOS_TO_STRM
 *     normalization). This exporter prefers the note's `sssom_predicate`
 *     field (both importSssom's synthetic recipe AND tools/crosswalk-
 *     from-olir.ts write it — the one field name both producers agree on)
 *     only if it still means the stored relationship. Otherwise use the
 *     importer’s inverse and report the stale spelling.
 *     `no_relationship` and its negation are omitted with distinct reasons.
 *
 *   - Release lineage (`superseded_by` / `supersedes`) is REFUSED, not
 *     translated. SKOS has no replacement property, and the fallback path here
 *     would have labelled a withdrawal record `skos:relatedMatch`. Those rows
 *     are excluded and counted in `skipped`.
 *
 *   - Attribution: `mapping_set_id` belongs to the release, not a row.
 *     Refuse conflicting ids rather than reinterpreting them as entity
 *     references. Mixed providers travel in a populated row column.
 *
 *   - Release record (v0.1.7 Track 3, 2026-10-03). When the exported import
 *     set holds a release record (src/mappings/mapping-set.ts), the header is
 *     written from that record on the standard SSSOM header keys only (M3):
 *     nothing is inferred from rows, and the mode() promotion above applies
 *     only to sets without a record, with `release_record: 'derived'` in the
 *     result so the caller can say so. Digests are not exported; a re-import
 *     recomputes them, and equality is the round-trip proof
 *     (tests/mapping-set-roundtrip.test.ts). Slice 2 (S6): the membership
 *     fingerprint is recomputed over the rows actually exported; when it
 *     differs from the record's (a subfolder holding part of a set), the
 *     header is still written from the record and the result says
 *     `recorded-partial` (src/export/exported-set-record.ts).
 */

import { finish, finishCooperatively } from '../utils/cooperative';
import { ExportSnapshot } from './export-snapshot';
import { sortMappingRows, unparseBatches } from './unparse-batches';
import type { App } from 'obsidian';
import { readVaultTree, type CrosswalkEdgeRow, type SkippedNote } from './vault-reader';
import { normalizePredicate, strmToSkos } from '../import/sssom-importer';
import type { CrosswalkPredicate } from '../import/mapping/types';
import { normalizeMappingSetId } from '../utils/mapping-provenance';
import { normalizeCurieMap, type MappingSetAssertionFacts, type MappingSetRecord } from '../mappings/mapping-set';
import {
	edgeAttribution,
	edgeConfidence,
	edgeMembershipFacts,
	edgeModifier,
	partialExportLine,
	readImportSetId,
	recordOfExportedSet,
	releaseRecordBatches,
	rowSetIdConflict,
	type ReleaseRecordState,
} from './exported-set-record';
import {
	LINEAGE_NOT_REPRESENTABLE_REASON,
	isLineagePredicate,
} from '../tier2/predicate-characteristics';
import { DOUBLE_NEGATIVE_REASON, explainSkippedNotes, MappingOmissions, MISSING_ENDPOINT_REASON, NO_RELATIONSHIP_REASON } from './mapping-skip-reasons';
import { OmittedFields, omissionLines, type ExportOmissions } from './omitted-fields';
import { plural } from '../utils/plural';

export const SSSOM_COLUMNS = [
	'subject_id',
	'predicate_id',
	'object_id',
	'predicate_modifier',
	'mapping_justification',
	'confidence',
	'subject_label',
	'object_label',
] as const;

export interface SssomExportOptions {
	/** Override the header's `curie_map` (omitted unless declared on the release record or supplied here — never fabricated). */
	curieMap?: Record<string, string>;
	/** Override the header's `mapping_provider` (default: mode across exported rows). */
	mappingProvider?: string;
	/** Supply a header `mapping_set_id` consistent with the exported rows. */
	mappingSetId?: string;
	/** Override the header's `license` URI (omitted unless present on the release record or supplied here — never fabricated). */
	license?: string;
	/** Header's `mapping_date` — omitted entirely unless supplied (see module doc comment; not recoverable from the vault). */
	mappingDate?: string;
	/** Override the header's `subject_source` (default: mode of `source_framework` frontmatter field, else the subject CURIE prefix). */
	subjectSource?: string;
	/** Override the header's `object_source` (default: mode of `target_framework` frontmatter field, else the object CURIE prefix). */
	objectSource?: string;
	/**
	 * The exported set's release record. When present the header is written
	 * from it (M3 keys only) and nothing is inferred from rows; the explicit
	 * overrides above still win for the keys they name.
	 */
	record?: MappingSetRecord;
}

/**
 * Where the header's release metadata came from: the set's release record
 * (`recorded-partial` when the export holds only part of it, S6), or inferred
 * from rows (M5).
 */
export type ReleaseRecordSource = ReleaseRecordState;

export type SssomConformanceWarningCode =
	| 'missing_mapping_set_id'
	| 'invalid_mapping_set_id'
	| 'missing_license'
	| 'invalid_license'
	| 'invalid_mapping_provider'
	| 'invalid_mapping_date'
	| 'missing_mapping_justification'
	| 'invalid_mapping_justification'
	| 'out_of_range_confidence';

export interface SssomConformanceWarning {
	code: SssomConformanceWarningCode;
	field: 'mapping_set_id' | 'license' | 'mapping_provider' | 'mapping_date' | 'mapping_justification' | 'confidence';
	message: string;
	/** Paths of affected notes, for row-level omissions/warnings. */
	paths?: string[];
}

export interface SssomExportResult {
	record?: MappingSetRecord;
	tsv: string;
	rowCount: number;
	skipped: SkippedNote[];
	skipReasons: string[];
	/** Unapproved mappings the file holds, and field groups it does not. */
	omissions: ExportOmissions;
	/** What the person exporting should read, including `skipReasons`. Empty when there is nothing to say. */
	leftOut?: string[];
	/**
	 * Explicit SSSOM 1.0 conformance warnings/omissions when required metadata
	 * (`mapping_set_id`, `license`) or row values (`mapping_justification`,
	 * in-range `confidence`) are missing or non-conformant. Missing values are
	 * never fabricated. Also warns when an old spelling contradicts the stored relationship.
	 */
	warnings: string[];
	/** Machine-readable conformance warnings, excluding stale spelling notices. */
	conformanceWarnings: SssomConformanceWarning[];
	release_record: ReleaseRecordSource;
	/** The record's mapping count, when the export carries a record. */
	recordedCount?: number;
}

/**
 * The export's one line about where its release metadata came from (M5, S6),
 * shown in the export notice. Plain words only: "release record", never the
 * file format's own vocabulary. A partial export names how many of the
 * recorded mappings it holds.
 */
export function releaseRecordLine(source: ReleaseRecordSource, counts?: { exported: number; recorded: number }): string {
	if (source === 'recorded-partial') {
		return counts ? partialExportLine(counts.exported, counts.recorded) : 'Release record: recorded, but this export holds only part of the set.';
	}
	return source === 'recorded'
		? 'Release record: recorded.'
		: 'Release record: derived from rows (no release record). Import the set again to record one.';
}

/**
 * Double-quoted YAML scalar for one header value. Escapes backslashes and
 * double quotes so external YAML/SSSOM parsers accept the embedded metadata
 * block, and collapses embedded line breaks to spaces. `parseSssomTsv` strips
 * quotes and unescapes `\"` / `\\`, so values round-trip unchanged.
 */
function yamlQuoted(value: string): string {
	return `"${value.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** One header line in the embedded YAML metadata block. */
function headerLine(key: string, value: string): string {
	return `# ${key}: ${yamlQuoted(value)}`;
}

/**
 * Check whether a value is a valid URI (`scheme://...` or `urn:<nid>:<nss>`),
 * as required by SSSOM 1.0 for `mapping_set_id` and `license`.
 */
function isValidSssomUri(value: string): boolean {
	if (!value || /\s/.test(value)) return false;
	if (!/^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|urn:[A-Za-z0-9][A-Za-z0-9-]{0,31}:\S+)$/i.test(value)) {
		return false;
	}
	try {
		new URL(value);
		return true;
	} catch {
		return false;
	}
}

const SSSOM_1_0_JUSTIFICATION_PATTERN =
	/^semapv:(MappingReview|ManualMappingCuration|LogicalReasoning|LexicalMatching|CompositeMatching|UnspecifiedMatching|SemanticSimilarityThresholdMatching|LexicalSimilarityThresholdMatching|MappingChaining)$/;

/** Check whether a value is one of the SSSOM 1.0 SEMAPV matching-process terms. */
function isValidSssom10Justification(value: string): boolean {
	return SSSOM_1_0_JUSTIFICATION_PATTERN.test(value);
}

/** Check whether a value is a valid ISO 8601 calendar date (`YYYY-MM-DD`), as required by SSSOM 1.0 `mapping_date`. */
function isValidIsoDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function appendCurieMapLines(lines: string[], curieMap: Record<string, string> | undefined): void {
	const normalized = normalizeCurieMap(curieMap);
	if (!normalized) return;
	lines.push('# curie_map:');
	for (const [prefix, uri] of Object.entries(normalized)) {
		lines.push(`#   ${prefix}: ${yamlQuoted(uri)}`);
	}
}

/** The standard SSSOM header lines (M3) of a release record, in SSSOM's own order. */
export function recordHeaderLines(record: Omit<MappingSetRecord, 'importSetId'>, options: SssomExportOptions = {}): string[] {
	const lines: string[] = [];
	const add = (key: string, value: string | undefined) => { if (value) lines.push(headerLine(key, value)); };
	appendCurieMapLines(lines, options.curieMap === undefined ? record.curie_map : options.curieMap);
	add('mapping_set_id', options.mappingSetId === undefined ? record.mapping_set_id : normalizeMappingSetId(options.mappingSetId) || undefined);
	add('mapping_set_version', record.mapping_set_version);
	add('mapping_set_title', record.mapping_set_title);
	add('mapping_set_description', record.mapping_set_description);
	add('license', options.license === undefined ? asOptionalString(record.license?.trim()) : asOptionalString(options.license.trim()));
	add('mapping_provider', options.mappingProvider ?? record.mapping_provider);
	add('mapping_date', options.mappingDate ?? record.mapping_date);
	if (record.creator_id?.length) {
		lines.push('# creator_id:');
		for (const creator of record.creator_id) lines.push(`#   - ${yamlQuoted(creator)}`);
	}
	add('subject_source', options.subjectSource ?? record.subject_source);
	add('subject_source_version', record.subject_source_version);
	add('object_source', options.objectSource ?? record.object_source);
	add('object_source_version', record.object_source_version);
	return lines;
}

function asOptionalString(v: unknown): string | undefined {
	return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function curiePrefix(curie: string): string {
	const idx = curie.indexOf(':');
	return idx === -1 ? curie : curie.slice(0, idx);
}


/** Most frequent non-empty value across a multiset; undefined if none. Ties break on first-seen (stable, deterministic given sorted input). */
function mode(counts: Map<string, number>): string | undefined {
	let best: string | undefined;
	let bestCount = 0;
	for (const [value, count] of counts) {
		if (count > bestCount) {
			best = value;
			bestCount = count;
		}
	}
	return best;
}

function tally(counts: Map<string, number>, value: string | undefined): void {
	if (!value) return;
	counts.set(value, (counts.get(value) ?? 0) + 1);
}

/**
 * Serialize a set of crosswalk-edge rows (already read from the vault, or
 * hand-assembled for a test) into an SSSOM TSV string. Pure — no vault I/O.
 * Rows are re-sorted by path first so output is deterministic regardless of
 * caller-supplied order.
 */
export function crosswalkEdgesToSssomTsv(
	edges: CrosswalkEdgeRow[],
	options: SssomExportOptions = {},
): SssomExportResult {
	return finish(serialize(edges, options));
}

function* serialize(edges: CrosswalkEdgeRow[], options: SssomExportOptions): Generator<void, SssomExportResult> {
	const omissions = new MappingOmissions();
	const { skipped } = omissions;
	const omittedFields = new OmittedFields({ carried: options.record });
	let staleSpellings = 0;
	const rows: Record<string, string>[] = [];
	const providerCounts = new Map<string, number>();
	const setIds = new Set<string>();
	/** Distinct import sets seen across the exported rows; >1 means coexisting releases. */
	const importSetCounts = new Map<string, number>();
	const subjectSourceCounts = new Map<string, number>();
	const objectSourceCounts = new Map<string, number>();
	/** Membership facts of the rows actually exported, for the partial-export guard (S6). */
	const exportedFacts: MappingSetAssertionFacts[] = [];
	const missingJustificationPaths: string[] = [];
	const invalidJustificationPaths: string[] = [];
	const outOfRangeConfidencePaths: string[] = [];

	const sorted = [...edges].sort((a, b) => a.path.localeCompare(b.path));
	let visited = 0;
	for (const edge of sorted) {
		if (++visited % 128 === 0) yield;
		omittedFields.add(edge);
		if (!edge.subject_id || !edge.object_id) {
			omissions.skip(edge, MISSING_ENDPOINT_REASON);
			continue;
		}
		const fm = edge.frontmatter;
		const predicateModifier = edgeModifier(edge, omissions);
		if (predicateModifier === null) continue;
		// The typed importer accepts the bare internal verb, but SSSOM TSV requires
		// a CURIE. Neither relatedMatch nor its negation says “no relationship”.
		// A stale spelling must not override the stored claim either.
		if (edge.predicate_id === 'no_relationship') {
			omissions.skip(edge, predicateModifier === 'NOT' ? DOUBLE_NEGATIVE_REASON : NO_RELATIONSHIP_REASON);
			continue;
		}
		if (isLineagePredicate(edge.predicate_id)) {
			omissions.skip(edge, LINEAGE_NOT_REPRESENTABLE_REASON);
			continue;
		}
		// Properties edits can leave the original spelling behind. Test it with
		// the same normalization (including the unknown-term rule) as import.
		const original = asOptionalString(fm.sssom_predicate)?.trim();
		const matches = original && normalizePredicate(original).strm === edge.predicate_id;
		if (original && !matches) staleSpellings++;
		const sssomPredicate = matches ? original : strmToSkos(edge.predicate_id as CrosswalkPredicate);
		const confidence = edgeConfidence(edge);
		let confidenceCell = '';
		if (confidence !== undefined) {
			if (confidence < 0 || confidence > 1) {
				outOfRangeConfidencePaths.push(edge.path);
			} else {
				confidenceCell = String(confidence);
			}
		}
		const justification = edge.mapping_justification?.trim() ?? '';
		if (!justification) {
			missingJustificationPaths.push(edge.path);
		} else if (!isValidSssom10Justification(justification)) {
			invalidJustificationPaths.push(edge.path);
		}

		// SSSOM 1.0 PredicateModifierEnum uses PascalCase "Not" (internal Tier 1 storage uses "NOT").
		const sssomPredicateModifier = predicateModifier === 'NOT' ? 'Not' : '';
		const { provider, setId } = edgeAttribution(edge);
		rows.push({
			mapping_provider: provider,
			subject_id: edge.subject_id,
			predicate_id: sssomPredicate,
			object_id: edge.object_id,
			predicate_modifier: sssomPredicateModifier,
			mapping_justification: justification,
			confidence: confidenceCell,
			subject_label: asOptionalString(fm.subject_label) ?? '',
			object_label: asOptionalString(fm.object_label) ?? '',
		});

		omittedFields.addExported(edge);
		exportedFacts.push(edgeMembershipFacts(edge, predicateModifier));
		tally(providerCounts, provider);
		if (setId) setIds.add(setId);
		tally(importSetCounts, readImportSetId(fm));
		tally(subjectSourceCounts, asOptionalString(fm.source_framework) ?? curiePrefix(edge.subject_id));
		tally(objectSourceCounts, asOptionalString(fm.target_framework) ?? curiePrefix(edge.object_id));
	}

	// Refuse to conflate coexisting releases. Release isolation lets two versions of
	// the same framework live side by side in one folder tree; exporting both into a
	// single file stamps one header over rows that came from two different releases,
	// producing an artifact that misrepresents its own contents while looking correct.
	// The header would silently take whichever release contributed more rows.
	//
	// Check local ownership separately: even agreeing mapping_set_id values
	// cannot authorize merging two import sets.
	const distinctImportSets = [...importSetCounts.keys()].sort();
	if (distinctImportSets.length > 1) {
		throw new Error(
			`Refusing to export ${distinctImportSets.length} coexisting releases into one SSSOM `
			+ `file (import sets: ${distinctImportSets.join(', ')}). Each release is a separate `
			+ `mapping set. Export one at a time by scoping to a single import set.`,
		);
	}

	let headerLines: string[];
	let effectiveMappingSetId: string | undefined;
	let effectiveLicense: string | undefined;
	let effectiveMappingProvider: string | undefined;
	let effectiveMappingDate: string | undefined;
	if (options.record) {
		effectiveMappingSetId = options.mappingSetId === undefined
			? options.record.mapping_set_id
			: normalizeMappingSetId(options.mappingSetId) || undefined;
		effectiveLicense = options.license === undefined
			? asOptionalString(options.record.license?.trim())
			: asOptionalString(options.license.trim());
		effectiveMappingProvider = asOptionalString((options.mappingProvider ?? options.record.mapping_provider)?.trim());
		effectiveMappingDate = asOptionalString((options.mappingDate ?? options.record.mapping_date)?.trim());
		headerLines = recordHeaderLines(options.record, options);
	} else {
		// No release record (a set imported before records existed, or rows that
		// belong to no import set): infer from rows, and say so in the result.
		const subjectSource = options.subjectSource ?? mode(subjectSourceCounts);
		const objectSource = options.objectSource ?? mode(objectSourceCounts);
		const mappingProvider = options.mappingProvider ?? mode(providerCounts);
		effectiveMappingSetId = options.mappingSetId === undefined
			? [...setIds][0]
			: normalizeMappingSetId(options.mappingSetId) || undefined;
		effectiveLicense = asOptionalString(options.license?.trim());
		effectiveMappingProvider = asOptionalString(mappingProvider?.trim());
		effectiveMappingDate = asOptionalString(options.mappingDate?.trim());
		headerLines = [];
		appendCurieMapLines(headerLines, options.curieMap);
		if (effectiveMappingSetId) headerLines.push(headerLine('mapping_set_id', effectiveMappingSetId));
		if (effectiveLicense) headerLines.push(headerLine('license', effectiveLicense));
		if (mappingProvider) headerLines.push(headerLine('mapping_provider', mappingProvider));
		if (options.mappingDate) headerLines.push(headerLine('mapping_date', options.mappingDate));
		if (subjectSource) headerLines.push(headerLine('subject_source', subjectSource));
		if (objectSource) headerLines.push(headerLine('object_source', objectSource));
	}

	const conformanceWarnings: SssomConformanceWarning[] = [];
	if (rows.length > 0) {
		if (!effectiveMappingSetId) {
			conformanceWarnings.push({
				code: 'missing_mapping_set_id',
				field: 'mapping_set_id',
				message: 'Omitted required mapping_set_id header: no release record or mapping declares one (none was fabricated).',
			});
		} else if (!isValidSssomUri(effectiveMappingSetId)) {
			conformanceWarnings.push({
				code: 'invalid_mapping_set_id',
				field: 'mapping_set_id',
				message: `Header mapping_set_id "${effectiveMappingSetId}" is not a valid URI (expected e.g. https://... or urn:...).`,
			});
		}
		if (!effectiveLicense) {
			conformanceWarnings.push({
				code: 'missing_license',
				field: 'license',
				message: 'Omitted required license header: no license is recorded for this set (none was fabricated).',
			});
		} else if (!isValidSssomUri(effectiveLicense)) {
			conformanceWarnings.push({
				code: 'invalid_license',
				field: 'license',
				message: `Header license "${effectiveLicense}" is not a valid URI (expected a license URI such as https://...).`,
			});
		}
		if (effectiveMappingProvider && !isValidSssomUri(effectiveMappingProvider)) {
			conformanceWarnings.push({
				code: 'invalid_mapping_provider',
				field: 'mapping_provider',
				message: `Header mapping_provider "${effectiveMappingProvider}" is not a valid URI (SSSOM 1.0 requires a URI such as https://...).`,
			});
		}
		if (effectiveMappingDate && !isValidIsoDate(effectiveMappingDate)) {
			conformanceWarnings.push({
				code: 'invalid_mapping_date',
				field: 'mapping_date',
				message: `Header mapping_date "${effectiveMappingDate}" is not an ISO 8601 date (expected YYYY-MM-DD).`,
			});
		}
		if (missingJustificationPaths.length > 0) {
			conformanceWarnings.push({
				code: 'missing_mapping_justification',
				field: 'mapping_justification',
				message: `${plural(missingJustificationPaths.length, 'mapping row')} omitted required mapping_justification (left blank rather than fabricated).`,
				paths: missingJustificationPaths,
			});
		}
		if (invalidJustificationPaths.length > 0) {
			conformanceWarnings.push({
				code: 'invalid_mapping_justification',
				field: 'mapping_justification',
				message: `${plural(invalidJustificationPaths.length, 'mapping row')} had a mapping_justification outside the SSSOM 1.0 semapv vocabulary (expected e.g. semapv:ManualMappingCuration).`,
				paths: invalidJustificationPaths,
			});
		}
		if (outOfRangeConfidencePaths.length > 0) {
			conformanceWarnings.push({
				code: 'out_of_range_confidence',
				field: 'confidence',
				message: `${plural(outOfRangeConfidencePaths.length, 'mapping row')} had an out-of-range confidence (expected 0 to 1; left blank rather than fabricated).`,
				paths: outOfRangeConfidencePaths,
			});
		}
	}

	const conflict = rowSetIdConflict(setIds, effectiveMappingSetId ?? '');
	if (conflict) throw new Error(conflict);

	// SSSOM TSV does not propagate the header to blank cells in a populated
	// column. Write every known provider when any row differs from the header.
	const columns: string[] = [...SSSOM_COLUMNS];
	if (providerCounts.size > 1 || (providerCounts.size && !providerCounts.has(effectiveMappingProvider ?? ''))) {
		columns.push('mapping_provider');
		for (const row of rows) {
			if (++visited % 128 === 0) yield;
			row.mapping_provider ||= effectiveMappingProvider ?? '';
		}
	}
	sortMappingRows(rows, columns);
	const body = yield* unparseBatches(rows, columns, '\t');
	const tsv = headerLines.length > 0 ? `${headerLines.join('\n')}\n${body}\n` : `${body}\n`;

	const warnings = conformanceWarnings.map((warning) => warning.message);
	if (staleSpellings) warnings.push(`Used the stored relationship for ${plural(staleSpellings, 'mapping')}. The original spelling was not used because it no longer matches. Check the relationship before sharing.`);
	return {
		tsv,
		rowCount: rows.length,
		skipped,
		skipReasons: omissions.messages(),
		omissions: omittedFields.result(),
		warnings,
		conformanceWarnings,
		// S6: recomputed over the rows written, never assumed from the record.
		release_record: yield* releaseRecordBatches(options.record, exportedFacts),
		...(options.record ? { recordedCount: options.record.assertion_count } : {}),
	};
}

/**
 * Walk `rootPath` and export every crosswalk-edge note found under it as an
 * SSSOM TSV. The header comes from the exported set's release record when it
 * has one (M5), else from the rows.
 */
export async function exportFolderAsSssomTsv(
	app: App,
	rootPath: string,
	options: SssomExportOptions = {},
): Promise<SssomExportResult> {
	const snapshot = new ExportSnapshot(app);
	const tree = await readVaultTree(app, rootPath, { snapshot });
	const record = options.record ?? await recordOfExportedSet(app, tree.crosswalkEdges, snapshot);
	const result = await finishCooperatively(serialize(tree.crosswalkEdges, record ? { ...options, record } : options));
	if (record) result.record = record;
	result.skipped.push(...tree.skipped);
	result.skipReasons.push(...explainSkippedNotes(tree.skipped));
	result.leftOut = omissionLines(result.omissions, rootPath, result.skipReasons);
	return result;
}
