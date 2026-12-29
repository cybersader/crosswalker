/**
 * strm-tsv-exporter.ts — v0.1.7 exporters: crosswalk-edge notes → STRM-shaped
 * TSV (the NIST IR 8278A r1 OLIR template's column shape).
 *
 * The reverse direction of tools/crosswalk-from-olir.ts, which reads an OLIR
 * workbook's `Focal Document Element` / `Reference Document Element` /
 * `Relationship` / `Strength of Relationship (Optional)` columns and produces
 * crosswalk-edge notes (via the OLIR → SKOS → STRM predicate chain documented
 * there). This exporter runs that chain in reverse: STRM predicate_id on the
 * note → OLIR "Relationship" label in the TSV, so a vault populated by
 * crosswalk-from-olir.ts (or by SSSOM import, which also normalizes to STRM)
 * can be handed back to someone who only speaks the OLIR/STRM TSV format —
 * Excel-friendly, no SSSOM/SKOS vocabulary in the output.
 *
 * Column set precedent: tools/crosswalk-from-olir.ts's `readOlir()` (the
 * ONLY existing STRM/OLIR-shaped I/O in this codebase) reads `Focal Document
 * Element`, `Reference Document Element`, `Relationship`, and `Strength of
 * Relationship (Optional)` as configurable column names defaulting to those
 * exact NIST IR 8278A r1 template labels. This exporter emits the same
 * labels (plus `Focal Document` / `Reference Document` / `Rationale`, also
 * standard OLIR template columns) so a round-trip through
 * `crosswalk-from-olir.ts --source <this-output>` is at least column-name
 * compatible (full byte-identical round-trip isn't claimed — OLIR
 * `Strength of Relationship` is a 0-10 integer scale and `match_confidence`
 * is 0-1, so the conversion is a lossy `Math.round(confidence * 10)`, same
 * as the forward direction's `n / 10` normalization).
 *
 * Refused, not coerced: the release-lineage predicates (`superseded_by` /
 * `supersedes`) are not set-theoretic relations at all, so there is no OLIR
 * Relationship that states them even approximately. They are excluded and
 * counted in `skipped`. This matters more than it looks: STRM_TO_OLIR is a
 * `Record<string, string>`, so its `??` fallback compiles cleanly and would
 * have exported a withdrawal record as the auditor-facing claim "these two
 * controls intersect" with nothing in the type checker to catch it.
 *
 * Known lossy field: `is_approximate_to` (STRM) has no OLIR relationship
 * equivalent — OLIR's five types are Subset / Superset / Equal / Intersects /
 * Not Related (see docs/.../reference/registry/olir.mdx), with no "close but
 * not equal" concept. Falls back to "intersects with", documented below.
 *
 * Release file (v0.1.7 Track 3 slice 2, ruling S1). The TSV stays the seven
 * template columns and nothing else, so it opens cleanly in a spreadsheet.
 * When the exported set has a release record, the caller writes a companion
 * `<same stem>.mapping-set.json` beside it: the stored record (digests
 * included) plus `format` and `typed_table`. `src/import/strm-importer.ts`
 * reads it back. A set without a record gets no companion. The membership
 * fingerprint is recomputed over the rows written (S6): explicit negations
 * (`predicate_modifier: NOT`) and lineage rows are skipped above, so a set
 * holding any of them always exports `recorded-partial`.
 */

import { finish, finishCooperatively } from '../utils/cooperative';
import { explainSkippedNotes, MappingOmissions, MISSING_ENDPOINT_REASON, TYPED_NEGATION_REASON } from './mapping-skip-reasons';
import { OmittedFields, omissionLines, type ExportOmissions } from './omitted-fields';
import { ExportSnapshot } from './export-snapshot';
import { sortMappingRows, unparseBatches } from './unparse-batches';
import type { App } from 'obsidian';
import { readVaultTree, type CrosswalkEdgeRow, type SkippedNote } from './vault-reader';
import {
	LINEAGE_NOT_REPRESENTABLE_REASON,
	isLineagePredicate,
} from '../tier2/predicate-characteristics';
import { storedMappingSet, type MappingSetAssertionFacts, type MappingSetRecord } from '../mappings/mapping-set';
import { normalizePredicate } from '../import/sssom-importer';
import {
	edgeAttribution,
	edgeConfidence,
	edgeMembershipFacts,
	edgeModifier,
	recordOfExportedSet,
	releaseRecordBatches,
	rowSetIdConflict,
	type ReleaseRecordState,
} from './exported-set-record';

/**
 * STRM predicate_id → OLIR "Relationship" label. Reverse of the OLIR_TO_SKOS
 * ∘ SKOS_TO_STRM composition in tools/crosswalk-from-olir.ts:
 *   equal → is_equivalent_to        (reverse: is_equivalent_to → equal)
 *   subset of → is_narrower_than    (reverse: is_narrower_than → subset of)
 *   superset of → is_broader_than   (reverse: is_broader_than → superset of)
 *   intersects with → intersects_with (reverse: intersects_with → intersects with)
 * `is_approximate_to` and `no_relationship` have no forward-direction OLIR
 * source in that tool (they only arise from SSSOM's closeMatch and STRM's
 * own explicit "no_relationship", respectively) — both fall back per OLIR's
 * closest available type, documented lossy.
 */
