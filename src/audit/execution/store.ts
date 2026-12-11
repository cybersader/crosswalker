/**
 * Browser-safe `ExecutionStorePort` implementations for terminal Execution Records.
 *
 * - `InMemoryExecutionStore`: create-once in-memory store for tests and ephemeral runs.
 * - `VaultExecutionStore`: create-once vault store writing canonical JSON to
 *   `_crosswalker/executions/<execution-id>.json` over a minimal vault adapter
 *   interface (survives set deletion, no automatic expiry, no source-file copies).
 * - `SeparateReceiptDestinationStore`: explicit pre-selected receipt sink for
 *   isolated browser stack builds (including failures with no ZIP output),
 *   guaranteeing zero writes to the active vault.
 *
 * Zero Node builtins and zero Obsidian runtime imports.
 */

import {
	DEFAULT_EXECUTIONS_DIR,
	ExecutionAlreadyExistsError,
	executionReceiptRelativePath,
	isValidExecutionId,
	parseExecutionRecord,
	serializeExecutionRecord,
	validateSafeRelativePath,
	type ExecutionId,
	type ExecutionListFilter,
	type ExecutionReceiptLocation,
	type ExecutionRecord,
	type ExecutionRecordSummary,
	type ExecutionStorePort,
	type ReceiptDestination,
} from '../contracts';

function compareNewestFirst(a: ExecutionRecordSummary, b: ExecutionRecordSummary): number {
	const finA = Date.parse(a.finished_at);
	const finB = Date.parse(b.finished_at);
	if (!Number.isNaN(finA) && !Number.isNaN(finB) && finA !== finB) {
		return finB - finA;
	}
	if (a.finished_at !== b.finished_at) {
		return a.finished_at < b.finished_at ? 1 : -1;
	}
	const startA = Date.parse(a.started_at);
	const startB = Date.parse(b.started_at);
	if (!Number.isNaN(startA) && !Number.isNaN(startB) && startA !== startB) {
		return startB - startA;
	}
	if (a.started_at !== b.started_at) {
		return a.started_at < b.started_at ? 1 : -1;
	}
	if (a.execution_id !== b.execution_id) {
		return a.execution_id < b.execution_id ? 1 : -1;
	}
	return 0;
}

export function toExecutionRecordSummary(record: ExecutionRecord, path: string): ExecutionRecordSummary {
	return {
		execution_id: record.execution_id,
		...(record.parent_execution_id !== undefined ? { parent_execution_id: record.parent_execution_id } : {}),
		operation: record.operation,
		status: record.status,
		started_at: record.started_at,
		finished_at: record.finished_at,
		path,
	};
}

export function filterAndSortExecutionSummaries(
	summaries: ExecutionRecordSummary[],
	filter?: ExecutionListFilter,
): ExecutionRecordSummary[] {
	let filtered = summaries;
	if (filter) {
		filtered = summaries.filter((item) => {
			if (filter.operation !== undefined && item.operation !== filter.operation) return false;
			if (filter.status !== undefined && item.status !== filter.status) return false;
			if (
				filter.parent_execution_id !== undefined &&
				item.parent_execution_id !== filter.parent_execution_id
			) {
				return false;
			}
			return true;
		});
	}
	const sorted = [...filtered].sort(compareNewestFirst);
	if (filter?.limit !== undefined) {
		const limit = Math.max(0, Math.floor(filter.limit));
		return sorted.slice(0, limit);
	}
	return sorted;
}

// ---------------------------------------------------------------------------
// InMemoryExecutionStore
// ---------------------------------------------------------------------------

interface StoredInMemoryReceipt {
	canonical: string;
	location: ExecutionReceiptLocation;
	summary: ExecutionRecordSummary;
}

export interface InMemoryExecutionStoreOptions {
	destination?: ReceiptDestination;
}

/**
 * Create-once in-memory `ExecutionStorePort`.
 */
export class InMemoryExecutionStore implements ExecutionStorePort {
	private readonly records = new Map<ExecutionId, StoredInMemoryReceipt>();
	private readonly destination: ReceiptDestination;

	constructor(options: InMemoryExecutionStoreOptions = {}) {
		this.destination = options.destination ?? 'memory';
	}

	createOnce(record: ExecutionRecord): Promise<ExecutionReceiptLocation> {
		const canonical = serializeExecutionRecord(record);
		if (this.records.has(record.execution_id)) {
			return Promise.reject(new ExecutionAlreadyExistsError(record.execution_id));
		}
		const path = executionReceiptRelativePath(record.execution_id);
		const location: ExecutionReceiptLocation = {
			execution_id: record.execution_id,
			destination: this.destination,
			path,
		};
		this.records.set(record.execution_id, {
			canonical,
			location,
			summary: toExecutionRecordSummary(record, path),
		});
		return Promise.resolve({ ...location });
	}

