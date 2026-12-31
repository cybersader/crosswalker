/**
 * A new import of a person's own list recognizes each control by its ID column.
 *
 * Failure mode prevented: the note name standing in for identity. A list headed
 * `Control ID, Control Name` was named by title, so the title became the identity,
 * and rewording it in the source produced a "new" control with no evidence while
 * the evidence stayed on the old note.
 *
 * Invented data only.
 */
import { TFile, TFolder } from 'obsidian';
import { newSpreadsheetRule, repeatExample, spreadsheetRows } from '../src/source/spreadsheet';
import {
	candidateRunIdentities,
	levelPropertyKeys,
	generateFromRecipe,
	generateNotes,
	type GenerationResult,
} from '../src/generation/generation-engine';
import { discoverImportSets, resolveImportSet, type ImportSetOption } from '../src/generation/import-set';
import { validateImportSetBlock } from '../src/generation/import-set-block';
import { sssomEdgeCurie } from '../src/generation/crosswalk-identity';
import { suggestIdentityColumn } from '../src/import/identity-column-choice';
import { validateTier1Frontmatter } from '../src/validation/validator';
import type { Recipe } from '../src/render';
import type { ImportRecipe, ParsedData } from '../src/types/config';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

type Row = Record<string, unknown>;
type Entry = 'wizard' | 'recipe';
const BASE = 'Frameworks/mine';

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
			getMarkdownFiles: () => [...files.keys()].filter((path) => path.endsWith('.md')).map((path) => new TFile(path)),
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
			cachedRead: async (file: { path: string }) => files.get(file.path) ?? '',
			createFolder: async (path: string) => { folders.add(path); },
		},
		fileManager: { renameFile },
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const text = files.get(file.path);
				if (!text) return null;
				const match = /^---\n([\s\S]*?)\n---/.exec(text);
				return { frontmatter: match ? (yaml.load(match[1]) as Row) ?? {} : {} };
			},
		},
	};
	return { app: app as any, files, renameFile };
}

const COLUMNS = ['Control ID', 'Control Name', 'Owner'];
const LIST: Row[] = [
	{ 'Control ID': 'AC-1', 'Control Name': 'Review access', Owner: 'IT' },
	{ 'Control ID': 'AC-2', 'Control Name': 'Remove leavers', Owner: 'HR' },
	{ 'Control ID': 'AC-3', 'Control Name': 'Lock screens', Owner: 'IT' },
];

function parsed(rows: Row[], columns = COLUMNS): ParsedData {
	return { columns, rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
}

function recipeFor(title: string): Recipe {
	return {
		recipe: 'mine',
		source: { ontology: 'mine', levels: ['control'] },
		target: {
			layout: [{ level: 'control', mechanism: 'file', template: `{${title}}.md` }],
			also_emit: { frontmatter: { managed: { owner: '{Owner|optional}' } } },
		},
	};
}

async function run(app: any, rows: Row[], options: {
	entry?: Entry; importSet?: ImportSetOption; identityColumn?: string; columns?: string[]; title?: string;
	overwriteMode?: 'replace' | 'skip' | 'error';
} = {}): Promise<GenerationResult> {
	const title = options.title ?? 'Control Name';
	const common = {
		basePath: BASE,
		importSet: options.importSet ?? ('new' as const),
		overwriteMode: options.overwriteMode ?? ('replace' as const),
		createFolders: true,
		sourceFileName: 'mine.csv',
		...(options.identityColumn ? { identityColumn: options.identityColumn } : {}),
	};
	if (options.entry === 'recipe') {
		return generateFromRecipe(app, parsed(rows, options.columns), recipeFor(title), common);
	}
	const config: Partial<ImportRecipe> = {
		name: 'mine',
		mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: `{${title}}`, sanitize: true } },
	};
	return generateNotes(app, parsed(rows, options.columns), config, { ...common, recipeOverride: recipeFor(title) });
}

function fm(files: Map<string, string>, name: string): Record<string, any> {
	const text = files.get(`${BASE}/${name}.md`);
	if (text === undefined) throw new Error(`No note named ${name}; have ${[...files.keys()].join(', ')}`);
	return yaml.load(/^---\n([\s\S]*?)\n---/.exec(text)![1]) as Record<string, any>;
}

