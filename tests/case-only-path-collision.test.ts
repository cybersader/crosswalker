/**
 * case-only-path-collision.test.ts — issue #302: refuse new notes whose vault
 * paths differ only by letter case from an earlier row in the import or an
 * existing note in the vault, while keeping legacy vaults that already hold
 * both notes refreshing cleanly and keeping self-case renames working.
 *
 * Synthetic data only.
 */

import type { App } from 'obsidian';
import { TFile, TFolder, parseYaml } from 'obsidian';
import {
	generateFromRecipe,
	generateNotes,
	type GenerationOptions,
} from '../src/generation/generation-engine';
import { isRemovedFromSource } from '../src/generation/removed-controls';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';

const BOM = '\uFEFF';

function makeVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>(['']);
	const renames: Array<{ from: string; to: string }> = [];

	const fileOf = (path: string) => Object.assign(new TFile(path), { stat: { mtime: 0 }, extension: path.split('.').pop() });
	const frontmatterOf = (path: string): Record<string, unknown> | undefined => {
		const raw = files.get(path);
		if (!raw) return undefined;
		const stripped = raw.startsWith(BOM) ? raw.slice(1) : raw;
		const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(stripped);
		if (!m) return undefined;
		return (parseYaml(m[1]) as Record<string, unknown>) ?? {};
	};
	const read = async (file: { path: string }) => {
		const raw = files.get(file.path);
		if (raw === undefined) throw new Error(`ENOENT: ${file.path}`);
		return raw.startsWith(BOM) ? raw.slice(1) : raw;
	};
	const app = {
		vault: {
			getMarkdownFiles: () => [...files.keys()].filter((p) => p.endsWith('.md')).map(fileOf),
			getFiles: () => [...files.keys()].map(fileOf),
			getAbstractFileByPath: (path: string) => {
				if (files.has(path)) return fileOf(path);
				if (folders.has(path)) return new TFolder(path);
				return null;
			},
			create: async (path: string, content: string) => {
				if (files.has(path)) throw new Error('File already exists.');
				files.set(path, content);
				return fileOf(path);
			},
			modify: async (file: { path: string }, content: string) => {
				files.set(file.path, content);
			},
			process: async (file: { path: string }, fn: (data: string) => string) => {
				const current = files.get(file.path);
				if (current === undefined) throw new Error(`ENOENT: ${file.path}`);
				const next = fn(current);
				files.set(file.path, next);
				return next;
			},
			rename: async (file: { path: string }, to: string) => {
				const raw = files.get(file.path);
				renames.push({ from: file.path, to });
				files.delete(file.path);
				if (raw !== undefined) files.set(to, raw);
				file.path = to;
			},
			read,
			cachedRead: read,
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: {
			renameFile: async (file: { path: string }, to: string) => {
				const raw = files.get(file.path);
				renames.push({ from: file.path, to });
				files.delete(file.path);
				if (raw !== undefined) files.set(to, raw);
				file.path = to;
			},
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				if (!files.has(file.path)) return null;
				return { frontmatter: frontmatterOf(file.path) ?? {} };
			},
		},
	} as unknown as App;

	return { app, files, folders, renames, frontmatterOf };
}