export const STRM_TO_OLIR: Readonly<Record<string, string>> = {
	is_equivalent_to: 'equal',
	is_narrower_than: 'subset of',
	is_broader_than: 'superset of',
	intersects_with: 'intersects with',
	is_approximate_to: 'intersects with', // lossy: OLIR has no "close match" relationship type
	no_relationship: 'not related',
};

export const STRM_COLUMNS = [
	'Focal Document',
	'Focal Document Element',
	'Reference Document',
	'Reference Document Element',
	'Relationship',
	'Strength of Relationship (Optional)',
	'Rationale',
] as const;

/** Only these expected refusals are safe to show instead of a generic read error. */
export class TypedTableSourceConflict extends Error {}

export interface StrmExportOptions {
	/** The exported set's release record, written as the companion release file (S1). */
	record?: MappingSetRecord;
}

export interface StrmExportResult {
	tsv: string;
	rowCount: number;
	skipped: SkippedNote[];
	skipReasons?: string[];
	/** Unapproved mappings the file holds, and field groups it does not. */
	omissions?: ExportOmissions;
	/** What the person exporting should read, including `skipReasons`. Empty when there is nothing to say. */
	leftOut?: string[];
	/** Absent only from hand-built results (test seams); read as `derived`. */
	release_record?: ReleaseRecordState;
	/** The release record the companion file carries; absent when the set has none. */
	record?: MappingSetRecord;
}

/** The `format` value of a typed mapping table's release file. */
export const STRM_RELEASE_FILE_FORMAT = 'crosswalker-mapping-set-v1';

/** The release file beside a typed mapping table: `<same stem>.mapping-set.json` (S1). */
export function releaseFilePathFor(tsvPath: string): string {
	return `${tsvPath.replace(/\.tsv$/i, '')}.mapping-set.json`;
}

/**
 * The release file's text: the stored record (exactly what a mapping table's
 * `mapping_set` header key holds, digests included) with `format` and
 * `typed_table` (the table's file name) first. Deterministic.
 */
export function strmReleaseFileContent(record: MappingSetRecord, typedTableBasename: string): string {
	const content = { format: STRM_RELEASE_FILE_FORMAT, typed_table: typedTableBasename, ...storedMappingSet(record) };
	return `${JSON.stringify(content, null, '\t')}\n`;
}

function localOf(curie: string): string {
	const idx = curie.indexOf(':');
	return idx === -1 ? curie : curie.slice(idx + 1);
}

function curiePrefix(curie: string): string {
	const idx = curie.indexOf(':');
	return idx === -1 ? curie : curie.slice(0, idx);
}

/**
 * Convert a 0-1 confidence value to an integer on OLIR's 0-10 strength scale.
 * Finite values outside [0, 1] are clamped to [0, 10] so emitted rows stay
 * valid for `strm-importer.ts` (which rejects any strength outside 0..10).
 */
function confidenceToOlirStrength(confidence: number | undefined): { strength: string; rounded: boolean } {
	if (confidence === undefined || !Number.isFinite(confidence)) return { strength: '', rounded: false };
	const clamped = Math.min(10, Math.max(0, Math.round(confidence * 10)));
	const normalized = clamped === 0 ? 0 : clamped;
	return { strength: String(normalized), rounded: Math.abs(normalized / 10 - confidence) > 1e-9 };
}

function hasUnknownOriginalPredicate(edge: CrosswalkEdgeRow): boolean {
	const raw = edge.frontmatter.sssom_predicate;
	if (typeof raw !== 'string') return false;
	const original = raw.trim();
	if (!original) return false;
	const normalized = normalizePredicate(original);
	return Boolean(normalized.warning) && normalized.strm === edge.predicate_id;
}

/**
 * Serialize a set of crosswalk-edge rows into an OLIR/STRM-shaped TSV.
 * Pure — no vault I/O. Rows re-sorted by path first for determinism.
 */
export function crosswalkEdgesToStrmTsv(edges: CrosswalkEdgeRow[], options: StrmExportOptions = {}): StrmExportResult {
	return finish(serialize(edges, options));
}

