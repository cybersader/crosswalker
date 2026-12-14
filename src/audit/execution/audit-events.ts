/**
 * Durable, non-stripped execution-keyed NDJSON audit event helpers.
 *
 * Strictly separate from rotating `DebugLog` (`src/utils/debug.ts`):
 * - Always active even when debug file logging is disabled/off.
 * - Keyed by `execution_id` and optional `trace_id`.
 * - Serialized as deterministic single-line canonical JSON + `\n`.
 * - Browser-safe with zero Node builtins or Obsidian runtime imports.
 */

import {
	canonicalJsonString,
	DEFAULT_EXECUTIONS_DIR,
	isValidExecutionId,
	sha256CanonicalJson,
	sha256DigestBytes,
	type PackageManifest,
	type PackageVerificationReport,
	validateSafeRelativePath,
	type ClockPort,
	type ExecutionId,
	type ExecutionOperation,
	type ExecutionStatus,
} from '../contracts';
import { defaultRealtimeClock } from './id-generator';

export const AUDIT_EVENT_SCHEMA_VERSION = '1.0.0' as const;
export const DEFAULT_AUDIT_EVENTS_PATH = `${DEFAULT_EXECUTIONS_DIR}/audit-events.ndjson` as const;

export const AUDIT_EVENT_TYPES = [
	'record_written',
	'commit_written',
	'package_verified',
	'package_signed',
	'manifest_published',
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

const AUDIT_EVENT_TYPE_SET: ReadonlySet<string> = new Set<string>(AUDIT_EVENT_TYPES);

export interface AuditEvent {
	schema_version: typeof AUDIT_EVENT_SCHEMA_VERSION;
	ts: string;
	event: AuditEventType;
	execution_id: ExecutionId;
	trace_id?: string;
	operation?: ExecutionOperation;
	status?: ExecutionStatus;
	path?: string;
	details?: Record<string, unknown>;
}

export interface AuditEventInput {
	event: AuditEventType;
	execution_id: ExecutionId;
	trace_id?: string;
	operation?: ExecutionOperation;
	status?: ExecutionStatus;
	path?: string;
	details?: Record<string, unknown>;
	ts?: string;
}

/** Package verification follows the execution-keyed event contract: use the
 * first execution in manifest order, as for publication. A package need not
 * reference a run. In that case encode its canonical manifest digest in the
 * event key, or the ZIP digest if no valid manifest exists. These correlation
 * keys are not receipts. No verification creates or updates an execution. */
export function packageVerificationEvent(
	{ manifest, report }: { manifest: PackageManifest | null; report: PackageVerificationReport },
	zipBytes: Uint8Array,
) {
	const digest = manifest ? sha256CanonicalJson(manifest) : sha256DigestBytes(zipBytes);
	const execution_id: ExecutionId = manifest?.executions[0] ?? `exec-${manifest ? 'manifest' : 'zip'}-${digest}`;
	return {
		execution_id,
		details: {
			package_id: manifest?.package_id ?? null,
			package_version: manifest?.package_version ?? null,
			package_kind: manifest?.package_kind ?? null,
			...(manifest ? { manifest_digest: digest } : { zip_digest: digest }),
			inventory_intact: report.inventory_intact,
			inventory_status: report.inventory_status,
			signature_valid: report.signature_valid,
			signature_status: report.signature_status,
			signer_trusted: report.signer_trusted,
			signer_trust_status: report.signer_trust_status,
			affected_files: report.affected_files ?? [],
		},
	};
}

export function isValidAuditEventType(value: unknown): value is AuditEventType {
	return typeof value === 'string' && AUDIT_EVENT_TYPE_SET.has(value);
}

function assertAuditEventValid(event: AuditEvent): void {
	if (event.schema_version !== AUDIT_EVENT_SCHEMA_VERSION) {
		throw new Error(`Invalid audit event schema_version: ${String(event.schema_version)}`);
	}
	if (!isValidAuditEventType(event.event)) {
		throw new Error(`Invalid audit event type: ${String(event.event)}`);
	}
	if (!isValidExecutionId(event.execution_id)) {
		throw new Error(`Invalid audit event execution_id: ${String(event.execution_id)}`);
	}
	if (typeof event.ts !== 'string' || event.ts.trim().length === 0) {
		throw new Error('Audit event ts must be a non-empty ISO 8601 timestamp string.');
	}
	if (event.trace_id !== undefined && (typeof event.trace_id !== 'string' || event.trace_id.trim().length === 0)) {
		throw new Error('Audit event trace_id must be a non-empty string when provided.');
	}
}

/**
 * Serialize one durable audit event to a single canonical JSON line (no trailing newline).
 */
export function serializeAuditEventLine(event: AuditEvent): string {
	assertAuditEventValid(event);
	const line = canonicalJsonString(event);
	if (line.includes('\n') || line.includes('\r')) {
		throw new Error('Serialized NDJSON audit event must not contain raw line breaks.');
	}
	return line;
}

/**
 * Serialize one durable audit event to an NDJSON record ending with `\n`.
 */
export function formatAuditEventNdjsonLine(event: AuditEvent): string {
	return `${serializeAuditEventLine(event)}\n`;
}

/**
 * Parse an NDJSON stream of durable audit events, ignoring empty trailing lines.
 */
export function parseAuditEventNdjson(ndjson: string): AuditEvent[] {
	const events: AuditEvent[] = [];
	const lines = ndjson.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const trimmed = lines[i].trim();
		if (trimmed.length === 0) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(`Invalid NDJSON audit event at line ${i + 1}: ${detail}`);
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error(`Invalid NDJSON audit event at line ${i + 1}: expected JSON object.`);
		}
		const candidate = parsed as AuditEvent;
		assertAuditEventValid(candidate);
		events.push(candidate);
	}
	return events;
}

