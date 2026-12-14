/**
 * `ExecutionRecorder` — single-run session recorder producing and persisting
 * exactly one schema-valid terminal `ExecutionRecord` (`spec/execution-record.schema.json`).
 *
 * Supports all five `ExecutionOperation` families (`import`, `replay`,
 * `crosswalk-import`, `export`, `stack-build`), exact pre-parse source-byte
 * SHA-256 digests, canonical `recipe_document_digest` (never compatibility
 * stamps), explicit `not_reached` vs `recorded` outputs, structured warnings
 * and errors, validation summary, double-finalize protection, and optional
 * durable NDJSON `record_written` audit event emission.
 *
 * 100% browser-safe: zero Node builtins, zero Obsidian runtime imports.
 */

import {
	EXECUTION_RECORD_SCHEMA_VERSION,
	isValidExecutionId,
	isValidSha256Digest,
	sha256CanonicalJson,
	sha256DigestBytes,
	utf8EncodeBytes,
	validateExecutionRecord,
	validateSafeRelativePath,
	type ClockPort,
	type ExecutionDiagnostic,
	type ExecutionId,
	type ExecutionIdGeneratorPort,
	type ExecutionInput,
	type ExecutionInputRole,
	type ExecutionInputSelectors,
	type ExecutionMappingSetRef,
	type ExecutionOperation,
	type ExecutionOutputDeletedItem,
	type ExecutionOutputItem,
	type ExecutionOutputs,
	type ExecutionOutputWrittenItem,
	type ExecutionProducerInfo,
	type ExecutionReceiptLocation,
	type ExecutionRecipeRef,
	type ExecutionRecord,
	type ExecutionStatus,
	type ExecutionStorePort,
	type ExecutionValidationSummary,
	type ExecutionWritePolicy,
	type ImportSetId,
	type ReceiptDestination,
	type RecipeSourceKind,
	type Sha256Digest,
} from '../contracts';
import type { AuditEventEmitter } from './audit-events';
import { defaultExecutionIdGenerator, defaultRealtimeClock } from './id-generator';

/**
 * Thrown when `ExecutionRecorder.finalize()` (or `finalizeSync()`) is called
 * more than once on the same session, enforcing the one-run-one-receipt rule.
 */
export class ExecutionRecorderAlreadyFinalizedError extends Error {
	readonly executionId: ExecutionId;

	constructor(executionId: ExecutionId) {
		super(`ExecutionRecorder "${executionId}" has already been finalized and cannot write a second receipt.`);
		this.name = 'ExecutionRecorderAlreadyFinalizedError';
		this.executionId = executionId;
	}
}

/**
 * Common optional configuration passed into runtime operation entrypoints
 * (`import`, `replay`, `crosswalk-import`, `export`, `stack-build`) to enable
 * terminal Execution Record capture without breaking existing callers.
 */
export interface ExecutionRecordingOptions {
	store: ExecutionStorePort;
	executionId?: ExecutionId;
	parentExecutionId?: ExecutionId;
	idGenerator?: ExecutionIdGeneratorPort;
	clock?: ClockPort;
	producer?: ExecutionProducerInfo;
	traceId?: string;
	auditEvents?: AuditEventEmitter;
	receiptDestination?: ReceiptDestination;
}

export interface ExecutionRecorderOptions {
	operation: ExecutionOperation;
	store: ExecutionStorePort;
	writePolicy: ExecutionWritePolicy;
	executionId?: ExecutionId;
	idGenerator?: ExecutionIdGeneratorPort;
	clock?: ClockPort;
	parentExecutionId?: ExecutionId;
	producer?: ExecutionProducerInfo;
	importSetId?: ImportSetId;
	destination?: string;
	traceId?: string;
	auditEvents?: AuditEventEmitter;
}

export interface AddInputBytesParams {
	role: ExecutionInputRole;
	label: string;
	bytes: Uint8Array | string;
	path?: string;
	mediaType?: string;
	selectors?: ExecutionInputSelectors;
}

export interface RecordWrittenOutputParams {
	path: string;
	action: 'created' | 'updated' | 'kept';
	bytes: Uint8Array | string;
	previousBytes?: Uint8Array | string;
	previousSha256?: Sha256Digest;
	curie?: string;
	kind?: string;
}