function* serialize(edges: CrosswalkEdgeRow[], options: StrmExportOptions): Generator<void, StrmExportResult> {
	const omissions = new MappingOmissions();
	const { skipped } = omissions;
	const omittedFields = new OmittedFields({ carried: options.record, also: ['labels'] });
	const rows: Record<string, string>[] = [];
	const exportedFacts: MappingSetAssertionFacts[] = [];
	const subjects = new Set<string>();
	const objects = new Set<string>();
	const providers = new Set<string>();
	const setIds = new Set<string>();

	const sorted = [...edges].sort((a, b) => a.path.localeCompare(b.path));
	let visited = 0;
	for (const edge of sorted) {
		if (++visited % 128 === 0) yield;
		omittedFields.add(edge);
		if (!edge.subject_id || !edge.object_id) {
			omissions.skip(edge, MISSING_ENDPOINT_REASON);
			continue;
		}
		const modifier = edgeModifier(edge, omissions);
		if (modifier === null) continue;
		if (modifier === 'NOT') {
			omissions.skip(edge, TYPED_NEGATION_REASON);
			continue;
		}
		if (isLineagePredicate(edge.predicate_id)) {
			// Deliberately BEFORE the STRM_TO_OLIR lookup. Falling through would
			// hit the `??` default and publish a lineage record as a set-theoretic
			// overlap claim (see the module comment).
			omissions.skip(edge, LINEAGE_NOT_REPRESENTABLE_REASON);
			continue;
		}
		const knownPredicate = Object.prototype.hasOwnProperty.call(STRM_TO_OLIR, edge.predicate_id);
		const relationship = knownPredicate ? STRM_TO_OLIR[edge.predicate_id] : 'intersects with';
		// Read like the crosswalk mapping file export does (slice 2): older notes
		// from that importer store confidence as text `sssom_confidence`, and
		// reading only `match_confidence` exported their strength as empty.
		const confidence = edgeConfidence(edge);
		const { strength, rounded } = confidenceToOlirStrength(confidence);
		if (edge.predicate_id === 'is_approximate_to') omittedFields.addConversion('approximate_to_overlap');
		if (rounded) omittedFields.addConversion('confidence_rounded');
		if (!knownPredicate || hasUnknownOriginalPredicate(edge)) omittedFields.addConversion('unknown_relationship_replaced');

		// Document columns complete the identifiers. Set-level framework labels
		// (often copied from the first row) are not endpoint identities.
		const subject = curiePrefix(edge.subject_id);
		const object = curiePrefix(edge.object_id);
		if (options.record?.subject_source) subjects.add(subject);
		if (options.record?.object_source) objects.add(object);
		const { provider, setId } = edgeAttribution(edge);
		if (provider) providers.add(provider);
		if (setId) setIds.add(setId);
		omittedFields.addExported(edge);
		exportedFacts.push(edgeMembershipFacts(edge, ''));
		rows.push({
			'Focal Document': subject,
			'Focal Document Element': localOf(edge.subject_id),
			'Reference Document': object,
			'Reference Document Element': localOf(edge.object_id),
			Relationship: relationship,
			'Strength of Relationship (Optional)': strength,
			Rationale: edge.mapping_justification ?? '',
		});
	}

	// A declared document can be an address or a version label, not the
	// prefix. Only multiple prefixes on that side contradict one declaration.
	if (subjects.size > 1 || objects.size > 1) {
		const conflicts: string[] = [];
		if (subjects.size > 1) conflicts.push(`Focal document prefixes: ${[...subjects].sort().join(', ')}. Declared source: ${options.record?.subject_source}.`);
		if (objects.size > 1) conflicts.push(`Reference document prefixes: ${[...objects].sort().join(', ')}. Declared source: ${options.record?.object_source}.`);
		throw new TypedTableSourceConflict(`Cannot export this typed mapping table. The rows disagree with the release record. ${conflicts.join(' ')} Split the set by source pair, then export each set separately.`);
	}

	// The seven template columns have no row attribution. A companion can
	// supply one default per field, never override a different row value.
	const conflict = rowSetIdConflict(setIds, options.record?.mapping_set_id);
	if (conflict) throw new TypedTableSourceConflict(conflict);
	if (providers.size > 1 || (options.record && providers.size && !providers.has(options.record.mapping_provider?.trim() ?? ''))) {
		throw new TypedTableSourceConflict('A typed mapping table cannot keep a different row provider. Export each source set separately or use the crosswalk mapping file export for supported relationships.');
	}
	const skipReasons = omissions.messages();
	if (!options.record && (providers.size || setIds.size)) {
		skipReasons.push('Without a release record, this table omits provider and mapping set ID information. Use the crosswalk mapping file export to keep it.');
	}

	sortMappingRows(rows, STRM_COLUMNS);
	const body = yield* unparseBatches(rows, [...STRM_COLUMNS], '\t');
	return {
		tsv: `${body}\n`,
		rowCount: rows.length,
		skipped,
		skipReasons,
		omissions: omittedFields.result(),
		release_record: yield* releaseRecordBatches(options.record, exportedFacts),
		...(options.record ? { record: options.record } : {}),
	};
}

/** Walk `rootPath` and export every crosswalk-edge note found under it as an OLIR/STRM-shaped TSV. */
export async function exportFolderAsStrmTsv(
	app: App,
	rootPath: string,
	options: StrmExportOptions = {},
): Promise<StrmExportResult> {
	const snapshot = new ExportSnapshot(app);
	const tree = await readVaultTree(app, rootPath, { snapshot });
	const record = options.record ?? await recordOfExportedSet(app, tree.crosswalkEdges, snapshot);
	const result = await finishCooperatively(serialize(tree.crosswalkEdges, record ? { ...options, record } : options));
	result.skipped.push(...tree.skipped);
	(result.skipReasons ??= []).push(...explainSkippedNotes(tree.skipped));
	if (result.omissions) result.leftOut = omissionLines(result.omissions, rootPath, result.skipReasons);
	return result;
}
