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
import * as enrichment from '../src/generation/enrich';
import type { ImportSetOption } from '../src/generation/import-set';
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

describe.each(['recipe', 'wizard'] as const)('facet notes and identity (%s path)', (entry) => {
	const path = `${base}/ops.md`;
	const curie = 'synthetic:facet/department/ops';
	const rows = [{ family: 'ops', id: 'ZZ-1' }, { family: 'ops', id: 'ZZ-2' }];
	const facetRecipe: Recipe = {
		recipe: 'synthetic-facets',
		source: { ontology: 'synthetic', levels: ['control'] },
		target: {
			layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }],
			also_emit: { tags: ['department/{family|tagsafe}'] },
			enrichment: { facet_notes: 'notes', level_hubs: 'none' },
		},
	};
	function invoke(app: any, source: Row[], importSet: ImportSetOption, recipe = facetRecipe) {
		const options = { basePath: base, overwriteMode: 'replace' as const, createFolders: true,
			sourceFileName: 'synthetic.csv', importSet };
		return entry === 'recipe'
			? generateFromRecipe(app, data(source), recipe, { ...options, curieLocalPart: (row) => String(row.id) })
			: generateNotes(app, data(source), { name: recipe.recipe, mapping: {
				hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{id}.md', sanitize: true },
			} } as any, { ...options, recipeOverride: recipe });
	}

	it('creates a missing facet on the first import', async () => {
		const { app, files } = vault();
		const result = await invoke(app, rows, 'new');
		expect(result.errors).toEqual([]);
		expect(result.created).toContain(path);
		expect(fm(files.get(path)!)).toMatchObject({ kind: 'facet', curie, members: ['[[ZZ-1]]', '[[ZZ-2]]'] });
	});

	it.each([true, false])('leaves a different note intact and writes the next facet (cached: %s)', async (cached) => {
		const { app, files } = vault();
		const first = await invoke(app, [{ family: 'other', id: 'ZZ-3' }], 'new');
		expect(first.errors).toEqual([]);
		const control = `${base}/ZZ-3.md`;
		assess(files, control, 'not met');
		const before = files.get(control)!;
		files.set(path, before);
		files.delete(control);
		if (!cached) app.metadataCache.getFileCache = () => null;

		const result = await invoke(app, [...rows, { family: 'sales', id: 'ZZ-4' }, { family: 'sales', id: 'ZZ-5' }],
			{ id: fm(before)._crosswalker.import_set.id });

		expect(files.get(path)).toBe(before);
		expect(result.errors).toEqual([{ row: 0, message:
			`The note at ${path} records synthetic:ZZ-3, but this import writes ${curie} at that address. Nothing was written to it. `
			+ `Move the note that records synthetic:ZZ-3 out of the way, then refresh to create ${curie} at ${path}.` }]);
		expect(fm(files.get(`${base}/sales.md`)!).members).toEqual(['[[ZZ-4]]', '[[ZZ-5]]']);
	});

	it('does not replace a control just written by this run at the facet path', async () => {
		const { app, files } = vault();
		const result = await invoke(app, [...rows, { family: 'other', id: 'ops' }], 'new');
		expect(fm(files.get(path)!).curie).toBe('synthetic:ops');
		expect(result.errors.map((e) => e.message)).toContain(
			`Planning collision: synthetic:ops and ${curie} both need ${path}. `
			+ 'Change the control’s File name template or set target.enrichment.hub_note_folder in the recipe to a separate folder for shared-value hubs.');
	});

	it.each([false, true])('reports a stable planning collision between tag namespaces (later index already present: %s)', async (seedOwner) => {
		const { app, files, rename } = vault();
		const withTags = (...tags: string[]): Recipe => ({ ...facetRecipe, target: { ...facetRecipe.target, also_emit: { tags } } });
		const owner = 'synthetic:facet/owner/ops';
		const both = withTags('department/{family}', 'owner/{family}');
		if (seedOwner) await invoke(app, rows, 'new', withTags('owner/{family}'));
		const set = () => ({ id: fm(files.get(path)!)._crosswalker.import_set.id });
		const first = await invoke(app, rows, seedOwner ? set() : 'new', both);
		const retained = seedOwner ? owner : curie;
		const refused = seedOwner ? curie : owner;
		const expected = `Planning collision: ${retained} and ${refused} both need ${path}. `
			+ 'Choose Tags only under Shared-value hubs, or prefix one tag value in the recipe’s target.also_emit.tags so the indexes have different file names.';
		expect(first.errors).toEqual([{ row: 0, message: expected }]);
		expect(first.orphansChecked).toBe(false);
		expect(fm(files.get(path)!)).toMatchObject({ curie: retained, tags: [seedOwner ? 'owner/ops' : 'department/ops'] });
		const second = await invoke(app, rows, set(), both);
		expect(second.errors).toEqual(first.errors);
		expect(second.orphansChecked).toBe(false);
		expect(rename).not.toHaveBeenCalled();
		expect(fm(files.get(path)!)).toMatchObject({ curie: retained, tags: [seedOwner ? 'owner/ops' : 'department/ops'] });
	});

	it('leaves unreadable properties written this run untouched and continues to the next index', async () => {
		const { app, files } = vault();
		const broken = '---\nnot a mapping entry\n---\nKeep this text.\n';
		const create = app.vault.create;
		app.vault.create = async (name: string, text: string) => create(name, name === path ? broken : text);
		const result = await invoke(app, [...rows, { family: 'other', id: 'ops' },
			{ family: 'sales', id: 'ZZ-4' }, { family: 'sales', id: 'ZZ-5' }], 'new');
		expect(result.conflicts).toContainEqual(expect.objectContaining({ path, curie, code: 'frontmatter-unreadable' }));
		expect(files.get(path)).toBe(broken);
		expect(fm(files.get(`${base}/sales.md`)!).members).toEqual(['[[ZZ-4]]', '[[ZZ-5]]']);
	});

	it('updates a facet in place when the plan explicitly recognizes its legacy identifier', async () => {
		const { app, files, rename } = vault();
		const first = await invoke(app, rows, 'new');
		expect(first.errors).toEqual([]);
		assess(files, path, 'met');
		const alias = 'synthetic:facet/old-department/ops';
		files.set(path, files.get(path)!.replace(curie, alias));
		const setId = fm(files.get(path)!)._crosswalker.import_set.id;
		expect(fm(files.get(path)!).curie).toBe(alias);
		// Only level hubs currently emit legacyCuries. Supply an explicit alias at
		// the planner boundary, never infer one from a similar filename or slug.
		const plan = enrichment.enrich;
		const spy = jest.spyOn(enrichment, 'enrich').mockImplementation((...args) => {
			const result = plan(...args);
			for (const hub of result.hubs) if (hub.curie === curie) hub.legacyCuries = [alias];
			return result;
		});
		try {
			const result = await invoke(app, [...rows, { family: 'ops', id: 'ZZ-3' }], { id: setId });
			expect(result.errors).toEqual([]);
			expect(rename).not.toHaveBeenCalled();
			expect(fm(files.get(path)!)).toMatchObject({ curie, assessment: 'met', members: ['[[ZZ-1]]', '[[ZZ-2]]', '[[ZZ-3]]'] });
			expect(files.get(path)).toContain('Assessor notes: met.');
		} finally {
			spy.mockRestore();
		}
	});
});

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