export interface RecordDeletedOutputParams {
	path: string;
	previousBytes?: Uint8Array | string;
	previousSha256?: Sha256Digest;
	byteLength?: number;
	curie?: string;
	kind?: string;
}

export interface FinalizeOptions {
	/** Optional reason when outputs remained `not_reached`. */
	notReachedReason?: string;
	/** Optional explicit finished_at timestamp override (for tests). */
	finishedAt?: string;
}

export interface FinalizedExecutionResult {
	record: ExecutionRecord;
	location: ExecutionReceiptLocation;
}

/**
 * Synchronous store extension (implemented by Node's `FsExecutionStore`) so
 * synchronous CLI paths like `tools/lib/stack-build.ts` share the exact same
 * `ExecutionRecorder` validation and double-finalize guard.
 */
export interface SyncExecutionStorePort extends ExecutionStorePort {
	createOnceSync(record: ExecutionRecord): ExecutionReceiptLocation;
}

function toUtf8Bytes(input: Uint8Array | string): Uint8Array {
	return typeof input === 'string' ? utf8EncodeBytes(input) : input;
}

function cleanSelectors(selectors?: ExecutionInputSelectors): ExecutionInputSelectors | undefined {
	if (!selectors) return undefined;
	const out: ExecutionInputSelectors = {};
	if (selectors.format && selectors.format.trim().length > 0) out.format = selectors.format;
	if (selectors.sheet && selectors.sheet.length > 0) out.sheet = selectors.sheet;
	if (selectors.header_row !== undefined && Number.isInteger(selectors.header_row) && selectors.header_row >= 0) {
		out.header_row = selectors.header_row;
	}
	if (selectors.iterator && selectors.iterator.length > 0) out.iterator = selectors.iterator;
	if (selectors.filter && selectors.filter.length > 0) out.filter = selectors.filter;
	return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeDiagnostic(diag: ExecutionDiagnostic): ExecutionDiagnostic {
	const code = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,63}$/.test(diag.code)
		? diag.code
		: 'runtime.diagnostic';
	const message = diag.message && diag.message.trim().length > 0 ? diag.message : 'Unspecified diagnostic';
	const pathOk = diag.path !== undefined && validateSafeRelativePath(diag.path).valid;
	const rowOk = diag.row !== undefined && Number.isInteger(diag.row) && diag.row >= 1;
	const stageOk = diag.stage !== undefined && diag.stage.trim().length > 0;
	return {
		code,
		message,
		...(pathOk ? { path: diag.path } : {}),
		...(rowOk ? { row: diag.row } : {}),
		...(stageOk ? { stage: diag.stage } : {}),
	};
}

/**
 * Single-execution audit recorder.
 */
export class ExecutionRecorder {
	readonly executionId: ExecutionId;
	readonly operation: ExecutionOperation;
	readonly startedAt: string;
	readonly traceId?: string;
	readonly parentExecutionId?: ExecutionId;

	private readonly store: ExecutionStorePort;
	private readonly clock: ClockPort;
	private readonly producer?: ExecutionProducerInfo;
	private readonly writePolicy: ExecutionWritePolicy;
	private readonly auditEvents?: AuditEventEmitter;

	private readonly inputs: ExecutionInput[] = [];
	private recipe?: ExecutionRecipeRef;
	private mappingSet?: ExecutionMappingSetRef;
	private importSetId?: ImportSetId;
	private destination?: string;

	private outputsState: 'not_reached' | 'recorded' = 'not_reached';
	private outputsNotReachedReason?: string;
	private readonly outputItemsByPath = new Map<string, ExecutionOutputItem>();
	private readonly outputPathOrder: string[] = [];

	private validation: ExecutionValidationSummary = {
		status: 'not_reached',
		checked_count: 0,
		passed_count: 0,
		failed_count: 0,
	};
	private readonly warnings: ExecutionDiagnostic[] = [];
	private readonly errors: ExecutionDiagnostic[] = [];

	private finalized = false;
	private finalizing = false;

