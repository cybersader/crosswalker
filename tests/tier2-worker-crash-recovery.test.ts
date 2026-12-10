/**
 * tier2-worker-crash-recovery.test.ts — automatic mid-session crash recovery
 * for the Tier 2 SQLite Worker (ROADMAP.md:80).
 *
 * Exercises the real `src/tier2/sidecar.ts`, `src/tier2/worker-db.ts`, and
 * `src/tier2/worker-source.ts` behind the in-process Worker transport and
 * `node:sqlite`-backed fake SAH pool.
 */

import * as path from 'node:path';
import { installFakeSqlite3, clearFakeSqlite3 } from './helpers/fake-sqlite-wasm';
import {
	createInProcessWorkerFactory,
	type InProcessWorker,
	type InProcessWorkerFactory,
} from './helpers/in-process-worker';
import type { SidecarRecoveryEvent } from '../src/tier2/sidecar';

const FAKE_MODULE_PATH = path.join(__dirname, 'helpers', 'fake-sqlite-wasm.ts');
const DEFAULT_PATH = '.crosswalker.sqlite';

type SidecarModule = typeof import('../src/tier2/sidecar');
type WorkerDbModule = typeof import('../src/tier2/worker-db');

interface TestPlugin {
	manifest: { id: string };
	app: Record<string, unknown>;
}

function createPlugin(): TestPlugin {
	return {
		manifest: { id: 'crosswalker' },
		app: {
			appId: 'crash-recovery-test-vault',
			vault: {
				getName: () => 'crash-recovery-test-vault',
				configDir: '.obsidian',
				adapter: {
					readBinary: jest.fn(() => { throw new Error('unexpected sqlite asset readBinary'); }),
					read: jest.fn(() => { throw new Error('unexpected sqlite asset read'); }),
					getResourcePath: jest.fn(() => { throw new Error('unexpected sqlite asset resource path'); }),
				},
			},
		},
	};
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
	const started = Date.now();
	while (!condition()) {
		if (Date.now() - started > timeoutMs) throw new Error('condition not reached in time');
		await sleep(5);
	}
}

async function seedConcept(db: any, curie: string, title = curie): Promise<void> {
	await db.exec({
		sql: `INSERT INTO ontologies (id, name, version, base_path, recipe_id, imported_at, control_count)
			VALUES ('ex', 'Example', '1.0', 'Frameworks/ex', 'r1', '2026-10-03T00:00:00.000Z', 1)
			ON CONFLICT(id) DO NOTHING`,
	});
	await db.exec({
		sql: `INSERT INTO concepts (ontology_id, curie, vault_path, source_hash, title, status, imported_at, modified_at)
			VALUES ('ex', $curie, $path, 'hash', $title, 'active', '2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z')`,
		bind: { $curie: curie, $path: `Frameworks/ex/${curie}.md`, $title: title },
	});
}

async function listCuries(db: any): Promise<string[]> {
	const rows = await db.exec({
		sql: 'SELECT curie FROM concepts ORDER BY curie',
		rowMode: 'array',
		returnValue: 'resultRows',
	}) as unknown[][];
	return rows.map((row) => String(row[0]));
}

