/**
 * sssom-importer.ts — Phase 2 v0.1.6 (per Ch 35)
 *
 * Orchestrates SSSOM TSV import: reads file → parses → builds a synthetic
 * crosswalk-edge recipe → calls generateFromRecipe → triggers eager closure
 * precomputation in the Tier 2 sidecar.
 *
 * Architecture:
 *   Phase 1 (this importer):  TSV → SssomParseResult
 *   Phase 2 (synthetic recipe): SssomParseResult → Recipe (crosswalk-edge layout)
 *   Phase 3 (generation):     generateFromRecipe writes one .md per row to
 *                             _crosswalker/mappings/<source>-to-<target>/
 *   Phase 4 (Tier 2):         The plugin's auto-projection (per v0.1.5 P4)
 *                             picks up new junction-edge files on next run;
 *                             we ALSO trigger an immediate projection pass
 *                             so the user can query the imported data right
 *                             after import without waiting for layout-ready.
 *   Phase 5 (closure):        After mappings populate, eagerly precompute
 *                             closure for the imported (source, target)
 *                             ontology pair (per Ch 35 — "every production
 *                             ontology-web system materializes precomputed
 *                             pairwise crosswalks").
 *
 * Engine-neutrality: this importer composes existing primitives (parser,
 * recipe-driven generation, sidecar projector, closure helper). No SSSOM
 * logic leaks into Tier 2 schema or query helpers — `mappings` table is
 * already SSSOM-shaped per v0.1.5 P3.
 */

import type { App, TFile } from 'obsidian';
import type { ParsedData, GenerationResult } from '../types/config';
import { generateFromRecipe } from '../generation/generation-engine';
import { capConflictLines, conflictLine } from '../generation/managed-body';
import { edgeEndpointIndex, resolveEdgeEndpoints, summarizeUnresolvedEndpoints, type UnresolvedEndpoint } from '../generation/edge-endpoints';
import type { Recipe } from '../render';
import type { CrosswalkPredicate } from './mapping/types';
import type { DebugLog } from '../utils/debug';
import {
	parseSssomTsv,
	detectOntologyPair,
	type SssomParseResult,
	type SssomRow,
} from './sssom-parser';
import { computeRecipeDocumentDigest, computeRecipeHash } from '../generation/hash';
import { MAPPING_SET_UPGRADED, normalizedMappingRecipe, selectMappingRecipe, mappingRecipeForGeneration, sameRecipeStamp, wrongPairRefusal, type SelectedMappingRecipe } from '../mappings/mapping-recipe';
import { planUpgrade, writeUpgrade } from '../upgrades/file-upgrades';
import { frozenMappingRecipes } from '../mappings/frozen-mapping-recipes';
import { keepImportSetRecipe, readImportSetRecipe, vaultImportSetRecipeFiles } from './import-set-recipes';
import { readNoteFrontmatterState } from '../export/vault-reader';
import { TIER1_EDGE_PREDICATE_IDS, extractTier1Curie } from '../validation/validator';
import { plural } from '../utils/plural';
import {
	discoverImportSet,
	discoverImportSets,
	mappingFormOf,
	resolveImportSet,
	settleVaultIndex,
	type ImportSetOption,
	type ImportSetReference,
	type MappingForm,
} from '../generation/import-set';
import { buildProvenance } from '../generation/provenance';
import type { CrosswalkerProvenance } from '../generation/import-set-block';
import {
	MAPPING_TABLE_FORMAT,
	assignMappingRowIds,
	serializeMappingTable,
	type MappingTableHeader,
	type MappingTableRow,
	type MappingTableRowFacts,
} from '../mappings/mapping-table';
import { mappingTableFromContent, readMappingTables, type MappingTableFile } from '../mappings/mapping-table-reader';
import { importSetIdOf } from '../mappings/conversion-marker';
import {
	buildMappingSetRecord,
	mappingSetRefreshRefusal,
	readPinnedMappingSetIdentity,
	resolveMappingSetIdentity,
	storedMappingSet,
	writeReleaseRecordForNoteSet,
	type MappingSetAssertionFacts,
	type MappingSetIdentity,
	type MappingSetRecord,
	type PinnedMappingSetIdentity,
} from '../mappings/mapping-set';
import { localCalendarDate, reviewResetSummary } from '../mappings/mapping-review-refresh';
import { mappingTablePath, mergeReviewColumns, writeMappingTable } from '../mappings/mapping-table-writer';
import {
	REMOVED_REVIEWS_FORMAT,
	appendRemovedReviews,
	compareRemovedReviews,
	conflictingReviewsSummary,
	takeBackRemovedReviews,
	hasPersonWork,
	keptReviewsSummary,
	readRemovedReviewsFile,
	removedFromLabel,
	removedReviewsPathFor,
	restoreRemovedReviews,
	restoredReviewsSummary,
	sortRemovedCandidates,
	writeRemovedReviewsFile,
	type RemovedReviewEntry,
	type RemovedReviewsHeader,
} from '../mappings/removed-reviews';
import manifest from '../../manifest.json';
import { SSSOM_CURIE_PREFIX, sssomEdgeCurie } from '../generation/crosswalk-identity';
export { SSSOM_CURIE_PREFIX, sssomEdgeCurie } from '../generation/crosswalk-identity';
import {
	assertionBaseKey,
	mappingOccurrenceContentKey,
	mappingSetPathKey,
	normalizeMappingSetId,
	normalizePredicateModifierInput,
} from '../utils/mapping-provenance';
import {
	isValidSha256Digest,
	utf8EncodeBytes,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
	type ImportSetId,
} from '../audit/contracts';
import {
	ExecutionRecorder,
	type AddInputBytesParams,
	type ExecutionRecordingOptions,
} from '../audit/execution';

export interface CrosswalkImportExecutionRecording extends ExecutionRecordingOptions {
	/** Human-readable source label (e.g. filename). Defaults to `mappings.sssom.tsv`. */
	sourceLabel?: string;
	/** Optional vault-relative path of the source file. */
	sourcePath?: string;
	/** Exact pre-parse source bytes; defaults to UTF-8 bytes of `tsvContent`. */
	sourceBytes?: Uint8Array;
	/** Input format selector (e.g. `sssom-tsv` or `strm-tsv`). */
	sourceFormat?: string;
	/** Additional bound inputs (e.g. companion STRM release JSON file). */
	extraInputs?: readonly AddInputBytesParams[];
}

/** Options accepted by importSssom(). */
export interface SssomImportOptions {
	/** Vault-relative folder for generated junction-edge notes.
	 *  Default: `_crosswalker/mappings/<source>-to-<target>/`. */
	outputFolder?: string;
	/** Override the source ontology id (default: detected from TSV header or first-row prefix). */
	sourceOntology?: string;
	/** Override the target ontology id. */
	targetOntology?: string;
	/** How to handle existing files. Default: 'replace' (idempotent re-imports). */
	overwriteMode?: 'skip' | 'replace' | 'error';
	/** Refresh an existing import set or deliberately mint a new one. */
	importSet?: ImportSetOption;
	/**
	 * Slice 3 of the mapping table form. How a NEW set stores its mappings:
	 * one note per mapping (default) or one `*.mapping-table.tsv`. A refresh must
	 * request the form its set was minted with; a mismatch is refused, because
	 * switching forms is a conversion job, never a refresh.
	 */
	mappingForm?: MappingForm;
	/** Whether to trigger Tier 2 projection + closure precompute after generation.
	 *  Default: true. Pass false in tests that don't have a sidecar handle. */
	runTier2Projection?: boolean;
	/** Optional progress callback. */
	onProgress?: (current: number, total: number, message: string) => void;
	/** Optional terminal execution ID stamped ONLY on written notes/tables. */
	executionId?: ExecutionId;
	/** Optional execution recording config producing one terminal Execution Record. */
	executionRecording?: CrosswalkImportExecutionRecording;
}