	constructor(options: ExecutionRecorderOptions) {
		const id =
			options.executionId ??
			(options.idGenerator ?? defaultExecutionIdGenerator).nextExecutionId();
		if (!isValidExecutionId(id)) {
			throw new Error(`Invalid execution_id ${JSON.stringify(id)}: expected exec-<id> format`);
		}
		if (options.parentExecutionId !== undefined && !isValidExecutionId(options.parentExecutionId)) {
			throw new Error(
				`Invalid parent_execution_id ${JSON.stringify(options.parentExecutionId)}: expected exec-<id> format`,
			);
		}
		this.executionId = id;
		this.operation = options.operation;
		this.store = options.store;
		this.clock = options.clock ?? defaultRealtimeClock;
		this.startedAt = this.clock.nowIso();
		this.parentExecutionId = options.parentExecutionId;
		this.producer = options.producer ? { ...options.producer } : undefined;
		this.writePolicy = {
			source_copy: 'none',
			...options.writePolicy,
		};
		this.importSetId = options.importSetId;
		this.traceId = options.traceId && options.traceId.trim().length > 0 ? options.traceId : undefined;
		this.auditEvents = options.auditEvents;

		if (options.destination !== undefined && options.destination !== '') {
			this.setDestination(options.destination);
		}
	}

	get isFinalized(): boolean {
		return this.finalized;
	}

	private assertOpen(): void {
		if (this.finalized || this.finalizing) {
			throw new ExecutionRecorderAlreadyFinalizedError(this.executionId);
		}
	}

	addInput(input: ExecutionInput): this {
		this.assertOpen();
		if (!isValidSha256Digest(input.sha256)) {
			throw new Error(`Input "${input.label}" must provide a valid sha256-<64 hex> digest.`);
		}
		if (input.path !== undefined) {
			const check = validateSafeRelativePath(input.path);
			if (!check.valid) {
				throw new Error(`Invalid input path ${JSON.stringify(input.path)}: ${check.reason}`);
			}
		}
		const selectors = cleanSelectors(input.selectors);
		this.inputs.push({
			role: input.role,
			label: input.label,
			sha256: input.sha256,
			...(input.path !== undefined ? { path: input.path } : {}),
			...(input.byte_length !== undefined ? { byte_length: input.byte_length } : {}),
			...(input.media_type !== undefined && input.media_type.trim().length > 0
				? { media_type: input.media_type }
				: {}),
			...(selectors ? { selectors } : {}),
		});
		return this;
	}

	/**
	 * Hash raw pre-parse input bytes and attach them as an `ExecutionInput`.
	 */
	addInputBytes(params: AddInputBytesParams): ExecutionInput {
		const raw = toUtf8Bytes(params.bytes);
		const safePath =
			params.path !== undefined && validateSafeRelativePath(params.path).valid
				? params.path
				: undefined;
		const input: ExecutionInput = {
			role: params.role,
			label: params.label,
			...(safePath !== undefined ? { path: safePath } : {}),
			sha256: sha256DigestBytes(raw),
			byte_length: raw.byteLength,
			...(params.mediaType && params.mediaType.trim().length > 0 ? { media_type: params.mediaType } : {}),
			...(cleanSelectors(params.selectors) ? { selectors: cleanSelectors(params.selectors) } : {}),
		};
		this.addInput(input);
		return input;
	}

	/**
	 * Attach a canonical recipe reference pinned by its full normalized
	 * `recipe_document_digest` (never a reduced compatibility stamp).
	 */
	setRecipe(recipe: ExecutionRecipeRef): this {
		this.assertOpen();
		if (!isValidSha256Digest(recipe.recipe_document_digest)) {
			throw new Error('ExecutionRecipeRef.recipe_document_digest must be a valid sha256-<64 hex> digest.');
		}
		this.recipe = {
			id: recipe.id,
			recipe_document_digest: recipe.recipe_document_digest,
			...(recipe.source !== undefined ? { source: recipe.source } : {}),
		};
		return this;
	}

	/**
	 * Compute `recipe_document_digest` directly from a complete normalized
	 * canonical recipe document using `crosswalker-canonical-json-v1`.
	 */
	setRecipeDocument(id: string, normalizedRecipe: unknown, source?: RecipeSourceKind): ExecutionRecipeRef {
		const ref: ExecutionRecipeRef = {
			id,
			recipe_document_digest: sha256CanonicalJson(normalizedRecipe),
			...(source !== undefined ? { source } : {}),
		};
		this.setRecipe(ref);
		return ref;
	}

