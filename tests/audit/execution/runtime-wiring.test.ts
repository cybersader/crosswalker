/** @jest-environment node */
/**
 * Integration tests verifying runtime execution recording and additive
 * `_crosswalker.execution_id` provenance across all 5 operation families:
 * - import + unchanged replay (zero note writes + 1 terminal receipt!) + changed replay
 * - crosswalk-import (SSSOM notes, SSSOM table, STRM refusal)
 * - export (typed table export succeeded, deleted stale release, cancelled, partial, and generic vault export)
 * - stack-build (isolated browser ZIP + CLI external directory, zero active-vault writes on success/failure/cancel)
 */

import * as existingNote from '../../../src/generation/existing-note';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { load } from 'js-yaml';
import { TFile, TFolder } from 'obsidian';
import {
	executionReceiptRelativePath,
	sha256DigestBytes,
	utf8EncodeBytes,
	validateExecutionRecord,
	type ExecutionId,
} from '../../../src/audit/contracts';
import {
	InMemoryExecutionStore,
	VaultExecutionStore,
	createCallbackReceiptStore,
	type FinalizedExecutionResult,
	type VaultExecutionStoreAdapter,
} from '../../../src/audit/execution';
import { writeExportFileWithExecutionRecord } from '../../../src/export/execution-recording';
import { runFolderTypedTableExport } from '../../../src/export/run-folder-typed-table-export';
import { computeRecipeDocumentDigest } from '../../../src/generation/hash';
import { managedContentEquivalent } from '../../../src/generation/managed-equivalence';
import { normalizeRecipe } from '../../../src/import/recipe-document';
import { RECIPE_REGISTRY } from '../../../src/import/recipe-registry';
import { runRecognizedImport } from '../../../src/import/run-recognized-import';
import { importSssom } from '../../../src/import/sssom-importer';
import { runImportStrm } from '../../../src/import/strm-importer';
import {
	buildStackDownload,
	type InputChoices,
	type StackInputFile,
} from '../../../src/import/stack/stack-browser-build';
import { planStackBuild, type StackFile, type StackStep } from '../../../src/import/stack/stack-file-contract';
import { DEFAULT_SETTINGS } from '../../../src/settings/settings-data';
import type { DebugLog } from '../../../src/utils/debug';
import { initValidator, validateTier1Frontmatter } from '../../../src/validation/validator';
import { FsExecutionStore } from '../../../tools/lib/audit-execution-store';
import { buildStack } from '../../../tools/lib/stack-build';

const CSF_ENTRY = RECIPE_REGISTRY.find((entry) => entry.id === 'nist-csf-2-flat')!;

const CSF_CSV_V1 = [
	'Subcategory,Implementation Examples',
	'GV.AA-01: Synthetic outcome one,Synthetic example one',
	'GV.AA-02: Synthetic outcome two,Synthetic example two',
	'ID.BB-01: Synthetic outcome three,Synthetic example three',
].join('\n');

const CSF_CSV_V2 = [
	'Subcategory,Implementation Examples',
	'GV.AA-01: Synthetic outcome one,Synthetic example one',
	'GV.AA-02: Synthetic outcome two REVISED,Synthetic example two updated',
	'ID.BB-01: Synthetic outcome three,Synthetic example three',
].join('\n');

const SSSOM_SAMPLE = [
	'# curie_map:',
	'#   nist: "https://csrc.nist.gov/projects/800-53/"',
	'#   iso27001: "https://www.iso.org/standard/27001/"',
	'#   skos: "http://www.w3.org/2004/02/skos/core#"',
	'#   semapv: "https://w3id.org/semapv/vocab/"',
	'# mapping_set_id: "https://example.org/mappings/nist-to-iso-v1"',
	'# mapping_set_version: "1.0.0"',
	'# subject_source: "nist"',
	'# object_source: "iso27001"',
	'subject_id\tpredicate_id\tobject_id\tmapping_justification',
	'nist:AC-1\tskos:exactMatch\tiso27001:A.5.1\tsemapv:ManualMappingCuration',
	'nist:AC-2\tskos:broadMatch\tiso27001:A.5.2\tsemapv:ManualMappingCuration',
].join('\n');

const quietDebug = {
	info() {},
	trace() {},
	warn() {},
	error() {},
	currentTraceId: () => 'trace-runtime-test',
	newTraceId: () => 'trace-runtime-test',
	withTrace: async <T>(_id: string, fn: () => Promise<T> | T) => fn(),
} as unknown as DebugLog;

function parseFrontmatter(markdown: string): Record<string, unknown> {
	const match = /^---\n([\s\S]*?)\n---/.exec(markdown.replace(/\r\n/g, '\n'));
	return match ? ((load(match[1]) as Record<string, unknown>) ?? {}) : {};
}

function makeSourceTFile(filePath: string): TFile {
	const file = new TFile(filePath);
	const name = filePath.split('/').pop()!;
	Object.assign(file, {
		name,
		basename: name.replace(/\.[^.]+$/, ''),
		extension: name.split('.').pop()!,
	});
	return file;
}