function parsed(rows: Array<Record<string, unknown>>): ParsedData {
	const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
	return { columns, rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
}

const FLAT_RECIPE: Recipe = {
	recipe: 'demo-flat',
	source: { ontology: 'demo', levels: ['control'] },
	target: {
		layout: [{ level: 'control', mechanism: 'file', template: '{title}.md' }],
		also_emit: {
			frontmatter: { managed: { title: '{title}', description: '{description}' } },
		},
	},
};

const FOLDER_RECIPE: Recipe = {
	recipe: 'demo-folder',
	source: { ontology: 'demo', levels: ['group', 'control'] },
	target: {
		layout: [
			{ level: 'group', mechanism: 'folder', template: '{group}' },
			{ level: 'control', mechanism: 'file', template: '{title}.md' },
		],
		also_emit: {
			frontmatter: { managed: { title: '{title}', description: '{description}' } },
		},
	},
};

const WIZARD_CONFIG: Partial<ImportRecipe> = {
	name: 'demo',
	mapping: {
		hierarchy: [],
		frontmatter: [],
		links: [],
		body: [],
		filename: { template: '{title}.md', sanitize: true },
	},
};

type Entry = 'generateNotes' | 'generateFromRecipe';
const ENTRIES: Entry[] = ['generateNotes', 'generateFromRecipe'];

function runImport(
	entry: Entry,
	app: App,
	rows: Array<Record<string, unknown>>,
	recipe: Recipe,
	extra: {
		importSet?: GenerationOptions['importSet'];
		overwriteMode?: 'replace' | 'skip' | 'error';
		identityColumn?: string;
		facetsForRow?: GenerationOptions['facetsForRow'];
	} = {},
) {
	if (entry === 'generateNotes') {
		return generateNotes(app, parsed(rows), WIZARD_CONFIG, {
			basePath: 'Frameworks',
			overwriteMode: extra.overwriteMode ?? 'replace',
			createFolders: true,
			recipeOverride: recipe,
			strictValidation: false,
			...(extra.importSet !== undefined ? { importSet: extra.importSet } : {}),
			...(extra.identityColumn !== undefined ? { identityColumn: extra.identityColumn } : {}),
			...(extra.facetsForRow !== undefined ? { facetsForRow: extra.facetsForRow } : {}),
		});
	}
	return generateFromRecipe(app, parsed(rows), recipe, {
		basePath: 'Frameworks',
		overwriteMode: extra.overwriteMode ?? 'replace',
		createFolders: true,
		strictValidation: false,
		...(extra.importSet !== undefined ? { importSet: extra.importSet } : {}),
		...(extra.identityColumn !== undefined ? { identityColumn: extra.identityColumn } : {}),
		...(extra.facetsForRow !== undefined ? { facetsForRow: extra.facetsForRow } : {}),
	});
}

/**
 * Seed a vault with two already-existing case-colliding notes from an earlier
 * import by running two real imports into separate vaults and merging them
 * under one import set id (so markers and provenance match real vaults).
 */
async function seedLegacyCasePair(
	entry: Entry,
	recipe: Recipe,
	firstRow: Record<string, unknown>,
	secondRow: Record<string, unknown>,
) {
	const vault = makeVault();
	const first = await runImport(entry, vault.app, [firstRow], recipe);
	expect(first.errors).toEqual([]);
	const setId = first.importSetId!;

	const temp = makeVault();
	const second = await runImport(entry, temp.app, [secondRow], recipe);
	expect(second.errors).toEqual([]);
	const tempSetId = second.importSetId!;
	for (const [path, content] of temp.files) {
		vault.files.set(path, content.split(tempSetId).join(setId));
	}
	for (const folder of temp.folders) {
		vault.folders.add(folder);
	}
	return { vault, setId };
}

describe.each(ENTRIES)('Case-only path collisions on %s', (entry) => {
	it('reports the second new row as a path collision when filenames differ only by ASCII case, naming both notes', async () => {
		const vault = makeVault();
		const result = await runImport(entry, vault.app, [
			{ id: 'AC-1', title: 'AC-1', description: 'Upper' },
			{ id: 'ac-1', title: 'ac-1', description: 'Lower' },
		], FLAT_RECIPE);

		expect(result.created).toEqual(['Frameworks/AC-1.md']);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].row).toBe(2);
		expect(result.errors[0].message).toContain('Path collision: Frameworks/ac-1.md');
		expect(result.errors[0].message).toContain('Frameworks/AC-1.md');
		expect(result.errors[0].message).toMatch(/only in letter case/i);
		expect(result.errors[0].message).not.toMatch(/[—·•]/);
		expect(vault.files.has('Frameworks/AC-1.md')).toBe(true);
		expect(vault.files.has('Frameworks/ac-1.md')).toBe(false);
	});

	it('reports the second new row as a path collision when folders differ only by case', async () => {
		const vault = makeVault();
		const result = await runImport(entry, vault.app, [
			{ id: 'ID-1', group: 'Identify', title: 'Control-1', description: 'First' },
			{ id: 'ID-2', group: 'IDENTIFY', title: 'Control-1', description: 'Second' },
		], FOLDER_RECIPE);

		expect(result.created).toEqual(['Frameworks/Identify/Control-1.md']);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].row).toBe(2);
		expect(result.errors[0].message).toContain('Path collision: Frameworks/IDENTIFY/Control-1.md');
		expect(result.errors[0].message).toContain('Frameworks/Identify/Control-1.md');
		expect(vault.files.has('Frameworks/IDENTIFY/Control-1.md')).toBe(false);
	});

	it('reports a path collision for non-ASCII case differences such as É and é', async () => {
		const vault = makeVault();
		const result = await runImport(entry, vault.app, [
			{ id: 'E-1', group: 'Sécurité', title: 'É-1', description: 'Upper accent' },
			{ id: 'e-1', group: 'SÉCURITÉ', title: 'é-1', description: 'Lower accent' },
		], FOLDER_RECIPE);

		expect(result.created).toEqual(['Frameworks/Sécurité/É-1.md']);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0].row).toBe(2);
		expect(result.errors[0].message).toContain('Path collision: Frameworks/SÉCURITÉ/é-1.md');
		expect(vault.files.has('Frameworks/SÉCURITÉ/é-1.md')).toBe(false);
	});

	it('keeps refreshing both notes without error or rename when a vault already holds AC-1.md and ac-1.md', async () => {
		const { vault, setId } = await seedLegacyCasePair(
			entry,
			FLAT_RECIPE,
			{ id: 'AC-1', title: 'AC-1', description: 'Old upper' },
			{ id: 'ac-1', title: 'ac-1', description: 'Old lower' },
		);

		const rows = [
			{ id: 'AC-1', title: 'AC-1', description: 'New upper' },
			{ id: 'ac-1', title: 'ac-1', description: 'New lower' },
		];
		const replaced = await runImport(entry, vault.app, rows, FLAT_RECIPE, {
			importSet: { id: setId },
			overwriteMode: 'replace',
		});
		expect(replaced.errors).toEqual([]);
		expect(replaced.conflicts ?? []).toEqual([]);
		expect(replaced.moved ?? []).toEqual([]);
		expect(vault.renames).toEqual([]);
		expect(vault.frontmatterOf('Frameworks/AC-1.md')?.description).toBe('New upper');
		expect(vault.frontmatterOf('Frameworks/ac-1.md')?.description).toBe('New lower');

		const skipped = await runImport(entry, vault.app, rows, FLAT_RECIPE, {
			importSet: { id: setId },
			overwriteMode: 'skip',
		});
		expect(skipped.errors).toEqual([]);
		expect(skipped.skipped.sort()).toEqual(['Frameworks/AC-1.md', 'Frameworks/ac-1.md']);

		// A third brand-new case variant in the same refresh is still refused.
		const withThird = await runImport(entry, vault.app, [
			...rows,
			{ id: 'Ac-1', title: 'Ac-1', description: 'Brand new third' },
		], FLAT_RECIPE, {
			importSet: { id: setId },
			overwriteMode: 'replace',
		});
		expect(withThird.errors).toHaveLength(1);
		expect(withThird.errors[0].message).toContain('Path collision: Frameworks/Ac-1.md');
		expect(vault.files.has('Frameworks/Ac-1.md')).toBe(false);
	});

	it('keeps refreshing both notes when a vault already holds case-colliding folders Identify and IDENTIFY', async () => {
		const { vault, setId } = await seedLegacyCasePair(
			entry,
			FOLDER_RECIPE,
			{ id: 'ID-1', group: 'Identify', title: 'Control-1', description: 'Old one' },
			{ id: 'ID-2', group: 'IDENTIFY', title: 'Control-1', description: 'Old two' },
		);

		const replaced = await runImport(entry, vault.app, [
			{ id: 'ID-1', group: 'Identify', title: 'Control-1', description: 'New one' },
			{ id: 'ID-2', group: 'IDENTIFY', title: 'Control-1', description: 'New two' },
		], FOLDER_RECIPE, { importSet: { id: setId }, overwriteMode: 'replace' });

		expect(replaced.errors).toEqual([]);
		expect(replaced.conflicts ?? []).toEqual([]);
		expect(vault.renames).toEqual([]);
		expect(vault.frontmatterOf('Frameworks/Identify/Control-1.md')?.description).toBe('New one');
		expect(vault.frontmatterOf('Frameworks/IDENTIFY/Control-1.md')?.description).toBe('New two');
	});

	it('moves both notes of an existing pair when their folder is renamed, and still marks a dropped control', async () => {
		const { vault, setId } = await seedLegacyCasePair(
			entry,
			FOLDER_RECIPE,
			{ id: 'SG-1', group: 'Old Family', title: 'Site Guard', description: 'one' },
			{ id: 'SG-2', group: 'Old Family', title: 'SITE GUARD', description: 'two' },
		);
		const row = (id: string, group: string, title: string, description: string) => ({ id, group, title, description });
		await runImport(entry, vault.app, [
			row('SG-1', 'Old Family', 'Site Guard', 'one'), row('SG-2', 'Old Family', 'SITE GUARD', 'two'), row('SG-3', 'Old Family', 'Gone', 'three'),
		], FOLDER_RECIPE, { importSet: { id: setId } });

		const refreshed = await runImport(entry, vault.app, [
			row('SG-1', 'New Family', 'Site Guard', 'new one'), row('SG-2', 'New Family', 'SITE GUARD', 'new two'),
		], FOLDER_RECIPE, { importSet: { id: setId } });

		expect(refreshed.errors).toEqual([]);
		expect(vault.frontmatterOf('Frameworks/New Family/Site Guard.md')?.description).toBe('new one');
		expect(vault.frontmatterOf('Frameworks/New Family/SITE GUARD.md')?.description).toBe('new two');
		expect(vault.files.has('Frameworks/Old Family/SITE GUARD.md')).toBe(false);
		expect(isRemovedFromSource(vault.frontmatterOf('Frameworks/Old Family/Gone.md'))).toBe(true);
	});

	it('refuses a new ac-1 row added to a vault with AC-1, leaves AC-1 untouched, and marks no control removed', async () => {
		const vault = makeVault();
		const first = await runImport(entry, vault.app, [
			{ id: 'AC-1', title: 'AC-1', description: 'Original AC-1' },
			{ id: 'AC-2', title: 'AC-2', description: 'Original AC-2' },
		], FLAT_RECIPE);
		expect(first.errors).toEqual([]);
		const setId = first.importSetId!;
		const ac1Before = vault.files.get('Frameworks/AC-1.md')!;

		// Refresh: new ac-1 comes FIRST, AC-1 stays unchanged, AC-2 is dropped from source.
		const refresh = await runImport(entry, vault.app, [
			{ id: 'ac-1', title: 'ac-1', description: 'Colliding newcomer' },
			{ id: 'AC-1', title: 'AC-1', description: 'Original AC-1' },
		], FLAT_RECIPE, { importSet: { id: setId }, overwriteMode: 'replace' });

		expect(refresh.errors).toHaveLength(1);
		expect(refresh.errors[0].row).toBe(1);
		expect(refresh.errors[0].message).toContain('Path collision: Frameworks/ac-1.md');
		expect(refresh.errors[0].message).not.toMatch(/[—·•]/);
		expect(vault.files.has('Frameworks/ac-1.md')).toBe(false);
		expect(vault.files.get('Frameworks/AC-1.md')).toBe(ac1Before);
		// Because this run had an error, no control (not even dropped AC-2) may be marked removed.
		expect(refresh.orphansChecked).toBe(false);
		expect(isRemovedFromSource(vault.frontmatterOf('Frameworks/AC-1.md'))).toBe(false);
		expect(isRemovedFromSource(vault.frontmatterOf('Frameworks/AC-2.md'))).toBe(false);
	});

	it('still renames a row whose own title changed only in case, while refusing another new row taking its old spelling', async () => {
		const vault = makeVault();
		const first = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'Access control', description: 'V1' },
		], FLAT_RECIPE, { identityColumn: 'Control ID' });
		expect(first.errors).toEqual([]);
		expect(vault.files.has('Frameworks/Access control.md')).toBe(true);
		const setId = first.importSetId!;

		const renamed = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'Access Control', description: 'V2' },
		], FLAT_RECIPE, { importSet: { id: setId }, overwriteMode: 'replace' });

		expect(renamed.errors).toEqual([]);
		expect(renamed.moved).toEqual([
			expect.objectContaining({ from: 'Frameworks/Access control.md', to: 'Frameworks/Access Control.md' }),
		]);
		expect(vault.files.has('Frameworks/Access Control.md')).toBe(true);
		expect(vault.files.has('Frameworks/Access control.md')).toBe(false);

		// Now rename Access Control -> access control AND try to add a brand-new CTL-2 with "Access Control" in the same run.
		const race = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'access control', description: 'V3' },
			{ 'Control ID': 'CTL-2', title: 'Access Control', description: 'New colliding row' },
		], FLAT_RECIPE, { importSet: { id: setId }, overwriteMode: 'replace' });

		expect(race.errors).toHaveLength(1);
		expect(race.errors[0].row).toBe(2);
		expect(race.errors[0].message).toContain('Path collision: Frameworks/Access Control.md');
		expect(race.errors[0].message).toContain('Frameworks/access control.md');
		expect(vault.files.has('Frameworks/access control.md')).toBe(true);
		expect(vault.files.has('Frameworks/Access Control.md')).toBe(false);
	});

	it('does not refuse an existing row in skip mode for a move that would never happen', async () => {
		const vault = makeVault();
		const first = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'Old Name', description: 'V1' },
			{ 'Control ID': 'CTL-2', title: 'Target', description: 'V1' },
		], FLAT_RECIPE, { identityColumn: 'Control ID' });
		expect(first.errors).toEqual([]);
		const setId = first.importSetId!;

		// In skip mode, CTL-1 stays at Frameworks/Old Name.md even though its new title
		// ("target") differs only in case from Frameworks/Target.md.
		const skipped = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'target', description: 'V2' },
			{ 'Control ID': 'CTL-2', title: 'Target', description: 'V2' },
		], FLAT_RECIPE, { importSet: { id: setId }, overwriteMode: 'skip' });

		expect(skipped.errors).toEqual([]);
		expect(skipped.skipped.sort()).toEqual(['Frameworks/Old Name.md', 'Frameworks/Target.md']);
		expect(vault.files.has('Frameworks/Old Name.md')).toBe(true);
		expect(vault.files.has('Frameworks/Target.md')).toBe(true);
		expect(vault.files.has('Frameworks/target.md')).toBe(false);
	});

	it('does not treat a path another row already moved away from as taken', async () => {
		const vault = makeVault();
		const first = await runImport(entry, vault.app, [
			{ 'Control ID': 'CTL-1', title: 'AC-1', description: 'V1' },
		], FLAT_RECIPE, { identityColumn: 'Control ID' });
		expect(first.errors).toEqual([]);
		const setId = first.importSetId!;

		// Run sequentially (concurrency 1) so CTL-1 moves AC-1.md -> Renamed.md before CTL-2 runs.
		const rows = [
			{ 'Control ID': 'CTL-1', title: 'Renamed', description: 'V2' },
			{ 'Control ID': 'CTL-2', title: 'ac-1', description: 'New at freed slot' },
		];
		const moved = entry === 'generateNotes'
			? await generateNotes(vault.app, parsed(rows), WIZARD_CONFIG, {
				basePath: 'Frameworks',
				overwriteMode: 'replace',
				createFolders: true,
				recipeOverride: FLAT_RECIPE,
				strictValidation: false,
				importSet: { id: setId },
				concurrency: 1,
			})
			: await generateFromRecipe(vault.app, parsed(rows), FLAT_RECIPE, {
				basePath: 'Frameworks',
				overwriteMode: 'replace',
				createFolders: true,
				strictValidation: false,
				importSet: { id: setId },
				concurrency: 1,
			});

		expect(moved.errors).toEqual([]);
		expect(vault.files.has('Frameworks/Renamed.md')).toBe(true);
		expect(vault.files.has('Frameworks/ac-1.md')).toBe(true);
		expect(vault.files.has('Frameworks/AC-1.md')).toBe(false);
	});

	it('relocates a parent back from folder-note to sibling and supports a case-only parent rename', async () => {
		const makeHierarchyRecipe = (parentNote: 'folder-note' | 'sibling'): Recipe => ({
			recipe: 'demo-hier',
			source: { ontology: 'demo', levels: ['folder', 'control'] },
			target: {
				layout: [
					{ level: 'folder', mechanism: 'folder', template: '{folder|optional}' },
					{ level: 'control', mechanism: 'file', template: '{title}.md' },
				],
				also_emit: {
					frontmatter: { managed: { title: '{title}', parent: '[[{parent|optional}]]' } },
				},
				enrichment: { children_lists: true, parent_note: parentNote },
			},
		});

		const vault = makeVault();
		const first = await runImport(entry, vault.app, [
			{ 'Control ID': 'P-1', folder: '', title: 'Access control', parent: '' },
			{ 'Control ID': 'C-1', folder: 'Access control', title: 'Child one', parent: 'Access control' },
		], makeHierarchyRecipe('folder-note'), { identityColumn: 'Control ID' });
		expect(first.errors).toEqual([]);
		expect(vault.files.has('Frameworks/Access control/Access control.md')).toBe(true);
		const setId = first.importSetId!;

		// Finding 2: case-only rename of the parent + its folder under folder-note mode.
		const caseRenamed = await runImport(entry, vault.app, [
			{ 'Control ID': 'P-1', folder: '', title: 'Access Control', parent: '' },
			{ 'Control ID': 'C-1', folder: 'Access Control', title: 'Child one', parent: 'Access Control' },
		], makeHierarchyRecipe('folder-note'), { importSet: { id: setId }, overwriteMode: 'replace' });
		expect(caseRenamed.errors).toEqual([]);
		expect(vault.files.has('Frameworks/Access Control/Access Control.md')).toBe(true);
		expect(vault.files.has('Frameworks/Access Control.md')).toBe(false);
		expect(vault.files.get('Frameworks/Access Control/Access Control.md')).toContain('[[Child one]]');

		// Finding 1: flip parent_note back from folder-note to sibling.
		const flippedBack = await runImport(entry, vault.app, [
			{ 'Control ID': 'P-1', folder: '', title: 'Access Control', parent: '' },
			{ 'Control ID': 'C-1', folder: 'Access Control', title: 'Child one', parent: 'Access Control' },
		], makeHierarchyRecipe('sibling'), { importSet: { id: setId }, overwriteMode: 'replace' });
		expect(flippedBack.errors).toEqual([]);
		expect(vault.files.has('Frameworks/Access Control.md')).toBe(true);
		expect(vault.files.has('Frameworks/Access Control/Access Control.md')).toBe(false);
		expect(vault.files.get('Frameworks/Access Control.md')).toContain('[[Child one]]');
	});
});

