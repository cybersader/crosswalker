/**
 * h3-guarded-note-writes.test.ts — CW-H3 (2026-12-18): check before overwriting
 * a note.
 *
 * Replace merges from one read and writes later; Pass 1.5 writes back the body
 * and properties Pass 1 produced. An edit landing in either window (the person
 * typing in a freshly imported note, or sync applying a remote edit) was
 * silently overwritten. Every case below simulates that edit deterministically
 * at the exact seam and requires the edit to still be on disk, and then either:
 *
 *   - the row was merged into the edited text and the import landed too, or
 *   - (a second change, a deletion, or a merge that refuses) a per-note conflict
 *     names the note and why, the counts do not claim it was updated, and its
 *     neighbours still list it.
 *
 * The vault double mirrors Obsidian's atomic `Vault.process` (the production
 * path). The engine cases also run against a double WITHOUT `process`, which is
 * the compare-then-modify path some older unit-test doubles take.
 */

import { TFile, TFolder } from 'obsidian';
import * as existingNote from '../src/generation/existing-note';
import { writeNoteIfUnchanged } from '../src/generation/existing-note';
import { capConflictLines, conflictCountText, conflictLine, describeConflict } from '../src/generation/managed-body';
import { generateFromRecipe, generateNotes } from '../src/generation/generation-engine';
import type { GenerationOptions } from '../src/generation/generation-engine';
import { discoverImportSets, type ImportSetOption } from '../src/generation/import-set';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

// ---------------------------------------------------------------------------
// Map-backed vault double. `process` behaves like Obsidian's: one atomic
// read-modify-write. `onCreate` lets a case change what lands on disk right
// after the engine creates a note (an edit or a deletion between passes).
// ---------------------------------------------------------------------------

interface VaultOptions {
	withProcess: boolean;
	/** Return the text to store, or `null` to simulate the note being deleted. */
	onCreate?: (path: string, content: string) => string | null;
}

const BOM = '\uFEFF';

function makeApp({ withProcess, onCreate }: VaultOptions) {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const unreadable = new Set<string>();
	/** Every path the engine wrote to an EXISTING note, in order. */
	const writes: string[] = [];
	/** Properties the metadata cache still holds for a path the disk has moved past. */
	const staleCache = new Map<string, Record<string, unknown>>();
	/** `beforeProcess` runs just before the atomic write reads the note: the last moment an edit can land. */
	const hooks: { beforeProcess?: (path: string) => void } = {};

	const read = async (file: { path: string }) => {
		if (unreadable.has(file.path)) throw new Error(`EACCES: ${file.path}`);
		const text = files.get(file.path);
		if (text === undefined) throw new Error(`ENOENT: ${file.path}`);
		// Obsidian's `Vault.read` strips a byte order mark; `Vault.process` does not.
		return text.startsWith(BOM) ? text.slice(1) : text;
	};
	const vault: Record<string, unknown> = {
		getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
		getAbstractFileByPath: (path: string) => {
			if (files.has(path)) return new TFile(path);
			if (folders.has(path)) return new TFolder(path);
			return null;
		},
		create: async (path: string, content: string) => {
			if (files.has(path)) throw new Error('File already exists.');
			const stored = onCreate ? onCreate(path, content) : content;
			if (stored !== null) files.set(path, stored);
			return new TFile(path);
		},
		modify: async (file: { path: string }, content: string) => {
			writes.push(file.path);
			files.set(file.path, content);
		},
		read,
		cachedRead: read,
		createFolder: async (path: string) => { folders.add(path); },
		rename: async (file: { path: string }, to: string) => {
			const text = files.get(file.path);
			files.delete(file.path);
			if (text !== undefined) files.set(to, text);
			file.path = to;
		},
	};
	if (withProcess) {
		vault.process = async (file: { path: string }, fn: (data: string) => string) => {
			hooks.beforeProcess?.(file.path);
			await read(file);
			const current = files.get(file.path)!;
			const next = fn(current);
			if (next !== current) writes.push(file.path);
			files.set(file.path, next);
			return next;
		};
	}
	const app = {
		vault,
		fileManager: {
			renameFile: async (file: { path: string }, to: string) => {
				const text = files.get(file.path);
				files.delete(file.path);
				if (text !== undefined) files.set(to, text);
				file.path = to;
			},
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const stale = staleCache.get(file.path);
				if (stale) return { frontmatter: stale };
				const text = files.get(file.path);
				if (!text) return null;
				const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(BOM, '').replace(/\r\n/g, '\n'));
				if (!m) return { frontmatter: {} };
				return { frontmatter: (yaml.load(m[1]) as Record<string, unknown>) ?? {} };
			},
		},
	};
	return { app: app as any, files, unreadable, writes, staleCache, hooks };
}