	get(executionId: ExecutionId): Promise<ExecutionRecord | null> {
		const entry = this.records.get(executionId);
		if (!entry) return Promise.resolve(null);
		const parsed = parseExecutionRecord(entry.canonical);
		if (!parsed.ok) {
			return Promise.reject(
				new Error(`Corrupted in-memory execution record "${executionId}": ${parsed.errors.join('; ')}`),
			);
		}
		return Promise.resolve(parsed.value);
	}

	has(executionId: ExecutionId): Promise<boolean> {
		return Promise.resolve(this.records.has(executionId));
	}

	list(filter?: ExecutionListFilter): Promise<readonly ExecutionRecordSummary[]> {
		const summaries: ExecutionRecordSummary[] = [];
		for (const entry of this.records.values()) {
			summaries.push({ ...entry.summary });
		}
		return Promise.resolve(filterAndSortExecutionSummaries(summaries, filter));
	}

	/** Return the canonical UTF-8 JSON text stored for `executionId`, or null. */
	getCanonicalJson(executionId: ExecutionId): string | null {
		return this.records.get(executionId)?.canonical ?? null;
	}
}

// ---------------------------------------------------------------------------
// VaultExecutionStore (Obsidian / browser-safe adapter)
// ---------------------------------------------------------------------------

/**
 * Minimal browser-safe vault storage adapter for `VaultExecutionStore`.
 *
 * Intentionally has zero `obsidian` runtime dependency; Obsidian callers can
 * adapt `app.vault` via `createObsidianVaultExecutionAdapter(app.vault)`.
 *
 * Gate 3 immutability rule: `create` is REQUIRED and MUST enforce exclusive
 * create-only semantics (failing with `EEXIST` or `"already exists"` when the
 * target path exists). Falling back to an overwriting `write()` is forbidden.
 */
export interface VaultExecutionStoreAdapter {
	exists(relativePath: string): Promise<boolean>;
	read(relativePath: string): Promise<string>;
	/**
	 * Exclusive create-only write primitive (e.g., Obsidian `vault.create` or an
	 * atomic `wx` create-only adapter). MUST reject if `relativePath` exists.
	 */
	create(relativePath: string, data: string): Promise<void>;
	mkdir?(relativePath: string): Promise<void>;
	/** Return child file relative paths (or basenames) under `relativeDir`. */
	listFiles?(relativeDir: string): Promise<readonly string[]>;
}

/**
 * Structural subset of Obsidian's `DataAdapter` (`app.vault.adapter`).
 */
export interface ObsidianDataAdapterLike {
	exists(normalizedPath: string): Promise<boolean>;
	read(normalizedPath: string): Promise<string>;
	mkdir?(normalizedPath: string): Promise<void>;
	list?(normalizedPath: string): Promise<{ files: string[]; folders: string[] }>;
}

/**
 * Structural subset of Obsidian's `Vault` (`app.vault`) providing exclusive
 * `vault.create(path, data)` plus `vault.adapter` metadata/read helpers.
 */
export interface ObsidianVaultLike {
	create(path: string, data: string): Promise<unknown>;
	adapter: ObsidianDataAdapterLike;
}

/**
 * Wrap an Obsidian `vault` (using exclusive `vault.create` and `vault.adapter`)
 * as a `VaultExecutionStoreAdapter`.
 */
export function createObsidianVaultExecutionAdapter(
	vault: ObsidianVaultLike,
): VaultExecutionStoreAdapter {
	const adapter = vault.adapter;
	return {
		exists: (path) => adapter.exists(path),
		read: (path) => adapter.read(path),
		create: async (path, data) => {
			await vault.create(path, data);
		},
		...(adapter.mkdir ? { mkdir: (path) => adapter.mkdir!(path) } : {}),
		...(adapter.list
			? {
				listFiles: async (dir) => {
					if (!(await adapter.exists(dir))) return [];
					const listed = await adapter.list!(dir);
					return listed.files;
				},
			}
			: {}),
	};
}

export interface VaultExecutionStoreOptions {
	/** Vault-relative executions folder. Defaults to `_crosswalker/executions`. */
	baseDir?: string;
}

function isAlreadyExistsError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const rec = error as { code?: unknown; message?: unknown };
	if (rec.code === 'EEXIST') return true;
	if (typeof rec.message === 'string' && /already exists/i.test(rec.message)) return true;
	return false;
}