function curies(files: Map<string, string>): Record<string, string> {
	return Object.fromEntries([...files.keys()].filter((path) => path.startsWith(`${BASE}/`)).map((path) => {
		const name = path.slice(BASE.length + 1, -3);
		return [name, fm(files, name).curie as string];
	}));
}

const messages = (result: GenerationResult): string => result.errors.map((error) => `${error.row}: ${error.message}`).join('\n');

/** What a person adds to a control: a property, prose, and an approval stamped on the note's identity. */
function assess(files: Map<string, string>, name: string): void {
	const path = `${BASE}/${name}.md`;
	files.set(path, `${files.get(path)!.replace(/^---\n/, '---\nassessment: met\n')}\nMy own words about ${name}.\n`);
}

describe.each<Entry>(['wizard', 'recipe'])('controls recognized by their ID column (%s entry)', (entry) => {
	const start = async () => {
		const host = makeApp();
		const first = await run(host.app, LIST, { entry, identityColumn: 'Control ID' });
		expect(messages(first)).toBe('');
		return { ...host, set: { id: first.importSetId! } };
	};

	it('names notes by title, identifies them by ID and records the choice on every note', async () => {
		const { files } = await start();
		expect(curies(files)).toEqual({ 'Review access': 'mine:AC-1', 'Remove leavers': 'mine:AC-2', 'Lock screens': 'mine:AC-3' });
		const stamp = fm(files, 'Review access');
		expect(stamp._crosswalker.import_set).toMatchObject({ derivation: 'declared-column-v1', identity_column: 'Control ID' });
		expect(validateTier1Frontmatter(stamp).errors).toEqual([]);
	});

	it('renames the same note when its title is reworded, keeping what the person added', async () => {
		const { app, files, set, renameFile } = await start();
		assess(files, 'Review access');
		const again = await run(app, [{ ...LIST[0], 'Control Name': 'Review access every quarter' }, LIST[1], LIST[2]], { entry, importSet: set });
		expect(messages(again)).toBe('');
		expect(again.created).toEqual([]);
		expect(renameFile).toHaveBeenCalledTimes(1);
		expect(curies(files)).toEqual({ 'Review access every quarter': 'mine:AC-1', 'Remove leavers': 'mine:AC-2', 'Lock screens': 'mine:AC-3' });
		expect(fm(files, 'Review access every quarter').assessment).toBe('met');
		expect(files.get(`${BASE}/Review access every quarter.md`)).toContain('My own words about Review access.');
		expect(fm(files, 'Review access every quarter')._crosswalker.import_set).toMatchObject({ derivation: 'declared-column-v1', identity_column: 'Control ID' });
	});

	it('ignores a different column proposed on refresh: the set keeps its own', async () => {
		const { app, files, set } = await start();
		const again = await run(app, LIST, { entry, importSet: set, identityColumn: 'Owner' });
		expect(messages(again)).toBe('');
		expect(again.created).toEqual([]);
		expect(fm(files, 'Lock screens')._crosswalker.import_set.identity_column).toBe('Control ID');
	});

	it('treats a changed ID as a different control and leaves the old note alone', async () => {
		const { app, files, set } = await start();
		assess(files, 'Review access');
		const before = files.get(`${BASE}/Review access.md`);
		const again = await run(app, [{ ...LIST[0], 'Control ID': 'AC-01' }, LIST[1], LIST[2]], { entry, importSet: set });
		expect(messages(again)).toContain('records mine:AC-1, but this import writes mine:AC-01');
		expect(files.get(`${BASE}/Review access.md`)).toBe(before);
	});

	it.each(['new', 'refresh'] as const)('refuses the second row that repeats an ID, by name (%s)', async (when) => {
		const { app, files, set } = when === 'refresh' ? await start() : { ...makeApp(), set: undefined };
		const rows = [...LIST, { 'Control ID': 'AC-1', 'Control Name': 'Approve access', Owner: 'IT' }];
		const result = await run(app, rows, { entry, identityColumn: 'Control ID', ...(set ? { importSet: set } : {}) });
		expect(result.errors.map((error) => error.row)).toEqual([4]);
		expect(messages(result)).toContain('"Approve access" uses the Control ID "AC-1", which row 1 already uses');
		expect(messages(result)).toContain('Give it its own ID in your file');
		expect(curies(files)).toEqual({ 'Review access': 'mine:AC-1', 'Remove leavers': 'mine:AC-2', 'Lock screens': 'mine:AC-3' });
	});

	it('refuses a row with a blank ID by name instead of falling back to its title', async () => {
		const { app, files } = makeApp();
		const result = await run(app, [...LIST, { 'Control ID': '  ', 'Control Name': 'Encrypt laptops', Owner: 'IT' }], { entry, identityColumn: 'Control ID' });
		expect(result.errors.map((error) => error.row)).toEqual([4]);
		expect(messages(result)).toContain('"Encrypt laptops" has no value in the "Control ID" column');
		expect(Object.keys(curies(files))).toHaveLength(3);
	});

	it('refuses two controls that swapped titles, and changes neither note', async () => {
		const { app, files, set } = await start();
		assess(files, 'Review access');
		assess(files, 'Remove leavers');
		const before = new Map(files);
		const again = await run(app, [
			{ ...LIST[0], 'Control Name': 'Remove leavers' }, { ...LIST[1], 'Control Name': 'Review access' }, LIST[2],
		], { entry, importSet: set });
		expect(again.errors).toHaveLength(2);
		expect(files.get(`${BASE}/Review access.md`)).toBe(before.get(`${BASE}/Review access.md`));
		expect(files.get(`${BASE}/Remove leavers.md`)).toBe(before.get(`${BASE}/Remove leavers.md`));
	});

	it('refuses a reworded title that belongs to another control in the set', async () => {
		const { app, files, set } = await start();
		// Only the row that wants someone else's note is refused. The control that
		// owns the note still gets its update.
		const again = await run(app, [{ ...LIST[0], 'Control Name': 'Lock screens' }, LIST[1], { ...LIST[2], Owner: 'Security' }], { entry, importSet: set });
		expect(again.errors.map((error) => error.row)).toEqual([1]);
		expect(files.get(`${BASE}/Lock screens.md`)).toContain('Security');
		expect(curies(files)).toMatchObject({ 'Review access': 'mine:AC-1', 'Lock screens': 'mine:AC-3' });
	});

	it('stops before writing when the column was renamed, and says which one it expected', async () => {
		const { app, files, set } = await start();
		const before = new Map(files);
		const columns = ['Reference', 'Control Name', 'Owner'];
		const rows = LIST.map((row) => ({ Reference: row['Control ID'], 'Control Name': `${row['Control Name']} now`, Owner: row.Owner }));
		const again = await run(app, rows, { entry, importSet: set, columns });
		expect(again.success).toBe(false);
		expect(messages(again)).toContain('"Control ID"');
		expect(messages(again)).toMatch(/Rename .* back to "Control ID"/);
		expect(files).toEqual(before);
	});

	it.each(['CONTROL ID', 'control  id', 'ControlID'])('accepts a header that differs only in case or spacing: %s', async (header) => {
		const { app, files, set } = await start();
		const rows = LIST.map((row) => ({ [header]: row['Control ID'], 'Control Name': `${row['Control Name']} now`, Owner: row.Owner }));
		const again = await run(app, rows, { entry, importSet: set, columns: [header, 'Control Name', 'Owner'] });
		expect(messages(again)).toBe('');
		expect(again.created).toEqual([]);
		expect(fm(files, 'Review access now').curie).toBe('mine:AC-1');
		expect(fm(files, 'Review access now')._crosswalker.import_set.identity_column).toBe('Control ID');
	});

	it('stops when two headers could be the recorded one', async () => {
		const { app, set } = await start();
		const rows = LIST.map((row) => ({ 'CONTROL ID': row['Control ID'], ControlID: 'x', 'Control Name': row['Control Name'], Owner: '' }));
		const again = await run(app, rows, { entry, importSet: set, columns: ['CONTROL ID', 'ControlID', 'Control Name', 'Owner'] });
		expect(again.success).toBe(false);
		expect(messages(again)).toContain('more than one column');
	});

	it('honours an exact curie column first, and still refuses a foreign one', async () => {
		const { app, files } = makeApp();
		const result = await run(app, [
			{ curie: 'mine:X-1', ...LIST[0] }, { curie: 'other:X-2', ...LIST[1] },
		], { entry, identityColumn: 'Control ID', columns: ['curie', ...COLUMNS] });
		expect(curies(files)).toEqual({ 'Review access': 'mine:X-1' });
		expect(messages(result)).toContain('"other:X-2"');
	});

	it('keeps IDs apart when they differ only in a character a CURIE cannot hold, and ignores stray spaces', async () => {
		const { app, files } = makeApp();
		const rows = [['A 1', 'One'], ['A-1', 'Two'], [' A-2 ', 'Three'], [4, 'Four']].map(([id, name]) => ({ 'Control ID': id, 'Control Name': name, Owner: '' }));
		expect(messages(await run(app, rows, { entry, identityColumn: 'Control ID' }))).toBe('');
		const written = curies(files);
		expect(written).toMatchObject({ Two: 'mine:A-1', Three: 'mine:A-2', Four: 'mine:4' });
		expect(written.One).toMatch(/^mine:A-1\.\.[0-9a-f]{10}$/);
	});

	it('leaves a set recorded without an ID column exactly as it was', async () => {
		const { app, files } = makeApp();
		const first = await run(app, LIST, { entry });
		const before = curies(files);
		expect(fm(files, 'Review access')._crosswalker.import_set.derivation).toBe('declared-facts-v1');
		const again = await run(app, LIST, { entry, importSet: { id: first.importSetId! }, identityColumn: 'Control ID' });
		expect(messages(again)).toBe('');
		expect(again.created).toEqual([]);
		expect(again.updated).toEqual([]);
		expect(curies(files)).toEqual(before);
		expect(fm(files, 'Review access')._crosswalker.import_set).not.toHaveProperty('identity_column');
	});
});

