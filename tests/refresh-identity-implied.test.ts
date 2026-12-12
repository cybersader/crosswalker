/**
 * Identity before path for implied concept notes and the writer that creates
 * them (review round 1 on the swapped-filenames fix).
 *
 * A population row may take over an implied concept note at its own address
 * even though the note records another identity: that is the implied-to-row
 * transition. It must not do so when the row's own note already exists
 * elsewhere in the set, because then the note at the address is a different
 * concept that was moved there, not an implied placeholder awaiting its row.
 */

import { TFile, TFolder } from 'obsidian';
import { generateFromRecipe, generateNotes } from '../src/generation/generation-engine';
import type { GenerationResult } from '../src/generation/generation-engine';
import type { Recipe } from '../src/render';
import type { ParsedData } from '../src/types/config';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (value: string) => unknown };

function vault() {
	const files = new Map<string, string>();
	const folders = new Set(['']);
	const rename = jest.fn(async (file: { path: string }, to: string) => {
		if (files.has(to)) throw new Error(`Destination file already exists: ${to}`);
		const text = files.get(file.path)!;
		files.delete(file.path);
		files.set(to, text);
		file.path = to;
	});
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getFiles: () => [...files.keys()].map((p) => new TFile(p)),
			getAbstractFileByPath: (path: string) => files.has(path) ? new TFile(path) : folders.has(path) ? new TFolder(path) : null,
			create: async (path: string, text: string) => {
				if (files.has(path)) throw new Error(`File already exists: ${path}`);
				files.set(path, text);
				return new TFile(path);
			},
			modify: async (file: { path: string }, text: string) => { files.set(file.path, text); },
			read: async (file: { path: string }) => files.get(file.path) ?? '',
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
			rename,
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const match = /^---\n([\s\S]*?)\n---/.exec(text);
				return { frontmatter: match ? yaml.load(match[1]) : undefined };
			},
		},
		fileManager: { renameFile: rename },
	};
	return { app: app as any, files, rename };
}

const base = 'Frameworks/Synthetic';
const FAMILY = `${base}/ZZ/ZZ.md`;
const CONTROL = `${base}/ZZ/ZZ-1.md`;
const CONTROL2 = `${base}/ZZ/ZZ-2.md`;

function recipe(hubs = false): Recipe {
	return {
		recipe: 'synthetic-implied',
		source: { ontology: 'synthetic', levels: ['family', 'control'] },
		target: {
			layout: [
				{ level: 'family', mechanism: 'folder', template: '{family}', implied_concept: true },
				{ level: 'control', mechanism: 'file', template: '{id}.md' },
			],
			...(hubs ? { enrichment: { level_hubs: 'notes' } } : {}),
		},
	};
}

