/**
 * Identity before path on refresh.
 *
 * The rule settled in the 2026-08-21 reconciliation log is "identity, never
 * path": what a note IS comes from its recorded `curie`, never from where it
 * sits. Write resolution honoured that only when the rendered address was
 * empty. When the address held a note of THIS set, the note was adopted on its
 * set stamp alone and merged: it received the row's curie and generated content
 * while keeping the other concept's user properties and prose.
 *
 * Scenario: set S owns AC-1.md (curie AC-1, the user's assessment "met") and
 * AC-2.md (curie AC-2, assessment "not met"). The two files swap names. A
 * Replace refresh of S must not hand each control the other's assessment.
 *
 * Exercised on both entry points: the wizard (`generateNotes`) and the recipe
 * path (`generateFromRecipe`).
 */

import { TFile, TFolder } from 'obsidian';
import { generateFromRecipe, generateNotes } from '../src/generation/generation-engine';
import type { GenerationResult } from '../src/generation/generation-engine';
import type { Recipe } from '../src/render';
import type { ImportSetOption } from '../src/generation/import-set';
import type { ImportRecipe, ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

function makeApp() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const renameFile = jest.fn(async (file: TFile, newPath: string) => {
		const content = files.get(file.path);
		if (content === undefined) throw new Error(`Missing source file: ${file.path}`);
		if (files.has(newPath)) throw new Error(`Destination file already exists: ${newPath}`);
		files.delete(file.path);
		files.set(newPath, content);
		file.path = newPath;
	});
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].map((path) => new TFile(path)),
			getAbstractFileByPath: (path: string) => {
				if (files.has(path)) return new TFile(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			create: async (path: string, content: string) => {
				if (files.has(path)) throw new Error(`File already exists: ${path}`);
				files.set(path, content);
				return new TFile(path);
			},
			modify: async (file: { path: string }, content: string) => { files.set(file.path, content); },
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: { renameFile },
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
				if (!m) return { frontmatter: {} };
				return { frontmatter: (yaml.load(m[1]) as Record<string, unknown>) ?? {} };
			},
		},
	};
	return { app: app as any, files, renameFile };
}

const RECIPE: Recipe = {
	recipe: 'policy',
	source: { ontology: 'policy', levels: ['control'] },
	target: {
		layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }],
		also_emit: { frontmatter: { managed: { title: '{title}' } } },
	},
};

const WIZARD_CONFIG: Partial<ImportRecipe> = {
	name: 'policy',
	mapping: {
		hierarchy: [],
		frontmatter: [],
		links: [],
		body: [],
		filename: { template: '{id}.md', sanitize: true },
	},
};

const BASE = 'Frameworks';
const SET = { id: 'iset-swap01' };
const AC1 = `${BASE}/AC-1.md`;
const AC2 = `${BASE}/AC-2.md`;
const AC3 = `${BASE}/AC-3.md`;

type Row = { id: string; title: string };
const ROWS: Row[] = [
	{ id: 'AC-1', title: 'Account management' },
	{ id: 'AC-2', title: 'Access enforcement' },
];

