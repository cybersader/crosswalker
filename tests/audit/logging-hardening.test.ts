/** @jest-environment node */
/**
 * Logging Production Hardening Tests (v0.1.8 PR 4):
 * 1. `redactLogSlice` scrubs POSIX/Windows paths, OS usernames, emails, and secrets.
 * 2. `MAX_LOG_LINES` rotation bounds debug log file growth alongside `MAX_LOG_BYTES`.
 * 3. `logLevel` setting defaults to `'info'` and filters file writes cleanly.
 * 4. Opt-in audit settings default to off with zero persisted private-key fields.
 * 5. esbuild `define: { __DEBUG__: 'false' }` + `minifySyntax: true` measurably
 *    strips debug-only trace/info paths while retaining error/warn and durable
 *    `AuditEventEmitter` paths.
 */

import * as path from 'node:path';
import esbuild from 'esbuild';
import { TFile } from 'obsidian';
import {
	DebugLog,
	MAX_LOG_LINES,
	redactLogSlice,
} from '../../src/utils/debug';
import { DEFAULT_SETTINGS } from '../../src/settings/settings-data';

const REPO = path.resolve(__dirname, '../..');

interface MockVaultState {
	files: Map<string, { size: number; content: string }>;
	rotations: number;
}

function createMockApp(state: MockVaultState) {
	const adapter = {
		append: jest.fn(async (filePath: string, line: string) => {
			const existing = state.files.get(filePath);
			if (existing) {
				existing.content += line;
				existing.size = Buffer.byteLength(existing.content, 'utf8');
			} else {
				state.files.set(filePath, {
					size: Buffer.byteLength(line, 'utf8'),
					content: line,
				});
			}
		}),
	};

	const vault = {
		adapter,
		getAbstractFileByPath: jest.fn((filePath: string) => {
			const meta = state.files.get(filePath);
			if (!meta) return null;
			const f = Object.create(TFile.prototype);
			f.path = filePath;
			f.stat = { size: meta.size };
			return f as TFile;
		}),
		read: jest.fn(async (file: TFile) => state.files.get(file.path)?.content ?? ''),
		modify: jest.fn(async (file: TFile, content: string) => {
			state.files.set(file.path, { size: Buffer.byteLength(content, 'utf8'), content });
		}),
		delete: jest.fn(async (file: TFile) => {
			state.files.delete(file.path);
		}),
		rename: jest.fn(async (file: TFile, newPath: string) => {
			state.rotations += 1;
			const meta = state.files.get(file.path);
			if (meta) {
				state.files.set(newPath, meta);
				state.files.delete(file.path);
			}
		}),
	};

	return { vault } as never;
}

async function flushQueue(d: DebugLog): Promise<void> {
	for (let i = 0; i < 6; i++) {
		const wq = (d as unknown as { writeQueue: Promise<void> }).writeQueue;
		if (wq) await wq;
		await new Promise<void>((r) => setTimeout(r, 0));
	}
}

describe('redactLogSlice()', () => {
	it('scrubs POSIX paths, Windows paths, OS usernames, emails, and secrets', () => {
		const posixHome = ['', 'home', 'alice', 'vault', 'Frameworks', 'secret.csv'].join('/');
		const posixUsers = ['', 'Users', 'bob', 'Desktop', 'data.xlsx'].join('/');
		const winBackslash = ['C:', 'Users', 'carol', 'Documents', 'Vault', 'note.md'].join('\\');
		const winSlash = ['D:', 'Users', 'dave', 'project', 'controls.csv'].join('/');

		const raw = [
			JSON.stringify({
				ts: '2026-12-11T00:00:00.000Z',
				level: 'error',
				category: 'import',
				op: 'read-failed',
				msg: `Failed reading ${posixHome} and ${posixUsers} and /var/folders/ab/tmp.log and /tmp/work/file.md`,
				winPath: winBackslash,
				altWin: winSlash,
				contact: 'Contact alice.smith@example.org or sec+ops@test.invalid',
				userLine: 'username=eve CORP\\frank',
				auth: 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
				token: 'ghp_1234567890abcdef1234567890abcdef1234',
			}),
			'Non-JSON fallback line: ~/private/keys.txt user=grace dave@example.com sk-abcdefghijklmnopqrstuvwxyz1234567890',
		].join('\n');

		const scrubbed = redactLogSlice(raw, { usernames: ['alice', 'frank'] });

		for (const forbidden of [
			posixHome.slice(0, 11),
			posixUsers.slice(0, 10),
			'/var/folders',
			'/tmp/work',
			winBackslash.slice(0, 14),
			winSlash.slice(0, 13),
			'alice.smith@example.org',
			'sec+ops@test.invalid',
			'dave@example.com',
			'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
			'ghp_1234567890abcdef1234567890abcdef1234',
			'sk-abcdefghijklmnopqrstuvwxyz1234567890',
			'~/private/keys.txt',
			'CORP\\frank',
			'username=eve',
			'user=grace',
		]) {
			expect(scrubbed).not.toContain(forbidden);
		}
		expect(scrubbed).toContain('[path]');
		expect(scrubbed).toContain('[email]');
		expect(scrubbed).toContain('[REDACTED]');
	});
});