type Row = { family: string; id: string };
function data(rows: Row[]): ParsedData {
	return { columns: ['family', 'id'], rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
}
function fm(text: string): any {
	return yaml.load(/^---\n([\s\S]*?)\n---/.exec(text)![1]) as any;
}

type Entry = 'recipe' | 'wizard';
function run(app: any, entry: Entry, rows: Row[], importSet: any, hubs = false): Promise<GenerationResult> {
	const options = { basePath: base, overwriteMode: 'replace' as const, createFolders: true,
		sourceFileName: 'synthetic.csv', importSet };
	if (entry === 'recipe') {
		return generateFromRecipe(app, data(rows), recipe(hubs), {
			...options, curieLocalPart: (row: Record<string, unknown>) => String(row.id),
		});
	}
	return generateNotes(app, data(rows), { name: 'synthetic-implied', mapping: {
		hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{id}.md', sanitize: true },
	} } as any, { ...options, recipeOverride: recipe(hubs) });
}

function assess(files: Map<string, string>, path: string, assessment: string): void {
	files.set(path, files.get(path)!.replace(/^---\n/, `---\nassessment: ${assessment}\n`) + `\nAssessor notes: ${assessment}.\n`);
}

describe.each(['recipe', 'wizard'] as const)('implied concept notes and identity (%s path)', (entry) => {
	it('a control swapped with its implied family note is not merged into the family note', async () => {
		const { app, files } = vault();
		const first = await run(app, entry, [{ family: 'ZZ', id: 'ZZ-1' }], 'new');
		expect(first.errors).toEqual([]);
		expect(fm(files.get(FAMILY)!).curie).toBe('synthetic:ZZ');
		expect(fm(files.get(FAMILY)!).implied_level).toBe('family');
		const setId = fm(files.get(CONTROL)!)._crosswalker.import_set.id;
		assess(files, CONTROL, 'met');
		const family = files.get(FAMILY)!;
		files.set(FAMILY, files.get(CONTROL)!);
		files.set(CONTROL, family);
		const before = new Map(files);

		const result = await run(app, entry, [{ family: 'ZZ', id: 'ZZ-1' }], { id: setId });

		// The control note, sitting at the family address, is untouched.
		expect(files.get(FAMILY)).toBe(before.get(FAMILY));
		expect(fm(files.get(FAMILY)!).curie).toBe('synthetic:ZZ-1');
		expect(fm(files.get(FAMILY)!).assessment).toBe('met');
		// The family note keeps its own identity and never receives the control's content.
		expect(fm(files.get(CONTROL)!).curie).toBe('synthetic:ZZ');
		expect(files.get(CONTROL)).not.toContain('# synthetic:ZZ-1');
		expect(files.get(CONTROL)).not.toContain('Assessor notes');
		const messages = result.errors.map((error) => error.message).join('\n');
		expect(messages).toContain(`The note at ${CONTROL} records synthetic:ZZ, but this import writes synthetic:ZZ-1 at that address, and synthetic:ZZ-1 is recorded by the note at ${FAMILY}`);
	});

	it('the implied writer does not adopt a control note left at its address', async () => {
		const { app, files } = vault();
		const rows = [{ family: 'ZZ', id: 'ZZ-1' }, { family: 'ZZ', id: 'ZZ-2' }];
		const first = await run(app, entry, rows, 'new');
		expect(first.errors).toEqual([]);
		const setId = fm(files.get(CONTROL)!)._crosswalker.import_set.id;
		// The family note is gone; control ZZ-2, which the source has since dropped,
		// now sits at the family note's address carrying the user's assessment.
		assess(files, CONTROL2, 'not met');
		files.set(FAMILY, files.get(CONTROL2)!);
		files.delete(CONTROL2);
		const control2 = files.get(FAMILY)!;

		const result = await run(app, entry, [rows[0]], { id: setId });

		expect(files.get(FAMILY)).toBe(control2);
		expect(fm(files.get(FAMILY)!).curie).toBe('synthetic:ZZ-2');
		expect(fm(files.get(FAMILY)!).implied_level).toBeUndefined();
		const messages = [...result.errors.map((e) => e.message), ...(result.warnings ?? []).map((w) => w.message),
			...(result.conflicts ?? []).map((c) => c.detail)].join('\n');
		expect(messages).toContain(`The note at ${FAMILY} records synthetic:ZZ-2, but this import writes synthetic:ZZ at that address. Nothing was written to it.`);
	});

	it('the level hub writer does not adopt a control note left at its address', async () => {
		const { app, files } = vault();
		const hubRecipe: Recipe = { recipe: 'synthetic-hubs', source: { ontology: 'synthetic', levels: ['family', 'control'] },
			target: { layout: [{ level: 'family', mechanism: 'folder', template: '{family}' }, { level: 'control', mechanism: 'file', template: '{id}.md' }],
				enrichment: { level_hubs: 'notes' } } };
		const rows = [{ family: 'ZZ', id: 'ZZ-1' }, { family: 'ZZ', id: 'ZZ-2' }];
		const options = (importSet: any) => ({ basePath: base, overwriteMode: 'replace' as const, createFolders: true,
			sourceFileName: 'synthetic.csv', importSet });
		const invoke = (importSet: any, source: Row[]) => entry === 'recipe'
			? generateFromRecipe(app, data(source), hubRecipe, { ...options(importSet), curieLocalPart: (row: Record<string, unknown>) => String(row.id) })
			: generateNotes(app, data(source), { name: 'synthetic-hubs', mapping: {
				hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{id}.md', sanitize: true },
			} } as any, { ...options(importSet), recipeOverride: hubRecipe });
		const first = await invoke('new', rows);
		expect(first.errors).toEqual([]);
		expect(fm(files.get(FAMILY)!).kind).toBe('hub');
		const hubCurie = fm(files.get(FAMILY)!).curie;
		const setId = fm(files.get(CONTROL)!)._crosswalker.import_set.id;
		assess(files, CONTROL2, 'not met');
		files.set(FAMILY, files.get(CONTROL2)!);
		files.delete(CONTROL2);
		const control2 = files.get(FAMILY)!;

		const result = await invoke({ id: setId }, [rows[0]]);

		expect(files.get(FAMILY)).toBe(control2);
		expect(result.errors.map((e) => e.message)).toContain(
			`The note at ${FAMILY} records synthetic:ZZ-2, but this import writes ${hubCurie} at that address. Nothing was written to it. Move the note that records synthetic:ZZ-2 out of the way, then refresh to create ${hubCurie} at ${FAMILY}.`);
	});
});