	setMappingSet(ref: ExecutionMappingSetRef): this {
		this.assertOpen();
		this.mappingSet = { ...ref };
		return this;
	}

	setImportSetId(importSetId: ImportSetId): this {
		this.assertOpen();
		this.importSetId = importSetId;
		return this;
	}

	setDestination(destination: string): this {
		this.assertOpen();
		if (destination === '') {
			this.destination = undefined;
			return this;
		}
		const check = validateSafeRelativePath(destination);
		if (!check.valid) {
			throw new Error(`Invalid destination ${JSON.stringify(destination)}: ${check.reason}`);
		}
		this.destination = destination;
		return this;
	}

	/**
	 * Mark that execution reached the write/output stage (so `outputs` becomes
	 * `{ state: 'recorded', items: [...] }`, even if zero files are written).
	 */
	markOutputsReached(): this {
		this.assertOpen();
		this.outputsState = 'recorded';
		this.outputsNotReachedReason = undefined;
		return this;
	}

	/**
	 * Explicitly annotate why execution stopped before reaching the output stage.
	 * Refuses to overwrite already-recorded outputs so retained writes are never hidden.
	 */
	markOutputsNotReached(reason?: string): this {
		this.assertOpen();
		if (this.outputItemsByPath.size > 0) {
			throw new Error('Cannot mark outputs as not_reached after output items have already been recorded.');
		}
		this.outputsState = 'not_reached';
		this.outputsNotReachedReason = reason && reason.trim().length > 0 ? reason : undefined;
		return this;
	}

	/**
	 * Record one output item. Deduplicates by `path` within the same execution
	 * (e.g., a note created in the row loop and enriched later in the same run
	 * keeps action `'created'` with its final post-write `sha256` and `byte_length`).
	 */
	recordOutput(item: ExecutionOutputItem): this {
		this.assertOpen();
		const check = validateSafeRelativePath(item.path);
		if (!check.valid) {
			throw new Error(`Invalid output path ${JSON.stringify(item.path)}: ${check.reason}`);
		}
		if (item.action === 'deleted') {
			if ('sha256' in item && (item as { sha256?: unknown }).sha256 !== undefined) {
				throw new Error(`Deleted output "${item.path}" must not carry sha256.`);
			}
		} else if (!isValidSha256Digest(item.sha256)) {
			throw new Error(`Written output "${item.path}" (${item.action}) must carry a valid sha256 digest.`);
		}

		this.outputsState = 'recorded';
		this.outputsNotReachedReason = undefined;

		const existing = this.outputItemsByPath.get(item.path);
		if (!existing) {
			this.outputPathOrder.push(item.path);
			this.outputItemsByPath.set(item.path, { ...item });
			return this;
		}

		if (item.action === 'deleted') {
			const merged: ExecutionOutputDeletedItem = {
				path: item.path,
				action: 'deleted',
				...(existing.previous_sha256 !== undefined
					? { previous_sha256: existing.previous_sha256 }
					: item.previous_sha256 !== undefined
						? { previous_sha256: item.previous_sha256 }
						: {}),
				...(item.byte_length !== undefined ? { byte_length: item.byte_length } : {}),
				...(item.curie !== undefined ? { curie: item.curie } : existing.curie !== undefined ? { curie: existing.curie } : {}),
				...(item.kind !== undefined ? { kind: item.kind } : existing.kind !== undefined ? { kind: existing.kind } : {}),
			};
			this.outputItemsByPath.set(item.path, merged);
			return this;
		}

		const action: ExecutionOutputWrittenItem['action'] =
			existing.action === 'created' ? 'created' : item.action;
		// An enrichment pass can update a file created earlier in this run.
		const previousSha = action === 'created' ? undefined : existing.previous_sha256 ?? item.previous_sha256;
		const merged: ExecutionOutputWrittenItem = {
			path: item.path,
			action,
			sha256: item.sha256,
			...(previousSha !== undefined ? { previous_sha256: previousSha } : {}),
			...(item.byte_length !== undefined ? { byte_length: item.byte_length } : {}),
			...(item.curie !== undefined ? { curie: item.curie } : existing.curie !== undefined ? { curie: existing.curie } : {}),
			...(item.kind !== undefined ? { kind: item.kind } : existing.kind !== undefined ? { kind: existing.kind } : {}),
		};
		this.outputItemsByPath.set(item.path, merged);
		return this;
	}