async function ensureDirRecursive(adapter: VaultExecutionStoreAdapter, dir: string): Promise<void> {
	if (!adapter.mkdir || !dir) return;
	const parts = dir.split('/');
	for (let i = 1; i <= parts.length; i++) {
		const prefix = parts.slice(0, i).join('/');
		if (!(await adapter.exists(prefix))) {
			try {
				await adapter.mkdir(prefix);
			} catch (error) {
				if (!isAlreadyExistsError(error) && !(await adapter.exists(prefix))) {
					throw error;
				}
			}
		}
	}
}

/**
 * Create-once vault store persisting terminal Execution Records as canonical
 * JSON under `_crosswalker/executions/<execution-id>.json`.
 *
 * - Refuses overwrite with `ExecutionAlreadyExistsError`.
 * - Survives import-set deletion (independent storage namespace).
 * - No automatic expiry and never stores source-file copies.
 */
export class VaultExecutionStore implements ExecutionStorePort {
	readonly baseDir: string;
	private readonly adapter: VaultExecutionStoreAdapter;
	private readonly inFlight = new Set<ExecutionId>();

	constructor(adapter: VaultExecutionStoreAdapter, options: VaultExecutionStoreOptions = {}) {
		if (!adapter || typeof adapter.create !== 'function') {
			throw new Error('VaultExecutionStore requires an exclusive create() primitive; overwriting write() is not permitted.');
		}
		const dir = options.baseDir ?? DEFAULT_EXECUTIONS_DIR;
		const check = validateSafeRelativePath(dir);
		if (!check.valid) {
			throw new Error(`Invalid executions directory ${JSON.stringify(dir)}: ${check.reason}`);
		}
		this.adapter = adapter;
		this.baseDir = dir;
	}

	receiptPath(executionId: ExecutionId): string {
		if (!isValidExecutionId(executionId)) {
			throw new Error(`Invalid execution_id ${JSON.stringify(executionId)}: expected exec-<id> format`);
		}
		if (this.baseDir === DEFAULT_EXECUTIONS_DIR) {
			return executionReceiptRelativePath(executionId);
		}
		return `${this.baseDir}/${executionId}.json`;
	}

	async createOnce(record: ExecutionRecord): Promise<ExecutionReceiptLocation> {
		const canonical = serializeExecutionRecord(record);
		const executionId = record.execution_id;
		const path = this.receiptPath(executionId);

		if (this.inFlight.has(executionId)) {
			throw new ExecutionAlreadyExistsError(executionId);
		}
		this.inFlight.add(executionId);
		try {
			if (await this.adapter.exists(path)) {
				throw new ExecutionAlreadyExistsError(executionId);
			}
			await ensureDirRecursive(this.adapter, this.baseDir);
			try {
				await this.adapter.create(path, canonical);
			} catch (error) {
				if (isAlreadyExistsError(error)) {
					throw new ExecutionAlreadyExistsError(executionId);
				}
				throw error;
			}
			return {
				execution_id: executionId,
				destination: 'vault-executions',
				path,
			};
		} finally {
			this.inFlight.delete(executionId);
		}
	}

	async get(executionId: ExecutionId): Promise<ExecutionRecord | null> {
		if (!isValidExecutionId(executionId)) return null;
		const path = this.receiptPath(executionId);
		if (!(await this.adapter.exists(path))) return null;
		const raw = await this.adapter.read(path);
		const parsed = parseExecutionRecord(raw);
		if (!parsed.ok) {
			throw new Error(`Invalid ExecutionRecord at "${path}": ${parsed.errors.join('; ')}`);
		}
		return parsed.value;
	}

	async has(executionId: ExecutionId): Promise<boolean> {
		if (!isValidExecutionId(executionId)) return false;
		return this.adapter.exists(this.receiptPath(executionId));
	}

	async list(filter?: ExecutionListFilter): Promise<readonly ExecutionRecordSummary[]> {
		if (!this.adapter.listFiles) {
			return [];
		}
		if (!(await this.adapter.exists(this.baseDir))) {
			return [];
		}
		const entries = await this.adapter.listFiles(this.baseDir);
		const summaries: ExecutionRecordSummary[] = [];
		for (const entry of entries) {
			const normalized = entry.includes('/') ? entry : `${this.baseDir}/${entry}`;
			if (!normalized.endsWith('.json')) continue;
			const baseName = normalized.slice(normalized.lastIndexOf('/') + 1, -'.json'.length);
			if (!isValidExecutionId(baseName)) continue;
			const raw = await this.adapter.read(normalized);
			const parsed = parseExecutionRecord(raw);
			if (!parsed.ok) continue;
			summaries.push(toExecutionRecordSummary(parsed.value, normalized));
		}
		return filterAndSortExecutionSummaries(summaries, filter);
	}
}