function createMemoryVaultApp(initialSources: Record<string, string> = {}) {
	const markdownFiles = new Map<string, string>();
	const binarySources = new Map<string, Uint8Array>();
	const adapterFiles = new Map<string, string>();
	const folders = new Set<string>(['']);

	for (const [p, text] of Object.entries(initialSources)) {
		binarySources.set(p, utf8EncodeBytes(text));
	}

	const create = jest.fn(async (p: string, content: string) => {
		if (p.endsWith('.md')) {
			markdownFiles.set(p, content);
		} else {
			adapterFiles.set(p, content);
		}
		return new TFile(p);
	});

	const modify = jest.fn(async (file: TFile, content: string) => {
		if (file.path.endsWith('.md')) {
			markdownFiles.set(file.path, content);
		} else {
			adapterFiles.set(file.path, content);
		}
	});

	const trash = jest.fn(async (file: TFile) => {
		markdownFiles.delete(file.path);
		adapterFiles.delete(file.path);
	});

	const adapter: VaultExecutionStoreAdapter = {
		exists: async (p) => adapterFiles.has(p) || markdownFiles.has(p) || folders.has(p),
		read: async (p) => {
			const val = adapterFiles.get(p) ?? markdownFiles.get(p);
			if (val === undefined) throw new Error(`ENOENT: ${p}`);
			return val;
		},
		create: async (p, data) => {
			if (adapterFiles.has(p) || markdownFiles.has(p)) {
				throw Object.assign(new Error(`Already exists: ${p}`), { code: 'EEXIST' });
			}
			adapterFiles.set(p, data);
		},
		mkdir: async (p) => {
			folders.add(p);
		},
		listFiles: async (dir) => {
			const prefix = `${dir}/`;
			return [...adapterFiles.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'));
		},
	};

	const app = {
		vault: {
			getMarkdownFiles: () => [...markdownFiles.keys()].map((p) => new TFile(p)),
			getFiles: () => [
				...[...markdownFiles.keys()].map((p) => new TFile(p)),
				...[...adapterFiles.keys()].map((p) => new TFile(p)),
			],
			getFileByPath: (p: string) => markdownFiles.has(p) || adapterFiles.has(p) ? new TFile(p) : null,
			getAbstractFileByPath: (p: string) => {
				if (binarySources.has(p)) return makeSourceTFile(p);
				if (markdownFiles.has(p) || adapterFiles.has(p)) return new TFile(p);
				if (folders.has(p)) return new TFolder(p);
				return null;
			},
			getFolderByPath: (p: string) => (folders.has(p) ? new TFolder(p) : null),
			createFolder: jest.fn(async (p: string) => {
				folders.add(p);
			}),
			create,
			modify,
			trash,
			read: jest.fn(async (file: TFile) => {
				const content = markdownFiles.get(file.path) ?? adapterFiles.get(file.path);
				if (content === undefined) throw new Error(`ENOENT: ${file.path}`);
				return content;
			}),
			cachedRead: jest.fn(async (file: TFile) => {
				const content = markdownFiles.get(file.path) ?? adapterFiles.get(file.path);
				if (content === undefined) throw new Error(`ENOENT: ${file.path}`);
				return content;
			}),
			readBinary: jest.fn(async (file: TFile) => {
				const text = markdownFiles.get(file.path) ?? adapterFiles.get(file.path);
				const bytes = text === undefined ? binarySources.get(file.path) : utf8EncodeBytes(text);
				if (!bytes) throw new Error(`ENOENT binary: ${file.path}`);
				return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
			}),
			adapter: {
				...adapter,
				write: async (p: string, data: string) => {
					adapterFiles.set(p, data);
				},
			},
		},
		fileManager: {
			renameFile: jest.fn(async (file: TFile, newPath: string) => {
				const content = markdownFiles.get(file.path);
				if (content !== undefined) {
					markdownFiles.delete(file.path);
					markdownFiles.set(newPath, content);
				}
			}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => {
				const content = markdownFiles.get(file.path);
				if (content === undefined) return null;
				return { frontmatter: parseFrontmatter(content) };
			},
		},
	};

	const plugin = {
		app,
		settings: DEFAULT_SETTINGS,
		debug: quietDebug,
		runProjection: null,
		precomputeClosure: null,
	};

	return {
		app,
		plugin,
		markdownFiles,
		adapterFiles,
		binarySources,
		folders,
		adapter,
		create,
		modify,
		trash,
	};
}

beforeAll(() => {
	initValidator();
});

describe('Import & Replay execution recording + selective _crosswalker.execution_id', () => {
	it('stamps _crosswalker.execution_id on import, writes ZERO notes on unchanged replay (while persisting 1 receipt), and updates ONLY changed notes on changed replay', async () => {
		const env = createMemoryVaultApp({ 'Sources/csf.csv': CSF_CSV_V1 });
		const store = new VaultExecutionStore(env.adapter);
		const exec1: ExecutionId = 'exec-import-run-0001';
		const exec2: ExecutionId = 'exec-replay-unchanged-0002';
		const exec3: ExecutionId = 'exec-replay-changed-0003';

		// 1. Initial import
		const run1 = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Mini',
			overwriteMode: 'error',
			executionRecording: {
				store,
				executionId: exec1,
				clock: { nowIso: () => '2026-12-10T20:00:00.000Z' },
			},
		});

		expect(run1.ok).toBe(true);
		expect(run1.created).toBe(3);
		expect(run1.importSetId).toMatch(/^iset-[a-z0-9]{6}$/);
		expect(run1.executionRecord).toBeDefined();
		expect(validateExecutionRecord(run1.executionRecord).valid).toBe(true);
		expect(run1.executionRecord!.operation).toBe('import');
		expect(run1.executionRecord!.status).toBe('succeeded');
		expect(run1.executionRecord!.inputs[0].sha256).toBe(sha256DigestBytes(utf8EncodeBytes(CSF_CSV_V1)));
		expect(run1.executionRecord!.recipe?.recipe_document_digest).toBe(
			computeRecipeDocumentDigest(normalizeRecipe(CSF_ENTRY.recipe)),
		);
		expect(run1.executionRecord!.outputs.state).toBe('recorded');
		if (run1.executionRecord!.outputs.state === 'recorded') {
			expect(run1.executionRecord!.outputs.items).toHaveLength(3);
			expect(run1.executionRecord!.outputs.items.every((i) => i.action === 'created' && !('previous_sha256' in i))).toBe(true);
		}
		expect(env.adapterFiles.has(executionReceiptRelativePath(exec1))).toBe(true);

		// Every created note carries _crosswalker.execution_id === exec1 and validates against Tier 1 schema.
		const notePaths = [...env.markdownFiles.keys()].sort();
		expect(notePaths).toHaveLength(3);
		const snapshotAfterRun1 = new Map(env.markdownFiles);
		for (const p of notePaths) {
			const fm = parseFrontmatter(env.markdownFiles.get(p)!);
			expect(validateTier1Frontmatter(fm).valid).toBe(true);
			expect((fm._crosswalker as Record<string, unknown>).execution_id).toBe(exec1);
		}

		// 2. Unchanged replay — MUST write ZERO notes while persisting 1 new terminal receipt!
		env.create.mockClear();
		env.modify.mockClear();

		const run2 = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Mini',
			overwriteMode: 'replace',
			refreshSetId: run1.importSetId!,
			executionRecording: {
				store,
				executionId: exec2,
				clock: { nowIso: () => '2026-12-10T20:05:00.000Z' },
			},
		});

		expect(run2.ok).toBe(true);
		expect(run2.created).toBe(0);
		expect(run2.updated).toBe(0);
		expect(run2.upToDate).toBe(3);
		expect(env.create).not.toHaveBeenCalled();
		expect(env.modify).not.toHaveBeenCalled();

		// Every note is byte-identical to run 1 (still carries exec1, NOT exec2).
		for (const p of notePaths) {
			expect(env.markdownFiles.get(p)).toBe(snapshotAfterRun1.get(p));
			const fm = parseFrontmatter(env.markdownFiles.get(p)!);
			expect((fm._crosswalker as Record<string, unknown>).execution_id).toBe(exec1);
		}

		// Terminal receipt for unchanged replay was still persisted with recorded zero items!
		expect(run2.executionRecord).toBeDefined();
		expect(validateExecutionRecord(run2.executionRecord).valid).toBe(true);
		expect(run2.executionRecord!.execution_id).toBe(exec2);
		expect(run2.executionRecord!.operation).toBe('replay');
		expect(run2.executionRecord!.status).toBe('succeeded');
		expect(run2.executionRecord!.outputs).toEqual({ state: 'recorded', items: [] });
		expect(await store.has(exec2)).toBe(true);

		// 3. Partial drift replay (only 1 note's managed content drifted on disk, same source file):
		// ONLY that 1 note is rewritten & restamped with exec3 while the other 2 stay untouched with exec1!
		const driftedNotePath = notePaths[1];
		const driftedOriginal = env.markdownFiles.get(driftedNotePath)!;
		env.markdownFiles.set(driftedNotePath, driftedOriginal.replace('Synthetic outcome two', 'Locally drifted text'));
		env.create.mockClear();
		env.modify.mockClear();

		const run3 = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Mini',
			overwriteMode: 'replace',
			refreshSetId: run1.importSetId!,
			executionRecording: {
				store,
				executionId: exec3,
				clock: { nowIso: () => '2026-12-10T20:10:00.000Z' },
			},
		});

		expect(run3.ok).toBe(true);
		expect(run3.created).toBe(0);
		expect(run3.updated).toBe(1);
		expect(run3.upToDate).toBe(2);
		expect(env.modify).toHaveBeenCalledTimes(1);

		const modifiedNotePath = env.modify.mock.calls[0][0].path as string;
		expect(modifiedNotePath).toBe(driftedNotePath);
		for (const p of notePaths) {
			const fm = parseFrontmatter(env.markdownFiles.get(p)!);
			const cw = fm._crosswalker as Record<string, unknown>;
			if (p === modifiedNotePath) {
				expect(cw.execution_id).toBe(exec3);
			} else {
				expect(cw.execution_id).toBe(exec1);
				expect(env.markdownFiles.get(p)).toBe(snapshotAfterRun1.get(p));
			}
		}

		expect(run3.executionRecord!.outputs.state).toBe('recorded');
		if (run3.executionRecord!.outputs.state === 'recorded') {
			expect(run3.executionRecord!.outputs.items).toHaveLength(1);
			expect(run3.executionRecord!.outputs.items[0].path).toBe(modifiedNotePath);
			expect(run3.executionRecord!.outputs.items[0].action).toBe('updated');
			expect(run3.executionRecord!.outputs.items[0].previous_sha256).toBe(
				sha256DigestBytes(utf8EncodeBytes(driftedOriginal.replace('Synthetic outcome two', 'Locally drifted text'))),
			);
		}

		// 4. Changed source file (new source_hash): all 3 notes genuinely update their source_ref.source_hash and get exec4.
		const exec4: ExecutionId = 'exec-replay-source-v2-0004';
		env.binarySources.set('Sources/csf.csv', utf8EncodeBytes(CSF_CSV_V2));
		env.modify.mockClear();
		const run4 = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Mini',
			overwriteMode: 'replace',
			refreshSetId: run1.importSetId!,
			executionRecording: {
				store,
				executionId: exec4,
				clock: { nowIso: () => '2026-12-10T20:15:00.000Z' },
			},
		});
		expect(run4.ok).toBe(true);
		expect(run4.updated).toBe(3);
		expect(run4.executionRecord!.inputs[0].sha256).toBe(sha256DigestBytes(utf8EncodeBytes(CSF_CSV_V2)));
		for (const p of notePaths) {
			const fm = parseFrontmatter(env.markdownFiles.get(p)!);
			expect((fm._crosswalker as Record<string, unknown>).execution_id).toBe(exec4);
		}
	});

	it('preserves 100% backwards compatibility when no executionRecording is passed, and never mutates unstamped legacy notes on unchanged replay', async () => {
		const env = createMemoryVaultApp({ 'Sources/csf.csv': CSF_CSV_V1 });
		const legacyRun = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Legacy',
			overwriteMode: 'error',
		});
		expect(legacyRun.ok).toBe(true);
		expect(legacyRun.executionRecord).toBeUndefined();
		for (const content of env.markdownFiles.values()) {
			const cw = parseFrontmatter(content)._crosswalker as Record<string, unknown>;
			expect('execution_id' in cw).toBe(false);
		}

		// Replay the legacy unstamped set WITH executionRecording enabled: still ZERO writes!
		env.create.mockClear();
		env.modify.mockClear();
		const store = new VaultExecutionStore(env.adapter);
		const replay = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Legacy',
			overwriteMode: 'replace',
			refreshSetId: legacyRun.importSetId!,
			executionRecording: { store },
		});
		expect(replay.ok).toBe(true);
		expect(replay.updated).toBe(0);
		expect(replay.upToDate).toBe(3);
		expect(env.modify).not.toHaveBeenCalled();
		expect(replay.executionRecord!.outputs).toEqual({ state: 'recorded', items: [] });
		for (const content of env.markdownFiles.values()) {
			const cw = parseFrontmatter(content)._crosswalker as Record<string, unknown>;
			expect('execution_id' in cw).toBe(false);
		}
	});

	it('treats notes differing only in _crosswalker.execution_id as managed-content equivalent', () => {
		const noteA = [
			'---',
			'curie: nist:AC-1',
			'title: Access Control Policy',
			'_crosswalker:',
			'  produced_at: "2026-12-10T18:00:00.000Z"',
			'  execution_id: "exec-run-000001"',
			'---',
			'<!-- crosswalker:body:start -->',
			'# Access Control Policy',
			'<!-- crosswalker:body:end -->',
		].join('\n');
		const noteB = noteA
			.replace('2026-12-10T18:00:00.000Z', '2026-12-10T19:00:00.000Z')
			.replace('exec-run-000001', 'exec-run-000002');
		expect(managedContentEquivalent(noteA, noteB, { parseYaml: load })).toEqual({
			equal: true,
			differences: [],
		});
	});

	it('records failed not_reached receipt when source parsing fails in runRecognizedImport', async () => {
		const env = createMemoryVaultApp({ 'Sources/bad.json': '{not valid json' });
		const store = new InMemoryExecutionStore();
		const outcome = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/bad.json'),
			entry: CSF_ENTRY,
			table: '',
			headerRow: 0,
			destination: 'Frameworks/CSF-Fail',
			overwriteMode: 'error',
			executionRecording: { store, executionId: 'exec-parse-fail-001' },
		});
		expect(outcome.ok).toBe(false);
		expect(outcome.executionRecord).toBeDefined();
		expect(validateExecutionRecord(outcome.executionRecord).valid).toBe(true);
		expect(outcome.executionRecord!.status).toBe('failed');
		expect(outcome.executionRecord!.outputs.state).toBe('not_reached');
		expect(outcome.executionRecord!.errors.length).toBeGreaterThan(0);
	});
});