	/** Retain the observed output even when a concurrent edit makes the write fail. */
	recordObservedOutput(params: RecordWrittenOutputParams & { bytes: Uint8Array }, intended: string): void {
		this.recordWrittenOutput(params);
		const expected = utf8EncodeBytes(intended);
		if (params.bytes.length !== expected.length || params.bytes.some((byte, i) => byte !== expected[i])) {
			throw new Error(`Could not verify ${params.path}: the file changed while writing. Check for other writers and try again.`);
		}
	}

	recordWrittenOutput(params: RecordWrittenOutputParams): ExecutionOutputWrittenItem {
		const raw = toUtf8Bytes(params.bytes);
		const prevSha =
			params.previousSha256 ??
			(params.previousBytes !== undefined ? sha256DigestBytes(toUtf8Bytes(params.previousBytes)) : undefined);
		const item: ExecutionOutputWrittenItem = {
			path: params.path,
			action: params.action,
			sha256: sha256DigestBytes(raw),
			...(prevSha !== undefined ? { previous_sha256: prevSha } : {}),
			byte_length: raw.byteLength,
			...(params.curie !== undefined ? { curie: params.curie } : {}),
			...(params.kind !== undefined ? { kind: params.kind } : {}),
		};
		this.recordOutput(item);
		return item;
	}

	recordDeletedOutput(params: RecordDeletedOutputParams): ExecutionOutputDeletedItem {
		const prevRaw = params.previousBytes !== undefined ? toUtf8Bytes(params.previousBytes) : undefined;
		const prevSha =
			params.previousSha256 ?? (prevRaw !== undefined ? sha256DigestBytes(prevRaw) : undefined);
		const byteLength = params.byteLength ?? prevRaw?.byteLength;
		const item: ExecutionOutputDeletedItem = {
			path: params.path,
			action: 'deleted',
			...(prevSha !== undefined ? { previous_sha256: prevSha } : {}),
			...(byteLength !== undefined ? { byte_length: byteLength } : {}),
			...(params.curie !== undefined ? { curie: params.curie } : {}),
			...(params.kind !== undefined ? { kind: params.kind } : {}),
		};
		this.recordOutput(item);
		return item;
	}

	/** Count of output items currently recorded (for deciding `failed` vs `partial`). */
	get recordedOutputCount(): number {
		return this.outputItemsByPath.size;
	}

	/** True if at least one mutating write (`created`, `updated`, or `deleted`) has been recorded. */
	get hasRetainedWrites(): boolean {
		for (const item of this.outputItemsByPath.values()) {
			if (item.action === 'created' || item.action === 'updated' || item.action === 'deleted') {
				return true;
			}
		}
		return false;
	}

	setValidation(summary: ExecutionValidationSummary): this {
		this.assertOpen();
		this.validation = {
			status: summary.status,
			checked_count: summary.checked_count,
			passed_count: summary.passed_count,
			failed_count: summary.failed_count,
			...(summary.warning_count !== undefined ? { warning_count: summary.warning_count } : {}),
			...(summary.schema_ids && summary.schema_ids.length > 0
				? { schema_ids: Array.from(new Set(summary.schema_ids)) }
				: {}),
		};
		return this;
	}

	addWarning(diagnostic: ExecutionDiagnostic): this {
		this.assertOpen();
		this.warnings.push(sanitizeDiagnostic(diagnostic));
		return this;
	}

	addError(diagnostic: ExecutionDiagnostic): this {
		this.assertOpen();
		this.errors.push(sanitizeDiagnostic(diagnostic));
		return this;
	}