// ---------------------------------------------------------------------------
// Fixture: the same three-row shape the enrichment suites use.
// ---------------------------------------------------------------------------

const ROWS = [
	{ id: 'T1078', parent: '', tactic: 'Persistence' },
	{ id: 'T1078.001', parent: 'T1078', tactic: 'Persistence' },
	{ id: 'T1078.002', parent: 'T1078', tactic: 'Persistence' },
];

function parsed(rows = ROWS): ParsedData {
	return { columns: ['id', 'parent', 'tactic'], rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
}
const NEW_ROW = { id: 'T1078.003', parent: 'T1078', tactic: 'Persistence' };

const LINKED: Recipe = {
	recipe: 'attack',
	source: { ontology: 'attack', levels: ['leaf'] },
	target: {
		layout: [{ level: 'leaf', mechanism: 'file', template: '{id}.md' }],
		also_emit: {
			tags: ['tactic/{tactic|tagsafe}'],
			frontmatter: { managed: { parent: '[[{parent}]]' } },
		},
		enrichment: { children_lists: true, facet_notes: 'notes', parent_note: 'sibling' },
	},
};

const PLAIN: Recipe = {
	recipe: 'attack',
	source: { ontology: 'attack', levels: ['leaf'] },
	target: { layout: LINKED.target.layout, also_emit: LINKED.target.also_emit },
};

const CONFIG: Partial<ImportRecipe> = {
	name: 'attack',
	mapping: {
		hierarchy: [],
		frontmatter: [],
		links: [],
		body: [],
		filename: { template: '{id}.md', sanitize: true },
	},
};

function wizardOptions(recipeOverride: Recipe): GenerationOptions {
	return {
		basePath: 'Frameworks',
		importSet: { id: 'iset-abc123' },
		overwriteMode: 'replace',
		createFolders: true,
		recipeOverride,
		facetsForRow: (row: Record<string, unknown>) => [{ namespace: 'tactic', value: String(row.tactic) }],
	};
}

const RECIPE_OPTS = {
	basePath: 'Frameworks',
	overwriteMode: 'replace' as const,
	createFolders: true,
	strictValidation: false,
	curieLocalPart: (row: Record<string, unknown>) => String(row.id),
	facetsForRow: (row: Record<string, unknown>) => [{ namespace: 'tactic', value: String(row.tactic) }],
};

async function recipeImport(app: any, recipe: Recipe, rows = ROWS) {
	const [existing] = await discoverImportSets(app, undefined);
	const importSet: ImportSetOption | undefined = existing ? { id: existing.id } : undefined;
	return generateFromRecipe(app, parsed(rows), recipe, { ...RECIPE_OPTS, ...(importSet ? { importSet } : {}) });
}

type Entry = 'wizard (generateNotes)' | 'recipe (generateFromRecipe)';
const ENTRIES: Entry[] = ['wizard (generateNotes)', 'recipe (generateFromRecipe)'];

function run(entry: Entry, app: any, recipe: Recipe, rows = ROWS) {
	return entry === 'wizard (generateNotes)'
		? generateNotes(app, parsed(rows), CONFIG, wizardOptions(recipe))
		: recipeImport(app, recipe, rows);
}

const EDIT = '\nMy own note, typed while the import was running.\n';
const TARGET = 'Frameworks/T1078.001.md';
const PARENT = 'Frameworks/T1078.md';
const HUB = 'Frameworks/Persistence.md';
const addReviewer = (text: string) => text.replace(/\n---\n/, '\nreviewer: alice\n---\n') + EDIT;

/** Wrap the one merge so `act` runs right after it read `path`, before the write. */
function afterMergeOf(path: string, act: () => void): jest.SpyInstance {
	const merge = existingNote.mergeExistingNote;
	return jest.spyOn(existingNote, 'mergeExistingNote').mockImplementation(async (args) => {
		const outcome = await merge(args);
		if (args.file.path === path) act();
		return outcome;
	});
}

/** Run `fn` with `spy` installed, always restoring it. */
async function during<T>(spy: jest.SpyInstance, fn: () => Promise<T>): Promise<T> {
	try {
		return await fn();
	} finally {
		spy.mockRestore();
	}
}

const stripProducedAt = (text: string) => text.replace(/produced_at: "[^"]*"/g, 'produced_at: "<ts>"');

// ---------------------------------------------------------------------------
// 1. The compare-and-swap itself.
// ---------------------------------------------------------------------------

describe('writeNoteIfUnchanged (H3 compare-and-swap)', () => {
	describe.each([true, false])('withProcess=%s', (withProcess) => {
		it('writes when the note still holds exactly the expected bytes', async () => {
			const { app, files } = makeApp({ withProcess });
			files.set('a.md', 'old');
			const outcome = await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new');
			expect(outcome).toEqual({ ok: true });
			expect(files.get('a.md')).toBe('new');
		});

		it('refuses and keeps the edit when the bytes differ', async () => {
			const { app, files, writes } = makeApp({ withProcess });
			files.set('a.md', 'old, then edited');
			const outcome = await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new');
			expect(outcome).toMatchObject({ ok: false, code: 'changed-during-import' });
			expect(files.get('a.md')).toBe('old, then edited');
			expect(writes).toEqual([]);
		});

		it('does not mistake a leading byte order mark for an edit', async () => {
			const { app, files } = makeApp({ withProcess });
			files.set('a.md', `${BOM}old`);
			const outcome = await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new');
			expect(outcome).toEqual({ ok: true });
			expect(files.get('a.md')).toBe('new');

			files.set('a.md', `${BOM}old, then edited`);
			expect(await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new'))
				.toMatchObject({ ok: false, code: 'changed-during-import' });
			expect(files.get('a.md')).toBe(`${BOM}old, then edited`);
		});

		it('refuses a deleted note without recreating it', async () => {
			const { app, files } = makeApp({ withProcess });
			const outcome = await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new');
			expect(outcome).toMatchObject({ ok: false, code: 'removed-during-import' });
			expect(files.has('a.md')).toBe(false);
		});

		it('refuses a note renamed after the read (its TFile path moved)', async () => {
			const { app, files } = makeApp({ withProcess });
			files.set('b.md', 'old');
			const file = new TFile('b.md'); // Obsidian mutates the TFile in place on rename.
			const outcome = await writeNoteIfUnchanged(app, file, { path: 'a.md', text: 'old' }, 'new');
			expect(outcome).toMatchObject({ ok: false, code: 'removed-during-import' });
			expect(files.get('b.md')).toBe('old');
		});
	});

	it('reports a note that vanished inside the atomic write as removed', async () => {
		const { app, files } = makeApp({ withProcess: true });
		files.set('a.md', 'old');
		app.vault.process = async () => {
			files.delete('a.md');
			throw new Error('ENOENT: a.md');
		};
		const outcome = await writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new');
		expect(outcome).toMatchObject({ ok: false, code: 'removed-during-import' });
	});

	it('rethrows any other write failure so the row reports it', async () => {
		const { app, files } = makeApp({ withProcess: true });
		files.set('a.md', 'old');
		app.vault.process = async () => { throw new Error('disk full'); };
		await expect(writeNoteIfUnchanged(app, new TFile('a.md'), { path: 'a.md', text: 'old' }, 'new'))
			.rejects.toThrow('disk full');
		expect(files.get('a.md')).toBe('old');
	});

	it('gives both new codes a plain-language explanation', () => {
		expect(describeConflict('changed-during-import', 'Your version was kept.')).toMatch(/changed while the import was running.*Your version was kept\./);
		expect(describeConflict('removed-during-import', 'Not written.')).toMatch(/moved, renamed or deleted.*Not written\./);
	});
});

// ---------------------------------------------------------------------------
// 2. Replace: an edit between the merge read and the write (audit T3).
// ---------------------------------------------------------------------------

describe.each(ENTRIES)('Replace on the %s path', (entry) => {
	describe.each([true, false])('withProcess=%s', (withProcess) => {
		it('keeps an edit made between the merge and the write, and still lands the import', async () => {
			const { app, files } = makeApp({ withProcess });
			await run(entry, app, PLAIN);
			const before = new Map(files);
			// The edit also breaks a managed value, so only a landed import restores it.
			const edited = addReviewer(files.get(TARGET)!).replace('[[T1078]]', '[[Wrong]]');
			expect(edited).toContain('[[Wrong]]');

			const result = await during(afterMergeOf(TARGET, () => files.set(TARGET, edited)), () => run(entry, app, PLAIN));

			const after = files.get(TARGET)!;
			expect(after).toContain('reviewer: alice');
			expect(after.endsWith(EDIT)).toBe(true);
			expect(after).toContain('[[T1078]]');
			expect(after).not.toContain('[[Wrong]]');
			expect(result.conflicts).toBeUndefined();
			expect(result.updated).toContain(TARGET);
			expect(result.errors).toEqual([]);
			for (const [path, text] of before) {
				if (path === TARGET) continue;
				expect(stripProducedAt(files.get(path)!)).toBe(stripProducedAt(text));
			}
		});

		it('refuses the note when it changes a second time, and leaves that text alone', async () => {
			const { app, files } = makeApp({ withProcess });
			await run(entry, app, PLAIN);
			let edits = 0;

			const result = await during(afterMergeOf(TARGET, () => {
				edits += 1;
				files.set(TARGET, `${files.get(TARGET)!}edit ${edits}\n`);
			}), () => run(entry, app, PLAIN));

			expect(edits).toBe(2);
			expect(files.get(TARGET)!.endsWith('edit 1\nedit 2\n')).toBe(true);
			expect(result.conflicts).toEqual([
				expect.objectContaining({ path: TARGET, code: 'changed-during-import' }),
			]);
			expect(result.conflicts![0]).not.toHaveProperty('imported');
			expect(result.updated).not.toContain(TARGET);
			expect(result.upToDate).not.toContain(TARGET);
			expect(result.errors).toEqual([]);
		});
	});

	it('keeps a property the metadata cache has not caught up with', async () => {
		const { app, files, staleCache } = makeApp({ withProcess: true });
		await run(entry, app, PLAIN);
		staleCache.set(TARGET, app.metadataCache.getFileCache({ path: TARGET }).frontmatter);
		files.set(TARGET, addReviewer(files.get(TARGET)!).replace('[[T1078]]', '[[Wrong]]'));

		const result = await run(entry, app, PLAIN);

		expect(files.get(TARGET)).toContain('reviewer: alice');
		expect(files.get(TARGET)).toContain('[[T1078]]');
		expect(files.get(TARGET)).toContain(EDIT);
		expect(result.conflicts).toBeUndefined();
	});

	it('refuses properties it cannot parse even when the cache still has an older copy', async () => {
		const { app, files, staleCache } = makeApp({ withProcess: true });
		await run(entry, app, PLAIN);
		staleCache.set(TARGET, app.metadataCache.getFileCache({ path: TARGET }).frontmatter);
		const broken = files.get(TARGET)!.replace(/\n---\n/, '\nreviewer: "alice\n---\n');
		files.set(TARGET, broken);

		const result = await run(entry, app, PLAIN);

		expect(files.get(TARGET)).toBe(broken);
		expect(result.conflicts).toEqual([expect.objectContaining({ path: TARGET, code: 'frontmatter-unreadable' })]);
		const message = describeConflict(result.conflicts![0].code, result.conflicts![0].detail);
		expect(message).toContain('import again');
	});

	it('updates a note that starts with a byte order mark', async () => {
		const { app, files } = makeApp({ withProcess: true });
		await run(entry, app, PLAIN);
		files.set(TARGET, BOM + files.get(TARGET)!.replace('[[T1078]]', '[[Wrong]]') + EDIT);

		const result = await run(entry, app, PLAIN);

		expect(result.conflicts).toBeUndefined();
		expect(files.get(TARGET)).toContain('[[T1078]]');
		expect(files.get(TARGET)).toContain(EDIT);
	});

	it('still lists a refused note in its parent and its hub, and never writes it afterwards', async () => {
		const { app, files, writes } = makeApp({ withProcess: true });
		await run(entry, app, LINKED);
		// Lose the lists, so what they hold below is what this run wrote.
		files.set(PARENT, files.get(PARENT)!.replace(/\nchildren:\n(?: {2}- .*\n)+/, '\n'));
		expect(files.get(PARENT)).not.toContain('T1078.001');
		writes.length = 0;
		let kept = '';

		const result = await during(afterMergeOf(TARGET, () => {
			kept = files.get(TARGET)! + EDIT;
			files.set(TARGET, kept);
		}), () => run(entry, app, LINKED, [...ROWS, NEW_ROW]));

		expect(result.conflicts).toEqual([expect.objectContaining({ path: TARGET, code: 'changed-during-import' })]);
		expect(files.get(TARGET)).toBe(kept);
		expect(writes).not.toContain(TARGET);
		for (const name of ['T1078.001', 'T1078.002', 'T1078.003']) {
			expect(files.get(PARENT)).toContain(`[[${name}]]`);
			expect(files.get(HUB)).toContain(`[[${name}]]`);
		}
	});

	it('never writes blind when the note cannot be re-read and no recorder is attached (E11)', async () => {
		const { app, files, unreadable, writes } = makeApp({ withProcess: true });
		await run(entry, app, PLAIN);
		const before = files.get(TARGET);

		const result = await during(afterMergeOf(TARGET, () => unreadable.add(TARGET)), () => run(entry, app, PLAIN));

		expect(writes).not.toContain(TARGET);
		expect(files.get(TARGET)).toBe(before);
		expect(result.conflicts).toEqual([
			expect.objectContaining({ path: TARGET, code: 'frontmatter-unreadable' }),
		]);
	});

	it('refuses a note deleted between the merge and the write, without recreating it', async () => {
		const { app, files } = makeApp({ withProcess: true });
		await run(entry, app, PLAIN);

		const result = await during(afterMergeOf(TARGET, () => files.delete(TARGET)), () => run(entry, app, PLAIN));

		expect(files.has(TARGET)).toBe(false);
		expect(result.conflicts).toEqual([
			expect.objectContaining({ path: TARGET, code: 'removed-during-import' }),
		]);
		expect(result.warnings ?? []).toEqual([]);
	});
});

// ---------------------------------------------------------------------------
// 3. Pass 1.5: an edit between Pass 1's write and enrichment (audit T4).
// ---------------------------------------------------------------------------

describe.each(ENTRIES)('Pass 1.5 enrichment on the %s path', (entry) => {
	describe.each([true, false])('withProcess=%s', (withProcess) => {
		it('keeps an edit made after Pass 1 created the note, and still adds its links', async () => {
			const { app, files } = makeApp({
				withProcess,
				// The person opens the fresh note and types, and adds a property.
				onCreate: (path, content) => (path === PARENT ? addReviewer(content) : content),
			});

			const result = await run(entry, app, LINKED);

			const parent = files.get(PARENT)!;
			expect(parent).toContain('reviewer: alice');
			expect(parent.endsWith(EDIT)).toBe(true);
			expect(parent).toContain('children:');
			expect(parent).toContain('[[T1078.001]]');
			expect(parent).toContain('[[T1078.002]]');
			expect(result.conflicts).toBeUndefined();
			expect(result.errors).toEqual([]);
			expect(files.get(TARGET)).toContain('[[T1078]]');
			expect(files.get(HUB)).toContain('members:');
		});

		it('reports a second change as imported without its links, not as left unchanged', async () => {
			const { app, files } = makeApp({
				withProcess,
				onCreate: (path, content) => (path === PARENT ? content + EDIT : content),
			});

			// A fresh import merges the parent only when the second pass retries it.
			const result = await during(afterMergeOf(PARENT, () => {
				files.set(PARENT, `${files.get(PARENT)!}second edit\n`);
			}), () => run(entry, app, LINKED));

			expect(files.get(PARENT)!.endsWith(`${EDIT}second edit\n`)).toBe(true);
			expect(files.get(PARENT)).not.toContain('children:');
			expect(result.created).toContain(PARENT);
			expect(result.conflicts).toEqual([
				expect.objectContaining({ path: PARENT, code: 'changed-during-import', imported: true }),
			]);
			const { code, detail } = result.conflicts![0];
			expect(describeConflict(code, detail)).toContain('The note was imported, but its links and lists were not updated. Import again');
			expect(conflictCountText(result.conflicts!)).toBe('1 note was imported, but its links and lists were not updated.');
		});
	});

	it.each([
		['another import set\'s copy', (text: string) => text.replaceAll('iset-', 'iset-9')],
		['another control\'s note', (text: string) => text.replace(/^curie: .*$/m, 'curie: "attack:T9999"')],
	])('leaves %s alone when sync puts it where the run was about to write', async (_label, replaced) => {
		for (const path of [TARGET, PARENT, HUB]) {
			const { app, files, hooks } = makeApp({ withProcess: true });
			await run(entry, app, LINKED);
			const theirs = replaced(files.get(path)!) + EDIT;
			expect(theirs).not.toBe(files.get(path)! + EDIT);
			files.set(path, files.get(path)!.replace('[[T1078', '[[Old'));
			hooks.beforeProcess = (writing) => {
				if (writing !== path) return;
				hooks.beforeProcess = undefined;
				files.set(path, theirs);
			};

			const result = await run(entry, app, LINKED, [...ROWS, NEW_ROW]);

			expect(files.get(path)).toBe(theirs);
			expect(result.conflicts).toEqual([expect.objectContaining({ path, code: 'changed-during-import' })]);
		}
	});

	it('reports a note deleted before the second pass could move it into its folder', async () => {
		const foldered: Recipe = {
			...LINKED,
			source: { ontology: 'attack', levels: ['tail', 'leaf'] },
			target: {
				...LINKED.target,
				layout: [{ level: 'tail', mechanism: 'folder', template: '{id}', variadic: { delimiter: '.' } }, ...LINKED.target.layout],
				enrichment: { children_lists: true, facet_notes: 'none', parent_note: 'folder-note' },
			},
		};
		const intact = makeApp({ withProcess: true });
		await run(entry, intact.app, foldered);
		expect(intact.files.has('Frameworks/T1078/T1078.md')).toBe(true);

		const { app, files } = makeApp({ withProcess: true, onCreate: (path, content) => (path === PARENT ? null : content) });
		const result = await run(entry, app, foldered);

		expect(files.has('Frameworks/T1078/T1078.md')).toBe(false);
		expect(result.conflicts).toEqual([expect.objectContaining({ path: PARENT, code: 'removed-during-import' })]);
	});

	it('merges with a link Obsidian rewrote in another note while the run was renaming', async () => {
		const { app, files, hooks } = makeApp({ withProcess: true });
		await run(entry, app, LINKED);
		// Automatic link updates touch the parent between the two passes of the refresh.
		files.set(TARGET, files.get(TARGET)!.replace('[[T1078]]', '[[Wrong]]'));
		hooks.beforeProcess = (path) => {
			if (path !== TARGET) return;
			hooks.beforeProcess = undefined;
			files.set(PARENT, files.get(PARENT)!.replace('"[[T1078.001]]"', '"[[Renamed]]"'));
			expect(files.get(PARENT)).toContain('[[Renamed]]');
		};

		const result = await run(entry, app, LINKED);

		expect(result.conflicts).toBeUndefined();
		expect(files.get(PARENT)).toContain('[[T1078.001]]');
		expect(files.get(PARENT)).not.toContain('[[Renamed]]');
	});

	it('keeps an edit made to a shared-value hub while the run was writing it', async () => {
		const { app, files, hooks } = makeApp({ withProcess: true });
		await run(entry, app, LINKED);
		hooks.beforeProcess = (path) => {
			if (path !== HUB) return;
			hooks.beforeProcess = undefined;
			files.set(HUB, addReviewer(files.get(HUB)!));
		};

		const result = await run(entry, app, LINKED, [...ROWS, NEW_ROW]);

		expect(result.conflicts).toBeUndefined();
		expect(files.get(HUB)).toContain('reviewer: alice');
		expect(files.get(HUB)).toContain(EDIT);
		expect(files.get(HUB)).toContain('[[T1078.003]]');
	});

	it('reports a note deleted after Pass 1 created it, and does not recreate it', async () => {
		const { app, files } = makeApp({
			withProcess: true,
			onCreate: (path, content) => (path === PARENT ? null : content),
		});

		const result = await run(entry, app, LINKED);

		expect(files.has(PARENT)).toBe(false);
		expect(result.conflicts).toEqual(expect.arrayContaining([
			expect.objectContaining({ path: PARENT, code: 'removed-during-import' }),
		]));
	});

	it('raises no conflict on an ordinary re-import through the atomic write (repeated writes stay in step)', async () => {
		const { app, files } = makeApp({ withProcess: true });
		const first = await run(entry, app, LINKED);
		expect(first.conflicts).toBeUndefined();
		expect(files.get(PARENT)).toContain('children:');
		const snapshot = new Map([...files].map(([k, v]) => [k, stripProducedAt(v)]));

		const second = await run(entry, app, LINKED);

		expect(second.conflicts).toBeUndefined();
		expect(second.errors).toEqual([]);
		expect(new Map([...files].map(([k, v]) => [k, stripProducedAt(v)]))).toEqual(snapshot);
	});
});

// ---------------------------------------------------------------------------
// 4. Folder index notes and implied concepts, under Replace and Skip existing.
// ---------------------------------------------------------------------------

describe.each(['folder index', 'implied concept'] as const)('an edit to a %s note while the run writes it', (kind) => {
	const folderRecipe: Recipe = {
		recipe: 'synthetic',
		source: { ontology: 'synthetic', levels: ['family', 'leaf'] },
		target: {
			layout: [
				{ level: 'family', mechanism: 'folder', template: '{tactic}', ...(kind === 'implied concept' ? { implied_concept: true } : {}) },
				{ level: 'leaf', mechanism: 'file', template: '{id}.md' },
			],
			enrichment: { level_hubs: 'notes' },
		},
	};
	const NOTE = 'Frameworks/Persistence/Persistence.md';
	const go = async (app: any, rows = ROWS, overwriteMode: 'replace' | 'skip' = 'replace') => {
		const [set] = await discoverImportSets(app, undefined);
		return generateFromRecipe(app, parsed(rows), folderRecipe, {
			...RECIPE_OPTS, facetsForRow: undefined, overwriteMode, ...(set ? { importSet: { id: set.id } } : {}),
		});
	};

	it.each(['replace', 'skip'] as const)('survives and the note still gains the new row (%s)', async (mode) => {
		const { app, files, hooks } = makeApp({ withProcess: true });
		expect((await go(app)).errors).toEqual([]);
		expect(files.get(NOTE)).toContain('T1078.001');
		hooks.beforeProcess = (path) => {
			if (path !== NOTE) return;
			hooks.beforeProcess = undefined;
			files.set(NOTE, addReviewer(files.get(NOTE)!));
		};

		const result = await go(app, [...ROWS, NEW_ROW], mode);

		expect(result.errors).toEqual([]);
		expect(result.conflicts).toBeUndefined();
		expect(files.get(NOTE)).toContain('reviewer: alice');
		expect(files.get(NOTE)).toContain(EDIT);
		expect(files.get(NOTE)).toContain('T1078.003');
	});

	it('is reported, and left alone, when it keeps changing', async () => {
		const { app, files, hooks } = makeApp({ withProcess: true });
		await go(app);
		hooks.beforeProcess = (path) => {
			if (path === NOTE) files.set(NOTE, `${files.get(NOTE)!}typing\n`);
		};

		const result = await go(app, [...ROWS, NEW_ROW]);

		expect(result.conflicts).toEqual([expect.objectContaining({ path: NOTE, code: 'changed-during-import' })]);
		expect(files.get(NOTE)!.endsWith('typing\ntyping\n')).toBe(true);
		expect(files.get(NOTE)).not.toContain('T1078.003');
	});
});

// ---------------------------------------------------------------------------
// 5. What the person is told.
// ---------------------------------------------------------------------------

describe('refused notes on a summary screen', () => {
	it('names each note with a reason and next step, and counts the rest', () => {
		const conflicts = Array.from({ length: 22 }, (_, i) => ({ path: `Notes/N${i}.md`, code: 'changed-during-import', detail: 'Your version was kept. Import again to update it.' }));
		const lines = capConflictLines(conflicts.map(conflictLine));
		expect(lines).toHaveLength(21);
		expect(lines[0]).toBe('Notes/N0.md: This note changed while the import was running, for example an edit or a sync. Your version was kept. Import again to update it.');
		expect(lines[20]).toBe('2 more notes were not fully updated. Import again to update them.');
	});

	it('counts each note once, as left alone or as imported without its links', () => {
		expect(conflictCountText([{}, {}, { imported: true }])).toBe(
			'2 notes were left unchanged because Crosswalker could not safely update them. 1 note was imported, but its links and lists were not updated.',
		);
	});
});
