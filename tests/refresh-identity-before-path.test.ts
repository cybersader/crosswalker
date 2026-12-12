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

async function run(app: any, entry: Entry, rows: Row[] = ROWS): Promise<GenerationResult> {
	if (entry === 'wizard') {
		return generateNotes(app, parsed(rows), WIZARD_CONFIG, {
			basePath: BASE,
			importSet: SET,
			overwriteMode: 'replace',
			createFolders: true,
			recipeOverride: RECIPE,
		});
	}
	return generateFromRecipe(app, parsed(rows), RECIPE, {
		basePath: BASE,
		importSet: SET,
		overwriteMode: 'replace',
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
		expect(result.success).toBe(false);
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
});