function parsed(rows: Row[] = ROWS): ParsedData {
	return { columns: ['id', 'title'], rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
}

type Entry = 'wizard' | 'recipe';

async function run(
	app: any,
	entry: Entry,
	rows: Row[] = ROWS,
	overwriteMode: 'replace' | 'skip' | 'error' = 'replace',
	importSet: ImportSetOption = SET,
	fileTemplate = '{id}.md',
): Promise<GenerationResult> {
	const recipe: Recipe = { ...RECIPE, target: { ...RECIPE.target, layout: [{ ...RECIPE.target.layout[0], template: fileTemplate }] } };
	if (entry === 'wizard') {
		return generateNotes(app, parsed(rows), {
			...WIZARD_CONFIG,
			mapping: { ...WIZARD_CONFIG.mapping!, filename: { template: fileTemplate, sanitize: true } },
		}, {
			basePath: BASE,
			importSet,
			overwriteMode,
			createFolders: true,
			recipeOverride: recipe,
		});
	}
	return generateFromRecipe(app, parsed(rows), recipe, {
		basePath: BASE,
		importSet,
		overwriteMode,
		createFolders: true,
		curiePrefix: 'policy',
		curieLocalPart: (row: Record<string, unknown>) => String(row.id),
	});
}

function fm(files: Map<string, string>, path: string): Record<string, any> {
	return yaml.load(/^---\n([\s\S]*?)\n---/.exec(files.get(path)!.replace(/\r\n/g, '\n'))![1]) as Record<string, any>;
}

/** Add a user property and user prose, the way a person assessing a control would. */
function assess(files: Map<string, string>, path: string, assessment: string): void {
	const text = files.get(path)!;
	const withProperty = text.replace(/^---\n/, `---\nassessment: ${assessment}\n`);
	files.set(path, `${withProperty}\n\nAssessor notes: ${assessment}.\n`);
}

function swap(files: Map<string, string>, a: string, b: string): void {
	const left = files.get(a)!;
	files.set(a, files.get(b)!);
	files.set(b, left);
}

/** Every note still carries the assessment that was written about its own concept. */
function expectAssessmentsFollowIdentity(files: Map<string, string>, expected: Record<string, string>): void {
	for (const path of files.keys()) {
		const front = fm(files, path);
		const want = expected[front.curie];
		if (want === undefined) continue;
		expect({ curie: front.curie, assessment: front.assessment }).toEqual({ curie: front.curie, assessment: want });
		expect(files.get(path)).toContain(`Assessor notes: ${want}.`);
		expect(files.get(path)).not.toContain(`Assessor notes: ${Object.values(expected).find((v) => v !== want)}.`);
	}
}

async function seed(entry: Entry) {
	const vault = makeApp();
	const first = await run(vault.app, entry);
	expect(first.errors).toEqual([]);
	expect(fm(vault.files, AC1).curie).toBe('policy:AC-1');
	expect(fm(vault.files, AC2).curie).toBe('policy:AC-2');
	assess(vault.files, AC1, 'met');
	assess(vault.files, AC2, 'not met');
	return vault;
}

const ENTRIES: Entry[] = ['wizard', 'recipe'];

describe.each(ENTRIES)('refresh resolves a note by identity before its path (%s path)', (entry) => {
	it('a clean two-way filename swap never trades the two notes\' user content', async () => {
		const { app, files, renameFile } = await seed(entry);
		swap(files, AC1, AC2);
		const before = new Map(files);

		const result = await run(app, entry);

		// Neither note is merged into, moved or restamped.
		expect(files).toEqual(before);
		expect(renameFile).not.toHaveBeenCalled();
		expectAssessmentsFollowIdentity(files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });
		// Both rows are refused, each naming both notes, on the results screen.
		expect(result.errors).toHaveLength(2);
		const [one, two] = [...result.errors].sort((a, b) => a.row - b.row);
		expect(one.message).toContain(AC1);
		expect(one.message).toContain('policy:AC-2');
		expect(one.message).toContain(AC2);
		expect(one.message).toContain('policy:AC-1');
		expect(two.message).toContain(AC2);
		expect(two.message).toContain('policy:AC-1');
		expect(two.message).toContain(AC1);
		expect(result.updated).toEqual([]);
		expect(result.created).toEqual([]);
	});

	it('(b) the occupant is another concept of this run and the row\'s own note is gone: refuses the row, the occupant goes home', async () => {
		const { app, files } = await seed(entry);
		files.delete(AC1);
		files.set(AC1, files.get(AC2)!);
		files.delete(AC2);

		const result = await run(app, entry);

		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].row).toBe(1);
		expect(result.errors[0].message).toBe(`The note at ${AC1} records policy:AC-2, but this import writes policy:AC-1 at that address. Nothing was written to it. Move the note that records policy:AC-2 out of the way, then refresh to create policy:AC-1 at ${AC1}.`);
		// Row AC-2 finds its own note by identity and moves it back, keeping its content.
		expect(result.moved).toEqual([{ curie: 'policy:AC-2', from: AC1, to: AC2 }]);
		expect(files.has(AC1)).toBe(false);
		expectAssessmentsFollowIdentity(files, { 'policy:AC-2': 'not met' });

		// The next refresh creates AC-1 fresh at its now-free address.
		const again = await run(app, entry);
		expect(again.errors).toEqual([]);
		expect(again.created).toEqual([AC1]);
		expect(fm(files, AC1).curie).toBe('policy:AC-1');
		expect(fm(files, AC1).assessment).toBeUndefined();
		expectAssessmentsFollowIdentity(files, { 'policy:AC-2': 'not met' });
	});

	it('(c) the occupant\'s concept is no longer in the source: refuses rather than absorbing it', async () => {
		const { app, files, renameFile } = await seed(entry);
		swap(files, AC1, AC2);
		const before = new Map(files);

		const result = await run(app, entry, [ROWS[0]]);

		expect(files).toEqual(before);
		expect(renameFile).not.toHaveBeenCalled();
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].message).toContain(`The note at ${AC1} records policy:AC-2, but this import writes policy:AC-1 at that address, and policy:AC-1 is recorded by the note at ${AC2}.`);
		// A refused run reports no orphan list rather than a partial one.
		expect(result.orphansChecked).toBe(false);
		expectAssessmentsFollowIdentity(files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });
	});

	it('(d) a note of this set that records no curie is still adopted at its address', async () => {
		const { app, files } = await seed(entry);
		files.set(AC1, files.get(AC1)!.replace(/^curie: .*\n/m, ''));
		expect(fm(files, AC1).curie).toBeUndefined();

		const result = await run(app, entry);

		expect(result.errors).toEqual([]);
		expect(fm(files, AC1).curie).toBe('policy:AC-1');
		expectAssessmentsFollowIdentity(files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });
	});

	it('an ordinary unchanged refresh writes nothing', async () => {
		const { app, files, renameFile } = await seed(entry);
		const before = new Map(files);

		const result = await run(app, entry);

		expect(result.errors).toEqual([]);
		expect(result.created).toEqual([]);
		expect(result.updated).toEqual([]);
		expect([...result.upToDate].sort()).toEqual([AC1, AC2]);
		expect(renameFile).not.toHaveBeenCalled();
		expect(files).toEqual(before);
	});

	it('a moved note whose address is free is still found by identity, moved back and merged', async () => {
		const { app, files } = await seed(entry);
		const moved = `${BASE}/Archive/AC-1.md`;
		files.set(moved, files.get(AC1)!);
		files.delete(AC1);

		const result = await run(app, entry);

		expect(result.errors).toEqual([]);
		expect(result.moved).toEqual([{ curie: 'policy:AC-1', from: moved, to: AC1 }]);
		expect(files.has(moved)).toBe(false);
		expectAssessmentsFollowIdentity(files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });
	});

	it('Skip existing also refuses a swapped note instead of reporting it as this row\'s', async () => {
		const { app, files } = await seed(entry);
		swap(files, AC1, AC2);
		const before = new Map(files);

		const result = await run(app, entry, ROWS, 'skip');

		expect(files).toEqual(before);
		expect(result.skipped).toEqual([]);
		expect(result.errors).toHaveLength(2);
	});

	it('a third note added at a new row\'s address under another curie is refused, not merged', async () => {
		const { app, files } = await seed(entry);
		// A copy of AC-2 saved as AC-3.md: same set stamp, records policy:AC-2.
		files.set(AC3, files.get(AC2)!);
		const before = files.get(AC3);

		const result = await run(app, entry, [...ROWS, { id: 'AC-3', title: 'Information flow' }]);

		expect(files.get(AC3)).toBe(before);
		expect(result.errors.some((e) => e.message.includes(`The note at ${AC3} records policy:AC-2, but this import writes policy:AC-3 at that address`))).toBe(true);
	});

	it('Stop on conflict reports a swapped row as an identity mismatch (pinned current outcome)', async () => {
		const { app, files } = await seed(entry);
		swap(files, AC1, AC2);
		const before = new Map(files);

		const result = await run(app, entry, ROWS, 'error');

		expect(files).toEqual(before);
		expect(result.errors).toHaveLength(2);
		for (const error of result.errors) expect(error.message).toMatch(/^The note at .* records policy:AC-\d, but this import writes policy:AC-\d at that address/);
		expect(result.errors.some((error) => error.message.startsWith('File already exists'))).toBe(false);
		// Per-row errors leave the run-level flag as each path already sets it:
		// the wizard path leaves it true, the recipe path sets it false.
		expect(result.success).toBe(entry === 'recipe' ? false : true);
	});

	it('a layout shift chain converges over two refreshes, every assessment staying with its control', async () => {
		// Titles drive file names. A's new name is B's old name, and B moves too.
		const vault = makeApp();
		const original: Row[] = [{ id: 'AC-1', title: 'One' }, { id: 'AC-2', title: 'Two' }];
		const shifted: Row[] = [{ id: 'AC-1', title: 'Two' }, { id: 'AC-2', title: 'Three' }];
		// A minted set pins the declared-facts rule, so identity comes from the id
		// column and not from the title-derived file name (that is the legacy rule).
		const first = await run(vault.app, entry, original, 'replace', 'new', '{title}.md');
		expect(first.errors).toEqual([]);
		const minted: ImportSetOption = { id: first.importSetId! };
		const [one, two, three] = ['One', 'Two', 'Three'].map((t) => `${BASE}/${t}.md`);
		expect(fm(vault.files, one).curie).toBe('policy:AC-1');
		expect(fm(vault.files, two).curie).toBe('policy:AC-2');
		assess(vault.files, one, 'met');
		assess(vault.files, two, 'not met');

		const firstRefresh = await run(vault.app, entry, shifted, 'replace', minted, '{title}.md');
		expect(firstRefresh.errors).toHaveLength(1);
		expect(firstRefresh.errors[0].message).toContain(`The note at ${two} records policy:AC-2, but this import writes policy:AC-1 at that address, and policy:AC-1 is recorded by the note at ${one}.`);
		expect(firstRefresh.moved).toEqual([{ curie: 'policy:AC-2', from: two, to: three }]);
		expectAssessmentsFollowIdentity(vault.files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });

		const secondRefresh = await run(vault.app, entry, shifted, 'replace', minted, '{title}.md');
		expect(secondRefresh.errors).toEqual([]);
		expect(secondRefresh.moved).toEqual([{ curie: 'policy:AC-1', from: one, to: two }]);
		expect([...vault.files.keys()].sort()).toEqual([three, two].sort());
		expect(fm(vault.files, two).curie).toBe('policy:AC-1');
		expect(fm(vault.files, three).curie).toBe('policy:AC-2');
		expectAssessmentsFollowIdentity(vault.files, { 'policy:AC-1': 'met', 'policy:AC-2': 'not met' });
	});

	it('a title swap in the source is refused on every run and changes nothing', async () => {
		const vault = makeApp();
		const original: Row[] = [{ id: 'AC-1', title: 'One' }, { id: 'AC-2', title: 'Two' }];
		const rotated: Row[] = [{ id: 'AC-1', title: 'Two' }, { id: 'AC-2', title: 'One' }];
		const first = await run(vault.app, entry, original, 'replace', 'new', '{title}.md');
		expect(first.errors).toEqual([]);
		const minted: ImportSetOption = { id: first.importSetId! };
		const [one, two] = ['One', 'Two'].map((t) => `${BASE}/${t}.md`);
		assess(vault.files, one, 'met');
		assess(vault.files, two, 'not met');
		const before = new Map(vault.files);

		for (let attempt = 0; attempt < 2; attempt++) {
			const result = await run(vault.app, entry, rotated, 'replace', minted, '{title}.md');
			expect(vault.files).toEqual(before);
			expect(result.errors.map((e) => e.message).sort()).toEqual([
				`The note at ${one} records policy:AC-1, but this import writes policy:AC-2 at that address, and policy:AC-2 is recorded by the note at ${two}. Nothing was written to either note. Move the note that records policy:AC-1 out of the way, move the note that records policy:AC-2 to ${one}, then refresh.`,
				`The note at ${two} records policy:AC-2, but this import writes policy:AC-1 at that address, and policy:AC-1 is recorded by the note at ${one}. Nothing was written to either note. Move the note that records policy:AC-2 out of the way, move the note that records policy:AC-1 to ${two}, then refresh.`,
			]);
		}
	});

	it('a set-qualified set refreshes with no false mismatch', async () => {
		const vault = makeApp();
		const first = await run(vault.app, entry, ROWS, 'replace', 'new-set-qualified');
		expect(first.errors).toEqual([]);
		const block = fm(vault.files, AC1)._crosswalker.import_set;
		expect(block.scheme).toBe('set-qualified-v1');
		// The recipe path here passes an explicit curie prefix, which wins over the
		// set qualification; the wizard path shows the qualified prefix.
		if (entry === 'wizard') expect(fm(vault.files, AC1).curie).toContain(block.id);
		assess(vault.files, AC1, 'met');
		const before = new Map(vault.files);

		const again = await run(vault.app, entry, ROWS, 'replace', { id: block.id, scheme: block.scheme });

		expect(again.errors).toEqual([]);
		expect(again.updated).toEqual([]);
		expect(vault.files).toEqual(before);
	});

	it('a legacy filename-stem-v1 set refreshes with no false mismatch', async () => {
		// An explicit set id on an empty vault carries no derivation pin, which is
		// the legacy rule (AM-27). The wizard path then derives each curie from the
		// filename stem.
		const vault = makeApp();
		const first = await run(vault.app, entry, ROWS);
		expect(first.errors).toEqual([]);
		expect(fm(vault.files, AC1)._crosswalker.import_set.derivation).toBeUndefined();
		assess(vault.files, AC1, 'met');
		const before = new Map(vault.files);

		const again = await run(vault.app, entry, ROWS);

		expect(again.errors).toEqual([]);
		expect(vault.files).toEqual(before);
	});
});
