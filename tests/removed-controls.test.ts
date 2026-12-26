/**
 * A control that a complete refresh no longer finds in the source leaves the
 * coverage total, is listed apart with its evidence, and counts again when it
 * comes back.
 *
 * Failure modes prevented: a dropped control staying in the total forever, and,
 * far worse, one that is still in the source being taken out of it.
 *
 * Invented data only, on a real folder.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createFsApp } from '../cli/fs-app';
import { generateFromRecipe, generateNotes, type GenerationResult } from '../src/generation/generation-engine';
import { leftControlDoubtText, leftControlsIntro, removedControlsText } from '../src/generation/left-controls';
import { conflictCountText, conflictLine } from '../src/generation/managed-body';
import { isRemovedFromSource, withRemovedMark } from '../src/generation/removed-controls';
import type { Recipe } from '../src/render';
import { applyMigrations } from '../src/tier2/migrations';
import { diagnoseExcludedJunctions, listRemovedControls, listSupersededSubjects } from '../src/tier2/evidence-coverage';
import { projectFromTier1 } from '../src/tier2/projector';
import { parseCSVFile, parseCSVFileStream } from '../src/import/parsers/csv-parser';
import { parseJSONFile } from '../src/import/parsers/json-parser';
import { resolveHousekeepingRebaselineCandidates } from '../src/views/rebaseline-housekeeping';
import type { ParsedData, SourceContainer } from '../src/types/config';
import { validateTier1Frontmatter } from '../src/validation/validator';
import { EvidenceLinkModal, scanControlCandidates } from '../src/views/evidence-link-modal';
import { listEvidenceControls, readControlEvidence, writeEvidenceReport } from '../src/views/evidence-report-command';
import { discoverInstalledFrameworks } from '../src/discovery/installed-frameworks';
import { loadUnmappedFrameworkReport } from '../src/views/unmapped-framework-report';
import { installByteFile, tempDir } from './cli/helpers';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

installByteFile();

type Row = Record<string, unknown>;
type Entry = 'wizard' | 'recipe';
const SET = 'iset-abc123';
const MARK = '  removed_from_source: true\n';
const TITLES = ['Review access', 'Remove leavers', 'Lock screens', 'Encrypt laptops'];
const LIST: Row[] = TITLES.map((title, i) => ({ id: `AC-${i + 1}`, title, text: `${title} every month.`, level: 'basic' }));
const without = (...ids: string[]) => LIST.filter((row) => !ids.includes(row.id as string));

function recipe(where?: string): Recipe {
	return {
		recipe: 'mine',
		source: { ontology: 'mine', levels: ['control'], ...(where ? { where } : {}) },
		target: {
			layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }],
			also_emit: { frontmatter: { managed: { title: '{title}' } }, body: [{ template: '{text}', position: 'append' }] },
		},
	} as Recipe;
}

function vault() {
	const root = tempDir('removed-controls');
	const at = (file: string) => path.join(root, file);
	const v = {
		root,
		/** Paths Obsidian has not indexed yet. */
		unindexed: [] as string[],
		/** A note the disk refuses to write. */
		failWrite: '',
		/** Opened again each time, so it sees files the test wrote itself. */
		get app() {
			const app = createFsApp(root) as any;
			const cached = app.metadataCache.getFileCache;
			app.metadataCache.getFileCache = (file: { path: string }) => v.unindexed.includes(file.path) ? null : cached(file);
			// Obsidian leaves a byte order mark out of what it reads, and hands it to an edit.
			for (const read of ['read', 'cachedRead']) {
				const raw = app.vault[read];
				app.vault[read] = async (file: unknown) => (await raw(file)).replace('\uFEFF', '');
			}
			const process = app.vault.process;
			app.vault.process = (file: { path: string }, edit: (text: string) => string) => file.path === v.failWrite ? Promise.reject(new Error('disk full')) : process(file, edit);
			return app;
		},
		read: (file: string) => fs.readFileSync(at(file), 'utf8'),
		write: (file: string, text: string) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); },
		note: (id: string, base = 'Set') => `${base}/${id}.md`,
		marked: () => (v.app.vault.getMarkdownFiles() as { path: string }[]).map((file) => file.path).filter((file) => v.read(file).includes(MARK)).sort(),
		async refresh(entry: Entry, rows: Row[], opts: { where?: string; mode?: 'skip' | 'replace' | 'error'; set?: string; base?: string; recipe?: Recipe; container?: SourceContainer; template?: string; unreadable?: string[] } = {}): Promise<GenerationResult> {
			const data: ParsedData = { columns: Object.keys(rows[0]), rows: rows.map((row) => ({ ...row })), rowCount: rows.length, ...(opts.container ? { container: opts.container } : {}), ...(opts.unreadable ? { unreadable: opts.unreadable } : {}) };
			const shared = { basePath: opts.base ?? 'Set', importSet: opts.set === 'new' ? 'new' as const : { id: opts.set ?? SET }, overwriteMode: opts.mode ?? 'replace' as const, createFolders: true };
			const use = opts.recipe ?? recipe(opts.where);
			return entry === 'recipe' ? generateFromRecipe(v.app, data, use, shared)
				: generateNotes(v.app, data, { name: 'mine', mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: opts.template ?? '{id}.md', sanitize: true } } }, { ...shared, recipeOverride: use });
		},
		/** An approved link, written the way the evidence window writes one. */
		approve(...ids: string[]) {
			v.write('Evidence/Audit log.md', '# Audit log\n');
			for (const id of ids) {
				const { curie, _crosswalker: block } = frontmatter(v.read(v.note(id))) as any;
				v.write(`Links/${id}.md`, `---\nkind: junction-note\ncurie: "cwk:jn-${id}"\nsubject: "[[Set/${id}]]"\nsubject_curie: "${curie}"\npredicate: has_evidence\n`
					+ `object: "[[Evidence/Audit log]]"\ncoverage: full\nstatus: approved\nreviewed_against:\n  curie: "${curie}"\n  review_cid: ${block.review_cid}\n`
					+ '_crosswalker:\n  spec_version: https://crosswalker.dev/spec/tier1.schema.json\n---\n');
			}
		},
		async coverage() {
			const { app } = v;
			const db = await index(app);
			const file = await writeEvidenceReport({ app, openTier2: async () => ({ db }), reportFolder: 'Reports' }, 'mine');
			const text = v.read(file);
			const number = (label: string) => Number(new RegExp(`\\| ${label} \\| \\*{0,2}(\\d+)`).exec(text)![1]);
			const apart = /## Controls no longer in the source\n([\s\S]*?)\n## /.exec(text)?.[1] ?? '';
			return { covered: number('Fully covered'), total: number('\\*\\*Total\\*\\*'), apart, text, db };
		},
	};
	return v;
}

