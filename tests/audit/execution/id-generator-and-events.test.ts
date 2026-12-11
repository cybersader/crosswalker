/**
 * Unit tests for `DefaultExecutionIdGenerator` (including strict independence
 * from CLI `--deterministic` clock/PRNG overrides) and durable execution-keyed
 * NDJSON audit events (staying active even when `DebugLog` is disabled).
 */

import { installDeterminism, DETERMINISTIC_PRODUCED_AT } from '../../../cli/crosswalker';
import { isValidExecutionId, type ExecutionId } from '../../../src/audit/contracts';
import {
	AUDIT_EVENT_TYPES,
	AuditEventEmitter,
	DefaultExecutionIdGenerator,
	InMemoryAuditEventSink,
	RealtimeClock,
	VaultAuditEventSink,
	formatAuditEventNdjsonLine,
	parseAuditEventNdjson,
	serializeAuditEventLine,
	type AuditEventType,
} from '../../../src/audit/execution';
import { DebugLog } from '../../../src/utils/debug';

describe('DefaultExecutionIdGenerator', () => {
	it('mints valid UUIDv7-shaped exec-<id> identifiers', () => {
		const gen = new DefaultExecutionIdGenerator();
		const ids = new Set<ExecutionId>();
		for (let i = 0; i < 50; i++) {
			const id = gen.nextExecutionId();
			expect(isValidExecutionId(id)).toBe(true);
			expect(id).toMatch(/^exec-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
			ids.add(id);
		}
		expect(ids.size).toBe(50);
	});

	it('remains strictly independent of CLI --deterministic clock and PRNG flags', () => {
		const gen = new DefaultExecutionIdGenerator();
		const clock = new RealtimeClock();
		const restore1 = installDeterminism();
		let batch1: ExecutionId[];
		let iso1: string;
		try {
			expect(new Date().toISOString()).toBe(DETERMINISTIC_PRODUCED_AT);
			iso1 = clock.nowIso();
			batch1 = [gen.nextExecutionId(), gen.nextExecutionId(), gen.nextExecutionId()];
		} finally {
			restore1();
		}

		const restore2 = installDeterminism();
		let batch2: ExecutionId[];
		try {
			expect(new Date().toISOString()).toBe(DETERMINISTIC_PRODUCED_AT);
			batch2 = [gen.nextExecutionId(), gen.nextExecutionId(), gen.nextExecutionId()];
		} finally {
			restore2();
		}

		expect(iso1).not.toBe(DETERMINISTIC_PRODUCED_AT);
		const all = [...batch1, ...batch2];
		for (const id of all) {
			expect(isValidExecutionId(id)).toBe(true);
		}
		// Distinct across two separate deterministic runs (never repeats pinned stream).
		expect(new Set(all).size).toBe(6);
	});

	it('stays strictly unique and monotonic within the same millisecond', () => {
		const fixedMs = Date.parse('2026-12-10T20:00:00.000Z');
		const fixedEntropy = new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0, 0x11, 0x22]);
		const gen = new DefaultExecutionIdGenerator({
			nowMs: () => fixedMs,
			randomBytes: () => fixedEntropy,
		});
		const id1 = gen.nextExecutionId();
		const id2 = gen.nextExecutionId();
		const id3 = gen.nextExecutionId();
		expect(new Set([id1, id2, id3]).size).toBe(3);
		expect(id1 < id2).toBe(true);
		expect(id2 < id3).toBe(true);
	});
});