	/**
	 * Assemble and validate the terminal `ExecutionRecord` snapshot without persisting.
	 */
	buildRecord(status: ExecutionStatus, options: FinalizeOptions = {}): ExecutionRecord {
		const rawFinished = options.finishedAt ?? this.clock.nowIso();
		const startedMs = Date.parse(this.startedAt);
		const finishedMs = Date.parse(rawFinished);
		const finishedAt =
			!Number.isNaN(startedMs) && !Number.isNaN(finishedMs) && finishedMs < startedMs
				? this.startedAt
				: rawFinished;

		let outputs: ExecutionOutputs;
		if (this.outputsState === 'recorded') {
			outputs = {
				state: 'recorded',
				items: this.outputPathOrder.map((path) => ({ ...this.outputItemsByPath.get(path)! })),
			};
		} else {
			const reason = options.notReachedReason ?? this.outputsNotReachedReason;
			outputs = {
				state: 'not_reached',
				...(reason && reason.trim().length > 0 ? { reason } : {}),
			};
		}

		const record: ExecutionRecord = {
			schema_version: EXECUTION_RECORD_SCHEMA_VERSION,
			execution_id: this.executionId,
			...(this.parentExecutionId !== undefined ? { parent_execution_id: this.parentExecutionId } : {}),
			operation: this.operation,
			status,
			started_at: this.startedAt,
			finished_at: finishedAt,
			...(this.producer ? { producer: { ...this.producer } } : {}),
			inputs: this.inputs.map((inp) => ({ ...inp })),
			...(this.recipe ? { recipe: { ...this.recipe } } : {}),
			...(this.mappingSet ? { mapping_set: { ...this.mappingSet } } : {}),
			...(this.importSetId !== undefined ? { import_set_id: this.importSetId } : {}),
			...(this.destination !== undefined ? { destination: this.destination } : {}),
			write_policy: { ...this.writePolicy },
			outputs,
			validation: {
				...this.validation,
				...(this.validation.schema_ids ? { schema_ids: [...this.validation.schema_ids] } : {}),
			},
			warnings: this.warnings.map((w) => ({ ...w })),
			errors: this.errors.map((e) => ({ ...e })),
			...(this.traceId !== undefined ? { trace_id: this.traceId } : {}),
		};

		const checked = validateExecutionRecord(record);
		if (!checked.valid) {
			throw new Error(`ExecutionRecord failed validation before persistence: ${checked.errors.join('; ')}`);
		}
		return record;
	}

	/**
	 * Persist exactly one schema-valid terminal `ExecutionRecord` via
	 * `ExecutionStorePort.createOnce`. Protected against double-finalization.
	 */
	async finalize(
		status: ExecutionStatus,
		options: FinalizeOptions = {},
	): Promise<FinalizedExecutionResult> {
		if (this.finalized || this.finalizing) {
			throw new ExecutionRecorderAlreadyFinalizedError(this.executionId);
		}
		this.finalizing = true;
		try {
			const record = this.buildRecord(status, options);
			const location = await this.store.createOnce(record);
			this.finalized = true;
			if (this.auditEvents) {
				await this.auditEvents.emitRecordWritten({
					execution_id: record.execution_id,
					...(record.trace_id !== undefined ? { trace_id: record.trace_id } : {}),
					operation: record.operation,
					status: record.status,
					path: location.path,
					details: {
						destination: location.destination,
						outputs_state: record.outputs.state,
						output_count: record.outputs.state === 'recorded' ? record.outputs.items.length : 0,
						error_count: record.errors.length,
						warning_count: record.warnings.length,
					},
				});
			}
			return { record, location };
		} finally {
			this.finalizing = false;
		}
	}

	/**
	 * Synchronous finalization for synchronous Node callers using a
	 * `SyncExecutionStorePort` (such as `FsExecutionStore.createOnceSync`).
	 */
	finalizeSync(
		status: ExecutionStatus,
		syncStore: SyncExecutionStorePort,
		options: FinalizeOptions = {},
	): FinalizedExecutionResult {
		if (this.finalized || this.finalizing) {
			throw new ExecutionRecorderAlreadyFinalizedError(this.executionId);
		}
		this.finalizing = true;
		try {
			const record = this.buildRecord(status, options);
			const location = syncStore.createOnceSync(record);
			this.finalized = true;
			return { record, location };
		} finally {
			this.finalizing = false;
		}
	}
}