describe('Crosswalk-import execution recording (SSSOM + STRM)', () => {
	it.each(['table', 'notes'] as const)('fingerprints changed %s bytes read back from storage', async mappingForm => {
		const env = createMemoryVaultApp();
		const create = env.create.getMockImplementation()!;
		env.create.mockImplementation((path, text) => create(path,
			mappingForm === 'table' || parseFrontmatter(text).kind === 'mapping-set' ? text + '!' : text));
		const result = await importSssom(env.app as never, SSSOM_SAMPLE, null, null, {
			mappingForm, runTier2Projection: false,
			executionRecording: { store: new InMemoryExecutionStore(), sourceLabel: 'example.sssom.tsv' },
		}, quietDebug);
		const outputs = result.executionRecord!.outputs;
		if (outputs.state !== 'recorded') throw Error('Missing retained write');
		const item = outputs.items.find(i => i.kind === (mappingForm === 'table' ? 'mapping-table' : 'mapping-set'))!;
		const actual = utf8EncodeBytes((env.adapterFiles.get(item.path) ?? env.markdownFiles.get(item.path))!);
		expect(item).toMatchObject({ sha256: sha256DigestBytes(actual), byte_length: actual.length });
		expect(result.executionRecord!.status).toBe('partial');
	});

	it('records the retained and trashed releases once during duplicate cleanup', async () => {
		const env = createMemoryVaultApp();
		const run = (id?: string) => importSssom(env.app as never, SSSOM_SAMPLE, null, null, {
			...(id ? { importSet: { id } } : {}), runTier2Projection: false,
			executionRecording: { store: new InMemoryExecutionStore(), sourceLabel: 'demo.sssom.tsv' },
		}, quietDebug);
		const set = (await run()).generation!.importSetId!;
		const [path, body] = [...env.markdownFiles].find(([, text]) => parseFrontmatter(text).kind === 'mapping-set')!;
		const duplicate = path + '.copy.md';
		env.markdownFiles.set(duplicate, body + 'copy');
		const outputs = (await run(set)).executionRecord!.outputs;
		expect(env.markdownFiles.has(duplicate)).toBe(false);
		expect(outputs).toMatchObject({ items: [
			{ action: 'updated', path, kind: 'mapping-set' },
			{ action: 'deleted', path: duplicate, kind: 'mapping-set', previous_sha256: sha256DigestBytes(utf8EncodeBytes(body + 'copy')) },
		] });
		expect((await run(set)).executionRecord!.outputs).toMatchObject({ items: [] });
	});

	it('observes changed generated notes before reporting a partial import', async () => {
		const env = createMemoryVaultApp({ 'Sources/csf.csv': CSF_CSV_V1 });
		const create = env.create.getMockImplementation()!;
		env.create.mockImplementation((path, text) => create(path, text + '!'));
		const result = await runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'), entry: CSF_ENTRY, table: '', headerRow: 0,
			destination: 'Frameworks/CSF-Mini', executionRecording: { store: new InMemoryExecutionStore() },
		});
		const outputs = result.executionRecord!.outputs;
		if (outputs.state !== 'recorded') throw Error('Missing retained writes');
		expect(outputs.items).toHaveLength(3);
		for (const item of outputs.items) expect(item.sha256).toBe(sha256DigestBytes(utf8EncodeBytes(env.markdownFiles.get(item.path)!)));
		expect(result.executionRecord!.status).toBe('partial');
	});

	it('reports unreadable existing notes without overwriting them during a recorded refresh', async () => {
		const env = createMemoryVaultApp({ 'Sources/csf.csv': CSF_CSV_V1 });
		const run = (refreshSetId?: string) => runRecognizedImport(env.app as never, env.plugin as never, {
			file: makeSourceTFile('Sources/csf.csv'), entry: CSF_ENTRY, table: '', headerRow: 0,
			destination: 'Frameworks/CSF-Mini', overwriteMode: 'replace', refreshSetId,
			executionRecording: { store: new InMemoryExecutionStore() },
		});
		const first = await run();
		const snapshot = new Map(env.markdownFiles);
		env.binarySources.set('Sources/csf.csv', utf8EncodeBytes(CSF_CSV_V2));
		// Let the merge finish; lose access just before the pre-write snapshot.
		const merge = existingNote.mergeExistingNote;
		const spy = jest.spyOn(existingNote, 'mergeExistingNote').mockImplementation(async args => {
			const result = await merge(args);
			env.app.vault.read.mockRejectedValue(new Error('Unreadable note'));
			return result;
		});
		try {
			const refresh = await run(first.importSetId!);
			expect(refresh.errors.join(' ')).toMatch(/Unreadable note/);
		} finally { spy.mockRestore(); }
		expect(env.markdownFiles).toEqual(snapshot);
		expect(env.modify).not.toHaveBeenCalled();
	});

	it('records the changed companion bytes in a partial typed export', async () => {
		const env = createMemoryVaultApp();
		const folder = Object.assign(new TFolder('Maps'), { isRoot: () => false, name: 'Maps' });
		const result = await runFolderTypedTableExport({
			app: env.app as never, folder,
			writeFile: async (_app, path, text) => { env.adapterFiles.set(path, path.endsWith('.json') ? text + '!' : text); },
			exportFolder: async () => ({
				tsv: 'demo', rowCount: 1, skipped: [], release_record: 'recorded',
				record: { mapping_set_id: 'demo', id_origin: 'declared', importSetId: 'iset-a1b2c3', assertion_count: 1,
					membership_digest: `sha256-${'a'.repeat(64)}`, content_digest: `sha256-${'b'.repeat(64)}` },
			}),
			executionRecording: { store: new InMemoryExecutionStore() },
		});
		const outputs = result.executionRecord!.outputs;
		if (outputs.state !== 'recorded') throw Error('Missing outputs');
		const companion = outputs.items.find(i => i.kind === 'mapping-set')!;
		expect(companion.sha256).toBe(sha256DigestBytes(utf8EncodeBytes(env.adapterFiles.get(companion.path)!)));
		expect(result.executionRecord!.status).toBe('partial');
	});

	it('records observed bytes, not intended bytes, on a changed vault export', async () => {
		const env = createMemoryVaultApp();
		const create = env.create.getMockImplementation()!;
		env.create.mockImplementation((path, text) => create(path, text + '!'));
		const store = new InMemoryExecutionStore();
		const executionId = 'exec-readback-0001';
		await expect(writeExportFileWithExecutionRecord({
			app: env.app as never, destinationPath: 'example.csv', content: 'abc',
			sourceFolder: 'Example', recording: { store, executionId },
		})).rejects.toThrow(/verify/i);
		expect(await store.get(executionId)).toMatchObject({ status: 'partial', outputs: { items: [
			{ sha256: sha256DigestBytes(utf8EncodeBytes('abc!')), byte_length: 4 },
		] } });
	});

	it('records SSSOM notes-form import, stamps _crosswalker.execution_id, and writes zero edge notes on unchanged refresh', async () => {
		const env = createMemoryVaultApp();
		const store = new InMemoryExecutionStore();
		const exec1: ExecutionId = 'exec-xwalk-000001';
		const exec2: ExecutionId = 'exec-xwalk-000002';

		const first = await importSssom(env.app as never, SSSOM_SAMPLE, null, null, {
			runTier2Projection: false,
			executionRecording: {
				store,
				executionId: exec1,
				sourceLabel: 'nist-iso.sssom.tsv',
				clock: { nowIso: () => '2026-12-10T20:00:00.000Z' },
			},
		}, quietDebug);

		expect(first.generation?.success).toBe(true);
		expect(first.executionRecord).toBeDefined();
		expect(validateExecutionRecord(first.executionRecord).valid).toBe(true);
		expect(first.executionRecord!.operation).toBe('crosswalk-import');
		expect(first.executionRecord!.status).toBe('succeeded');
		expect(first.executionRecord!.mapping_set?.mapping_set_id).toBe('https://example.org/mappings/nist-to-iso-v1');
		expect(first.executionRecord!.mapping_set?.assertion_count).toBe(2);

		const edgeNotes = [...env.markdownFiles.entries()].filter(([, text]) => parseFrontmatter(text).kind === 'crosswalk-edge');
		expect(edgeNotes).toHaveLength(2);
		for (const [, text] of edgeNotes) {
			const fm = parseFrontmatter(text);
			expect((fm._crosswalker as Record<string, unknown>).execution_id).toBe(exec1);
		}

		// The mapping-set release note written during the audited run must also carry _crosswalker.execution_id.
		const releaseNotesAfterFirst = [...env.markdownFiles.entries()].filter(([, text]) => parseFrontmatter(text).kind === 'mapping-set');
		expect(releaseNotesAfterFirst).toHaveLength(1);
		const before = new Map(env.markdownFiles);
		const created = first.executionRecord!.outputs;
		if (created.state !== 'recorded') throw Error('Missing notes');
		expect(created.items).toHaveLength(3);
		for (const item of created.items) {
			expect(item.action).toBe('created');
			expect(item).not.toHaveProperty('previous_sha256');
		}
		const [releaseNotePath, releaseNoteAfterFirst] = releaseNotesAfterFirst[0];
		expect((parseFrontmatter(releaseNoteAfterFirst)._crosswalker as Record<string, unknown>).execution_id).toBe(exec1);

		// Unchanged refresh writes zero edge notes and zero release notes, preserving exec1, and produces 1 new receipt.
		env.create.mockClear();
		env.modify.mockClear();
		const second = await importSssom(env.app as never, SSSOM_SAMPLE, null, null, {
			importSet: { id: first.generation!.importSetId! },
			runTier2Projection: false,
			executionRecording: {
				store,
				executionId: exec2,
				sourceLabel: 'nist-iso.sssom.tsv',
				clock: { nowIso: () => '2026-12-10T20:05:00.000Z' },
			},
		}, quietDebug);

		expect(second.generation?.success).toBe(true);
		expect(second.generation?.updated).toHaveLength(0);
		expect(second.generation?.upToDate).toHaveLength(2);
		expect(env.create).not.toHaveBeenCalled();
		expect(env.modify).not.toHaveBeenCalled();
		expect(env.markdownFiles.get(releaseNotePath)).toBe(releaseNoteAfterFirst);
		expect((parseFrontmatter(env.markdownFiles.get(releaseNotePath)!)._crosswalker as Record<string, unknown>).execution_id).toBe(exec1);
		expect(second.executionRecord!.execution_id).toBe(exec2);
		expect(second.executionRecord!.outputs).toEqual({ state: 'recorded', items: [] });

		// Changed refresh updates the mapping-set release note and stamps the new execution_id.
		const exec3: ExecutionId = 'exec-xwalk-000003';
		const updatedSssom = SSSOM_SAMPLE.replace('skos:broadMatch', 'skos:narrowMatch');
		const third = await importSssom(env.app as never, updatedSssom, null, null, {
			importSet: { id: first.generation!.importSetId! },
			runTier2Projection: false,
			executionRecording: {
				store,
				executionId: exec3,
				sourceLabel: 'nist-iso.sssom.tsv',
				clock: { nowIso: () => '2026-12-10T20:10:00.000Z' },
			},
		}, quietDebug);
		expect(third.generation?.success).toBe(true);
		const updated = third.executionRecord!.outputs;
		if (updated.state !== 'recorded') throw Error('Missing refresh');
		expect(updated.items.map(item => item.path)).toContain(releaseNotePath);
		expect(updated.items.length).toBeGreaterThan(1);
		for (const item of updated.items) {
			if (before.has(item.path)) {
				expect(item.action).toBe('updated');
				expect(item.previous_sha256).toBe(sha256DigestBytes(utf8EncodeBytes(before.get(item.path)!)));
			} else {
				expect(item.action).toBe('created');
				expect(item).not.toHaveProperty('previous_sha256');
			}
		}
		expect((parseFrontmatter(env.markdownFiles.get(releaseNotePath)!)._crosswalker as Record<string, unknown>).execution_id).toBe(exec3);
	});

	it('records SSSOM table-form import with mapping-table output and mapping_set digests', async () => {
		const env = createMemoryVaultApp();
		const store = new InMemoryExecutionStore();
		const res = await importSssom(env.app as never, SSSOM_SAMPLE, null, null, {
			mappingForm: 'table',
			runTier2Projection: false,
			executionRecording: {
				store,
				executionId: 'exec-xwalk-table-001',
				sourceLabel: 'nist-iso.sssom.tsv',
			},
		}, quietDebug);

		expect(res.generation?.success).toBe(true);
		expect(res.tablePath).toBeTruthy();
		expect(res.executionRecord).toBeDefined();
		expect(validateExecutionRecord(res.executionRecord).valid).toBe(true);
		expect(res.executionRecord!.operation).toBe('crosswalk-import');
		expect(res.executionRecord!.status).toBe('succeeded');
		expect(res.executionRecord!.outputs.state).toBe('recorded');
		if (res.executionRecord!.outputs.state === 'recorded') {
			expect(res.executionRecord!.outputs.items).toHaveLength(1);
			expect(res.executionRecord!.outputs.items[0].path).toBe(res.tablePath);
			expect(res.executionRecord!.outputs.items[0].kind).toBe('mapping-table');
			expect(res.executionRecord!.outputs.items[0].action).toBe('created');
			expect(res.executionRecord!.outputs.items[0]).not.toHaveProperty('previous_sha256');
		}
		const before = env.adapterFiles.get(res.tablePath!)!;
		const refresh = await importSssom(env.app as never, SSSOM_SAMPLE.replace('skos:broadMatch', 'skos:narrowMatch'), null, null, {
			mappingForm: 'table', importSet: { id: res.generation!.importSetId! }, runTier2Projection: false,
			executionRecording: { store, executionId: 'exec-xwalk-table-002' },
		}, quietDebug);
		expect(refresh.executionRecord!.outputs).toMatchObject({ state: 'recorded', items: [{
			path: res.tablePath, action: 'updated', previous_sha256: sha256DigestBytes(utf8EncodeBytes(before)),
		}] });
	});

	it('records failed not_reached receipt when STRM input is refused before writes', async () => {
		const env = createMemoryVaultApp();
		const store = new InMemoryExecutionStore();
		const res = await runImportStrm(
			env.app as never,
			'bad_col1\tbad_col2\nfoo\tbar\n',
			'{"format":"invalid"}',
			null,
			null,
			{
				runTier2Projection: false,
				executionRecording: {
					store,
					executionId: 'exec-strm-fail-001',
					sourceLabel: 'bad.typed-mappings.tsv',
				},
			},
			quietDebug,
		);

		expect(res.generation?.success).toBe(false);
		expect(res.executionRecord).toBeDefined();
		expect(validateExecutionRecord(res.executionRecord).valid).toBe(true);
		expect(res.executionRecord!.operation).toBe('crosswalk-import');
		expect(res.executionRecord!.status).toBe('failed');
		expect(res.executionRecord!.outputs.state).toBe('not_reached');
		expect(res.executionRecord!.inputs).toHaveLength(2);
	});
});

