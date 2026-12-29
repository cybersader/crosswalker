/**
 * mapping-set-guarded-write.test.ts — issue #299: keep edits made to a mapping
 * set's release record note while a refresh is running.
 *
 * Synthetic data only: demo-a / demo-b.
 */

import type { App } from 'obsidian';
import { TFile, TFolder, parseYaml } from 'obsidian';
import type { ExecutionRecorder } from '../src/audit/execution';
import { buildNoteContent } from '../src/generation/generation-engine';
import { importSssom } from '../src/import/sssom-importer';
import {
	buildMappingSetRecord,
	storedMappingSet,
	writeMappingSetNote,
	writeReleaseRecordForNoteSet,
	type MappingSetRecord,
} from '../src/mappings/mapping-set';

const FOLDER = '_crosswalker/mappings/demo-a-to-demo-b';
const SET_ID = 'https://example.test/mappings/demo-a-to-demo-b';
const IMPORT_SET_ID = 'iset-demo299';
const BOM = '\uFEFF';

const PROVENANCE_1: Record<string, unknown> = {
	spec_version: 'https://crosswalker.dev/spec/tier1.schema.json',
	source_ref: { file: 'demo.sssom.tsv' },
	produced_at: '2026-12-29T10:00:00.000Z',
	producer: { name: 'crosswalker', version: '0.1.9' },
	import_set: { id: IMPORT_SET_ID, scheme: 'set-qualified-v1' },
};

const PROVENANCE_2: Record<string, unknown> = {
	...PROVENANCE_1,
	produced_at: '2026-12-29T11:00:00.000Z',
};

function makeRecord(count: 1 | 2, options?: { license?: string }): MappingSetRecord {
	const facts = [
		{ subject_id: 'demo-a:X-1', predicate_id: 'is_equivalent_to', object_id: 'demo-b:Y-1', confidence: 0.9 },
		...(count === 2
			? [{ subject_id: 'demo-a:X-2', predicate_id: 'intersects_with', object_id: 'demo-b:Y-2', confidence: 0.7 }]
			: []),
	];
	return buildMappingSetRecord(
		{
			mapping_set_id: SET_ID,
			mapping_set_version: '2026.1',
			mapping_set_title: 'Demo A to Demo B',
			...(options?.license ? { license: options.license } : {}),
		},
		facts,
		IMPORT_SET_ID,
	);
}

interface VaultHooks {
	/** Fires right before `vault.process` or `vault.modify` writes `path`. */
	beforeWrite?: (path: string, writeAttempt: number) => void;
	/** Fires right after `vault.read` returns for `path`. */
	afterRead?: (path: string, readCount: number) => void;
}