describe('Case-only path collisions for facet hubs and level hubs', () => {
	it('skips a new facet hub differing only by case with a warning (not an error) and still checks removed controls', async () => {
		const vault = makeVault();
		const recipe: Recipe = {
			recipe: 'demo-facets',
			source: { ontology: 'demo', levels: ['control'] },
			target: {
				layout: [{ level: 'control', mechanism: 'file', template: '{title}.md' }],
				also_emit: { frontmatter: { managed: { title: '{title}' } } },
				enrichment: { facet_notes: 'notes' },
			},
		};
		const initial = await generateFromRecipe(vault.app, parsed([
			{ id: 'C-1', title: 'persistence' },
			{ id: 'C-2', title: 'Other' },
			{ id: 'C-3', title: 'Dropped' },
		]), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
		});
		expect(initial.errors).toEqual([]);
		const setId = initial.importSetId!;

		// Refresh drops C-3 and enables facets that collide by case with C-1 ("Persistence.md")
		// and with each other ("Identify.md" vs "IDENTIFY.md").
		const result = await generateFromRecipe(vault.app, parsed([
			{ id: 'C-1', title: 'persistence' },
			{ id: 'C-2', title: 'Other' },
		]), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
			importSet: { id: setId },
			facetsForRow: () => [
				{ namespace: 'phase', value: 'Identify' },
				{ namespace: 'stage', value: 'IDENTIFY' },
				{ namespace: 'tactic', value: 'Persistence' },
			],
		});

		expect(result.success).toBe(true);
		expect(result.errors).toEqual([]);
		const warnings = (result.warnings ?? []).map((w) => w.message);
		expect(warnings.some((m) => m.includes('Frameworks/Persistence.md') && m.includes('Frameworks/persistence.md'))).toBe(true);
		expect(warnings.some((m) => m.includes('Frameworks/Identify.md') && m.includes('Frameworks/IDENTIFY.md'))).toBe(true);
		for (const w of warnings) {
			expect(w).not.toMatch(/[—·•]/);
			expect(w).not.toMatch(/hub_note_folder|hub folder/i);
		}
		expect(vault.files.has('Frameworks/persistence.md')).toBe(true);
		expect(vault.files.has('Frameworks/Persistence.md')).toBe(false);
		const identifyCreated = [vault.files.has('Frameworks/Identify.md'), vault.files.has('Frameworks/IDENTIFY.md')].filter(Boolean);
		expect(identifyCreated).toHaveLength(1);
		// Because group-note skips are warnings, removed controls are still checked!
		expect(result.orphansChecked).toBe(true);
		expect(isRemovedFromSource(vault.frontmatterOf('Frameworks/Dropped.md'))).toBe(true);
	});

	it('skips a new level hub differing only by case from a control note with a warning, not an error', async () => {
		const vault = makeVault();
		const recipe: Recipe = {
			recipe: 'demo-levels',
			source: { ontology: 'demo', levels: ['group', 'control'] },
			target: {
				layout: [
					{ level: 'group', mechanism: 'folder', template: '{group}' },
					{ level: 'control', mechanism: 'file', template: '{title}.md' },
				],
				also_emit: { frontmatter: { managed: { title: '{title}' } } },
				enrichment: { level_hubs: 'notes' },
			},
		};
		const rows = [
			{ id: 'C-1', group: 'Identify', title: 'identify' },
			{ id: 'C-2', group: 'Identify', title: 'Other' },
		];
		const result = await generateFromRecipe(vault.app, parsed(rows), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
		});

		expect(result.success).toBe(true);
		expect(result.errors).toEqual([]);
		const warnings = (result.warnings ?? []).map((w) => w.message);
		expect(warnings.some((m) => m.includes('Frameworks/Identify/Identify.md') && m.includes('Frameworks/Identify/identify.md'))).toBe(true);
		expect(vault.files.has('Frameworks/Identify/identify.md')).toBe(true);
		expect(vault.files.has('Frameworks/Identify/Identify.md')).toBe(false);
	});

	it('keeps refreshing both facet hubs when a vault already holds Identify.md and IDENTIFY.md from an earlier import', async () => {
		const recipe: Recipe = {
			recipe: 'demo-facets-legacy',
			source: { ontology: 'demo', levels: ['control'] },
			target: {
				layout: [{ level: 'control', mechanism: 'file', template: '{title}.md' }],
				also_emit: { frontmatter: { managed: { title: '{title}' } } },
				enrichment: { facet_notes: 'notes' },
			},
		};
		const rows = [
			{ id: 'C-1', title: 'One' },
			{ id: 'C-2', title: 'Two' },
		];
		const vault = makeVault();
		const first = await generateFromRecipe(vault.app, parsed(rows), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
			facetsForRow: () => [{ namespace: 'phase', value: 'Identify' }],
		});
		expect(first.errors).toEqual([]);
		const setId = first.importSetId!;

		const temp = makeVault();
		const second = await generateFromRecipe(temp.app, parsed(rows), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
			facetsForRow: () => [{ namespace: 'stage', value: 'IDENTIFY' }],
		});
		expect(second.errors).toEqual([]);
		vault.files.set(
			'Frameworks/IDENTIFY.md',
			temp.files.get('Frameworks/IDENTIFY.md')!.split(second.importSetId!).join(setId),
		);

		// Refresh with BOTH facets present and a third control added so both hubs update cleanly.
		const refresh = await generateFromRecipe(vault.app, parsed([...rows, { id: 'C-3', title: 'Three' }]), recipe, {
			basePath: 'Frameworks',
			overwriteMode: 'replace',
			createFolders: true,
			strictValidation: false,
			importSet: { id: setId },
			facetsForRow: () => [
				{ namespace: 'phase', value: 'Identify' },
				{ namespace: 'stage', value: 'IDENTIFY' },
			],
		});
		expect(refresh.errors).toEqual([]);
		expect(refresh.conflicts ?? []).toEqual([]);
		expect(vault.frontmatterOf('Frameworks/Identify.md')?.members).toHaveLength(3);
		expect(vault.frontmatterOf('Frameworks/IDENTIFY.md')?.members).toHaveLength(3);
	});
});