function frontmatter(text: string): Record<string, unknown> {
	return yaml.load(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)![1]) as Record<string, unknown>;
}

async function index(app: any): Promise<any> {
	const sqlite = new DatabaseSync(':memory:');
	const db = { exec(input: any) {
		if (typeof input === 'string') { sqlite.exec(input); return; }
		const statement = sqlite.prepare(input.sql);
		if (input.rowMode === 'array') statement.setReturnArrays(true);
		return input.returnValue === 'resultRows' ? statement.all(input.bind ?? {}) : void statement.run(input.bind ?? {});
	} };
	await applyMigrations(db as any);
	expect(await projectFromTier1(app, db as any, { projectionMode: 'coverage' })).toMatchObject({ success: true });
	return db;
}

describe.each<Entry>(['wizard', 'recipe'])('a refresh through the %s entry point', (entry) => {
	it('takes a dropped control out of the total, lists it apart, and counts it again when it returns', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		v.approve('AC-1', 'AC-2', 'AC-3', 'AC-4');
		expect(await v.coverage()).toMatchObject({ covered: 4, total: 4, apart: '' });

		v.write(v.note('AC-1'), v.read(v.note('AC-1')).replace('\n---\n', '\nmy_field:   "keep: this"  # and this\n---\n') + '\nMy own words.\n');
		const before = v.read(v.note('AC-1'));
		const dropped = await v.refresh(entry, without('AC-1'));
		expect(dropped).toMatchObject({ orphansChecked: true, updated: expect.arrayContaining([v.note('AC-1')]), errors: [] });
		expect(dropped.leftControls).toEqual([expect.objectContaining({ curie: 'mine:AC-1', title: 'Review access' })]);
		expect(dropped.leftControls![0].doubt).toBeUndefined();
		expect(leftControlsIntro(dropped.leftControls!).guidance).toContain('recorded in each note that its control left the source');
		expect(removedControlsText(dropped.leftControls!)).toBe('1 control left the source. The coverage report no longer counts it and lists it separately.');
		// One line, and every byte the person wrote.
		expect(v.read(v.note('AC-1')).replace(MARK, '')).toBe(before);
		expect(v.marked()).toEqual([v.note('AC-1')]);
		expect(validateTier1Frontmatter(frontmatter(v.read(v.note('AC-1'))))).toMatchObject({ valid: true });

		const report = await v.coverage();
		expect(report).toMatchObject({ covered: 3, total: 3 });
		expect(report.apart).toContain('| [[Set/AC-1.md\\|Review access (mine:AC-1)]] | [[Links/AC-1.md]] | [[Evidence/Audit log]] |');
		expect(report.text).toContain('1 control is not in this total because it is no longer in the source.');
		expect(report.text).toContain('| [[Links/AC-1.md]] | `control-removed` |');

		// Refreshing again changes nothing, and still says so.
		const again = await v.refresh(entry, without('AC-1'));
		expect(again).toMatchObject({ created: [], updated: [] });
		expect(again.leftControls).toHaveLength(1);

		await v.refresh(entry, LIST);
		expect(v.marked()).toEqual([]);
		expect(v.read(v.note('AC-1'))).toContain('My own words.');
		expect(await v.coverage()).toMatchObject({ covered: 4, total: 4, apart: '' });
	});

	it('counts a control that comes back changed, without its old approval', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		v.approve('AC-1', 'AC-2', 'AC-3', 'AC-4');
		await v.refresh(entry, without('AC-1'));
		await v.refresh(entry, [{ ...LIST[0], text: 'A stricter rule with new words.' }, ...LIST.slice(1)]);
		const report = await v.coverage();
		expect(report).toMatchObject({ covered: 3, total: 4, apart: '' });
		expect(report.text).toContain('The control changed after this link was approved.');
	});

	it('marks nothing in a run that could not check everything, and still takes the mark off a control it sees', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		await v.refresh(entry, without('AC-1'));
		expect(v.marked()).toEqual([v.note('AC-1')]);
		// AC-2 is listed twice, so the run has an error. AC-3 is missing.
		const partial = await v.refresh(entry, [LIST[0], LIST[1], LIST[1], LIST[3]]);
		expect(partial.orphansChecked).toBe(false);
		expect(partial.leftControls).toBeUndefined();
		expect(v.marked()).toEqual([]);
	});

	it('takes the mark off a control whose row the run refuses', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		await v.refresh(entry, without('AC-1'));
		// Its note no longer has the text Crosswalker would replace, so it is left as it is.
		v.write(v.note('AC-1'), v.read(v.note('AC-1')).replace(/<!-- crosswalker:body:end[^\n]*\n?/, ''));
		const refused = await v.refresh(entry, LIST);
		expect(refused.conflicts).toEqual([expect.objectContaining({ path: v.note('AC-1'), backInSource: true })]);
		// Nothing may call this note unchanged: the record in it changed.
		expect(conflictLine(refused.conflicts![0])).toContain('The control counts in the coverage report again.');
		expect(conflictCountText(refused.conflicts!)).toBe('1 note was not updated, except to count its control again.');
		expect(v.marked()).toEqual([]);
		// The same for a run that refuses every existing note.
		await v.refresh(entry, without('AC-2'));
		expect(v.marked()).toEqual([v.note('AC-2')]);
		const errors = await v.refresh(entry, LIST, { mode: 'error' });
		expect(errors.success).toBe(false);
		expect(v.marked()).toEqual([]);
	});

	it('keeps the record when existing notes are skipped', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		const dropped = await v.refresh(entry, without('AC-1'), { mode: 'skip' });
		expect(dropped).toMatchObject({ updated: [v.note('AC-1')], skipped: ['AC-2', 'AC-3', 'AC-4'].map((id) => v.note(id)) });
		const back = await v.refresh(entry, LIST, { mode: 'skip' });
		expect(back).toMatchObject({ updated: [v.note('AC-1')], skipped: ['AC-2', 'AC-3', 'AC-4'].map((id) => v.note(id)) });
		expect(v.marked()).toEqual([]);
	});

	it('never takes out a control the source still has and a filter leaves out', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		const rows = [{ ...LIST[0], level: 'extra' }, ...LIST.slice(1, 3)];
		const filtered = await v.refresh(entry, rows, { where: "level = 'basic'" });
		// AC-1 is in the file and filtered out. AC-4 is really gone.
		expect(v.marked()).toEqual([v.note('AC-4')]);
		expect(filtered.leftControls!.map((control) => control.curie)).toEqual(['mine:AC-4']);
		expect(filtered.otherLeft).toEqual({ leftOut: [{ curie: 'mine:AC-1', path: v.note('AC-1'), title: 'Review access' }] });
		// A marked control that is back in the file counts again, filtered or not.
		await v.refresh(entry, [...rows, { ...LIST[3], level: 'extra' }], { where: "level = 'basic'" });
		expect(v.marked()).toEqual([]);
	});

	it('follows the control, not its path, and reads the file when Obsidian has not', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		v.write('Set/Archive/My name for it.md', v.read(v.note('AC-1')));
		fs.rmSync(path.join(v.root, v.note('AC-1')));
		v.unindexed.push('Set/Archive/My name for it.md');
		await v.refresh(entry, without('AC-1'));
		expect(v.marked()).toEqual(['Set/Archive/My name for it.md']);
	});

	it('leaves the same control of another import set alone', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		// An older vault: two sets that share control IDs.
		for (const row of LIST) v.write(v.note(row.id as string, 'Second'), v.read(v.note(row.id as string)).replace(SET, 'iset-zzz999'));
		for (const id of ['AC-1', 'AC-2', 'AC-3', 'AC-4']) fs.renameSync(path.join(v.root, `Set/${id}.md`), path.join(v.root, `${id}.txt`));
		await v.refresh(entry, without('AC-1'), { set: 'iset-zzz999', base: 'Second' });
		for (const id of ['AC-1', 'AC-2', 'AC-3', 'AC-4']) fs.renameSync(path.join(v.root, `${id}.txt`), path.join(v.root, `Set/${id}.md`));
		expect(v.marked()).toEqual(['Second/AC-1.md']);
		expect(await v.coverage()).toMatchObject({ total: 4, apart: '' });
		// The other way round, whichever note the index reads last.
		v.write('Set/AC-1.md', v.read('Second/AC-1.md').replace('iset-zzz999', SET));
		v.write('Second/AC-1.md', v.read('Second/AC-1.md').replace(MARK, ''));
		expect(await v.coverage()).toMatchObject({ total: 4, apart: '' });
	});

	it('says so when it cannot record that a control left', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		const note = v.read(v.note('AC-1'));
		const block = (frontmatter(note) as any)._crosswalker;
		const inline = note.replace(/^_crosswalker:\n(?: .*\n)+/m, `_crosswalker: ${JSON.stringify(block)}\n`);
		v.write(v.note('AC-1'), inline);
		const result = await v.refresh(entry, without('AC-1'));
		expect(v.read(v.note('AC-1'))).toBe(inline);
		expect(result.conflicts).toEqual([expect.objectContaining({ code: 'removed-mark-not-written', detail: expect.stringContaining('still counts') })]);
		expect(result.leftControls![0].doubt).toBe('unrecorded');
		expect(leftControlsIntro(result.leftControls!).guidance).not.toContain('recorded');
		expect(removedControlsText(result.leftControls!)).toBeNull();
	});

	it('never fails an import over this record, and never takes a control out without it', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		v.failWrite = v.note('AC-1');
		const result = await v.refresh(entry, without('AC-1'));
		expect(result).toMatchObject({ success: true, conflicts: [{ path: v.note('AC-1'), code: 'removed-mark-not-written' }] });
		expect(result.leftControls![0].doubt).toBe('unrecorded');
		expect(leftControlsIntro(result.leftControls!).guidance).not.toContain('recorded');
	});
});