function makeVault(withProcess: boolean, hooks: VaultHooks = {}) {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const trashed = new Map<string, string>();
	const readCounts = new Map<string, number>();
	const writeAttempts = new Map<string, number>();
	const writes: string[] = [];

	const fileOf = (path: string) => Object.assign(new TFile(path), { stat: { mtime: 0 }, extension: path.split('.').pop() });
	const frontmatterOf = (path: string): Record<string, unknown> | undefined => {
		const raw = files.get(path);
		if (!raw) return undefined;
		const stripped = raw.startsWith(BOM) ? raw.slice(1) : raw;
		const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(stripped);
		if (!match) return undefined;
		try {
			return (parseYaml(match[1]) as Record<string, unknown>) ?? undefined;
		} catch {
			return undefined;
		}
	};

	const read = async (file: { path: string }) => {
		const raw = files.get(file.path);
		if (raw === undefined) throw new Error(`ENOENT: ${file.path}`);
		const count = (readCounts.get(file.path) ?? 0) + 1;
		readCounts.set(file.path, count);
		const stripped = raw.startsWith(BOM) ? raw.slice(1) : raw;
		hooks.afterRead?.(file.path, count);
		return stripped;
	};

	const vault: Record<string, unknown> = {
		getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map(fileOf),
		getFiles: () => [...files.keys()].map(fileOf),
		getFileByPath: (path: string) => (files.has(path) ? fileOf(path) : null),
		getAbstractFileByPath: (path: string) => {
			if (files.has(path)) return fileOf(path);
			if (folders.has(path)) return new TFolder(path);
			return null;
		},
		adapter: {
			exists: async (path: string) => files.has(path) || folders.has(path),
			mkdir: async (path: string) => { folders.add(path); },
			write: async (path: string, content: string) => { files.set(path, content); },
			read: async (path: string) => {
				const raw = files.get(path);
				if (raw === undefined) throw new Error(`ENOENT: ${path}`);
				return raw;
			},
			rename: async (from: string, to: string) => {
				const raw = files.get(from);
				if (raw !== undefined) files.set(to, raw);
				files.delete(from);
			},
			remove: async (path: string) => { files.delete(path); },
			trashLocal: async (path: string) => {
				const raw = files.get(path);
				if (raw !== undefined) trashed.set(path, raw);
				files.delete(path);
			},
		},
		create: async (path: string, content: string) => {
			if (files.has(path)) throw new Error('File already exists.');
			files.set(path, content);
			return fileOf(path);
		},
		modify: async (file: { path: string }, content: string) => {
			const attempt = (writeAttempts.get(file.path) ?? 0) + 1;
			writeAttempts.set(file.path, attempt);
			hooks.beforeWrite?.(file.path, attempt);
			writes.push(file.path);
			files.set(file.path, content);
		},
		read,
		cachedRead: async (file: { path: string }) => {
			const raw = files.get(file.path);
			if (raw === undefined) throw new Error(`ENOENT: ${file.path}`);
			return raw.startsWith(BOM) ? raw.slice(1) : raw;
		},
		readBinary: async (file: { path: string }) => {
			const raw = files.get(file.path);
			if (raw === undefined) throw new Error(`ENOENT: ${file.path}`);
			return new TextEncoder().encode(raw).buffer;
		},
		trash: async (file: { path: string }) => {
			const raw = files.get(file.path);
			if (raw !== undefined) trashed.set(file.path, raw);
			files.delete(file.path);
		},
		createFolder: async (path: string) => { folders.add(path); },
	};

	if (withProcess) {
		vault.process = async (file: { path: string }, fn: (current: string) => string) => {
			const attempt = (writeAttempts.get(file.path) ?? 0) + 1;
			writeAttempts.set(file.path, attempt);
			hooks.beforeWrite?.(file.path, attempt);
			const current = files.get(file.path);
			if (current === undefined) throw new Error(`ENOENT: ${file.path}`);
			const next = fn(current);
			if (next !== current) {
				writes.push(file.path);
				files.set(file.path, next);
			}
			return next;
		};
	}

	const app = {
		vault,
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				if (!files.has(file.path)) return null;
				const fm = frontmatterOf(file.path);
				return fm ? { frontmatter: fm } : { frontmatter: {} };
			},
		},
		fileManager: {
			renameFile: async (file: { path: string }, to: string) => {
				const raw = files.get(file.path);
				files.delete(file.path);
				if (raw !== undefined) files.set(to, raw);
				file.path = to;
			},
		},
	} as unknown as App;

	return { app, files, trashed, writes, frontmatterOf };
}

function makeRecorderSpy() {
	const outputs: Array<{ path: string; action: string }> = [];
	const deleted: string[] = [];
	const recorder = {
		executionId: 'exec-test-299',
		recordOutput: (entry: { path: string; action: string }) => { outputs.push(entry); },
		recordDeletedOutput: (entry: { path: string }) => { deleted.push(entry.path); },
		addError: () => {},
	} as unknown as ExecutionRecorder;
	return { recorder, outputs, deleted };
}