/**
 * Append-only durable sink for single-line NDJSON audit events.
 */
export interface AuditEventSink {
	appendLine(lineWithNewline: string): Promise<void> | void;
}

/**
 * In-memory durable NDJSON sink for tests and isolated browser sessions.
 */
export class InMemoryAuditEventSink implements AuditEventSink {
	private readonly lines: string[] = [];

	appendLine(lineWithNewline: string): void {
		this.lines.push(lineWithNewline);
	}

	getLines(): readonly string[] {
		return [...this.lines];
	}

	toNdjson(): string {
		return this.lines.join('');
	}

	getEvents(): AuditEvent[] {
		return parseAuditEventNdjson(this.toNdjson());
	}
}

/**
 * Minimal browser-safe vault append adapter (structural subset of Obsidian's
 * `vault.adapter`, with zero Obsidian runtime import).
 */
export interface VaultAuditEventAdapter {
	append(relativePath: string, data: string): Promise<void>;
	exists?(relativePath: string): Promise<boolean>;
	mkdir?(relativePath: string): Promise<void>;
}

/**
 * Durable vault NDJSON sink writing to `_crosswalker/executions/audit-events.ndjson`
 * (or another safe vault-relative path). Serializes concurrent appends and
 * stays active regardless of `DebugLog` enabled/disabled state.
 */
export class VaultAuditEventSink implements AuditEventSink {
	readonly path: string;
	private readonly adapter: VaultAuditEventAdapter;
	private writeQueue: Promise<void> = Promise.resolve();

	constructor(adapter: VaultAuditEventAdapter, relativePath: string = DEFAULT_AUDIT_EVENTS_PATH) {
		const check = validateSafeRelativePath(relativePath);
		if (!check.valid) {
			throw new Error(`Invalid audit event log path ${JSON.stringify(relativePath)}: ${check.reason}`);
		}
		this.adapter = adapter;
		this.path = relativePath;
	}

	appendLine(lineWithNewline: string): Promise<void> {
		const run = async (): Promise<void> => {
			const slashIdx = this.path.lastIndexOf('/');
			if (slashIdx > 0 && this.adapter.mkdir) {
				const dir = this.path.slice(0, slashIdx);
				const parts = dir.split('/');
				for (let i = 1; i <= parts.length; i++) {
					const prefix = parts.slice(0, i).join('/');
					const already = this.adapter.exists ? await this.adapter.exists(prefix) : false;
					if (!already) {
						try {
							await this.adapter.mkdir(prefix);
						} catch {
							// Ignore benign directory-exists races.
						}
					}
				}
			}
			await this.adapter.append(this.path, lineWithNewline);
		};
		const next = this.writeQueue.then(run, run);
		this.writeQueue = next.catch(() => {});
		return next;
	}
}

export interface AuditEventEmitterOptions {
	sink: AuditEventSink;
	clock?: ClockPort;
	defaultTraceId?: string;
}

/**
 * Execution-keyed durable NDJSON audit event emitter.
 *
 * Always emits regardless of `DebugLog` state.
 */
export class AuditEventEmitter {
	private readonly sink: AuditEventSink;
	private readonly clock: ClockPort;
	private readonly defaultTraceId?: string;

	constructor(options: AuditEventEmitterOptions) {
		this.sink = options.sink;
		this.clock = options.clock ?? defaultRealtimeClock;
		this.defaultTraceId = options.defaultTraceId;
	}

	async emit(input: AuditEventInput): Promise<AuditEvent> {
		const traceId = input.trace_id ?? this.defaultTraceId;
		const event: AuditEvent = {
			schema_version: AUDIT_EVENT_SCHEMA_VERSION,
			ts: input.ts ?? this.clock.nowIso(),
			event: input.event,
			execution_id: input.execution_id,
			...(traceId !== undefined ? { trace_id: traceId } : {}),
			...(input.operation !== undefined ? { operation: input.operation } : {}),
			...(input.status !== undefined ? { status: input.status } : {}),
			...(input.path !== undefined ? { path: input.path } : {}),
			...(input.details !== undefined ? { details: input.details } : {}),
		};
		const line = formatAuditEventNdjsonLine(event);
		await this.sink.appendLine(line);
		return event;
	}

	emitRecordWritten(params: Omit<AuditEventInput, 'event'>): Promise<AuditEvent> {
		return this.emit({ ...params, event: 'record_written' });
	}

	emitCommitWritten(params: Omit<AuditEventInput, 'event'>): Promise<AuditEvent> {
		return this.emit({ ...params, event: 'commit_written' });
	}

	emitPackageVerified(params: Omit<AuditEventInput, 'event'>): Promise<AuditEvent> {
		return this.emit({ ...params, event: 'package_verified' });
	}

	emitPackageSigned(params: Omit<AuditEventInput, 'event'>): Promise<AuditEvent> {
		return this.emit({ ...params, event: 'package_signed' });
	}

	emitManifestPublished(params: Omit<AuditEventInput, 'event'>): Promise<AuditEvent> {
		return this.emit({ ...params, event: 'manifest_published' });
	}
}