describe('the recorded ID column', () => {
	const block = { id: 'iset-aaaaaa', scheme: 'endpoint-v1', derivation: 'declared-column-v1', identity_column: 'Control ID' };

	it('is refused when half of the pair is missing or damaged', () => {
		expect(validateImportSetBlock(block, 'a.md').identityColumn).toBe('Control ID');
		expect(() => validateImportSetBlock({ ...block, identity_column: undefined }, 'a.md')).toThrow(/a\.md/);
		expect(() => validateImportSetBlock({ ...block, identity_column: '  ' }, 'a.md')).toThrow(/a\.md/);
		expect(() => validateImportSetBlock({ ...block, derivation: 'declared-facts-v1' }, 'a.md')).toThrow(/a\.md/);
	});

	it('is refused when two notes of one set disagree', async () => {
		const { app, files } = makeApp();
		await run(app, LIST, { identityColumn: 'Control ID' });
		const path = `${BASE}/Lock screens.md`;
		files.set(path, files.get(path)!.replace(/identity_column: .*/, 'identity_column: Owner'));
		await expect(discoverImportSets(app)).rejects.toThrow(/different ID columns/);
	});

	it('is never pinned for nested or outline sources', async () => {
		const { app } = makeApp();
		const nested = await resolveImportSet(app, BASE, 'new', 'mine', [{ level: 'control', id: '{id}' }] as never, undefined, undefined, 'Control ID');
		expect(nested).toMatchObject({ derivation: 'declared-facts-v1' });
		expect(nested).not.toHaveProperty('identity_column');
	});

	it('does not change how a mapping between two controls is identified', () => {
		const row = { subject_id: 'a:X 1', object_id: 'b:Y' };
		const set = { id: 'iset-aaaaaa', scheme: 'endpoint-v1' as const };
		expect(sssomEdgeCurie(row, { ...set, derivation: 'declared-column-v1' })).toBe(sssomEdgeCurie(row, { ...set, derivation: 'declared-facts-v1' }));
		expect(sssomEdgeCurie(row, set)).toBe(sssomEdgeCurie(row, { ...set, derivation: 'filename-stem-v1' }));
	});
});