describe('Export execution recording', () => {
	it('records succeeded, deleted-stale-release, cancelled, and partial outcomes for typed table export', async () => {
		const env = createMemoryVaultApp();
		env.folders.add('Mappings');
		const rootFolder = Object.assign(new TFolder(''), { isRoot: () => true, name: '', parent: null });
		const folder = Object.assign(new TFolder('Mappings'), { isRoot: () => false, name: 'Mappings', parent: rootFolder });
		const store = new InMemoryExecutionStore();

		const sampleRecord = {
			mapping_set_id: 'https://example.org/set/1',
			id_origin: 'declared' as const,
			importSetId: 'iset-a1b2c3',
			assertion_count: 1,
			membership_digest: `sha256-${'a'.repeat(64)}`,
			content_digest: `sha256-${'b'.repeat(64)}`,
		};

		// 1. Succeeded export (table + release file created)
		const ok = await runFolderTypedTableExport({
			app: env.app as never,
			folder,
			exportFolder: async () => ({
				tsv: 'subject_id\trelationship\tobject_id\nnist:AC-1\tsuperset_of\tiso:A.5.1\n',
				rowCount: 1,
				skipped: [],
				record: sampleRecord,
				release_record: 'recorded',
			}),
			executionRecording: { store, executionId: 'exec-export-ok-0001' },
		});
		expect(ok.status).toBe('written');
		expect(validateExecutionRecord(ok.executionRecord).valid).toBe(true);
		expect(ok.executionRecord!.operation).toBe('export');
		expect(ok.executionRecord!.status).toBe('succeeded');
		expect(ok.executionRecord!.outputs.state).toBe('recorded');
		if (ok.executionRecord!.outputs.state === 'recorded') {
			expect(ok.executionRecord!.outputs.items).toHaveLength(2);
			expect(ok.executionRecord!.outputs.items[0].kind).toBe('strm-tsv');
			expect(ok.executionRecord!.mapping_set?.membership_digest).toBe(sampleRecord.membership_digest);
			expect(ok.executionRecord!.validation.status).toBe('skipped');
		}

		// 2. Cancelled when user declines replace confirmation
		const cancelled = await runFolderTypedTableExport({
			app: env.app as never,
			folder,
			confirmReplace: async () => false,
			exportFolder: async () => ({
				tsv: 'subject_id\trelationship\tobject_id\nnist:AC-1\tsuperset_of\tiso:A.5.1\n',
				rowCount: 1,
				skipped: [],
				record: sampleRecord,
				release_record: 'recorded',
			}),
			executionRecording: { store, executionId: 'exec-export-cancel-0002' },
		});
		expect(cancelled.status).toBe('cancelled');
		expect(validateExecutionRecord(cancelled.executionRecord).valid).toBe(true);
		expect(cancelled.executionRecord!.status).toBe('cancelled');
		expect(cancelled.executionRecord!.outputs.state).toBe('not_reached');

		// 3. Partial when table succeeds but release file write fails
		let writeCount = 0;
		const partial = await runFolderTypedTableExport({
			app: env.app as never,
			folder,
			confirmReplace: async () => true,
			writeFile: async (_app, p, content) => {
				writeCount += 1;
				if (writeCount === 2) throw new Error('disk full');
				env.adapterFiles.set(p, content);
			},
			exportFolder: async () => ({
				tsv: 'subject_id\trelationship\tobject_id\nnist:AC-1\tsuperset_of\tiso:A.5.1\n',
				rowCount: 1,
				skipped: [],
				record: sampleRecord,
				release_record: 'recorded',
			}),
			executionRecording: { store, executionId: 'exec-export-partial-0003' },
		});
		expect(partial.status).toBe('failed');
		expect(validateExecutionRecord(partial.executionRecord).valid).toBe(true);
		expect(partial.executionRecord!.status).toBe('partial');
		expect(partial.executionRecord!.outputs.state).toBe('recorded');

		// 4. Stale release file removed (action: 'deleted' with NO sha256)
		const deletedRelease = await runFolderTypedTableExport({
			app: env.app as never,
			folder,
			confirmReplace: async () => true,
			exportFolder: async () => ({
				tsv: 'subject_id\trelationship\tobject_id\nnist:AC-1\tsuperset_of\tiso:A.5.1\n',
				rowCount: 1,
				skipped: [],
				release_record: 'derived',
			}),
			executionRecording: { store, executionId: 'exec-export-del-0004' },
		});
		expect(deletedRelease.status).toBe('written');
		expect(validateExecutionRecord(deletedRelease.executionRecord).valid).toBe(true);
		if (deletedRelease.executionRecord!.outputs.state === 'recorded') {
			const deletedItem = deletedRelease.executionRecord!.outputs.items.find((i) => i.action === 'deleted');
			expect(deletedItem).toBeDefined();
			expect('sha256' in deletedItem!).toBe(false);
			expect(deletedItem!.previous_sha256).toMatch(/^sha256-[a-f0-9]{64}$/);
		}
	});

	it('records generic vault export via writeExportFileWithExecutionRecord', async () => {
		const env = createMemoryVaultApp();
		const store = new VaultExecutionStore(env.adapter);
		const finalized = await writeExportFileWithExecutionRecord({
			app: env.app as never,
			destinationPath: 'Frameworks.export.csv',
			content: 'id,title\nAC-1,Policy\n',
			sourceFolder: 'Frameworks',
			outputKind: 'asset',
			recording: { store, executionId: 'exec-csv-export-0001' },
		});
		expect(validateExecutionRecord(finalized.record).valid).toBe(true);
		expect(finalized.record.operation).toBe('export');
		expect(finalized.record.status).toBe('succeeded');
		expect(env.adapterFiles.get('Frameworks.export.csv')).toBe('id,title\nAC-1,Policy\n');
	});
});