/**
 * An absence is evidence only while every record the source holds was named. Each
 * case drops a record in a different place, and first shows what is still provable.
 */
describe('records the source holds and the import gives no note', () => {
	type Level = Record<string, unknown>;
	const nested = (...nest: Level[]): Recipe => ({
		recipe: 'mine',
		source: { ontology: 'mine', levels: nest.map((level) => level.level), nest },
		target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] },
	} as unknown as Recipe);
	const CONTROL: Level = { level: 'control', id: '{id}' };
	const PART: Level = { level: 'part', id: '{id}' };
	const joined = (where?: string, part: Level = PART): Recipe => nested(
		{ ...CONTROL, children: { sheet: 'Parts', ...(where ? { where } : {}) } }, { ...part, parent_key: 'control' });
	const parts = (...rows: Row[]) => ({ kind: 'workbook' as const, sheetNames: ['Parts'], readSheet: async () => rows });
	const part = (id: string, status = 'active', control = 'C1') => ({ id, control, status });
	const C1 = [{ id: 'C1' }];
	const left = (result: GenerationResult) => ({
		gone: (result.leftControls ?? []).map((control) => control.doubt ? `${control.curie} ${control.doubt}` : control.curie),
		leftOut: (result.otherLeft?.leftOut ?? []).map((control) => control.curie),
	});

	async function start(rows: Row[], use: Recipe, container?: SourceContainer) {
		const v = vault();
		const first = await v.refresh('recipe', rows, { recipe: use, set: 'new', container });
		expect(first.errors).toEqual([]);
		return { v, again: (next: Row[], recipe: Recipe, container?: SourceContainer) => v.refresh('recipe', next, { recipe, set: first.importSetId, container }) };
	}

	it('names a joined child that children.where drops, and one that comes back behind it', async () => {
		const all = [part('P1'), part('P2'), part('P3')];
		const { v, again } = await start(C1, joined(), parts(...all));
		const filtered = await again(C1, joined("status = 'active'"), parts(part('P1'), part('P2', 'draft')));
		expect(left(filtered)).toEqual({ gone: ['mine:P3'], leftOut: ['mine:P2'] });
		expect(v.marked()).toEqual(['Set/P3.md']);
		await again(C1, joined("status = 'active'"), parts(part('P1'), part('P2', 'draft'), part('P3', 'draft')));
		expect(v.marked()).toEqual([]);
	});

	it('names everything below a dropped record, by its place where that is its identity', async () => {
		const deep = (where?: string) => nested(
			{ ...CONTROL, children: { sheet: 'Parts', ...(where ? { where } : {}) } },
			{ ...PART, parent_key: 'control', identity: 'path', children: 'points', leaf: 'none' }, { level: 'point', id: '{id}', identity: 'path' });
		const rows = [{ ...part('P1'), points: [{ id: 'a' }] }, { ...part('P2', 'draft'), points: [{ id: 'b' }] }];
		const { v, again } = await start(C1, deep(), parts(...rows));
		const filtered = await again(C1, deep("status = 'active'"), parts(...rows));
		expect(left(filtered)).toMatchObject({ gone: [] });
		expect(filtered.otherLeft!.leftOut).toHaveLength(1);
		expect(v.marked()).toEqual([]);
	});

	it('names a child whose parent is not there when its ID is enough, and clears its mark', async () => {
		const { v, again } = await start(C1, joined(), parts(part('P1'), part('P2'), part('P3')));
		await again(C1, joined(), parts(part('P1'), part('P3')));
		expect(v.marked()).toEqual(['Set/P2.md']);
		const back = await again(C1, joined(), parts(part('P1'), part('P2', 'active', 'C9')));
		expect(left(back)).toEqual({ gone: ['mine:P3'], leftOut: ['mine:P2'] });
		expect(v.marked()).toEqual(['Set/P3.md']);
	});

	it('claims nothing while a child could be any of them, not even about one an earlier refresh took out', async () => {
		const byPath = joined(undefined, { ...PART, identity: 'path' });
		const { v, again } = await start(C1, byPath, parts(part('P1'), part('P2'), part('P3')));
		await again(C1, byPath, parts(part('P1'), part('P3')));
		const [taken] = v.marked();
		const unclear = await again(C1, byPath, parts(part('P1'), part('P2', 'active', 'C9')));
		expect(unclear.orphansChecked).toBe(true);
		expect(v.marked()).toEqual([taken]);
		expect(unclear.leftControls!.map((control) => control.doubt).sort()).toEqual(['earlier', 'unmatched']);
		const { heading, guidance } = leftControlsIntro(unclear.leftControls!);
		expect(heading).toBe('Controls that may have left the source');
		expect(guidance).not.toContain('recorded');
		expect(guidance).toContain('This import could not match every record in your file to a control');
		expect(leftControlDoubtText(unclear.leftControls!.find((control) => control.doubt === 'earlier')!)).toContain('could not tell whether it is back');
	});

	it('keeps a control that a recipe now shows inside its parent note', async () => {
		const inline = (leaf?: 'section') => ({ ...nested({ ...CONTROL, children: 'parts' }, { ...PART, ...(leaf ? { leaf } : {}) }),
			...(leaf ? { target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }, { level: 'part', mechanism: 'heading', level_depth: 2, template: '{id}' }] } } : {}) } as Recipe);
		const { v, again } = await start([{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], inline());
		expect(left(await again([{ id: 'C1', parts: [{ id: 'P1' }] }], inline('section')))).toEqual({ gone: ['mine:P2'], leftOut: ['mine:P1'] });
		expect(v.marked()).toEqual(['Set/P2.md']);
	});

	it.each<[string, Row[], Recipe | null]>([
		['a list holds a bare value instead of a record', [{ id: 'C1', parts: [{ id: 'P1' }, 'P2'] }], null],
		['the list is a bare value', [{ id: 'C1', parts: 'P1, P2' }], null],
		['the field with the list has another name now', [{ id: 'C1', statements: [{ id: 'P1' }, { id: 'P2' }] }], null],
		['the recipe no longer reads that level', [{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], nested(CONTROL)],
		['the recipe reads no levels at all', [{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], recipeWithoutLevels()],
		['the recipe names that level another way', [{ id: 'C1', parts: [{ id: 'P1', code: 'X1' }] }], { ...nested({ ...CONTROL, children: 'parts' }, { ...PART, id: '{code}' }), target: { layout: [{ level: 'control', mechanism: 'file', template: '{code|optional}{id}.md' }] } } as Recipe],
	])('takes nothing out when %s', async (_case, rows, use) => {
		const both = nested({ ...CONTROL, children: 'parts' }, PART);
		const { v, again } = await start([{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], both);
		const result = await again(rows, use ?? both);
		expect(result).toMatchObject({ errors: [], orphansChecked: true });
		expect(result.leftControls!.length).toBeGreaterThan(0);
		expect(result.leftControls!.every((control) => control.doubt === 'unmatched')).toBe(true);
		expect(v.marked()).toEqual([]);
	});

	it('still takes out a whole level that is really gone', async () => {
		const both = nested({ ...CONTROL, children: 'parts' }, PART);
		const { v, again } = await start([{ id: 'C1', parts: [{ id: 'P1' }] }], both);
		await again([{ id: 'C1', parts: [] }], both);
		expect(v.marked()).toEqual(['Set/P1.md']);
	});

	it('names a filtered row by the field a join gives it, and never by its position', async () => {
		const v = vault();
		const rows = [1, 2, 3].map((n) => ({ ref: `r${n}`, title: `Rule ${n}`, keep: 'yes' }));
		const extra = { kind: 'workbook' as const, sheetNames: ['Extra'], readSheet: async () => [1, 2, 3].map((n) => ({ key: `r${n}`, ext_id: `EXT-${n}` })) };
		const use = (where?: string): Recipe => ({ ...recipe(where), source: { ontology: 'mine', levels: ['control'], ...(where ? { where } : {}),
			joins: { extra: { from: { sheet: 'Extra' }, on: { primary: 'ref', secondary: 'key' }, cardinality: 'one' } } },
		target: { layout: [{ level: 'control', mechanism: 'file', template: '{extra.ext_id}.md' }] } } as unknown as Recipe);
		const run = (next: Row[], where?: string, container = extra) => v.refresh('wizard', next, { recipe: use(where), container, template: '{extra.ext_id}.md' });
		expect((await run(rows)).created).toEqual([1, 2, 3].map((n) => `Set/EXT-${n}.md`));
		// EXT-2 is filtered out. EXT-3 is really gone.
		expect(left(await run([rows[0], { ...rows[1], keep: 'no' }], "keep = 'yes'"))).toEqual({ gone: ['mine:EXT-3'], leftOut: ['mine:EXT-2'] });
		expect(v.marked()).toEqual(['Set/EXT-3.md']);
		// Nothing joins to this row any more, so it could be either of the others.
		const unnamed = await run([rows[0], { ref: 'r9', title: 'Rule 9', keep: 'no' }], "keep = 'yes'");
		expect(left(unnamed).gone).toEqual(['mine:EXT-2 unmatched', 'mine:EXT-3 earlier']);
		expect(v.marked()).toEqual(['Set/EXT-3.md']);
	});

	it('does not trust a name the recipe would have given differently before', async () => {
		const v = vault();
		const rows = ['One', 'Two', 'Three'].map((title, i) => ({ title, ref: `r${i + 1}`, keep: 'yes' }));
		const named = (field: string, where?: string): Recipe => ({ ...recipe(where), target: { layout: [{ level: 'control', mechanism: 'file', template: `{${field}}.md` }] } } as Recipe);
		await v.refresh('wizard', rows, { recipe: named('title'), template: '{title}.md' });
		const result = await v.refresh('wizard', [rows[0], { ...rows[1], keep: 'no' }], { recipe: named('ref', "keep = 'yes'"), template: '{ref}.md' });
		expect(result.leftControls!.every((control) => control.doubt === 'unmatched')).toBe(true);
		expect(v.marked()).toEqual([]);
	});

	it.each<Entry>(['wizard', 'recipe'])('proves nothing from a row known only by its position (%s)', async (entry) => {
		const v = vault();
		const use = { ...recipe(), target: { layout: [{ level: 'control', mechanism: 'file', template: '{note}.md' }] } } as Recipe;
		const row = (code: string, note: string) => ({ ...(code ? { code } : {}), note });
		await v.refresh(entry, [row('A', 'a'), row('B', 'b')], { recipe: use, template: '{code}.md' });
		const result = await v.refresh(entry, [row('A', 'a'), row('', 'c')], { recipe: use, template: '{code}.md' });
		expect([result.errors, result.leftControls]).toEqual([[], [expect.objectContaining({ curie: 'mine:B', doubt: 'unmatched' })]]);
		expect(v.marked()).toEqual([]);
	});

	it.each([['a comma-separated file', 'id,title\nAC-1,One\nAC-2,"Two\nAC-3,Three\n'], ['a streamed one', 'id,title\nAC-1,One\nAC-2,"Two\nAC-3,Three\n'], ['a list of records', '[{"id":"AC-1"},"AC-2"]']])('notices what the parser could not read in %s', async (name, text) => {
		const file = new File([text], 'list');
		const data = name === 'a list of records' ? await parseJSONFile(file) : name === 'a streamed one' ? streamOf(file) : await parseCSVFile(file);
		const rows: Row[] = [];
		for await (const row of data.rows as AsyncIterable<Row>) rows.push(row);
		expect(data.unreadable?.length).toBeGreaterThan(0);
		const v = vault();
		await v.refresh('recipe', LIST);
		const result = await v.refresh('recipe', rows.map((row) => ({ ...LIST[0], ...row })), { unreadable: data.unreadable });
		expect(result).toMatchObject({ errors: [], orphansChecked: true });
		expect(result.leftControls!.every((control) => control.doubt === 'unmatched')).toBe(true);
		expect(v.marked()).toEqual([]);
	});
});

/** PapaParse reads text here, because its file reader needs a browser. */
function streamOf(file: File): ParsedData {
	const papa = require('papaparse'); // eslint-disable-line @typescript-eslint/no-var-requires
	const parse = papa.parse;
	const spy = jest.spyOn(papa, 'parse').mockImplementation((_file: unknown, config: unknown) => { void file.text().then((text) => parse(text, config)); return undefined; });
	const data = parseCSVFileStream(file);
	spy.mockRestore();
	return data;
}

function recipeWithoutLevels(): Recipe {
	return { recipe: 'mine', source: { ontology: 'mine', levels: ['control'] }, target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] } } as Recipe;
}

