/**
 * Unit tests for `InMemoryExecutionStore`, `VaultExecutionStore`,
 * `SeparateReceiptDestinationStore`, Node `FsExecutionStore` (`wx` create-once),
 * and `ExecutionRecorder` across all 5 operations and 4 terminal statuses.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	EXECUTION_OPERATIONS,
	EXECUTION_STATUSES,
	ExecutionAlreadyExistsError,
	canonicalJsonString,
	executionReceiptRelativePath,
	sha256DigestBytes,
	utf8EncodeBytes,
	validateExecutionRecord,
	type ExecutionId,
	type ExecutionOperation,
	type ExecutionRecord,
	type ExecutionStatus,
} from '../../../src/audit/contracts';
import {
	AuditEventEmitter,
	ExecutionRecorder,
	ExecutionRecorderAlreadyFinalizedError,
	InMemoryAuditEventSink,
	InMemoryExecutionStore,
	SeparateReceiptDestinationStore,
	VaultExecutionStore,
	createCallbackReceiptStore,
	createObsidianVaultExecutionAdapter,
	type VaultExecutionStoreAdapter,
} from '../../../src/audit/execution';
import { FsExecutionStore } from '../../../tools/lib/audit-execution-store';

function makeClock(times: string[]) {
	let idx = 0;
	return {
		nowIso: () => times[Math.min(idx++, times.length - 1)],
	};
}

function makeMockVaultAdapter() {
	const files = new Map<string, string>();
	const dirs = new Set<string>();
	const adapter: VaultExecutionStoreAdapter = {
		exists: async (p) => files.has(p) || dirs.has(p),
		read: async (p) => {
			const val = files.get(p);
			if (val === undefined) throw new Error(`ENOENT: ${p}`);
			return val;
		},
		create: async (p, data) => {
			if (files.has(p)) {
				const err = Object.assign(new Error(`File already exists: ${p}`), { code: 'EEXIST' });
				throw err;
			}
			files.set(p, data);
		},
		mkdir: async (p) => {
			dirs.add(p);
		},
		listFiles: async (dir) => {
			const prefix = `${dir}/`;
			return [...files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'));
		},
	};
	return { files, dirs, adapter };
}

describe('ExecutionRecorder', () => {
	it.each(EXECUTION_OPERATIONS)('records and validates operation "%s"', async (operation: ExecutionOperation) => {
		const store = new InMemoryExecutionStore();
		const auditSink = new InMemoryAuditEventSink();
		const auditEvents = new AuditEventEmitter({
			sink: auditSink,
			clock: makeClock(['2026-12-10T20:00:05.000Z']),
		});
		const parentId: ExecutionId = 'exec-parent-000001';
		const recorder = new ExecutionRecorder({
			operation,
			store,
			executionId: `exec-op-${operation}-0001`,
			...(operation === 'import' ? { parentExecutionId: parentId } : {}),
			writePolicy: {
				overwrite_mode: 'replace',
				target_kind: operation === 'stack-build' ? 'isolated-zip' : 'active-vault',
				receipt_destination: operation === 'stack-build' ? 'separate-file' : 'vault-executions',
				source_copy: 'none',
			},
			clock: makeClock(['2026-12-10T20:00:00.000Z', '2026-12-10T20:00:02.000Z']),
			producer: { kind: 'plugin-engine', name: 'crosswalker-plugin', version: '0.1.7' },
			traceId: 'trace-abc123',
			auditEvents,
		});

		const sourceBytes = utf8EncodeBytes('id,title\nAC-1,Policy\n');
		const input = recorder.addInputBytes({
			role: 'source',
			label: 'controls.csv',
			bytes: sourceBytes,
			mediaType: 'text/csv',
			selectors: { format: 'csv', header_row: 0 },
		});
		expect(input.sha256).toBe(sha256DigestBytes(sourceBytes));
		expect(input.byte_length).toBe(sourceBytes.byteLength);

		recorder.setRecipeDocument('nist-mini', { recipe: 'nist-mini', target: { layout: [] } }, 'built-in');
		recorder.recordWrittenOutput({
			path: 'Frameworks/NIST/AC-1.md',
			action: 'created',
			bytes: '# AC-1\n',
			curie: 'nist:AC-1',
			kind: 'concept-note',
		});
		recorder.setValidation({
			status: 'passed',
			checked_count: 1,
			passed_count: 1,
			failed_count: 0,
			schema_ids: ['https://crosswalker.dev/spec/tier1.schema.json'],
		});

		const { record, location } = await recorder.finalize('succeeded');
		expect(validateExecutionRecord(record).valid).toBe(true);
		expect(record.operation).toBe(operation);
		expect(record.status).toBe('succeeded');
		expect(location.execution_id).toBe(record.execution_id);
		expect(await store.has(record.execution_id)).toBe(true);

		const events = auditSink.getEvents();
		expect(events).toHaveLength(1);
		expect(events[0].event).toBe('record_written');
		expect(events[0].execution_id).toBe(record.execution_id);
		expect(events[0].trace_id).toBe('trace-abc123');
	});

	it.each(EXECUTION_STATUSES)('records terminal status "%s" validly', async (status: ExecutionStatus) => {
		const store = new InMemoryExecutionStore();
		const recorder = new ExecutionRecorder({
			operation: 'import',
			store,
			executionId: `exec-status-${status}-0001`,
			writePolicy: { overwrite_mode: 'replace', target_kind: 'active-vault', receipt_destination: 'vault-executions' },
			clock: makeClock(['2026-12-10T20:00:00.000Z', '2026-12-10T20:00:01.000Z']),
		});

		if (status === 'cancelled') {
			recorder.markOutputsNotReached('User cancelled operation');
		} else if (status === 'failed') {
			recorder.addError({ code: 'import.failed', message: 'Parse error' });
			recorder.markOutputsNotReached('Failed before writes');
		} else if (status === 'partial') {
			recorder.recordWrittenOutput({
				path: 'Frameworks/A.md',
				action: 'created',
				bytes: 'retained note',
			});
			recorder.recordDeletedOutput({
				path: 'Frameworks/Stale.md',
				previousBytes: 'old stale note',
			});
			recorder.addError({ code: 'import.row_error', message: 'Row 2 failed', row: 2 });
		} else {
			recorder.markOutputsReached();
		}

		const { record } = await recorder.finalize(status);
		expect(validateExecutionRecord(record)).toEqual({ valid: true, errors: [], rawErrors: undefined });
		expect(record.status).toBe(status);
		if (status === 'partial') {
			expect(record.outputs.state).toBe('recorded');
			if (record.outputs.state === 'recorded') {
				expect(record.outputs.items).toHaveLength(2);
				expect(record.outputs.items[0].action).toBe('created');
				expect('sha256' in record.outputs.items[0]).toBe(true);
				expect(record.outputs.items[1].action).toBe('deleted');
				expect('sha256' in record.outputs.items[1]).toBe(false);
				expect(record.outputs.items[1].previous_sha256).toBe(sha256DigestBytes(utf8EncodeBytes('old stale note')));
			}
		}
	});

	it('deduplicates repeated writes to the same path within one run and prevents double-finalize', async () => {
		const store = new InMemoryExecutionStore();
		const createSpy = jest.spyOn(store, 'createOnce');
		const recorder = new ExecutionRecorder({
			operation: 'import',
			store,
			executionId: 'exec-dedup-000001',
			writePolicy: { overwrite_mode: 'replace', target_kind: 'active-vault' },
			clock: makeClock(['2026-12-10T20:00:00.000Z', '2026-12-10T20:00:01.000Z']),
		});

		recorder.recordWrittenOutput({ path: 'Frameworks/A.md', action: 'created', bytes: 'v1' });
		recorder.recordWrittenOutput({ path: 'Frameworks/A.md', action: 'updated', previousBytes: 'v1', bytes: 'v2-enriched' });

		const { record } = await recorder.finalize('succeeded');
		expect(record.outputs.state).toBe('recorded');
		if (record.outputs.state === 'recorded') {
			expect(record.outputs.items).toHaveLength(1);
			expect(record.outputs.items[0].action).toBe('created');
			expect(record.outputs.items[0]).not.toHaveProperty('previous_sha256');
			expect(record.outputs.items[0].sha256).toBe(sha256DigestBytes(utf8EncodeBytes('v2-enriched')));
		}

		await expect(recorder.finalize('succeeded')).rejects.toThrow(ExecutionRecorderAlreadyFinalizedError);
		expect(createSpy).toHaveBeenCalledTimes(1);
	});
});

describe('ExecutionStorePort implementations (create-once immutability + listing)', () => {
	function makeRecord(id: ExecutionId, finishedAt: string, operation: ExecutionOperation = 'import', status: ExecutionStatus = 'succeeded', parentId?: ExecutionId): ExecutionRecord {
		return {
			schema_version: '1.0.0',
			execution_id: id,
			...(parentId ? { parent_execution_id: parentId } : {}),
			operation,
			status,
			started_at: '2026-12-10T18:00:00.000Z',
			finished_at: finishedAt,
			inputs: [],
			write_policy: { overwrite_mode: 'replace', target_kind: 'active-vault', receipt_destination: 'vault-executions', source_copy: 'none' },
			outputs: { state: 'recorded', items: [] },
			validation: { status: 'not_reached', checked_count: 0, passed_count: 0, failed_count: 0 },
			warnings: [],
			errors: [],
		};
	}

	it('InMemoryExecutionStore enforces create-once and lists newest-first with filters', async () => {
		const store = new InMemoryExecutionStore();
		const r1 = makeRecord('exec-mem-000001', '2026-12-10T18:01:00.000Z', 'import', 'succeeded');
		const r2 = makeRecord('exec-mem-000002', '2026-12-10T18:03:00.000Z', 'replay', 'succeeded');
		const r3 = makeRecord('exec-mem-000003', '2026-12-10T18:02:00.000Z', 'import', 'failed', 'exec-mem-000001');

		await store.createOnce(r1);
		await store.createOnce(r2);
		await store.createOnce(r3);

		await expect(store.createOnce(r1)).rejects.toThrow(ExecutionAlreadyExistsError);
		expect((await store.list()).map((s) => s.execution_id)).toEqual([
			'exec-mem-000002',
			'exec-mem-000003',
			'exec-mem-000001',
		]);
		expect((await store.list({ operation: 'import', status: 'failed' })).map((s) => s.execution_id)).toEqual(['exec-mem-000003']);
		expect((await store.list({ parent_execution_id: 'exec-mem-000001' })).map((s) => s.execution_id)).toEqual(['exec-mem-000003']);
		expect((await store.list({ limit: 2 })).map((s) => s.execution_id)).toEqual(['exec-mem-000002', 'exec-mem-000003']);

		// Defensive clone on get().
		const fetched = await store.get('exec-mem-000001');
		expect(fetched).toEqual(r1);
		fetched!.status = 'failed';
		expect((await store.get('exec-mem-000001'))?.status).toBe('succeeded');
	});

	it('VaultExecutionStore writes canonical JSON to _crosswalker/executions/<id>.json, refuses overwrite, and survives set deletion', async () => {
		const { files, adapter } = makeMockVaultAdapter();
		const store = new VaultExecutionStore(adapter);
		const r1 = makeRecord('exec-vault-000001', '2026-12-10T18:01:00.000Z', 'import', 'succeeded');
		const r2 = makeRecord('exec-vault-000002', '2026-12-10T18:05:00.000Z', 'export', 'succeeded');

		const loc = await store.createOnce(r1);
		expect(loc.destination).toBe('vault-executions');
		expect(loc.path).toBe(executionReceiptRelativePath('exec-vault-000001'));
		expect(files.get(loc.path)).toBe(canonicalJsonString(r1));

		// Refuses duplicate write without mutating stored bytes.
		const modified = { ...r1, status: 'failed' as const };
		await expect(store.createOnce(modified)).rejects.toThrow(ExecutionAlreadyExistsError);
		expect(files.get(loc.path)).toBe(canonicalJsonString(r1));

		await store.createOnce(r2);
		expect((await store.list()).map((s) => s.execution_id)).toEqual(['exec-vault-000002', 'exec-vault-000001']);

		// Simulate deleting all notes from an import set folder: receipts survive untouched.
		files.set('Frameworks/NIST/AC-1.md', '# AC-1');
		files.delete('Frameworks/NIST/AC-1.md');
		expect(await store.has('exec-vault-000001')).toBe(true);
		expect(await store.get('exec-vault-000001')).toEqual(r1);
	});

	it('VaultExecutionStore enforces create-once across concurrent instances and refuses adapters without exclusive create()', async () => {
		const { files, adapter } = makeMockVaultAdapter();
		// Delay exists() so two independent VaultExecutionStore instances both pass pre-checks concurrently.
		const delayedAdapter: VaultExecutionStoreAdapter = {
			...adapter,
			exists: async (p) => {
				await Promise.resolve();
				await Promise.resolve();
				return adapter.exists(p);
			},
		};

		const storeA = new VaultExecutionStore(delayedAdapter);
		const storeB = new VaultExecutionStore(delayedAdapter);
		const first = makeRecord('exec-race-000001', '2026-12-10T18:01:00.000Z', 'import', 'succeeded');
		const second = makeRecord('exec-race-000001', '2026-12-10T18:02:00.000Z', 'import', 'failed');

		const results = await Promise.allSettled([
			storeA.createOnce(first),
			storeB.createOnce(second),
		]);
		const fulfilled = results.filter((r) => r.status === 'fulfilled');
		const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(1);
		expect(rejected[0].reason).toBeInstanceOf(ExecutionAlreadyExistsError);
		expect(files.get(executionReceiptRelativePath('exec-race-000001'))).toBe(canonicalJsonString(first));

		// Adapters without an exclusive create() primitive must be rejected upfront.
		const unsafeAdapter = {
			exists: adapter.exists,
			read: adapter.read,
		} as unknown as VaultExecutionStoreAdapter;
		expect(() => new VaultExecutionStore(unsafeAdapter)).toThrow(/exclusive create\(\) primitive/i);

		// createObsidianVaultExecutionAdapter routes strictly through exclusive vault.create().
		const obsFiles = new Map<string, string>();
		const obsVaultAdapter = createObsidianVaultExecutionAdapter({
			create: async (p, data) => {
				if (obsFiles.has(p)) throw new Error('File already exists.');
				obsFiles.set(p, data);
			},
			adapter: {
				exists: async (p) => obsFiles.has(p),
				read: async (p) => obsFiles.get(p) ?? '',
			},
		});
		const obsStore = new VaultExecutionStore(obsVaultAdapter);
		await obsStore.createOnce(first);
		await expect(obsStore.createOnce(second)).rejects.toThrow(ExecutionAlreadyExistsError);
		expect(obsFiles.get(executionReceiptRelativePath('exec-race-000001'))).toBe(canonicalJsonString(first));
	});

	it('SeparateReceiptDestinationStore writes to a separate sink without touching any vault', async () => {
		const captured = new Map<string, string>();
		const store = createCallbackReceiptStore('external-receipts/stack.json', (id, canonicalJson, suggested) => {
			captured.set(suggested, canonicalJson);
			return `external-receipts/${id}.json`;
		});
		const record = makeRecord('exec-sep-000001', '2026-12-10T18:01:00.000Z', 'stack-build', 'succeeded');
		const loc = await store.createOnce(record);
		expect(loc.destination).toBe('separate-file');
		expect(loc.path).toBe('external-receipts/exec-sep-000001.json');
		expect(captured.get('exec-sep-000001.json')).toBe(canonicalJsonString(record));
		await expect(store.createOnce(record)).rejects.toThrow(ExecutionAlreadyExistsError);
		expect(await store.get('exec-sep-000001')).toEqual(record);

		const directStore = new SeparateReceiptDestinationStore({
			destinationLabel: 'custom-label.json',
			writeReceiptOnce: () => undefined,
		});
		const loc2 = await directStore.createOnce(record);
		expect(loc2.path).toBe('custom-label.json');
	});

	it('FsExecutionStore enforces atomic wx create-once across concurrent and repeated writes', async () => {
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-exec-store-'));
		try {
			const vaultDir = path.join(tmpRoot, 'vault');
			const vaultStore = FsExecutionStore.forVault(vaultDir);
			const r1 = makeRecord('exec-fs-000001', '2026-12-10T18:01:00.000Z', 'import', 'succeeded');
			const r2 = makeRecord('exec-fs-000002', '2026-12-10T18:02:00.000Z', 'replay', 'succeeded');

			// Concurrent wx race: exactly 1 succeeds, others reject with ExecutionAlreadyExistsError.
			const settled = await Promise.allSettled([
				vaultStore.createOnce(r1),
				vaultStore.createOnce(r1),
				vaultStore.createOnce(r1),
			]);
			const fulfilled = settled.filter((s) => s.status === 'fulfilled');
			const rejected = settled.filter((s) => s.status === 'rejected') as PromiseRejectedResult[];
			expect(fulfilled).toHaveLength(1);
			expect(rejected).toHaveLength(2);
			for (const rej of rejected) {
				expect(rej.reason).toBeInstanceOf(ExecutionAlreadyExistsError);
			}

			const expectedFile = path.join(vaultDir, '_crosswalker', 'executions', 'exec-fs-000001.json');
			expect(fs.readFileSync(expectedFile, 'utf8')).toBe(canonicalJsonString(r1));

			// Sync createOnceSync + duplicate rejection.
			const loc2 = vaultStore.createOnceSync(r2);
			expect(loc2.path).toBe('_crosswalker/executions/exec-fs-000002.json');
			expect(() => vaultStore.createOnceSync(r2)).toThrow(ExecutionAlreadyExistsError);

			expect((await vaultStore.list()).map((s) => s.execution_id)).toEqual([
				'exec-fs-000002',
				'exec-fs-000001',
			]);

			// Separate file mode for CLI stack build.
			const separateFile = path.join(tmpRoot, 'external', 'stack-receipt.json');
			const fileStore = FsExecutionStore.forFile(separateFile);
			const stackRec = makeRecord('exec-fs-stack-001', '2026-12-10T18:05:00.000Z', 'stack-build', 'succeeded');
			const stackLoc = await fileStore.createOnce(stackRec);
			expect(stackLoc.destination).toBe('separate-file');
			expect(stackLoc.path).toBe('stack-receipt.json');
			expect(fs.readFileSync(separateFile, 'utf8')).toBe(canonicalJsonString(stackRec));
			await expect(fileStore.createOnce(stackRec)).rejects.toThrow(ExecutionAlreadyExistsError);
		} finally {
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	});
});