/** Composite result of an SSSOM import: parse result + generation result. */
export interface SssomImportResult {
	parse: SssomParseResult;
	generation: GenerationResult | null;
	source: string | null;
	target: string | null;
	folder: string | null;
	skipped?: 'parse-error' | 'no-rows';
	unresolved: UnresolvedEndpoint[];
	summary: string[];
	/** The storage form this run wrote (or would have written). */
	mappingForm?: MappingForm;
	/** Table runs only: the one file written. */
	tablePath?: string;
	/** Table runs only: rows in the written table. */
	rowsWritten?: number;
	/** Table refresh only: rows whose review columns were carried from the old file. */
	reviewCarried?: number;
	/** Table refresh only: rows in the old file the new source no longer produces. */
	rowsDropped?: number;
	/** Removed rows with a recorded decision that were lost (0 once kept in the companion file). */
	reviewsDropped?: number;
	/** Table refresh only: removed rows with user work kept in the removed-reviews companion file. */
	reviewsKept?: number;
	/** Table refresh only: companion file path where removed reviews were kept. */
	removedReviewsPath?: string;
	/** Table refresh only: rows whose reviews or custom fields were restored from the companion file. */
	reviewsRestored?: number;
	/** Terminal Execution Record persisted when `executionRecording` was enabled. */
	executionRecord?: ExecutionRecord;
	/** Persisted receipt location when `executionRecording` was enabled. */
	executionLocation?: ExecutionReceiptLocation;
}

/**
 * Run an end-to-end SSSOM import: parse → generate → project → precompute closure.
 *
 * Errors flow through SssomImportResult; this function does NOT throw on
 * parse errors or generation errors (it returns them in the result so the
 * UI layer can render structured feedback).
 */
export async function importSssom(
	app: App,
	tsvContent: string,
	pluginRunProjection: (() => Promise<unknown>) | null,
	pluginPrecomputeClosure: ((sourceOnt: string, targetOnt: string) => Promise<number>) | null,
	options: SssomImportOptions = {},
	debug?: DebugLog,
): Promise<SssomImportResult> {
	// Phase 3.5c: thread a trace_id through the SSSOM import flow so the whole
	// pipeline (parse → ontology detection → synthetic recipe → generateFromRecipe
	// → Tier 2 projection → closure precompute) is correlatable via one grep.
	// If the caller already set a trace (e.g. via plugin.runImport), we reuse it.
	const existingTrace = debug?.currentTraceId();
	if (existingTrace) {
		return runImportSssom(app, tsvContent, pluginRunProjection, pluginPrecomputeClosure, options, debug);
	}
	const traceId = debug?.newTraceId();
	if (!debug || !traceId) {
		return runImportSssom(app, tsvContent, pluginRunProjection, pluginPrecomputeClosure, options, debug);
	}
	return debug.withTrace(traceId, () =>
		runImportSssom(app, tsvContent, pluginRunProjection, pluginPrecomputeClosure, options, debug),
	);
}