describe.each([true, false])('writeMappingSetNote guarded writes (withProcess=%s)', (withProcess) => {
	it('keeps a body edit made between read and write by reading again and combining', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		let edited = false;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath && !edited) {
					edited = true;
					vault.files.set(path, `${vault.files.get(path)!}\nNotes added while refresh was running.\n`);
				}
			},
		});

		const firstPath = await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});
		expect(firstPath).toBe(notePath);

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(2),
			provenance: PROVENANCE_2,
		});

		const finalText = vault.files.get(notePath)!;
		expect(finalText).toContain('Notes added while refresh was running.');
		expect(vault.frontmatterOf(notePath)?.assertion_count).toBe(2);
	});

	it('keeps user-added frontmatter properties both pre-existing and added mid-refresh, while dropping removed managed keys', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		let edited = false;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath && !edited) {
					edited = true;
					const text = vault.files.get(path)!;
					vault.files.set(
						path,
						text.replace(/^---\n/, '---\nreviewer: pat\n') + '\nMid-refresh note.\n',
					);
				}
			},
		});

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1, { license: 'https://example.test/old-license' }),
			provenance: PROVENANCE_1,
		});
		// Person adds a custom property before the refresh starts.
		vault.files.set(
			notePath,
			vault.files.get(notePath)!.replace(/^---\n/, '---\nowner: team-alpha\n'),
		);

		// Refresh drops `license` and updates assertion_count to 2.
		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(2),
			provenance: PROVENANCE_2,
		});

		const fm = vault.frontmatterOf(notePath)!;
		expect(fm.owner).toBe('team-alpha');
		expect(fm.reviewer).toBe('pat');
		expect(fm.assertion_count).toBe(2);
		expect(fm.license).toBeUndefined();
		expect(vault.files.get(notePath)!).toContain('Mid-refresh note.');
	});

	it('stays byte-identical to canonical output on an ordinary refresh of an unedited record note', async () => {
		const vault = makeVault(withProcess);
		const record1 = makeRecord(1, { license: 'https://example.test/license' });
		const record2 = makeRecord(2, { license: 'https://example.test/license' });

		const notePath = await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: record1,
			provenance: PROVENANCE_1,
		});
		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: record2,
			provenance: PROVENANCE_2,
		});

		const expected = buildNoteContent({ ...storedMappingSet(record2), _crosswalker: PROVENANCE_2 }, '');
		expect(vault.files.get(notePath)).toBe(expected);
	});

	it('does not mistake a leading byte order mark for a concurrent edit', async () => {
		const vault = makeVault(withProcess);
		const notePath = await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});
		vault.files.set(notePath, `${BOM}${vault.files.get(notePath)!}\nKept body.\n`);

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(2),
			provenance: PROVENANCE_2,
		});

		expect(vault.frontmatterOf(notePath)?.assertion_count).toBe(2);
		expect(vault.files.get(notePath)!).toContain('Kept body.');
	});

	it('keeps the person edit and throws a plain-language error when the note keeps changing on retry', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		const duplicatePath = `${FOLDER}/ZZZ Duplicate.md`;
		let editNumber = 0;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath) {
					editNumber += 1;
					vault.files.set(path, `${vault.files.get(path)!}\nConcurrent edit ${editNumber}.\n`);
				}
			},
		});

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});
		// Plant a duplicate record note to verify it is NOT trashed when the primary write fails.
		vault.files.set(duplicatePath, vault.files.get(notePath)!);
		const { recorder, outputs, deleted } = makeRecorderSpy();

		let error: Error | undefined;
		try {
			await writeMappingSetNote(vault.app, {
				folder: FOLDER,
				record: makeRecord(2),
				provenance: PROVENANCE_2,
				recorder,
			});
		} catch (err) {
			error = err as Error;
		}

		expect(error).toBeDefined();
		expect(error!.message).toContain(notePath);
		expect(error!.message).toMatch(/changed while the import was running/i);
		expect(error!.message).toMatch(/Your version was kept/i);
		expect(error!.message).not.toMatch(/[—·•]/);
		expect(vault.files.get(notePath)!).toContain('Concurrent edit 2.');
		expect(vault.frontmatterOf(notePath)?.assertion_count).toBe(1);
		expect(vault.files.has(duplicatePath)).toBe(true);
		expect(outputs).toEqual([]);
		expect(deleted).toEqual([]);
	});

	it('does not recreate the note and throws a plain-language error if it is deleted before the write', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath) vault.files.delete(path);
			},
		});

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});

		await expect(
			writeMappingSetNote(vault.app, {
				folder: FOLDER,
				record: makeRecord(2),
				provenance: PROVENANCE_2,
			}),
		).rejects.toThrow(/moved, renamed or deleted while the import was running/i);
		expect(vault.files.has(notePath)).toBe(false);
	});

	it('keeps the file and reports an error if a concurrent edit leaves invalid YAML frontmatter', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		const broken = '---\nkind: [unterminated\n---\nUser work.\n';
		let broke = false;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath && !broke) {
					broke = true;
					vault.files.set(path, broken);
				}
			},
		});

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});

		await expect(
			writeMappingSetNote(vault.app, {
				folder: FOLDER,
				record: makeRecord(2),
				provenance: PROVENANCE_2,
			}),
		).rejects.toThrow(/could not read this note's properties/i);
		expect(vault.files.get(notePath)).toBe(broken);
	});

	it('keeps the file and reports an error if another note replaces the record note mid-refresh', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		const replacement = '---\nkind: concept\ncurie: other:X-1\n_crosswalker:\n  import_set:\n    id: iset-other\n---\nDifferent note.\n';
		let replaced = false;
		const vault = makeVault(withProcess, {
			afterRead: (path) => {
				if (path === notePath && !replaced) {
					replaced = true;
					vault.files.set(path, replacement);
				}
			},
		});

		await writeMappingSetNote(vault.app, {
			folder: FOLDER,
			record: makeRecord(1),
			provenance: PROVENANCE_1,
		});

		await expect(
			writeMappingSetNote(vault.app, {
				folder: FOLDER,
				record: makeRecord(2),
				provenance: PROVENANCE_2,
			}),
		).rejects.toThrow(/changed while the import was running/i);
		expect(vault.files.get(notePath)).toBe(replacement);
	});
});