describe('planning an import by ID column', () => {
	it('names exactly the rows the import then refuses', async () => {
		const rows: Row[] = [
			...LIST,
			{ 'Control ID': '', 'Control Name': 'Encrypt laptops', Owner: '' },
			{ 'Control ID': 'AC-1', 'Control Name': 'Approve access', Owner: '' },
			{ 'Control ID': 'AC-9', 'Control Name': 'Lock screens', Owner: '' },
		];
		const plan = candidateRunIdentities(rows, recipeFor('Control Name'), { basePath: BASE, identityColumn: 'Control ID' });
		expect(plan.refusedRows).toEqual([
			{ row: 4, name: 'Encrypt laptops', reason: 'blank' },
			{ row: 5, name: 'Approve access', reason: 'repeated', value: 'AC-1', firstRow: 1 },
			{ row: 6, name: 'Lock screens', reason: 'same-name', firstRow: 3 },
		]);
		const { app, files } = makeApp();
		const result = await run(app, rows, { identityColumn: 'Control ID' });
		expect(result.errors.map((error) => error.row).sort()).toEqual(plan.refusedRows.map((refused) => refused.row));
		expect(new Set(Object.values(curies(files)))).toEqual(plan.written);
	});

	it('reports nothing refused when no ID column is used', () => {
		expect(candidateRunIdentities(LIST, recipeFor('Control Name'), { basePath: BASE }).refusedRows).toEqual([]);
	});

	it('still names every refused row when one row has nothing to name its note by', () => {
		const recipe = { ...recipeFor('Control Name') } as Recipe;
		recipe.target = { ...recipe.target, enrichment: { parent_links: true } } as Recipe['target'];
		const rows: Row[] = [LIST[0], { 'Control Name': 'No ID', 'Control ID': '' } as Row, { ...LIST[0], 'Control Name': 'Copied' }, { 'Control ID': 'AC-4' } as Row];
		const { refusedRows } = candidateRunIdentities(rows, recipe, { basePath: BASE, identityColumn: 'Control ID' });
		expect(refusedRows.map((row) => [row.row, row.reason])).toEqual([[2, 'blank'], [3, 'repeated'], [4, 'unnamed']]);
	});

	it.each([
		['担当者 ID', null], ['親 Control ID', null], ['Владелец ID', null], ['Control ID (旧)', null], ['Control ID (old)', null], ['Owner ID', null],
		['Control ID', 'Control ID'], ['Control #', 'Control #'], ['Safeguard No.', 'Safeguard No.'],
	])('reads the header "%s" only when all of it is clear', async (header, expected) => {
		const rows = Array.from({ length: 10 }, (_, n) => ({ [header]: `X-${n}`, Title: `Rule ${n}` }));
		expect((await suggestIdentityColumn({ columns: [header, 'Title'], rows, rowCount: 10 } as never)).column).toBe(expected);
	});

	it('does not take dates or bare letters for IDs', async () => {
		const pick = async (header: string, values: string[]) => suggestIdentityColumn({
			columns: [header, 'Title'], rows: values.map((value, n) => ({ [header]: value, Title: `Rule ${n}` })), rowCount: values.length } as never);
		expect(await pick('ID', ['2026-01-01', '2026-01-02', '2026-01-03'])).toEqual({ column: null, unsuitable: [{ column: 'ID', reason: 'values' }] });
		expect((await pick('Code', ['H', 'M', 'L'])).column).toBeNull();
		expect((await pick('Code', ['A1', 'A2', 'B1'])).column).toBe('Code');
	});
});