async function runImportSssom(
	app: App,
	tsvContent: string,
	pluginRunProjection: (() => Promise<unknown>) | null,
	pluginPrecomputeClosure: ((sourceOnt: string, targetOnt: string) => Promise<number>) | null,
	options: SssomImportOptions = {},
	debug?: DebugLog,
): Promise<SssomImportResult> {
	const result: SssomImportResult = {
		parse: { header: {}, rows: [], warnings: [], errors: [] },
		generation: null,
		source: null,
		target: null,
		folder: null,
		unresolved: [],
		summary: [],
		mappingForm: options.mappingForm ?? 'notes',
	};

	const recording = options.executionRecording;
	const recorder = recording
		? new ExecutionRecorder({
			operation: 'crosswalk-import',
			store: recording.store,
			writePolicy: {
				overwrite_mode: options.overwriteMode ?? 'replace',
				target_kind: 'active-vault',
				receipt_destination: recording.receiptDestination ?? 'vault-executions',
				source_copy: 'none',
			},
			...(recording.executionId ?? options.executionId ? { executionId: recording.executionId ?? options.executionId } : {}),
			...(recording.parentExecutionId ? { parentExecutionId: recording.parentExecutionId } : {}),
			...(recording.idGenerator ? { idGenerator: recording.idGenerator } : {}),
			...(recording.clock ? { clock: recording.clock } : {}),
			producer: recording.producer ?? {
				kind: 'plugin-engine',
				name: 'crosswalker-plugin',
				version: manifest.version,
			},
			...(recording.traceId ?? debug?.currentTraceId() ? { traceId: recording.traceId ?? debug?.currentTraceId() } : {}),
			...(recording.auditEvents ? { auditEvents: recording.auditEvents } : {}),
		})
		: undefined;
	const effectiveExecutionId = options.executionId ?? recorder?.executionId;

	if (recorder) {
		const rawBytes = recording?.sourceBytes ?? utf8EncodeBytes(tsvContent);
		recorder.addInputBytes({
			role: 'mappings',
			label: recording?.sourceLabel ?? 'mappings.sssom.tsv',
			...(recording?.sourcePath ? { path: recording.sourcePath } : {}),
			bytes: rawBytes,
			mediaType: 'text/tab-separated-values',
			selectors: {
				format: recording?.sourceFormat ?? 'sssom-tsv',
			},
		});
		for (const extra of recording?.extraInputs ?? []) {
			recorder.addInputBytes(extra);
		}
	}

	const attachMappingSet = (record: MappingSetRecord): void => {
		if (!recorder) return;
		recorder.setMappingSet({
			mapping_set_id: record.mapping_set_id,
			...(record.id_origin ? { id_origin: record.id_origin } : {}),
			...(record.mapping_set_version ? { mapping_set_version: record.mapping_set_version } : {}),
			...(/^iset-[a-z0-9]{6}$/.test(record.importSetId) ? { import_set_id: record.importSetId as ImportSetId } : {}),
			assertion_count: record.assertion_count,
			...(isValidSha256Digest(record.membership_digest) ? { membership_digest: record.membership_digest } : {}),
			...(isValidSha256Digest(record.content_digest) ? { content_digest: record.content_digest } : {}),
		});
		if (/^iset-[a-z0-9]{6}$/.test(record.importSetId)) {
			recorder.setImportSetId(record.importSetId as ImportSetId);
		}
	};

	const finalizeResult = async (
		status: 'succeeded' | 'failed' | 'partial',
		notReachedReason?: string,
	): Promise<SssomImportResult> => {
		if (!recorder) return result;
		for (const warn of result.parse.warnings) {
			recorder.addWarning({ code: 'sssom.parse_warning', message: warn, stage: 'parse' });
		}
		for (const err of result.parse.errors) {
			recorder.addError({ code: 'sssom.parse_error', message: err, stage: 'parse' });
		}
		const finalized = await recorder.finalize(status, notReachedReason ? { notReachedReason } : undefined);
		result.executionRecord = finalized.record;
		result.executionLocation = finalized.location;
		return result;
	};

	// ----- Phase 1: Parse -----
	const parsed = parseSssomTsv(tsvContent);
	result.parse = parsed;
	if (parsed.errors.length > 0) {
		result.skipped = 'parse-error';
		debug?.error('sssom-import', 'parse-aborted', 'SSSOM import aborted: parse errors', { errors: parsed.errors });
		return finalizeResult('failed', 'SSSOM parse failed before write stage.');
	}
	if (parsed.rows.length === 0) {
		result.skipped = 'no-rows';
		debug?.warn('sssom-import', 'no-rows', 'SSSOM import aborted: no rows');
		recorder?.addError({ code: 'sssom.no_rows', message: 'SSSOM input contains no mapping rows.', stage: 'parse' });
		return finalizeResult('failed', 'No mapping rows found before write stage.');
	}

	// ----- Phase 2: Detect ontology pair -----
	const detected = detectOntologyPair(parsed);
	const source = options.sourceOntology ?? detected?.source;
	const target = options.targetOntology ?? detected?.target;
	if (!source || !target) {
		parsed.errors.push(
			'Could not detect SSSOM ontology pair. Add subject_source/object_source to the header or use CURIE prefixes.',
		);
		result.skipped = 'parse-error';
		return finalizeResult('failed', 'Ontology pair could not be detected before write stage.');
	}
	result.source = source;
	result.target = target;

	// ----- Phase 3: Preflight + build synthetic recipe + generate -----
	const pairRoot = `_crosswalker/mappings/${source}-to-${target}`;
	const folder = options.outputFolder ?? pairRoot;
	result.folder = folder;
	if (recorder && folder && validateSafeRelativePath(folder).valid) {
		recorder.setDestination(folder);
	}
	// The release this file is (M2, M6, M6b). A refresh reads the identity its set
	// already holds (its record, else the id a legacy set stamped): a file declaring a different release is refused before
	// anything is written, and a file declaring nothing keeps the set's id. With
	// no declared id and nothing held, the id is minted once, never derived.
	let pinnedIdentity: PinnedMappingSetIdentity | undefined;
	if (options.importSet && typeof options.importSet === 'object') {
		const refreshId = options.importSet.id;
		const existingSet = await discoverImportSet(app, refreshId);
		if (existingSet) {
			try {
				pinnedIdentity = await readPinnedMappingSetIdentity(app, existingSet);
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				result.generation = failedGeneration(refreshId, msg);
				recorder?.addError({ code: 'sssom.pinned_identity_error', message: msg, stage: 'preflight' });
				return finalizeResult('failed', 'Could not read pinned mapping set identity before write stage.');
			}
		}
		const refusal = mappingSetRefreshRefusal(pinnedIdentity, parsed.header);
		if (refusal) {
			result.generation = failedGeneration(refreshId, refusal);
			debug?.warn('sssom-import', 'release-refused', 'SSSOM refresh refused: the file declares a different release', { refusal });
			recorder?.addError({ code: 'sssom.release_refused', message: refusal, stage: 'preflight' });
			return finalizeResult('failed', 'Refresh refused because input declares a different mapping release.');
		}
	}
	const identity = resolveMappingSetIdentity(parsed.header, pinnedIdentity);
	const setMappingSetId = identity.mapping_set_id;
	const destinationSets = new Map<string, string>();

	const preparedRows = parsed.rows.map((row, index) => {
		const record = rowToRecord(row);
		const rawPredicate = String(record.predicate_id ?? '');
		const { strm, warning, passthrough } = normalizePredicate(rawPredicate);
		if (warning) parsed.warnings.push(warning);
		// S7: a row already stating a Crosswalker predicate has no original SKOS
		// predicate to preserve, so its sssom_predicate stays empty.
		const sssomPred = passthrough ? '' : rawPredicate;
		const mappingSetId = normalizeMappingSetId(record.mapping_set_id) || setMappingSetId;
		const predicateModifier = normalizePredicateModifierInput(record.predicate_modifier);
		const baseKey = assertionBaseKey({
			subject_id: String(record.subject_id),
			predicate_id: strm,
			predicate_modifier: predicateModifier,
			object_id: String(record.object_id),
		});
		return {
			index,
			record,
			sssomPred,
			strm,
			mappingSetId,
			setPathKey: mappingSetPathKey(mappingSetId),
			predicateModifier,
			baseKey,
			occurrenceGroup: JSON.stringify([mappingSetId, baseKey]),
			contentKey: mappingOccurrenceContentKey(record),
		};
	});

	// Assign duplicate ordinals by canonical row content rather than input order.
	// Paths therefore stay stable when metadata-distinct assertions are reordered;
	// truly identical duplicates remain the indistinguishable 0001..N set.
	const occurrenceByIndex = new Map<number, number>();
	const groups = new Map<string, typeof preparedRows>();
	for (const prepared of preparedRows) {
		const group = groups.get(prepared.occurrenceGroup) ?? [];
		group.push(prepared);
		groups.set(prepared.occurrenceGroup, group);
	}
	for (const group of groups.values()) {
		group.sort((a, b) => a.contentKey.localeCompare(b.contentKey) || a.index - b.index);
		group.forEach((prepared, index) => occurrenceByIndex.set(prepared.index, index + 1));
	}

	// Every edge, in either form, writes subject_id and object_id as they are,
	// and strict validation refuses a value that is not a Tier 1 curie. Refuse
	// here, by row, before endpoint resolution and before the form branch, so a
	// user reads which rows to fix instead of a schema message after the parse.
	const nonCurie = nonCurieEndpointRefusal(preparedRows.map((prepared) => prepared.record));
	if (nonCurie) {
		result.generation = failedGeneration(undefined, nonCurie);
		debug?.error('sssom-import', 'non-curie-endpoints', 'SSSOM import refused: endpoint ids are not curies', { message: nonCurie });
		return result;
	}

	const { index: endpointIndex, unreadable } = await edgeEndpointIndex(app);
	const rowsForRecipe = preparedRows.map((prepared) => {
		const resolved = resolveEdgeEndpoints(endpointIndex, { ...prepared.record, predicate_id: prepared.strm });
		result.unresolved.push(...resolved.unresolved);
		const occurrence = occurrenceByIndex.get(prepared.index)!;
		// Shared pair root, as before P3. A per-mapping-set subfolder would change
		// where existing notes live, and relocating them is only safe while their
		// identity is unchanged — which release isolation deliberately breaks.
		// Every mapping set shares the pair root while release isolation is held, so
		// several sets in one import is expected rather than a collision.
		return {
			...prepared.record,
			// Publisher crosswalks often carry identifiers only; optional labels must
			// still render as identifiers instead of aborting the entire import.
			subject_label: prepared.record.subject_label || prepared.record.subject_id,
			object_label: prepared.record.object_label || prepared.record.object_id,
			confidence: prepared.record.confidence ?? '',
			// SSSOM requires a justification, but a file without one (a typed
			// mapping table with an empty Rationale, slice 2) must still render.
			mapping_justification: prepared.record.mapping_justification ?? '',
			subject_note: resolved.subject_note,
			object_note: resolved.object_note,
			edge_body: resolved.edge_body,
			sssom_predicate: prepared.sssomPred,
			predicate_id: prepared.strm,
			mapping_provider: normalizeOptionalString(prepared.record.mapping_provider)
				|| normalizeOptionalString(parsed.header.mapping_provider),
			mapping_set_id: prepared.mappingSetId,
			predicate_modifier: prepared.predicateModifier,
		};
	});

	if (parsed.errors.length === 0) {
		await preflightMappingSetDestinations(app, destinationSets, parsed.errors);
	}
	if (parsed.errors.length > 0) {
		result.skipped = 'parse-error';
		return finalizeResult('failed', 'SSSOM validation failed before write stage.');
	}

	debug?.info('sssom-import', 'pair-detected', `SSSOM ontology pair: ${source} → ${target}`, {
		source,
		target,
		folder,
		rowCount: parsed.rows.length,
	});

	result.summary = summarizeUnresolvedEndpoints(result.unresolved, unreadable, options.mappingForm ?? 'notes');
	const ignoredMessage = formatIgnoredColumnsMessage(ignoredSssomColumns(parsed));
	if (ignoredMessage) result.summary.push(ignoredMessage);
	let recipe = buildSyntheticRecipe(source, target);
	let selected: SelectedMappingRecipe | undefined;
	let upgraded = false;
	const assertionFacts: MappingSetAssertionFacts[] = rowsForRecipe.map((row: Record<string, unknown>) => ({
		subject_id: String(row.subject_id),
		predicate_id: String(row.predicate_id),
		object_id: String(row.object_id),
		predicate_modifier: row.predicate_modifier === 'NOT' ? 'NOT' : '',
		mapping_justification: optionalCell(row.mapping_justification),
		confidence: optionalCell(row.confidence),
		mapping_provider: optionalCell(row.mapping_provider),
	}));

	if ((options.mappingForm ?? 'notes') === 'table') {
		const gen = await writeTableSet(app, {
			folder,
			source,
			target,
			parsed,
			rows: rowsForRecipe,
			recipe,
			sourceFileName: setMappingSetId,
			mappingSetId: setMappingSetId,
			identity,
			assertionFacts,
			importSet: options.importSet,
			skipExisting: options.overwriteMode === 'skip',
			result,
			...(effectiveExecutionId ? { executionId: effectiveExecutionId } : {}),
			...(recorder ? { executionRecorder: recorder } : {}),
		}, debug);
		result.generation = gen;
		if (!gen.success) {
			for (const err of gen.errors) {
				recorder?.addError({ code: 'sssom.table_error', message: err.message, stage: 'generation' });
			}
			debug?.error('sssom-import', 'table-write-failed', 'SSSOM import: mapping table write failed', { errors: gen.errors });
			return finalizeResult(recorder?.hasRetainedWrites ? 'partial' : 'failed');
		}
		if (gen.importSetId) {
			attachMappingSet(buildMappingSetRecord(parsed.header, assertionFacts, gen.importSetId, identity));
		}
		await projectAndPrecompute(app, result, gen, source, target, pluginRunProjection, pluginPrecomputeClosure, options, debug);
		options.onProgress?.(parsed.rows.length, parsed.rows.length, 'SSSOM import complete');
		return finalizeResult('succeeded');
	}

	// The mirror guard of the table branch: a table-form set refreshed as notes
	// would gain a second storage form and a second row population.
	if (options.importSet && typeof options.importSet === 'object') {
		const existing = await resolveImportSet(app, folder, options.importSet, SSSOM_CURIE_PREFIX, undefined);
		if (mappingFormOf(existing) === 'table') {
			const msg = `Import set ${existing.id} stores its mappings as a table. Convert the set instead of refreshing it as notes.`;
			result.generation = failedGeneration(existing.id, msg);
			recorder?.addError({ code: 'sssom.form_mismatch', message: msg, stage: 'preflight' });
			return finalizeResult('failed', 'Mapping form mismatch before write stage.');
		}
		try {
			selected = await selectMappingRecipe(app, { setId: existing.id, operation: 'refresh-notes' });
			recipe = selected.original as unknown as Recipe;
			// Skipping leaves every existing note as it is, so only the recipe that new notes point at is saved.
			const wrongPair = wrongPairRefusal(selected, source, target, rowsForRecipe);
			if (wrongPair) throw new Error(wrongPair);
			if (selected.upgrade && options.overwriteMode === 'skip') await selected.upgrade.step.prepare(app);
			else if (selected.upgrade) {
				upgraded = await writeUpgrade(app, await planUpgrade(app, selected.upgrade.step, selected.upgrade.paths), recorder);
				if (upgraded) result.summary.unshift(MAPPING_SET_UPGRADED);
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : 'The original mapping recipe could not be read. Restore it from backup, or import into a new set.';
			result.generation = failedGeneration(existing.id, msg);
			recorder?.addError({ code: 'sssom.recipe_unreadable', message: msg, stage: 'preflight' });
			return recorder?.hasRetainedWrites ? finalizeResult('partial') : finalizeResult('failed', 'Mapping recipe could not be verified before write stage.');
		}
	}
	const generatedColumns = [
		'sssom_predicate',
		'mapping_set_id',
		'predicate_modifier',
	];
	const parsedData: ParsedData = {
		columns: Array.from(new Set([...collectAllColumns(parsed.rows), ...generatedColumns])),
		rows: rowsForRecipe,
		rowCount: parsed.rows.length,
	};

	options.onProgress?.(0, parsed.rows.length, `Generating ${parsed.rows.length} junction notes...`);

	const gen = await generateFromRecipe(
		app,
		parsedData,
		recipe,
		{
			basePath: folder,
			overwriteMode: options.overwriteMode ?? 'replace',
			createFolders: true,
			importSet: options.importSet,
			...(selected ? { provenanceRecipe: mappingRecipeForGeneration(selected) } : {}),
			sourceFileName: setMappingSetId,
			strictValidation: true,
			...(effectiveExecutionId ? { executionId: effectiveExecutionId } : {}),
			...(recorder ? { executionRecorder: recorder } : {}),
			curieLocalPart: (row, _rowNum, importSet) => sssomEdgeCurie(row, importSet),
			curiePrefix: SSSOM_CURIE_PREFIX,
			onProgress: options.onProgress,
		},
		debug,
	);
	result.generation = gen;
	result.summary.unshift(...reviewResetSummary(gen.mappingReviewResets));
	result.summary.push(...capConflictLines((gen.conflicts ?? []).map(conflictLine)));

	if (!gen.success) {
		// A failed run shows its errors and not its summary, so say it there too.
		if (upgraded && gen.errors.length) gen.errors[gen.errors.length - 1].message += ` ${MAPPING_SET_UPGRADED}`;
		debug?.error('sssom-import', 'generation-failed', 'SSSOM import: generation failed', {
			errors: gen.errors,
		});
		return finalizeResult(recorder?.hasRetainedWrites ? 'partial' : 'failed');
	}

	if (gen.importSetId) {
		const releaseRecord = buildMappingSetRecord(parsed.header, assertionFacts, gen.importSetId, identity);
		attachMappingSet(releaseRecord);
		await writeReleaseRecordNote(app, folder, releaseRecord, result, debug, recorder);
		if (!gen.success) return finalizeResult(recorder?.hasRetainedWrites ? 'partial' : 'failed');
	}

	await projectAndPrecompute(app, result, gen, source, target, pluginRunProjection, pluginPrecomputeClosure, options, debug);

	options.onProgress?.(parsed.rows.length, parsed.rows.length, 'SSSOM import complete');
	return finalizeResult('succeeded');
}

/**
 * Tier 2 projection, then eager closure. Shared by the note and table branches
 * so a table run settles the index and projects exactly as a note run does.
 */
async function projectAndPrecompute(
	app: App,
	result: SssomImportResult,
	gen: GenerationResult,
	source: string,
	target: string,
	pluginRunProjection: (() => Promise<unknown>) | null,
	pluginPrecomputeClosure: ((sourceOnt: string, targetOnt: string) => Promise<number>) | null,
	options: SssomImportOptions,
	debug?: DebugLog,
): Promise<void> {
	// Full projection must not read a partially indexed import. A failed or
	// deferred projection must never feed eager closure from partial data.
	let projectionReady = true;
	if (options.runTier2Projection !== false && pluginRunProjection) {
		const cold = await settleVaultIndex(app, 30_000);
		if (cold > 0) {
			projectionReady = false;
			result.summary.push(`${cold} notes are still indexing. Query results may be stale. Wait for indexing, then refresh the query database before using mapping chains.`);
			debug?.warn('sssom-import', 'projection-deferred', 'Mapping projection deferred until notes are indexed', { cold });
		} else {
			debug?.info('sssom-import', 'projection-start', 'SSSOM import: running Tier 2 projection');
			try {
				const outcome = await pluginRunProjection();
				if (outcome && typeof outcome === 'object' && 'success' in outcome && outcome.success === false) {
					projectionReady = false;
					result.summary.push('Query database projection was incomplete. Refresh the query database after indexing before using mapping chains.');
					debug?.warn('sssom-import', 'projection-incomplete', 'Mapping projection incomplete; closure was not precomputed');
				}
			} catch (err) {
				projectionReady = false;
				const msg = err instanceof Error ? err.message : String(err);
				result.summary.push('Query database projection failed. Refresh the query database after indexing before using mapping chains.');
				debug?.warn('sssom-import', 'projection-failed', 'SSSOM import: projection failed', { error: msg });
			}
		}
	}

	// ----- Phase 5: Eager closure precomputation per Ch 35 -----
	if (pluginPrecomputeClosure && projectionReady) {
		debug?.info('sssom-import', 'closure-precompute-start', 'SSSOM import: precomputing closure', { source, target });
		try {
			const cachedRows = await pluginPrecomputeClosure(source, target);
			debug?.info('sssom-import', 'closure-precomputed', `SSSOM import: closure precomputed (${cachedRows} rows)`, { cachedRows });
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			gen.errors.push({ row: -1, message: `Closure precompute failed: ${msg}` });
			debug?.warn('sssom-import', 'precompute-failed', 'SSSOM import: precompute failed', { error: msg });
		}
	}
}

const PLUGIN_VERSION: string = manifest.version;

/** What a curie looks like, in words a user can check a source against. */
const CURIE_SHAPE = 'lowercase prefix:local part, letters, digits, . _ - ( ) /';

/**
 * The refusal for mapping rows whose subject or object id is not a Tier 1
 * curie, or null when every endpoint id is one. The pattern is the schema's own
 * (`$defs.curie.pattern`, read by the validator module), never a copy, so this
 * check and write-time validation cannot drift apart. Row numbers count mapping
 * rows from 1. Names the offending row count and the first three values.
 *
 * Failure mode prevented: a source id with a space, an uppercase prefix, or no
 * colon passing parse and endpoint resolution, then failing every write with a
 * schema message that names neither the row nor what to change.
 */
export function nonCurieEndpointRefusal(records: ReadonlyArray<Record<string, unknown>>): string | null {
	const offenders: string[] = [];
	let rows = 0;
	records.forEach((record, index) => {
		let rowBad = false;
		for (const [field, label] of [['subject_id', 'subject id'], ['object_id', 'object id']] as const) {
			const value = String(record[field] ?? '');
			if (extractTier1Curie(value) === value) continue;
			rowBad = true;
			offenders.push(`Row ${index + 1}: ${label} "${value}" is not a curie (${CURIE_SHAPE}).`);
		}
		if (rowBad) rows += 1;
	});
	if (offenders.length === 0) return null;
	const more = offenders.length > 3 ? ` And ${offenders.length - 3} more.` : '';
	return `${plural(rows, 'mapping row')} cannot be imported. ${offenders.slice(0, 3).join(' ')}${more} `
		+ 'Fix the source, or map the column to an id that follows that shape, then import again.';
}

function failedGeneration(importSetId: string | undefined, message: string): GenerationResult {
	return {
		success: false,
		...(importSetId ? { importSetId } : {}),
		created: [],
		updated: [],
		upToDate: [],
		skipped: [],
		errors: [{ row: -1, message }],
		duration: 0,
		orphansChecked: false,
	};
}

/**
 * Write the notes-form set note for `record` in `folder`, once the set's
 * mapping notes exist. Its `_crosswalker` block is the one a mapping note of
 * the same set carries, so discovery reads one consistent set. A failure here
 * leaves the mappings in place and says how to record the release.
 */
async function writeReleaseRecordNote(
	app: App,
	folder: string,
	record: MappingSetRecord,
	result: SssomImportResult,
	debug?: DebugLog,
	recorder?: ExecutionRecorder,
): Promise<void> {
	try {
		const outcome = await writeReleaseRecordForNoteSet(
			app,
			folder,
			record,
			recorder ? { executionId: recorder.executionId, recorder: recorder } : undefined,
		);
		if (outcome.state === 'no-mapping-note') {
			result.summary.push('The release record for this mapping set was not written because none of its mapping notes could be read yet. Import the file again once indexing finishes to record it.');
			return;
		}
		debug?.info('sssom-import', 'release-record-written', `SSSOM import: release record ${outcome.state} ${outcome.path}`, { path: outcome.path, state: outcome.state });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		result.summary.push(`The release record for this mapping set could not be written: ${message} Import the file again to record it.`);
		if (recorder && result.generation) {
			result.generation.success = false;
			result.generation.errors.push({ row: -1, message });
			recorder.addError({ code: 'sssom.release_record_failed', message, stage: 'release-record' });
		}
		debug?.warn('sssom-import', 'release-record-failed', 'SSSOM import: release record write failed', { error: message });
	}
}

interface TableSetInput {
	folder: string;
	source: string;
	target: string;
	parsed: SssomParseResult;
	rows: Array<Record<string, unknown>>;
	recipe: Recipe;
	sourceFileName: string;
	mappingSetId: string;
	identity: MappingSetIdentity;
	assertionFacts: MappingSetAssertionFacts[];
	importSet?: ImportSetOption;
	skipExisting: boolean;
	result: SssomImportResult;
	executionId?: ExecutionId;
	executionRecorder?: ExecutionRecorder;
}

function optionalCell(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	const text = String(value);
	return text === '' ? undefined : text;
}

/**
 * Slice 3 of the mapping table form. Write the whole set as one table instead of
 * one note per mapping. Never throws for an expected refusal: every refusal and
 * write failure comes back as a failed `GenerationResult`, the same channel the
 * note branch uses, so every caller keeps one success check.
 *
 * Failure modes prevented:
 * - a refresh changing a set's storage form (notes to table or back), which
 *   would leave one set with two row populations. Refused; conversion is its
 *   own job.
 * - a refresh wiping the review columns a person typed into the file. They are
 *   matched by claim and evidence before comparing changed pairs (`mergeReviewColumns`).
 * - a new set overwriting a different set's table that happens to sit at the
 *   same path. The new set takes a set-qualified name instead
 *   (`<stem>.<import-set-id>.mapping-table.tsv`); only a taken qualified path
 *   is refused.
 */
async function writeTableSet(app: App, input: TableSetInput, debug?: DebugLog): Promise<GenerationResult> {
	const startTime = Date.now();
	const { result } = input;
	const refresh = !!input.importSet && typeof input.importSet === 'object';
	let importSet: ImportSetReference = await resolveImportSet(
		app, input.folder, input.importSet, SSSOM_CURIE_PREFIX, undefined, 'table',
	);
	if (refresh && mappingFormOf(importSet) !== 'table') {
		// No table pin has two causes. Discovery found the set's notes: it really
		// is a notes-form set. Discovery found nothing: the set's table was
		// deleted or moved, so the owned-table lookup below names that instead of
		// telling the user to convert a set that has no notes.
		const discovered = (await discoverImportSets(app)).find((set) => set.id === importSet.id);
		if (discovered && discovered.noteCount > 0) {
			return failedGeneration(importSet.id, `Import set ${importSet.id} stores its mappings as notes. Convert the set instead of refreshing it as a table.`);
		}
		// Only reached with no notes seen; a table this set still owns (found by
		// its header below) is the table form, so the rewrite keeps the pin.
		importSet = { ...importSet, mapping_form: 'table' };
	}

	// New tables retain and stamp one validated normalized representation.
	// Existing refresh selects its recorded original below before modification.
	let original: ReturnType<typeof normalizedMappingRecipe> | undefined;
	if (!refresh) {
		try { original = normalizedMappingRecipe(input.recipe); }
		catch { return failedGeneration(importSet.id, 'The mapping recipe could not be validated. No table was written. Update the plugin, then import into a new set.'); }
	}
	const effectiveRecipe = original ?? input.recipe;
	const documentDigest = original ? computeRecipeDocumentDigest(original) : undefined;
	const provenance = buildProvenance(
		{
			sourceFile: input.sourceFileName,
			recipeId: effectiveRecipe.recipe,
			recipeHash: computeRecipeHash(effectiveRecipe.target, effectiveRecipe.source),
			recipeDocumentDigest: documentDigest,
			importSet,
			executionId: input.executionId ?? input.executionRecorder?.executionId,
		},
		PLUGIN_VERSION,
	) as CrosswalkerProvenance;
	const sssomHeader = input.parsed.header;
	const headerString = (key: 'mapping_provider' | 'mapping_date' | 'subject_source' | 'object_source' | 'license'): string | undefined => {
		const value = sssomHeader[key];
		return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
	};
	const header: MappingTableHeader = {
		mapping_set_id: input.mappingSetId,
		...(headerString('mapping_provider') ? { mapping_provider: headerString('mapping_provider') } : {}),
		...(headerString('mapping_date') ? { mapping_date: headerString('mapping_date') } : {}),
		...(headerString('subject_source') ? { subject_source: headerString('subject_source') } : {}),
		...(headerString('object_source') ? { object_source: headerString('object_source') } : {}),
		...(headerString('license') ? { license: headerString('license') } : {}),
		crosswalker_format: MAPPING_TABLE_FORMAT,
		import_set: importSet.id,
		source_framework: input.source,
		target_framework: input.target,
		tags: [`crosswalk/${input.source}-to-${input.target}`],
		crosswalker_provenance: provenance,
		// The release record, once, in the header (M1): a table set has no notes.
		mapping_set: storedMappingSet(buildMappingSetRecord(sssomHeader, input.assertionFacts, importSet.id, input.identity)),
	};

	// The fields an edge note carries, from the same prepared rows the note
	// recipe would render. review_status is left unset: the note recipe stamps
	// none either (it is user_preserve only).
	const facts: MappingTableRowFacts[] = input.rows.map((row) => {
		const fact: MappingTableRowFacts = {
			subject_id: String(row.subject_id),
			predicate_id: String(row.predicate_id),
			object_id: String(row.object_id),
		};
		const cells: Array<[keyof MappingTableRowFacts, unknown]> = [
			['sssom_predicate', row.sssom_predicate],
			['mapping_justification', row.mapping_justification],
			['confidence', row.confidence],
			['subject_label', row.subject_label],
			['object_label', row.object_label],
			['subject_note', row.subject_note],
			['object_note', row.object_note],
			['mapping_provider', row.mapping_provider],
			['mapping_set_id', row.mapping_set_id],
		];
		for (const [key, value] of cells) {
			const text = optionalCell(value);
			if (text !== undefined) (fact as unknown as Record<string, unknown>)[key] = text;
		}
		if (row.predicate_modifier === 'NOT') fact.predicate_modifier = 'NOT';
		return fact;
	});
	let rows: MappingTableRow[] = assignMappingRowIds(facts, header.mapping_set_id);

	let merged: ReturnType<typeof mergeReviewColumns> | undefined;
	let path = mappingTablePath(input.folder, input.source, input.target);
	let companionPath: string | undefined;
	let companionHeader: RemovedReviewsHeader | undefined;
	let companionEntries: RemovedReviewEntry[] = [];
	/** What this run added to the removed reviews file before the table was replaced, and how to take it back. */
	let takeBack: (() => Promise<string>) | undefined;
	const conflicts: string[] = [];
	let companionText: string | undefined;
	/** Refresh only: the table's text every decision below is made from. The replacement is refused if it changed. */
	let snapshot: string | undefined;
	let recorded: CrosswalkerProvenance | undefined;
	let upgraded = false;
	let keptCandidates: MappingTableRow[] = [];
	let restoredCount = 0;
	let restoredReviewsCarried = 0;
	let restoredCompanionIndices = new Set<number>();
	if (refresh) {
		if (input.skipExisting) {
			return failedGeneration(importSet.id, 'This mapping set is stored as one table, so a refresh replaces the whole table and cannot skip existing mappings. Nothing was changed. Refresh it without skipping (with cw, without --skip-existing), which keeps every review whose relationship is the same, or import the file as a new set.');
		}
		const owned = (await readMappingTables(app)).filter((table) => {
			const block = table.header.crosswalker_provenance?.import_set;
			return !!block && typeof block === 'object' && (block as Record<string, unknown>).id === importSet.id;
		});
		if (owned.length !== 1) {
			return failedGeneration(importSet.id, owned.length === 0
				? `Import set ${importSet.id} has no mapping table in the vault. Import the source as a new set instead.`
				: `Import set ${importSet.id} has ${owned.length} mapping tables: ${owned.map((table) => table.path).join(', ')}. Delete or move all but one, then run the import again.`);
		}
		// Rewriting would silently drop the reviews on rows that could not be read.
		const unreadable = (table: MappingTableFile): GenerationResult | undefined => {
			const problems = [...table.errors, ...table.rowErrors];
			if (!problems.length) return undefined;
			const detail = problems.length === 1 ? problems[0] : `${problems[0]} (and ${problems.length - 1} more)`;
			return failedGeneration(importSet.id, `Mapping table ${table.path} has rows Crosswalker could not read, so refreshing it would lose their reviews. Fix or remove those rows in the file, then run the import again. Detail: ${detail}`);
		};
		let blocked = unreadable(owned[0]);
		if (blocked) return blocked;
		let selected: SelectedMappingRecipe;
		try {
			selected = await selectMappingRecipe(app, { setId: importSet.id, operation: 'refresh-table' });
			provenance.recipe = selected.provenanceRecipe;
			const wrongPair = wrongPairRefusal(selected, input.source, input.target, input.rows);
			if (wrongPair) return failedGeneration(importSet.id, wrongPair);
			const file = app.vault.getAbstractFileByPath(owned[0].path);
			if (!file) throw new Error(`${owned[0].path} was moved or deleted while this refresh was starting. Nothing was changed. Run the refresh again.`);
			snapshot = await app.vault.read(file as TFile);
			// Checked here and written with the refreshed table below, in one write.
			const planned = selected.upgrade && await planUpgrade(app, selected.upgrade.step, selected.upgrade.paths);
			upgraded = !!planned?.changes.length;
		} catch (error) { return failedGeneration(importSet.id, error instanceof Error ? error.message : 'The original mapping recipe could not be verified. Restore it from backup, or import into a new set.'); }
		const existing = mappingTableFromContent(owned[0].path, snapshot);
		blocked = unreadable(existing);
		if (blocked) return blocked;
		recorded = existing.header.crosswalker_provenance;
		if (importSetIdOf(recorded) !== importSet.id || (!selected.upgrade && !sameRecipeStamp(recorded, selected))) {
			return failedGeneration(importSet.id, `${existing.path} changed while this refresh was starting, for example through a sync. Nothing was changed. Run the refresh again.`);
		}
		companionPath = removedReviewsPathFor(existing.path);
		const existingCompanion = await readRemovedReviewsFile(app, companionPath, importSet.id);
		if ('error' in existingCompanion) {
			return failedGeneration(importSet.id, existingCompanion.error);
		}
		if (existingCompanion.exists) companionText = existingCompanion.text;
		try { await selected.upgrade?.step.prepare(app); }
		catch (error) { return failedGeneration(importSet.id, error instanceof Error ? error.message : String(error)); }
		merged = mergeReviewColumns(rows, existing.rows, startTime, existing.header.mapping_set_id);
		const restored = restoreRemovedReviews(
			merged.rows,
			merged.unmatchedIncomingIds,
			merged.droppedRows,
			existingCompanion.entries,
			{
				nextSetId: header.mapping_set_id,
				existingSetId: existing.header.mapping_set_id,
				companionSetId: existingCompanion.exists ? existingCompanion.header.mapping_set_id : existing.header.mapping_set_id,
			},
		);
		rows = restored.rows;
		restoredCount = restored.restoredCount;
		restoredReviewsCarried = restored.restoredReviewsCarried;
		restoredCompanionIndices = restored.restoredCompanionIndices;
		// A row whose claim the file already holds leaves with its present decision, even an
		// empty one. Otherwise the older decision would return alone (see `compareRemovedReviews`).
		const entrySetId = existingCompanion.exists ? existingCompanion.header.mapping_set_id : existing.header.mapping_set_id;
		const { earlier } = compareRemovedReviews(merged.droppedRows, existingCompanion.entries, existing.header.mapping_set_id, entrySetId);
		keptCandidates = sortRemovedCandidates(merged.droppedRows.filter((row) => hasPersonWork(row) || earlier.has(row)));
		for (const index of compareRemovedReviews(rows, existingCompanion.entries, header.mapping_set_id, entrySetId).settled) restoredCompanionIndices.add(index);
		conflicts.push(...conflictingReviewsSummary(rows.filter((row) => merged!.unmatchedIncomingIds.has(row.row_id)), existingCompanion.entries, companionPath, header.mapping_set_id, entrySetId));
		companionHeader = {
			crosswalker_format: REMOVED_REVIEWS_FORMAT,
			import_set: importSet.id,
			...(header.mapping_set_id ? { mapping_set_id: header.mapping_set_id } : {}),
			...(header.source_framework ? { source_framework: header.source_framework } : {}),
			...(header.target_framework ? { target_framework: header.target_framework } : {}),
		};
		companionEntries = existingCompanion.entries;
		if (keptCandidates.length > 0) {
			const removedOn = localCalendarDate(startTime);
			const incomingEntries: RemovedReviewEntry[] = keptCandidates.map((row) => ({
				...row,
				removed_on: removedOn,
				removed_from: removedFromLabel(existing, row),
			}));
			const appended = appendRemovedReviews(existingCompanion.entries, incomingEntries);
			companionEntries = appended.entries;
			conflicts.push(...conflictingReviewsSummary([...earlier], appended.entries, companionPath, existing.header.mapping_set_id, entrySetId));
			if (!existingCompanion.exists || appended.added.length > 0) {
				try {
					input.executionRecorder?.markOutputsReached();
					const [keptAt, before] = [companionPath, existingCompanion.exists ? existingCompanion.header : undefined];
					// The decision copied here may change before the table is replaced, so no older copy may stay behind.
					takeBack = () => takeBackRemovedReviews(app, keptAt, before, importSet.id, appended.added, input.executionRecorder)
						.then(() => '', () => ` The reviews this refresh had just copied to ${keptAt} could not be taken back, so that file may hold a decision older than the one in the table. Crosswalker will not restore an older decision over a newer one by itself.`);
					companionText = await writeRemovedReviewsFile(app, companionPath, companionHeader, appended.entries, input.executionRecorder, companionText);
				} catch (error) {
					const cause = error instanceof Error ? error.message : String(error);
					return failedGeneration(importSet.id, `Could not save removed reviews to ${companionPath}, so the mapping table was not changed. ${cause}${await takeBack?.() ?? ''} Run the refresh again.`);
				}
			}
		}
		path = existing.path;
	} else if (app.vault.getAbstractFileByPath(path)) {
		// Two sets for the same framework pair are legitimate (release isolation is
		// a new set), so a taken default path means a set-qualified name, not a
		// refusal. A freshly minted set owns no file yet, so whatever sits at
		// either path is never this set's own table.
		path = mappingTablePath(input.folder, input.source, input.target, importSet.id);
		if (app.vault.getAbstractFileByPath(path)) {
			return failedGeneration(importSet.id, `A file already exists at ${path}, so a new mapping table cannot be written there. Rename or move that file, or choose a different folder, then run the import again.`);
		}
	}

	let retainedPath: string | undefined;
	if (original && documentDigest) {
		const files = vaultImportSetRecipeFiles(app);
		if (!files) return failedGeneration(importSet.id, 'The original mapping recipe cannot be saved because recipe storage is unavailable. No table was written. Reopen the vault and try again.');
		const kept = await keepImportSetRecipe(files, importSet.id, original, documentDigest);
		if (!kept.ok || kept.outcome === 'skipped' || !(await readImportSetRecipe(files, importSet.id, documentDigest))) {
			const failed = failedGeneration(importSet.id, 'The original mapping recipe could not be saved and verified. No table was written; a partial recipe copy may remain. Check that the vault is writable, then import into a new set.');
			failed.runRecipeKeepFailed = true;
			return failed;
		}
		retainedPath = kept.path;
	}
	// Only the run's own facts would differ: leave the file, as a notes refresh does.
	const { execution_id: _run, ...lasting } = provenance;
	const unchanged = snapshot !== undefined && serializeMappingTable({ ...header, crosswalker_provenance: {
		...lasting, produced_at: recorded!.produced_at, ...(recorded!.execution_id ? { execution_id: recorded!.execution_id } : {}),
	} }, rows) === snapshot;
	if (!unchanged) try {
		input.executionRecorder?.markOutputsReached();
		const written = await writeMappingTable(app, { path, header, rows, expected: snapshot }, input.executionRecorder);
		debug?.info('sssom-import', 'table-written', `SSSOM import: wrote mapping table ${path}`, {
			path, rows: rows.length, bytes: written.bytes, created: written.created,
		});
	} catch (error) {
		const cause = error instanceof Error ? error.message : String(error);
		const leftBehind = await takeBack?.() ?? '';
		return failedGeneration(importSet.id, retainedPath
			? 'The original mapping recipe was saved, but the table write did not finish. A partial table may remain. Check that the destination is writable and inspect it before importing into a new set; saved files were not rolled back.'
			: snapshot === undefined ? cause : `${cause}${leftBehind} Run the refresh again.`);
	}
	if (restoredCompanionIndices.size > 0 && companionPath && companionHeader) {
		const pruned = companionEntries.filter((_, index) => !restoredCompanionIndices.has(index));
		try {
			await writeRemovedReviewsFile(app, companionPath, companionHeader, pruned, input.executionRecorder, companionText);
		} catch {
			result.summary.push(`The mapping table was updated and restored reviews were applied, but Crosswalker could not remove the restored entries from ${companionPath}. Duplicate copies may remain in that file until the next refresh.`);
		}
	}
	if (merged) {
		const { carried, dropped } = merged;
		result.summary.unshift(...reviewResetSummary(merged.resets, 'table'));
		result.summary.unshift(...restoredReviewsSummary(restoredCount));
		if (keptCandidates.length > 0 && companionPath) {
			result.summary.unshift(...keptReviewsSummary(keptCandidates, companionPath));
			result.removedReviewsPath = companionPath;
		}
		result.reviewCarried = carried + restoredReviewsCarried;
		result.rowsDropped = dropped;
		result.reviewsDropped = 0;
		result.reviewsKept = keptCandidates.length;
		result.reviewsRestored = restoredCount;
		result.summary.unshift(...conflicts);
		if (upgraded) result.summary.unshift(MAPPING_SET_UPGRADED);
	}
	result.tablePath = path;
	result.rowsWritten = rows.length;
	return {
		success: true,
		importSetId: importSet.id,
		created: [],
		updated: [],
		upToDate: unchanged ? [path] : [],
		skipped: [],
		errors: [],
		duration: Date.now() - startTime,
		orphansChecked: false,
	};
}

/**
 * Build a synthetic crosswalk-edge recipe that maps SSSOM rows to
 * junction-edge .md files. New direct tables retain its normalized original;
 * note generation retains recipes through the existing engine. Reuses Crosswalker's existing crosswalk-edge layout
 * mechanism so render() + frontmatter-merge + Tier 1 validation all
 * work unchanged.
 */
/** The provenance hash of the effective SSSOM recipe used by importSssom. */
export function sssomRecipeDigest(source: string, target: string): string {
	const recipe = buildSyntheticRecipe(source, target);
	return computeRecipeHash(recipe.target, recipe.source);
}

export const LEGACY_SSSOM_FILE_TEMPLATE = '{_crosswalker_curie_local_part|slug}.md';
export const READABLE_SSSOM_FILE_TEMPLATE = '{subject_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} · {object_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} ({_crosswalker_curie_local_part|hash(8)}).md';

/** Closed historical producer variants, including the normalized table stamps. */
export function knownSssomRecipeDigests(source: string, target: string): string[] {
	return frozenMappingRecipes(source, target).flatMap(raw => {
		const normalized = normalizedMappingRecipe(raw);
		return [computeRecipeHash(raw.target, raw.source), computeRecipeHash(normalized.target, normalized.source)];
	});
}

/** Keep one verified historical producer stamp; never reinterpret ambiguous history. */
export function effectiveSssomDigest(source: string, target: string, recorded?: readonly string[]): string {
	return recorded?.length === 1 && knownSssomRecipeDigests(source, target).includes(recorded[0])
		? recorded[0] : sssomRecipeDigest(source, target);
}

export function buildSyntheticRecipe(source: string, target: string, template = READABLE_SSSOM_FILE_TEMPLATE): Recipe {
	// Note: template is RELATIVE to options.basePath (which is `folder`); the
	// generation engine joins them. Don't repeat `folder` here or paths
	// double-prefix.
	return {
		recipe: `sssom-${source}-to-${target}`,
		source: { ontology: source, levels: ['mapping'] },
		target: {
			layout: [
				{
					level: 'mapping',
					mechanism: 'file',
					template,
					kind: 'crosswalk-edge',
				},
			],
			also_emit: {
				tags: [`crosswalk/${source}-to-${target}`],
				frontmatter: {
					managed: {
						title: '{subject_id} -> {object_id}',
						// STRM predicate (Tier 1 schema-compliant; required field)
						predicate_id: '{predicate_id}',
						subject_id: '{subject_id}',
						object_id: '{object_id}',
						subject_note: '{subject_note|optional}',
						object_note: '{object_note|optional}',
						subject_label: '{subject_label}',
						object_label: '{object_label}',
						mapping_justification: '{mapping_justification}',
						mapping_provider: '{mapping_provider}',
						mapping_set_id: '{mapping_set_id}',
						predicate_modifier: '{predicate_modifier}',
						source_framework: source,
						target_framework: target,
						// Preserve the original SSSOM predicate before STRM normalization
						sssom_predicate: '{sssom_predicate}',
						// Tier 1's typed confidence field, as a number so Bases and
						// the query database can compare it. A blank cell is absent,
						// never 0: the key is omitted. Notes written before this read
						// the older string key `sssom_confidence`; readers accept both.
						match_confidence: '{confidence|optional|number}',
					},
					user_preserve: ['review_status', 'reviewer', '*notes*'],
				},
				body: [{ template: '{edge_body}', position: 'append', format: 'text' }],
			},
		},
	};
}

/**
 * Map SSSOM/SKOS mapping predicates to Tier 1 STRM predicates per v0.1 schema.
 * STRM (NIST IR 8477) is the v0.1 crosswalk-edge predicate vocabulary; SSSOM
 * is the wire format. This normalization lets SSSOM imports populate STRM
 * frontmatter while preserving the original predicate as `sssom_predicate`.
 *
 * Direction convention (fixed 2026-06-12 — the original map inverted SKOS):
 * per the SKOS spec, `A skos:broadMatch B` states that B is the BROADER
 * concept (A "has a broader match"), i.e. A ⊂ B. STRM predicates read
 * subject-verb-object, so that edge is `A is_narrower_than B`.
 *
 * Mapping table (per SKOS Mapping Properties spec + NIST IR 8477 set theory):
 *   skos:exactMatch    → is_equivalent_to    (perfect synonym)
 *   skos:closeMatch    → is_approximate_to   (near-synonym; exchangeable in many contexts)
 *   skos:broadMatch    → is_narrower_than    (object is broader ⇒ subject ⊂ object)
 *   skos:narrowMatch   → is_broader_than     (object is narrower ⇒ subject ⊃ object)
 *   skos:relatedMatch  → intersects_with     (overlapping concepts)
 *
 * Unknown predicates fall back to `intersects_with` with a warning logged.
 */
const SKOS_TO_STRM: Record<string, CrosswalkPredicate> = {
	'skos:exactMatch': 'is_equivalent_to',
	'skos:closeMatch': 'is_approximate_to',
	'skos:broadMatch': 'is_narrower_than',
	'skos:narrowMatch': 'is_broader_than',
	'skos:relatedMatch': 'intersects_with',
};

/** The inverse of the single SKOS→STRM table used by SSSOM normalization. */
export function strmToSkos(predicate: CrosswalkPredicate): string {
	const match = Object.entries(SKOS_TO_STRM).find(([, strm]) => strm === predicate);
	if (!match) throw new Error(`No SSSOM predicate is registered for ${predicate}.`);
	return match[0];
}

export function normalizePredicate(sssomPredicate: string): { strm: string; warning?: string; passthrough?: true } {
	const strm = SKOS_TO_STRM[sssomPredicate];
	if (strm) return { strm };
	// Slice 2 ruling S7: a value that already is a Tier 1 crosswalk-edge predicate
	// id (read from the schema enum) passes through unchanged, with no warning.
	// The typed mapping table adapter relies on this for no_relationship, which
	// has no SKOS partner.
	if (TIER1_EDGE_PREDICATE_IDS.has(sssomPredicate)) return { strm: sssomPredicate, passthrough: true };
	// Unknown predicate — fall back to intersects_with (the most permissive STRM
	// predicate) and surface a warning so the user knows the mapping is approximate.
	return {
		strm: 'intersects_with',
		warning: `Crosswalker does not know the relationship "${sssomPredicate}", so it stored those mappings as an overlap ("intersects_with"). Check them in case they mean something else.`,
	};
}

function normalizeOptionalString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

/**
 * Refuse to import into a destination already holding edges from a different
 * mapping set.
 *
 * Pass-9 secondary finding, closed 2026-08-31: this read the metadata cache and
 * nothing else, so a crosswalk note Obsidian had not reached yet answered "no
 * frontmatter", was skipped, and a guard whose entire purpose is to REFUSE a
 * mismatch passed silently. Absence read as fact, inside a guard - the failure
 * this project has now shipped fixes for six times.
 *
 * The raw read is bounded to files under the destination prefixes, exactly as
 * `collectObservations` bounds its own fallback, so a cold cache costs a read
 * per candidate note rather than a whole-vault content scan.
 */
async function preflightMappingSetDestinations(
	app: App,
	destinationSets: Map<string, string>,
	errors: string[],
): Promise<void> {
	const getMarkdownFiles = app.vault.getMarkdownFiles?.bind(app.vault);
	if (!getMarkdownFiles) return;
	const files = getMarkdownFiles();
	for (const [leaf, expectedId] of destinationSets) {
		const prefix = `${leaf.replace(/\/+$/, '')}/`;
		for (const file of files) {
			if (!file.path.startsWith(prefix)) continue;
			let fm = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
			if (!fm) {
				const read = await readNoteFrontmatterState(app, file);
				if (read.state === 'unreadable') {
					// Not "no mapping set id" and not "a different one": nothing is
					// known. A note in the destination that cannot be read is a reason
					// to stop, not a reason to proceed.
					errors.push(
						`Crosswalker could not read the properties of ${file.path} in destination ${leaf}, `
						+ 'so it could not confirm the destination is safe to import into. '
						+ "Fix that note's properties block, then import again.",
					);
					continue;
				}
				if (read.state === 'none') continue;
				fm = read.frontmatter;
			}
			if (fm.kind !== 'crosswalk-edge') continue;
			const storedId = normalizeMappingSetId(fm.mapping_set_id);
			if (storedId !== expectedId) {
				errors.push(
					`Destination ${leaf} contains crosswalk note ${file.path} with missing or different mapping_set_id.`,
				);
			}
		}
	}
}

/** Convert a SssomRow to a plain Record for the generation engine. */
function rowToRecord(row: SssomRow): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(row)) {
		if (v === undefined) continue;
		out[k] = v;
	}
	return out;
}