describe('SSSOM refresh through writeReleaseRecordForNoteSet surfaces record-note conflicts', () => {
	const header = [
		`# mapping_set_id: "${SET_ID}"`,
		'# mapping_set_version: "2026.1"',
		'# mapping_set_title: "Demo A to Demo B"',
	];
	const columns = 'subject_id\tsubject_label\tpredicate_id\tobject_id\tobject_label\tmapping_justification\tconfidence';
	const row1 = 'demo-a:X-1\tDemo one\tskos:exactMatch\tdemo-b:Y-1\tTarget one\tsemapv:ManualMappingCuration\t0.9';
	const row2 = 'demo-a:X-2\tDemo two\tskos:relatedMatch\tdemo-b:Y-2\tTarget two\tsemapv:ManualMappingCuration\t0.5';

	it('merges a single edit and reports an uncombinable edit in result.summary', async () => {
		const notePath = `${FOLDER}/Demo A to Demo B.md`;
		let mode: 'none' | 'once' | 'always' = 'none';
		let editCount = 0;
		const vault = makeVault(true, {
			beforeWrite: (path) => {
				if (path !== notePath) return;
				if (mode === 'once' && editCount === 0) {
					editCount += 1;
					vault.files.set(path, `${vault.files.get(path)!}\nEdited during first refresh.\n`);
				} else if (mode === 'always') {
					editCount += 1;
					vault.files.set(path, `${vault.files.get(path)!}\nConflict edit ${editCount}.\n`);
				}
			},
		});

		const first = await importSssom(
			vault.app,
			[...header, columns, row1].join('\n'),
			null,
			null,
			{ importSet: 'new-set-qualified', runTier2Projection: false },
		);
		expect(first.generation?.success).toBe(true);
		const setId = first.generation!.importSetId!;

		// Single edit during refresh: combined cleanly.
		mode = 'once';
		editCount = 0;
		const second = await importSssom(
			vault.app,
			[...header, columns, row1, row2].join('\n'),
			null,
			null,
			{ importSet: { id: setId }, runTier2Projection: false },
		);
		expect(second.generation?.errors).toEqual([]);
		expect(second.generation?.success).toBe(true);
		expect(second.summary.filter((line) => line.includes('could not be written'))).toEqual([]);
		expect(vault.files.get(notePath)!).toContain('Edited during first refresh.');
		expect(vault.frontmatterOf(notePath)?.assertion_count).toBe(2);

		// Continuous edit during refresh: user edit kept, summary reports the failure.
		mode = 'always';
		editCount = 0;
		const third = await importSssom(
			vault.app,
			[...header, columns, row1].join('\n'),
			null,
			null,
			{ importSet: { id: setId }, runTier2Projection: false },
		);
		expect(third.summary.some((line) => line.includes('could not be written') && line.includes('changed while the import was running'))).toBe(true);
		expect(vault.files.get(notePath)!).toContain('Conflict edit 2.');
		expect(vault.frontmatterOf(notePath)?.assertion_count).toBe(2);

		// Direct writeReleaseRecordForNoteSet call also returns cleanly when record is unchanged.
		mode = 'none';
		const outcome = await writeReleaseRecordForNoteSet(
			vault.app,
			FOLDER,
			buildMappingSetRecord(
				{ mapping_set_id: SET_ID, mapping_set_version: '2026.1', mapping_set_title: 'Demo A to Demo B' },
				[
					{ subject_id: 'demo-a:X-1', predicate_id: 'is_equivalent_to', object_id: 'demo-b:Y-1', mapping_justification: 'semapv:ManualMappingCuration', confidence: 0.9 },
					{ subject_id: 'demo-a:X-2', predicate_id: 'intersects_with', object_id: 'demo-b:Y-2', mapping_justification: 'semapv:ManualMappingCuration', confidence: 0.5 },
				],
				setId,
			),
		);
		expect(outcome).toEqual({ state: 'unchanged', path: notePath });
	});
});