describe('the mark itself', () => {
	const note = '---\ntitle: "A"\n_crosswalker:\n  spec_version: "x"\n  import_set:\n    id: "iset-abc123"\nafter: 1\n---\n\nText\n';

	it.each([['line feeds', note], ['Windows line endings', note.replace(/\n/g, '\r\n')], ['the block last', note.replace('after: 1\n', '')]])('goes on and off without touching another byte, with %s', (_name, text) => {
		const marked = withRemovedMark(text, true)!;
		expect(isRemovedFromSource(frontmatter(marked))).toBe(true);
		expect(marked.length - text.length).toBe(MARK.length + (text.includes('\r') ? 1 : 0));
		expect(withRemovedMark(marked, false)).toBe(text);
		// Wherever another tool moved it.
		const moved = marked.replace(/  removed_from_source: true(\r?\n)/, '').replace(/(    id: "iset-abc123")(\r?\n)/, '$1$2  removed_from_source: true$2');
		expect(withRemovedMark(moved, false)).toBe(text);
	});

	it.each([
		['a comment after the key', note.replace('_crosswalker:', '_crosswalker: # managed')],
		['a comment line first', note.replace('_crosswalker:\n', '_crosswalker:\n  # managed\n')],
		['a comment line at the margin', note.replace('_crosswalker:\n', '_crosswalker:\n# managed\n')],
		['blank lines', note.replace('_crosswalker:\n', '_crosswalker:\n\n   \n')],
		['comments and blank lines between', note.replace('  import_set:', '\n  # mine\n\n  import_set:')],
		['a quoted key', note.replace('_crosswalker:', '"_crosswalker":')],
		['a byte order mark', `\uFEFF${note}`],
	])('works around %s', (_name, text) => {
		const marked = withRemovedMark(text, true)!;
		expect(isRemovedFromSource(frontmatter(marked.replace('\uFEFF', '')))).toBe(true);
		expect(marked.length - text.length).toBe(MARK.length);
		expect(withRemovedMark(marked, false)).toBe(text);
		// The mark last in the block, below everything a person put there.
		expect(withRemovedMark(marked.replace(MARK, '').replace('    id: "iset-abc123"\n', `    id: "iset-abc123"\n${MARK}`), false)).toBe(text);
	});

	it('keeps a byte order mark that Obsidian does not show', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.write(v.note('AC-1'), `\uFEFF${v.read(v.note('AC-1'))}`);
		const before = v.read(v.note('AC-1'));
		v.unindexed.push(v.note('AC-1'));
		await v.refresh('recipe', without('AC-1'));
		expect(v.read(v.note('AC-1'))).toBe(before.replace('_crosswalker:\n', `_crosswalker:\n${MARK}`));
	});

	it('refuses a block it cannot edit by one line', () => {
		expect(withRemovedMark('---\n_crosswalker: {spec_version: x}\n---\n', true)).toBeNull();
		expect(withRemovedMark('---\ntitle: A\n---\n', true)).toBeNull();
	});

	it('counts only when it is exactly true', () => {
		for (const value of ['yes', 'false', '1', '"true"', 'null']) {
			expect(isRemovedFromSource(frontmatter(note.replace('  spec_version', `  removed_from_source: ${value}\n  spec_version`)))).toBe(false);
		}
	});
});