// ---------------------------------------------------------------------------
// SeparateReceiptDestinationStore (browser isolated stack builds, etc.)
// ---------------------------------------------------------------------------

/**
 * Caller-selected receipt destination sink bound BEFORE execution starts
 * (for example, a File System Access API file handle, download trigger, or
 * external directory writer for isolated browser stack builds).
 *
 * Guarantees zero writes to the active vault, including on failures or
 * cancellations that emit no ZIP archive.
 */
export interface SeparateReceiptSink {
	/** Safe label describing the chosen receipt destination (never requires a host absolute path). */
	readonly destinationLabel: string;
	/**
	 * Persist the canonical JSON receipt exactly once.
	 * May return an optional reported path label; defaults to `destinationLabel` or `suggestedFilename`.
	 */
	writeReceiptOnce(
		executionId: ExecutionId,
		canonicalJson: string,
		suggestedFilename: string,
	): Promise<string | void> | string | void;
	/** Optional existence probe when backed by an inspectable store. */
	hasReceipt?(executionId: ExecutionId): Promise<boolean> | boolean;
	/** Optional read-back when backed by an inspectable store. */
	readReceipt?(executionId: ExecutionId): Promise<string | null> | string | null;
}

/**
 * Create-once `ExecutionStorePort` bound to a separately chosen destination sink.
 */
export class SeparateReceiptDestinationStore implements ExecutionStorePort {
	private readonly sink: SeparateReceiptSink;
	private readonly written = new Map<ExecutionId, { canonical: string; location: ExecutionReceiptLocation; summary: ExecutionRecordSummary }>();
	private readonly inFlight = new Set<ExecutionId>();

	constructor(sink: SeparateReceiptSink) {
		if (!sink.destinationLabel || sink.destinationLabel.trim().length === 0) {
			throw new Error('SeparateReceiptSink.destinationLabel must be a non-empty string.');
		}
		this.sink = sink;
	}

	async createOnce(record: ExecutionRecord): Promise<ExecutionReceiptLocation> {
		const canonical = serializeExecutionRecord(record);
		const executionId = record.execution_id;

		if (this.written.has(executionId) || this.inFlight.has(executionId)) {
			throw new ExecutionAlreadyExistsError(executionId);
		}
		this.inFlight.add(executionId);
		try {
			if (this.sink.hasReceipt && (await this.sink.hasReceipt(executionId))) {
				throw new ExecutionAlreadyExistsError(executionId);
			}
			const suggestedFilename = `${executionId}.json`;
			const reportedPath = await this.sink.writeReceiptOnce(executionId, canonical, suggestedFilename);
			const path =
				typeof reportedPath === 'string' && reportedPath.trim().length > 0
					? reportedPath
					: this.sink.destinationLabel;
			const location: ExecutionReceiptLocation = {
				execution_id: executionId,
				destination: 'separate-file',
				path,
			};
			this.written.set(executionId, {
				canonical,
				location,
				summary: toExecutionRecordSummary(record, path),
			});
			return { ...location };
		} finally {
			this.inFlight.delete(executionId);
		}
	}

	async get(executionId: ExecutionId): Promise<ExecutionRecord | null> {
		const cached = this.written.get(executionId);
		const raw = cached?.canonical ?? (this.sink.readReceipt ? await this.sink.readReceipt(executionId) : null);
		if (raw === null) return null;
		const parsed = parseExecutionRecord(raw);
		if (!parsed.ok) {
			throw new Error(`Invalid ExecutionRecord "${executionId}" from separate destination: ${parsed.errors.join('; ')}`);
		}
		return parsed.value;
	}

	async has(executionId: ExecutionId): Promise<boolean> {
		if (this.written.has(executionId)) return true;
		if (this.sink.hasReceipt) return Boolean(await this.sink.hasReceipt(executionId));
		return false;
	}

	list(filter?: ExecutionListFilter): Promise<readonly ExecutionRecordSummary[]> {
		const summaries: ExecutionRecordSummary[] = [];
		for (const entry of this.written.values()) {
			summaries.push({ ...entry.summary });
		}
		return Promise.resolve(filterAndSortExecutionSummaries(summaries, filter));
	}
}

export function createCallbackReceiptStore(
	destinationLabel: string,
	onWrite: (executionId: ExecutionId, canonicalJson: string, suggestedFilename: string) => Promise<string | void> | string | void,
): SeparateReceiptDestinationStore {
	return new SeparateReceiptDestinationStore({
		destinationLabel,
		writeReceiptOnce: onWrite,
	});
}