/** Collect the union of all column keys present across all rows. */
function collectAllColumns(rows: SssomRow[]): string[] {
	const cols = new Set<string>();
	for (const row of rows) {
		for (const k of Object.keys(row)) cols.add(k);
	}
	return Array.from(cols);
}

/** Columns that importSssom reads and stores in notes or mapping tables. */
export const KNOWN_SSSOM_COLUMNS: ReadonlySet<string> = new Set([
	'subject_id',
	'predicate_id',
	'object_id',
	'subject_label',
	'object_label',
	'mapping_justification',
	'confidence',
	'match_confidence',
	'mapping_provider',
	'mapping_set_id',
	'predicate_modifier',
]);

const MAX_IGNORED_COLUMN_NAMES = 10;
const MAX_IGNORED_COLUMN_LENGTH = 40;

/** Columns present in a parsed mapping file that Crosswalker does not import. */
export function ignoredSssomColumns(parsed: SssomParseResult): string[] {
	const columns = parsed.columns ?? collectAllColumns(parsed.rows);
	return [...new Set(columns.filter((col) => col !== '' && !KNOWN_SSSOM_COLUMNS.has(col)))];
}

/** Plain summary line naming columns dropped during mapping import, or undefined if none. */
export function formatIgnoredColumnsMessage(columns: readonly string[]): string | undefined {
	const unique = [...new Set(columns.map((col) => col.replace(/[\p{Cc}\s]+/gu, ' ').trim()).filter((col) => col !== ''))];
	if (unique.length === 0) return undefined;
	const shown = unique
		.slice(0, MAX_IGNORED_COLUMN_NAMES)
		.map((name) => (name.length > MAX_IGNORED_COLUMN_LENGTH ? `${name.slice(0, MAX_IGNORED_COLUMN_LENGTH)}...` : name))
		.join(', ');
	const more = unique.length > MAX_IGNORED_COLUMN_NAMES ? ` and ${unique.length - MAX_IGNORED_COLUMN_NAMES} more` : '';
	return `Ignored ${plural(unique.length, 'column')} that Crosswalker does not import: ${shown}${more}. Keep the source file if you need ${unique.length === 1 ? 'its' : 'their'} values.`;
}