describe('choosing the ID column for a new list', () => {
	const list = (columns: string[], make: (i: number) => unknown[], count = 20): ParsedData => ({
		columns,
		rows: Array.from({ length: count }, (_, i) => Object.fromEntries(columns.map((column, c) => [column, make(i)[c]]))),
		rowCount: count,
	});
	const pick = async (columns: string[], make: (i: number) => unknown[], count?: number) => (await suggestIdentityColumn(list(columns, make, count))).column;

	it.each([
		'Control ID', 'control_id', 'CONTROL-ID', 'ControlID', 'controlId', 'CONTROLID', 'Control Number', 'Control No.', 'Control #', 'Control Ref',
		'Control Reference', 'Requirement ID', 'Clause number', 'ID', 'id', 'Identifier', 'Unique ID',
	])('takes %s', async (header) => {
		expect(await pick([header, 'Title'], (i) => [`A-${i}`, `Title ${i}`])).toBe(header);
	});

	it.each([
		'Owner ID', 'Parent ID', 'Mapped ID', 'Parent Control ID', 'Mapped Control ID', 'Related control', 'NIST Control ID', 'Asset ID', 'Policy owner ID',
		'Control', 'Control owner', 'Number', 'Rank', 'Ticket number', 'Control ID notes',
	])('never takes %s', async (header) => {
		expect(await pick([header, 'Title'], (i) => [`A-${i}`, `Title ${i}`])).toBeNull();
	});

	it('prefers the more specific of two columns, wherever it sits', async () => {
		expect(await pick(['ID', 'Control ID', 'Title'], (i) => [String(i), `A-${i}`, `T ${i}`])).toBe('Control ID');
		expect(await pick(['Control Ref', 'Control ID', 'Title'], (i) => [String(i), `A-${i}`, `T ${i}`])).toBe('Control ID');
	});

	it('does not take the ID of something other than what the list names', async () => {
		expect(await pick(['Control Name', 'Requirement ID'], (i) => [`T ${i}`, `R-${i}`])).toBeNull();
		expect(await pick(['Requirement ID', 'Control ID', 'Control Name'], (i) => [`R-${i}`, `A-${i}`, `T ${i}`])).toBe('Control ID');
	});

	it('needs at least 90% distinct values and nearly every row filled', async () => {
		expect(await pick(['Control ID', 'Title'], (i) => [`A-${Math.max(i, 2)}`, `T ${i}`])).toBe('Control ID');
		const repeats = await suggestIdentityColumn(list(['Control ID', 'Title'], (i) => [`A-${Math.max(i, 3)}`, `T ${i}`]));
		expect(repeats).toEqual({ column: null, unsuitable: [{ column: 'Control ID', reason: 'repeats' }] });
		expect(await pick(['Control ID', 'Title'], (i) => [i < 2 ? '' : `A-${i}`, `T ${i}`])).toBe('Control ID');
		const blanks = await suggestIdentityColumn(list(['Control ID', 'Title'], (i) => [i < 3 ? ' ' : `A-${i}`, `T ${i}`]));
		expect(blanks).toEqual({ column: null, unsuitable: [{ column: 'Control ID', reason: 'blanks' }] });
	});

	it('leaves lists that already state a curie, or state both ends of a mapping, alone', async () => {
		expect(await pick(['curie', 'Control ID'], (i) => [`x:${i}`, `A-${i}`])).toBeNull();
		expect(await pick(['ID', 'subject_id', 'object_id'], (i) => [String(i), `A-${i}`, `B-${i}`])).toBeNull();
	});

	it('reads a large streamed file through its own second read, and gives up when there is none', async () => {
		const eager = list(['Control ID', 'Title'], (i) => [`A-${i}`, `T ${i}`]);
		const stream = async function* () { yield* eager.rows as Row[]; };
		const live = stream();
		expect(await suggestIdentityColumn({ ...eager, rows: live, reopenRows: stream })).toMatchObject({ column: 'Control ID' });
		expect((await live.next()).value).toMatchObject({ 'Control ID': 'A-0' });
		expect(await suggestIdentityColumn({ ...eager, rows: stream() })).toMatchObject({ column: null });
	});
});