describe('Durable NDJSON audit events', () => {
	const EXEC_ID: ExecutionId = 'exec-019b0a12-4c7d-7a8e-9f10-2b3c4d5e6f70';

	it('serializes all 5 audit event types as single-line NDJSON keyed by execution_id and trace_id', async () => {
		const sink = new InMemoryAuditEventSink();
		const emitter = new AuditEventEmitter({
			sink,
			clock: { nowIso: () => '2026-12-10T20:00:00.000Z' },
			defaultTraceId: 'trace-9f8e7d6c',
		});

		await emitter.emitRecordWritten({
			execution_id: EXEC_ID,
			operation: 'import',
			status: 'succeeded',
			path: `_crosswalker/executions/${EXEC_ID}.json`,
		});
		await emitter.emitCommitWritten({
			execution_id: EXEC_ID,
			details: { commit_seq: 1 },
		});
		await emitter.emitPackageVerified({
			execution_id: EXEC_ID,
			details: { inventory_intact: true, signature_valid: false, signer_trusted: false },
		});
		await emitter.emitPackageSigned({
			execution_id: EXEC_ID,
			path: 'package-manifest.json.sig',
		});
		await emitter.emitManifestPublished({
			execution_id: EXEC_ID,
			path: 'package-manifest.json',
		});

		const lines = sink.getLines();
		expect(lines).toHaveLength(AUDIT_EVENT_TYPES.length);
		for (const line of lines) {
			expect(line.endsWith('\n')).toBe(true);
			expect(line.slice(0, -1)).not.toContain('\n');
			expect(line.slice(0, -1)).not.toContain('\r');
		}

		const parsed = parseAuditEventNdjson(sink.toNdjson());
		expect(parsed.map((e) => e.event)).toEqual([...AUDIT_EVENT_TYPES] as AuditEventType[]);
		for (const event of parsed) {
			expect(event.execution_id).toBe(EXEC_ID);
			expect(event.trace_id).toBe('trace-9f8e7d6c');
			expect(event.ts).toBe('2026-12-10T20:00:00.000Z');
		}
	});

	it('stays active and persists durable NDJSON lines even when DebugLog is completely disabled', async () => {
		const appended = new Map<string, string>();
		const mockAdapter = {
			exists: jest.fn(async (p: string) => appended.has(p)),
			mkdir: jest.fn(async () => {}),
			append: jest.fn(async (p: string, data: string) => {
				appended.set(p, (appended.get(p) ?? '') + data);
			}),
		};
		const mockApp = {
			vault: {
				getAbstractFileByPath: () => null,
				adapter: mockAdapter,
			},
		};
		// Debug logging is explicitly OFF and minLevel is 'error'.
		const debug = new DebugLog(mockApp as never, false, false, { audit: false }, 'error');
		debug.info('audit', 'ignored', 'This debug event must NOT be written to crosswalker-debug.log');
		expect(appended.has('crosswalker-debug.log')).toBe(false);

		const vaultSink = new VaultAuditEventSink(mockAdapter);
		const emitter = new AuditEventEmitter({
			sink: vaultSink,
			clock: { nowIso: () => '2026-12-10T20:01:00.000Z' },
		});

		await emitter.emitRecordWritten({
			execution_id: EXEC_ID,
			trace_id: 'trace-durable-1',
			operation: 'replay',
			status: 'succeeded',
			path: `_crosswalker/executions/${EXEC_ID}.json`,
			details: { note: 'line\nwith\nescaped\nnewlines' },
		});

		expect(appended.has('crosswalker-debug.log')).toBe(false);
		const rawNdjson = appended.get(vaultSink.path) ?? '';
		expect(rawNdjson.trim().split('\n')).toHaveLength(1);
		const [event] = parseAuditEventNdjson(rawNdjson);
		expect(event.event).toBe('record_written');
		expect(event.execution_id).toBe(EXEC_ID);
		expect(event.trace_id).toBe('trace-durable-1');
		expect(event.details).toEqual({ note: 'line\nwith\nescaped\nnewlines' });
	});

	it('rejects invalid execution_id or event type during serialization', () => {
		expect(() =>
			serializeAuditEventLine({
				schema_version: '1.0.0',
				ts: '2026-12-10T20:00:00.000Z',
				event: 'record_written',
				execution_id: 'not-an-exec-id' as ExecutionId,
			}),
		).toThrow(/execution_id/);

		expect(() =>
			formatAuditEventNdjsonLine({
				schema_version: '1.0.0',
				ts: '2026-12-10T20:00:00.000Z',
				event: 'unknown_event' as AuditEventType,
				execution_id: EXEC_ID,
			}),
		).toThrow(/event type/);
	});
});