describe('Tier 2 Worker mid-session crash recovery', () => {
	let sidecar: SidecarModule;
	let workerDb: WorkerDbModule;
	let plugin: TestPlugin;
	let originalCreate: unknown;
	let originalRevoke: unknown;
	let warnSpy: jest.SpyInstance;

	function installFactory(onCreate?: (worker: InProcessWorker, index: number) => void): InProcessWorkerFactory {
		const factory = createInProcessWorkerFactory({ onCreate });
		workerDb.setTier2WorkerFactory(factory);
		return factory;
	}

	beforeEach(() => {
		jest.resetModules();
		sidecar = require('../src/tier2/sidecar');
		workerDb = require('../src/tier2/worker-db');
		plugin = createPlugin();

		const urlCtor = URL as unknown as Record<string, unknown>;
		originalCreate = urlCtor.createObjectURL;
		originalRevoke = urlCtor.revokeObjectURL;
		urlCtor.createObjectURL = jest.fn(() => FAKE_MODULE_PATH);
		urlCtor.revokeObjectURL = jest.fn();

		warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	afterEach(async () => {
		await sidecar.shutdownSidecarHost(10);
		workerDb.setTier2WorkerFactory(null);
		const urlCtor = URL as unknown as Record<string, unknown>;
		urlCtor.createObjectURL = originalCreate;
		urlCtor.revokeObjectURL = originalRevoke;
		warnSpy.mockRestore();
		clearFakeSqlite3();
	});

	// ------------------------------------------------------------------
	// 1. Automatic respawn, reopen, and resumed query operation
	// ------------------------------------------------------------------

	describe('automatic respawn and reopen', () => {
		it('reopens against persisted storage after an idle Worker error and resumes queries', async () => {
			installFakeSqlite3();
			const factory = installFactory();
			const events: SidecarRecoveryEvent[] = [];

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 10 },
				onRecovered: (event) => { events.push(event); },
			});
			await seedConcept(handle.db, 'ex:A', 'Concept A');
			expect(await listCuries(handle.db)).toEqual(['ex:A']);
			expect(factory.created).toHaveLength(1);

			// Crash the Worker while idle.
			factory.created[0].crash('out of memory');
			expect(factory.created[0].terminated).toBe(true);

			// Queries resume automatically against the reopened persisted index.
			expect(await listCuries(handle.db)).toEqual(['ex:A']);
			expect(factory.created).toHaveLength(2);
			expect(handle.info().persistent).toBe(true);
			expect(sidecar.lastSidecarInfo()?.persistent).toBe(true);
			expect(sidecar.searchIndexStatusLine(handle.info())).toBe('Search index: stored on this device');

			await until(() => events.length === 1);
			expect(events[0]).toMatchObject({
				outcome: 'reopened',
				schemaRebuilt: false,
				attempts: 1,
				info: { vfs: 'opfs-sahpool', persistent: true },
			});

			// Writes also work on the replacement Worker.
			await seedConcept(handle.db, 'ex:B', 'Concept B');
			expect(await listCuries(handle.db)).toEqual(['ex:A', 'ex:B']);
			await handle.close();
		});

		it('recovers automatically after a channel messageerror', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 5 },
			});
			await seedConcept(handle.db, 'ex:M1');

			factory.created[0].messageError();
			expect(await listCuries(handle.db)).toEqual(['ex:M1']);
			expect(factory.created).toHaveLength(2);
			expect(handle.info().persistent).toBe(true);
			await handle.close();
		});

		it('recovers automatically when postMessage fails on a closed port', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 5 },
			});
			await seedConcept(handle.db, 'ex:P1');

			// Simulate closed port / broken channel on the active Worker.
			factory.created[0].failPostMessage(new Error('port closed'));

			// Idempotent read detects channel failure, respawns, and returns persisted data.
			expect(await listCuries(handle.db)).toEqual(['ex:P1']);
			expect(factory.created).toHaveLength(2);
			expect(factory.created[0].terminated).toBe(true);
			expect(handle.info().persistent).toBe(true);
			await handle.close();
		});

		it('retries in-flight idempotent reads once after reopen and coalesces concurrent callers', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 10 },
			});
			await seedConcept(handle.db, 'ex:R1');
			await seedConcept(handle.db, 'ex:R2');

			const firstWorker = factory.created[0];
			firstWorker.hold();

			// Queue two concurrent idempotent reads (SELECT and WITH ... SELECT).
			const read1 = listCuries(handle.db);
			const read2 = handle.db.exec({
				sql: 'WITH ids AS (SELECT curie FROM concepts) SELECT COUNT(*) FROM ids',
				rowMode: 'array',
				returnValue: 'resultRows',
			});
			await sleep(10);

			// Crash while both reads are in flight.
			firstWorker.crash('worker killed');

			const [curies, countRows] = await Promise.all([read1, read2]);
			expect(curies).toEqual(['ex:R1', 'ex:R2']);
			expect(countRows).toEqual([[2]]);
			// Both coalesced onto a single replacement Worker.
			expect(factory.created).toHaveLength(2);
			await handle.close();
		});

		it('rejects broken in-flight writes and execBatch cleanly without duplicating writes, then recovers', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 10 },
			});
			await handle.db.exec('CREATE TABLE counter (id INTEGER PRIMARY KEY AUTOINCREMENT, tag TEXT)');

			const firstWorker = factory.created[0];
			firstWorker.hold();

			const inFlightWrite = handle.db.exec({
				sql: 'INSERT INTO counter (tag) VALUES ($tag)',
				bind: { $tag: 'write-1' },
			});
			const inFlightBatch = handle.db.execBatch([
				{ sql: 'INSERT INTO counter (tag) VALUES ($tag)', bind: { $tag: 'batch-1' } },
			]);
			await sleep(10);

			firstWorker.crash('segfault');

			await expect(inFlightWrite).rejects.toThrow(/stopped: segfault/);
			await expect(inFlightBatch).rejects.toThrow(/stopped: segfault/);

			// The replacement Worker must NOT have replayed the broken write or batch.
			await until(() => factory.created.length === 2);
			const rows = await handle.db.exec({
				sql: 'SELECT tag FROM counter ORDER BY id',
				rowMode: 'array',
				returnValue: 'resultRows',
			});
			// At most the first write could have run before crash (never duplicated);
			// the batch queued behind it never ran.
			const writeTags = rows.map((row) => String(row[0]));
			expect(writeTags.filter((tag) => tag === 'write-1').length).toBeLessThanOrEqual(1);
			expect(writeTags).not.toContain('batch-1');

			// Subsequent writes succeed cleanly on the replacement Worker.
			await handle.db.exec({
				sql: 'INSERT INTO counter (tag) VALUES ($tag)',
				bind: { $tag: 'after-recovery' },
			});
			const after = await handle.db.exec({
				sql: 'SELECT tag FROM counter WHERE tag = $tag',
				bind: { $tag: 'after-recovery' },
				rowMode: 'array',
				returnValue: 'resultRows',
			});
			expect(after).toEqual([['after-recovery']]);
			await handle.close();
		});

		it('does not trigger recovery on ordinary SQL errors from a healthy Worker', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { backoffBaseMs: 5 },
			});

			await expect(
				handle.db.exec({
					sql: 'SELECT * FROM table_that_does_not_exist',
					rowMode: 'array',
					returnValue: 'resultRows',
				}),
			).rejects.toThrow(/no such table/i);

			await sleep(25);
			expect(factory.created).toHaveLength(1);
			expect(factory.created[0].terminated).toBe(false);
			await handle.close();
		});
	});

	// ------------------------------------------------------------------
	// 2. Bounded fallback to visible main-thread memory
	// ------------------------------------------------------------------

	describe('bounded fallback to visible main-thread memory', () => {
		it('stops after the retry cap on persistent respawn failures and falls back visibly to memory', async () => {
			installFakeSqlite3();
			const events: SidecarRecoveryEvent[] = [];
			const spawnTimes: number[] = [];

			const factory = installFactory((worker, index) => {
				spawnTimes.push(Date.now());
				if (index >= 1) {
					// Every replacement Worker crashes as soon as init is posted.
					const originalPost = worker.postMessage.bind(worker);
					worker.postMessage = (message: unknown) => {
						originalPost(message);
						setTimeout(() => worker.crash(`fatal startup crash #${index}`), 0);
					};
				}
			});

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 3, backoffBaseMs: 25, backoffMaxMs: 200 },
				onRecovered: (event) => { events.push(event); },
			});
			await seedConcept(handle.db, 'ex:Before');
			expect(handle.info().persistent).toBe(true);

			const crashAt = Date.now();
			factory.created[0].crash('initial crash');

			// Wait for recovery to exhaust all 3 retries and switch to main-thread memory.
			await until(() => !handle.info().persistent);

			// Exactly 1 initial Worker + 3 bounded retries (never infinite-loops).
			expect(factory.created).toHaveLength(4);
			expect(factory.created.every((worker) => worker.terminated)).toBe(true);
			// Backoff delays accumulated (25 + 50 + 100 = 175 ms nominal).
			expect(spawnTimes[3] - crashAt).toBeGreaterThanOrEqual(120);

			// Visible fallback contract (W5 / sidecar.ts:285-319).
			expect(handle.info()).toEqual({ vfs: 'memory', persistent: false, filename: '' });
			expect(sidecar.lastSidecarInfo()).toEqual({ vfs: 'memory', persistent: false, filename: '' });
			expect(sidecar.searchIndexStatusLine(handle.info())).toBe(
				'Search index: in memory, rebuilt each time Obsidian starts',
			);
			expect(sidecar.searchIndexStatusLine(sidecar.lastSidecarInfo())).toBe(
				'Search index: in memory, rebuilt each time Obsidian starts',
			);
			expect(
				warnSpy.mock.calls.some((call) => String(call[0]).includes('falling back to in-memory sidecar')),
			).toBe(true);

			await until(() => events.length === 1);
			expect(events[0]).toMatchObject({
				outcome: 'fallback-memory',
				schemaRebuilt: true,
				attempts: 3,
				info: { vfs: 'memory', persistent: false, filename: '' },
			});

			// Main-thread in-memory database has the schema and accepts writes & queries.
			await seedConcept(handle.db, 'ex:MemOnly');
			expect(await listCuries(handle.db)).toEqual(['ex:MemOnly']);

			// No extra Workers spawn after falling back.
			await sleep(60);
			expect(factory.created).toHaveLength(4);
			await handle.close();
		});

		it('falls back to main-thread memory when replacement Workers keep crashing after reopen (crash-loop)', async () => {
			installFakeSqlite3();
			const factory = installFactory();
			const events: SidecarRecoveryEvent[] = [];

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 2, backoffBaseMs: 5, stabilityWindowMs: 60_000 },
				onRecovered: (event) => { events.push(event); },
			});
			await seedConcept(handle.db, 'ex:Loop1');

			// Crash 1 -> respawn attempt 1 succeeds.
			factory.created[0].crash('crash 1');
			expect(await listCuries(handle.db)).toEqual(['ex:Loop1']);
			expect(factory.created).toHaveLength(2);
			expect(handle.info().persistent).toBe(true);

			// Crash 2 -> respawn attempt 2 succeeds.
			factory.created[1].crash('crash 2');
			expect(await listCuries(handle.db)).toEqual(['ex:Loop1']);
			expect(factory.created).toHaveLength(3);
			expect(handle.info().persistent).toBe(true);

			// Crash 3 -> budget (2) exhausted; falls back immediately without spawning a 4th Worker.
			factory.created[2].crash('crash 3');
			await until(() => !handle.info().persistent);
			expect(factory.created).toHaveLength(3);
			expect(handle.info()).toEqual({ vfs: 'memory', persistent: false, filename: '' });

			await until(() => events.length === 3);
			expect(events.map((event) => event.outcome)).toEqual(['reopened', 'reopened', 'fallback-memory']);

			// Operations continue working on main-thread memory.
			await seedConcept(handle.db, 'ex:AfterLoop');
			expect(await listCuries(handle.db)).toEqual(['ex:AfterLoop']);
			await handle.close();
		});

		it('rejects a broken in-flight read cleanly when recovery falls back to an empty in-memory DB', async () => {
			installFakeSqlite3();
			const factory = installFactory((worker, index) => {
				if (index >= 1) {
					const originalPost = worker.postMessage.bind(worker);
					worker.postMessage = (message: unknown) => {
						originalPost(message);
						setTimeout(() => worker.crash('cannot reopen'), 0);
					};
				}
			});

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 2, backoffBaseMs: 5 },
			});
			await seedConcept(handle.db, 'ex:Persisted');

			factory.created[0].hold();
			const pendingRead = listCuries(handle.db);
			await sleep(10);
			factory.created[0].crash('fatal');

			// Rejects rather than silently returning [] for a pre-crash read.
			await expect(pendingRead).rejects.toThrow(/stopped: fatal/);
			expect(handle.info().persistent).toBe(false);

			// Subsequent reads/writes work on the active in-memory DB.
			expect(await listCuries(handle.db)).toEqual([]);
			await seedConcept(handle.db, 'ex:Rehydrated');
			expect(await listCuries(handle.db)).toEqual(['ex:Rehydrated']);
			await handle.close();
		});

		it('does not let clearSidecar falsely claim no persistent store after a persistent session fell back to memory', async () => {
			installFakeSqlite3();
			const factory = installFactory((worker, index) => {
				if (index >= 1) {
					const originalPost = worker.postMessage.bind(worker);
					worker.postMessage = (message: unknown) => {
						originalPost(message);
						setTimeout(() => worker.crash('storage unreachable'), 0);
					};
				}
			});

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 1, backoffBaseMs: 5 },
			});
			factory.created[0].crash('crash');
			await until(() => !handle.info().persistent);
			await handle.close();

			// Because this session DID open a persistent file earlier, clearSidecar
			// must throw honestly instead of reporting hadPersistentStore: false.
			await expect(sidecar.clearSidecar(plugin as any, DEFAULT_PATH)).rejects.toThrow(
				/could not open the query index storage/i,
			);
		});
	});

	// ------------------------------------------------------------------
	// 3. Unload and teardown cancellation safety
	// ------------------------------------------------------------------

	describe('unload and teardown cancellation safety', () => {
		it('cancels pending recovery backoff timer on shutdownSidecarHost() without spawning a replacement Worker', async () => {
			installFakeSqlite3();
			const factory = installFactory();
			const onRecovered = jest.fn();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 3, backoffBaseMs: 120 },
				onRecovered,
			});

			factory.created[0].crash('mid-session crash');
			// Queued caller waits on pending recovery.
			const waitingQuery = listCuries(handle.db);
			await sleep(20);
			expect(factory.created).toHaveLength(1);

			// Plugin unloads during the backoff delay.
			await sidecar.shutdownSidecarHost(10);

			await expect(waitingQuery).rejects.toThrow(/closed/i);
			await sleep(180);
			// No replacement Worker spawned, no fallback fired, no callback invoked.
			expect(factory.created).toHaveLength(1);
			expect(onRecovered).not.toHaveBeenCalled();
			expect(
				warnSpy.mock.calls.some((call) => String(call[0]).includes('falling back to in-memory sidecar')),
			).toBe(false);
		});

		it('cancels pending recovery cleanly on handle.close() and resolves true', async () => {
			installFakeSqlite3();
			const factory = installFactory();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 3, backoffBaseMs: 120 },
			});

			factory.created[0].crash('mid-session crash');
			await sleep(20);
			expect(factory.created).toHaveLength(1);

			const closed = await handle.close();
			expect(closed).toBe(true);
			await sleep(180);
			expect(factory.created).toHaveLength(1);
			await expect(listCuries(handle.db)).rejects.toThrow(/closed/i);
		});

		it('terminates an in-flight respawned Worker immediately if shutdownSidecarHost() runs mid-init', async () => {
			installFakeSqlite3();
			let secondWorker: InProcessWorker | null = null;
			const factory = installFactory((worker, index) => {
				if (index === 1) {
					secondWorker = worker;
					// Hold init reply so we can trigger unload mid-init.
					worker.hold();
				}
			});

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 3, backoffBaseMs: 5 },
			});

			factory.created[0].crash('mid-session crash');
			await until(() => factory.created.length === 2);
			expect(secondWorker).not.toBeNull();

			// Unload while Worker 2 is still initializing.
			const shutdownPromise = sidecar.shutdownSidecarHost(10);
			secondWorker!.release();
			await shutdownPromise;

			await until(() => secondWorker!.terminated);
			expect(secondWorker!.terminated).toBe(true);
			await expect(listCuries(handle.db)).rejects.toThrow(/closed/i);
		});

		it('never triggers crash recovery during intentional close and shutdown', async () => {
			installFakeSqlite3();
			const factory = installFactory();
			const onRecovered = jest.fn();

			const handle = await sidecar.openSidecar(plugin as any, plugin.app as any, {
				sidecarPath: DEFAULT_PATH,
				recovery: { maxRestartAttempts: 3, backoffBaseMs: 5 },
				onRecovered,
			});

			expect(await handle.close()).toBe(true);
			await sidecar.shutdownSidecarHost(50);
			await sleep(50);

			expect(factory.created).toHaveLength(1);
			expect(factory.created[0].terminated).toBe(true);
			expect(onRecovered).not.toHaveBeenCalled();
		});
	});
});