it('rejects damaged or inconsistent spreadsheet group records', async () => {
	const { app, files } = makeApp();
	const data: ParsedData = { ...parsed(LIST), container: { kind: 'flat' } };
	await generateFromRecipe(app, data, recipeFor('Control Name'), { basePath: BASE, fillDown: ['Owner'] });
	const block = fm(files, 'Lock screens')._crosswalker.import_set;
	expect(block.fill_down_groups).toBeUndefined();
	for (const groups of [[], [' '], ['Owner'], ['Family', 'Family'], 'Family', null]) {
		expect(() => validateImportSetBlock({ ...block, fill_down_groups: groups }, 'note.md')).toThrow(/damaged/);
	}
	for (const fill of [undefined, []]) {
		expect(() => validateImportSetBlock({ ...block, fill_down: fill, fill_down_groups: ['Family'] }, 'note.md')).toThrow(/damaged/);
	}
	const path = `${BASE}/Lock screens.md`;
	files.set(path, files.get(path)!.replace(/^( +)fill_down:/m, '$1fill_down_groups: [Family]\n$1fill_down:'));
	await expect(discoverImportSets(app)).rejects.toThrow(/disagree about which cells to repeat/);
});

it('pins only a whole folder column, never the chosen ID, a prefix or a combination', () => {
	const recipe = recipeFor('Title');
	recipe.target.layout.unshift(...['{Key}', '{A|prefix(-,0)}', '{B|split(-,0)}', '{A}-{B}', '{Category|optional}'].map((template, i) =>
		({ mechanism: 'folder' as const, level: `group-${i}`, template })));
	const data: ParsedData = { columns: ['Key', 'A', 'B', 'Category', 'Sub', 'Title'], rows: [], rowCount: 0, container: { kind: 'flat' } };
	expect(newSpreadsheetRule({ ...data, columns: ['id', 'Title'] }, ['id'])).toEqual({ fill_down: [] });
	expect(newSpreadsheetRule(data, ['Key'], recipe, 'Key')).toEqual({ fill_down: [] });
	expect(newSpreadsheetRule(data, ['Sub'], recipe, 'Key')).toEqual({ fill_down: ['Sub'], fill_down_groups: ['Category'] });
});