describe('every other place that counts or offers controls', () => {
	it('agrees with the coverage report', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.approve('AC-1');
		await v.refresh('recipe', without('AC-1'));
		const { db } = await v.coverage();
		const deps = { app: v.app, openTier2: async () => ({ db }), refreshForReport: async () => ({ success: true }) } as any;
		expect((await listEvidenceControls(deps) as any).controls.map((control: { id: string }) => control.id)).toEqual(['mine:AC-2', 'mine:AC-3', 'mine:AC-4']);
		expect((await readControlEvidence(deps, 'mine:AC-1') as any).message).toMatch(/^mine:AC-1 is no longer in its source, so it has no coverage/);
		expect(discoverInstalledFrameworks(v.app)).toMatchObject({ frameworks: [{ noteCount: 4, removedCount: 1 }] });
		expect(await loadUnmappedFrameworkReport(v.app)).toMatchObject([{ total: 3, unmapped: [{ id: 'mine:AC-2' }, { id: 'mine:AC-3' }, { id: 'mine:AC-4' }] }]);

		const scan = await scanControlCandidates(v.app);
		expect(scan.controls.map((control) => control.curie)).toEqual(['mine:AC-2', 'mine:AC-3', 'mine:AC-4']);
		expect(scan.removed).toEqual(['Set/AC-1.md']);
		const modal = new EvidenceLinkModal({ app: v.app, folder: 'Links', initialControlPath: 'Set/AC-1.md' }) as any;
		const said = jest.spyOn(modal.contentEl, 'createEl');
		await modal.loadControls();
		expect(said.mock.calls.map((call: any) => call[1]?.text).join(' ')).toContain('(Set/AC-1.md) is no longer in its source, so evidence linked to it would not count');
		// Offering the first control instead would attach the document to the wrong one.
		expect(modal.control).toBeNull();
	});

	it('still names the replacement a person recorded for a control that left', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.approve('AC-1');
		await v.refresh('recipe', without('AC-1'));
		const { db } = await v.coverage();
		db.exec(`INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash) VALUES ('mine:AC-1', 'superseded_by', 'mine:AC-2', 'Lineage.md', 'h')`);
		const excluded = await diagnoseExcludedJunctions(db);
		expect(excluded).toMatchObject([{ vault_path: 'Links/AC-1.md', reason: 'subject-superseded' }]);
		expect(await listSupersededSubjects(db, excluded)).toMatchObject([{ subject_curie: 'mine:AC-1', successors: [{ curie: 'mine:AC-2' }] }]);
		expect(await listRemovedControls(db, 'mine')).toMatchObject([{ curie: 'mine:AC-1', links: [{ vault_path: 'Links/AC-1.md' }] }]);
	});

	it('never calls a change to a control that left something to review or dismiss', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.approve('AC-1', 'AC-2');
		// Approved against other text, and only housekeeping moved since.
		const { _crosswalker: { review_groups: groups } } = frontmatter(v.read(v.note('AC-1'))) as any;
		for (const id of ['AC-1', 'AC-2']) {
			const own = (frontmatter(v.read(v.note(id))) as any)._crosswalker.review_groups ?? groups;
			v.write(`Links/${id}.md`, v.read(`Links/${id}.md`).replace(/  review_cid: .*\n/, `  review_cid: sha256-${'0'.repeat(64)}\n  review_groups:\n    wording: ${own.wording}\n    scope: ${own.scope}\n    housekeeping: sha256-${'1'.repeat(64)}\n`));
		}
		await v.refresh('recipe', without('AC-1'));
		const { db } = await v.coverage();
		db.exec(`INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash) VALUES ('mine:AC-1', 'superseded_by', 'mine:AC-3', 'Lineage.md', 'h')`);
		const file = await writeEvidenceReport({ app: v.app, openTier2: async () => ({ db }), reportFolder: 'Reports' }, 'mine');
		const text = v.read(file);
		expect(text).toContain('### Housekeeping changes (1)');
		expect(text.split('### Wording changes')[1].split('### Other reasons')[0]).not.toContain('Links/AC-1.md');
		expect(text).toContain('| [[Links/AC-1.md]] | `subject-superseded` |');
		expect(await resolveHousekeepingRebaselineCandidates(db, ['Links/AC-2.md'])).toHaveLength(1);
		await expect(resolveHousekeepingRebaselineCandidates(db, ['Links/AC-1.md'])).rejects.toThrow('no longer in its source');
	});

	it('lists evidence links with a control that left, and no other kind', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.approve('AC-1');
		v.write('Links/related.md', v.read('Links/AC-1.md').replace('has_evidence', 'related_to').replace('jn-AC-1', 'jn-related'));
		await v.refresh('recipe', without('AC-1'));
		const { apart } = await v.coverage();
		expect(apart).toContain('[[Links/AC-1.md]]');
		expect(apart).not.toContain('related.md');
	});

	it('says why a total is zero when every control left', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		for (const row of LIST) v.write(v.note(row.id as string), withRemovedMark(v.read(v.note(row.id as string)), true)!);
		const { text, total } = await v.coverage();
		expect(total).toBe(0);
		expect(text).toContain('Every control imported under this name has left its source, so there is nothing to cover.');
		expect(text).toContain('There are no controls to check.');
		expect(text).not.toContain('Every control has at least one valid evidence link.');
	});
});