describe('DebugLog MAX_LOG_LINES rotation and logLevel defaults', () => {
	it('exports MAX_LOG_LINES and rotates once line count reaches cap even at small byte size', async () => {
		expect(MAX_LOG_LINES).toBeGreaterThan(0);

		const state: MockVaultState = { files: new Map(), rotations: 0 };
		const d = new DebugLog(createMockApp(state), true, false, {}, 'info', {
			maxLogLines: 5,
			maxLogBytes: 10 * 1024 * 1024, // huge byte limit so only line cap triggers rotation
		});

		for (let i = 0; i < 12; i++) {
			d.info('test', `ev-${i}`, `msg ${i}`);
		}
		await flushQueue(d);

		expect(state.rotations).toBeGreaterThanOrEqual(2);
		const activeContent = state.files.get('crosswalker-debug.log')?.content ?? '';
		const activeLines = activeContent.split('\n').filter((l) => l.length > 0);
		expect(activeLines.length).toBeLessThanOrEqual(5);
		expect(state.files.has('crosswalker-debug.log.1')).toBe(true);
	});

	it('keeps DEFAULT_SETTINGS logLevel at info and audit/signing controls strictly opt-in', () => {
		expect(DEFAULT_SETTINGS.logLevel).toBe('info');
		expect(DEFAULT_SETTINGS.debugLogLevel).toBe('info');
		expect(DEFAULT_SETTINGS.enableGitAuditSummary).toBe(false);
		expect(DEFAULT_SETTINGS.enablePackageSigning).toBe(false);
		expect(DEFAULT_SETTINGS.auditSigningKeySource).toBe('disabled');
		expect(JSON.stringify(DEFAULT_SETTINGS)).not.toMatch(/privateKey|secretSeed|signingKeyMaterial/i);
	});
});

describe('esbuild __DEBUG__ compile-time stripping', () => {
	it('strips debug-only trace/info paths in production while retaining warn/error and durable AuditEventEmitter', async () => {
		const fixture = `
			import { DebugLog } from './src/utils/debug';
			import { AuditEventEmitter, InMemoryAuditEventSink } from './src/audit/execution/audit-events';

			export async function run(app: any) {
				const debug = new DebugLog(app, false, false, {}, 'info');
				if (typeof __DEBUG__ !== 'undefined' ? __DEBUG__ : true) {
					debug.trace('gen', 'trace-op', 'SENTINEL_DEBUG_ONLY_TRACE_STRING');
					debug.debugInfo('gen', 'info-op', 'SENTINEL_DEBUG_ONLY_INFO_STRING');
				}
				debug.warn('gen', 'warn-op', 'SENTINEL_RETAINED_WARN_STRING');
				debug.error('gen', 'err-op', 'SENTINEL_RETAINED_ERROR_STRING');

				const sink = new InMemoryAuditEventSink();
				const audit = new AuditEventEmitter({ sink });
				await audit.emitRecordWritten({
					execution_id: 'exec-01950000-0000-7000-8000-000000000001',
					operation: 'import',
					status: 'succeeded',
					path: '_crosswalker/executions/exec-01950000-0000-7000-8000-000000000001.json',
				});
				return sink.getEvents();
			}
		`;

		const buildWithDebug = async (debugEnabled: boolean): Promise<string> => {
			const res = await esbuild.build({
				stdin: {
					contents: fixture,
					resolveDir: REPO,
					loader: 'ts',
				},
				bundle: true,
				write: false,
				format: 'cjs',
				target: 'es2020',
				external: ['obsidian'],
				treeShaking: true,
				minifySyntax: !debugEnabled,
				define: {
					__DEBUG__: JSON.stringify(debugEnabled),
				},
			});
			return res.outputFiles[0].text;
		};

		const devOut = await buildWithDebug(true);
		const prodOut = await buildWithDebug(false);

		expect(devOut).toContain('SENTINEL_DEBUG_ONLY_TRACE_STRING');
		expect(devOut).toContain('SENTINEL_DEBUG_ONLY_INFO_STRING');

		expect(prodOut).not.toContain('SENTINEL_DEBUG_ONLY_TRACE_STRING');
		expect(prodOut).not.toContain('SENTINEL_DEBUG_ONLY_INFO_STRING');
		expect(prodOut).toContain('SENTINEL_RETAINED_WARN_STRING');
		expect(prodOut).toContain('SENTINEL_RETAINED_ERROR_STRING');
		expect(prodOut).toContain('record_written');
		expect(prodOut.length).toBeLessThan(devOut.length);
	});
});