it('resets nested repeats in source order on every stream pass without filling a boundary column', async () => {
	const columns = ['ID', 'Zone', 'Area', 'Tag'];
	const rows = [['1', 'Doors', 'Locks', 'A'], ['2', '', '', 'B'], ['3', 'Doors', '', 'C'],
		['4', 'Alarms', '', 'D'], ['5', '', 'Sirens', 'E'], ['6', '', '', 'F']]
		.map(values => Object.fromEntries(columns.map((name, i) => [name, values[i]])));
	const data: ParsedData = { columns, rows, rowCount: rows.length, container: { kind: 'flat' } };
	const plain = recipeFor('ID');
	expect(newSpreadsheetRule(data, ['Area'], plain)).toEqual({ fill_down: ['Area'] });
	expect(repeatExample(data, 'Area', ['Zone'])).toEqual({ count: 3, example: 'Locks' });
	const stream = async function* () { yield* rows; };
	for (const rule of [{ fill_down: ['Area', 'Zone'] }, { fill_down: ['Area'], fill_down_groups: ['Zone'] }]) {
		const filled = spreadsheetRows({ ...data, rows: stream(), reopenRows: stream }, rule);
		for (const pass of [filled.rows, filled.reopenRows!()]) {
			const actual = [];
			for await (const row of pass) actual.push([row.Zone, row.Area]);
			expect(actual.map(row => row[1])).toEqual(['Locks', 'Locks', 'Locks', '', 'Sirens', 'Sirens']);
			expect(actual[1][0]).toBe(rule.fill_down_groups ? '' : 'Doors');
		}
	}
	expect(rows[1].Area).toBe('');
});

it('the recipe entry keeps the original spreadsheet reading rule across refreshes', async () => {
	const { app, files } = makeApp();
	const rows = LIST.map((row, i) => ({ ...row, Owner: i === 0 ? 'Blue' : '' }));
	const data: ParsedData = { ...parsed(rows), container: { kind: 'flat' } };
	const recipe = recipeFor('Control Name');
	const first = await generateFromRecipe(app, data, recipe, { basePath: BASE, fillDown: ['Owner'] });
	expect(first.errors).toEqual([]);
	const read = () => fm(files, 'Remove leavers');
	expect(read().owner).toBe('Blue');
	const { review_cid } = read()._crosswalker;
	const set = { id: first.importSetId! };
	const again = await generateFromRecipe(app, data, recipe, { basePath: BASE, importSet: set, overwriteMode: 'replace', fillDown: [] });
	expect(again.errors).toEqual([]);
	expect(read()._crosswalker.review_cid).toBe(review_cid);
	expect(read()._crosswalker.import_set.fill_down).toEqual(['Owner']);
});

it.each<Entry>(['wizard', 'recipe'])('identifies unnamed and duplicate note rows without an ID column before %s generation', async entry => {
	const rows = ['Gate', '', 'Gate', 'Bell'].map(title => ({ 'Control Name': title, Owner: 'Operations' }));
	const mapping = { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{Control Name}', sanitize: true } };
	const plan = candidateRunIdentities(rows, recipeFor('Control Name'), { basePath: BASE, mapping, checkNoteNames: true });
	expect(plan.refusedRows.map(row => row.row)).toEqual([2, 3]);
	const { app, files } = makeApp();
	const result = await run(app, rows, { entry });
	expect(result.errors.map(error => error.row).sort()).toEqual([2, 3]);
	expect(files.has(`${BASE}/.md`)).toBe(false);
});


it('resolves level properties after explicit keys and protects the control identity', () => {
	const columns = new Map([
		['Family', { useAs: 'hierarchy', outputKey: '' }],
		['Family name', { useAs: 'frontmatter', outputKey: 'family' }],
		['Kind', { useAs: 'hierarchy', outputKey: '' }],
		['Group', { useAs: 'hierarchy', outputKey: 'section' }],
	]);
	expect(Object.fromEntries(levelPropertyKeys(columns, [...columns.keys()]))).toEqual({ Family: 'family_2', Kind: 'kind_2', Group: 'section' });
});