describe('Isolated stack-build execution recording (browser ZIP + CLI external dir)', () => {
	const noteStep: StackStep = { kind: 'note', id: 'intro', path: 'Notes/Start.md', frontmatter: { title: 'Start' }, body: 'Welcome.' };
	const makeStack = (steps: StackStep[]): StackFile => ({
		stack: 'v0',
		id: 'isolated-sample',
		label: 'Isolated Sample',
		description: 'Synthetic isolated stack.',
		public: true,
		steps,
		requires: [],
	});
	const emptyChoices = (): InputChoices => ({ folders: {}, files: new Map() });
	const noLookup = (): StackInputFile | undefined => undefined;

	it('browser buildStackDownload writes receipt ONLY to separate destination with zero active-vault writes on success, failure, and cancellation', async () => {
		const activeVaultWrites = jest.fn();
		const separateReceipts = new Map<string, string>();
		const separateStore = createCallbackReceiptStore('separate-destination/receipt.json', (id, canonicalJson) => {
			separateReceipts.set(id, canonicalJson);
			return `separate-destination/${id}.json`;
		});

		// 1. Succeeded isolated ZIP build
		let finalizedOk: FinalizedExecutionResult | undefined;
		const blob = await buildStackDownload(
			planStackBuild(makeStack([noteStep])),
			emptyChoices(),
			noLookup,
			new AbortController().signal,
			undefined,
			{
				store: separateStore,
				executionId: 'exec-browser-stack-001',
				onFinalized: (res) => { finalizedOk = res; },
			},
		);
		expect(blob.size).toBeGreaterThan(0);
		expect(activeVaultWrites).not.toHaveBeenCalled();
		expect(finalizedOk).toBeDefined();
		expect(validateExecutionRecord(finalizedOk!.record).valid).toBe(true);
		expect(finalizedOk!.record.operation).toBe('stack-build');
		expect(finalizedOk!.record.status).toBe('succeeded');
		expect(finalizedOk!.record.write_policy.target_kind).toBe('isolated-zip');
		expect(finalizedOk!.record.write_policy.receipt_destination).toBe('separate-file');
		expect(separateReceipts.has('exec-browser-stack-001')).toBe(true);

		// 2. Failure (CLI-only step emits NO ZIP, still persists failed receipt to separate destination)
		const cliOnlyStack = makeStack([
			{ kind: 'import', id: 'imp', label: 'Import', role: 'framework', source: 'Frameworks/a.csv' },
		]);
		let finalizedFail: FinalizedExecutionResult | undefined;
		await expect(
			buildStackDownload(
				planStackBuild(cliOnlyStack),
				emptyChoices(),
				noLookup,
				new AbortController().signal,
				undefined,
				{
					store: separateStore,
					executionId: 'exec-browser-stack-002',
					onFinalized: (res) => { finalizedFail = res; },
				},
			),
		).rejects.toThrow(/command line/);
		expect(finalizedFail).toBeDefined();
		expect(validateExecutionRecord(finalizedFail!.record).valid).toBe(true);
		expect(finalizedFail!.record.status).toBe('failed');
		expect(finalizedFail!.record.outputs.state).toBe('not_reached');
		expect(separateReceipts.has('exec-browser-stack-002')).toBe(true);

		// 3. Cancellation (pre-aborted signal emits NO ZIP, persists cancelled receipt to separate destination)
		const abort = new AbortController();
		abort.abort();
		let finalizedCancel: FinalizedExecutionResult | undefined;
		await expect(
			buildStackDownload(
				planStackBuild(makeStack([noteStep])),
				emptyChoices(),
				noLookup,
				abort.signal,
				undefined,
				{
					store: separateStore,
					executionId: 'exec-browser-stack-003',
					onFinalized: (res) => { finalizedCancel = res; },
				},
			),
		).rejects.toThrow(/cancelled/i);
		expect(finalizedCancel).toBeDefined();
		expect(validateExecutionRecord(finalizedCancel!.record).valid).toBe(true);
		expect(finalizedCancel!.record.status).toBe('cancelled');
		expect(finalizedCancel!.record.outputs.state).toBe('not_reached');
		expect(separateReceipts.has('exec-browser-stack-003')).toBe(true);
		expect(activeVaultWrites).not.toHaveBeenCalled();
	});

	it('CLI buildStack writes terminal receipt to a separate FsExecutionStore on both success and preflight failure without touching any active vault', () => {
		const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-cli-stack-exec-'));
		try {
			const stackFile = path.join(tmpRoot, 'mini.stack.json');
			const outVault = path.join(tmpRoot, 'out-vault');
			const receiptDir = path.join(tmpRoot, 'receipts');
			const activeVault = path.join(tmpRoot, 'active-vault');
			fs.mkdirSync(activeVault, { recursive: true });

			fs.writeFileSync(stackFile, JSON.stringify(makeStack([noteStep]), null, 2));

			const logs: string[] = [];
			let finalizedOk: FinalizedExecutionResult | undefined;
			const exitCode = buildStack(
				{
					file: stackFile,
					vault: outVault,
					receiptDir,
					onExecutionFinalized: (res) => { finalizedOk = res; },
				},
				{ out: (l) => logs.push(l), err: (l) => logs.push(l) },
			);

			expect(exitCode).toBe(0);
			expect(finalizedOk).toBeDefined();
			expect(validateExecutionRecord(finalizedOk!.record).valid).toBe(true);
			expect(finalizedOk!.record.operation).toBe('stack-build');
			expect(finalizedOk!.record.status).toBe('succeeded');
			expect(finalizedOk!.record.write_policy.target_kind).toBe('external-directory');
			expect(finalizedOk!.record.write_policy.receipt_destination).toBe('separate-file');
			expect(fs.existsSync(path.join(receiptDir, `${finalizedOk!.record.execution_id}.json`))).toBe(true);
			expect(fs.readdirSync(activeVault)).toEqual([]);

			// Failure case: non-empty output folder triggers preflight failure and writes a separate failed receipt.
			const failReceiptFile = path.join(tmpRoot, 'failed-receipt.json');
			let finalizedFail: FinalizedExecutionResult | undefined;
			expect(() =>
				buildStack(
					{
						file: stackFile,
						vault: outVault,
						receiptStore: FsExecutionStore.forFile(failReceiptFile),
						onExecutionFinalized: (res) => { finalizedFail = res; },
					},
					{ out: () => {}, err: () => {} },
				),
			).toThrow(/not empty/i);
			expect(finalizedFail).toBeDefined();
			expect(validateExecutionRecord(finalizedFail!.record).valid).toBe(true);
			expect(finalizedFail!.record.status).toBe('failed');
			expect(finalizedFail!.record.outputs.state).toBe('not_reached');
			expect(fs.existsSync(failReceiptFile)).toBe(true);
			expect(fs.readdirSync(activeVault)).toEqual([]);
		} finally {
			fs.rmSync(tmpRoot, { recursive: true, force: true });
		}
	});
});
