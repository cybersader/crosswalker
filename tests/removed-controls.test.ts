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
import { removedControlsText } from '../src/generation/left-controls';
import { isRemovedFromSource, withRemovedMark } from '../src/generation/removed-controls';
import type { Recipe } from '../src/render';
import { applyMigrations } from '../src/tier2/migrations';
import { diagnoseExcludedJunctions, listRemovedControls, listSupersededSubjects } from '../src/tier2/evidence-coverage';
import { projectFromTier1 } from '../src/tier2/projector';
import type { ParsedData, SourceContainer } from '../src/types/config';
import { validateTier1Frontmatter } from '../src/validation/validator';
import { EvidenceLinkModal, scanControlCandidates } from '../src/views/evidence-link-modal';
import { listEvidenceControls, readControlEvidence, writeEvidenceReport } from '../src/views/evidence-report-command';
import { discoverInstalledFrameworks } from '../src/discovery/installed-frameworks';
import { loadUnmappedFrameworkReport } from '../src/views/unmapped-framework-report';
import { tempDir } from './cli/helpers';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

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
			const process = app.vault.process;
			app.vault.process = (file: { path: string }, edit: (text: string) => string) => file.path === v.failWrite ? Promise.reject(new Error('disk full')) : process(file, edit);
			return app;
		},
		read: (file: string) => fs.readFileSync(at(file), 'utf8'),
		write: (file: string, text: string) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); },
		note: (id: string, base = 'Set') => `${base}/${id}.md`,
		marked: () => (v.app.vault.getMarkdownFiles() as { path: string }[]).map((file) => file.path).filter((file) => v.read(file).includes(MARK)).sort(),
		async refresh(entry: Entry, rows: Row[], opts: { where?: string; mode?: 'skip' | 'replace' | 'error'; set?: string; base?: string; recipe?: Recipe; container?: SourceContainer } = {}): Promise<GenerationResult> {
			const data: ParsedData = { columns: Object.keys(rows[0]), rows: rows.map((row) => ({ ...row })), rowCount: rows.length, ...(opts.container ? { container: opts.container } : {}) };
			const shared = { basePath: opts.base ?? 'Set', importSet: opts.set === 'new' ? 'new' as const : { id: opts.set ?? SET }, overwriteMode: opts.mode ?? 'replace' as const, createFolders: true };
			const use = opts.recipe ?? recipe(opts.where);
			return entry === 'recipe' ? generateFromRecipe(v.app, data, use, shared)
				: generateNotes(v.app, data, { name: 'mine', mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{id}.md', sanitize: true } } }, { ...shared, recipeOverride: use });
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
		expect(dropped.leftControls![0].stillCounts).toBeUndefined();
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
		expect(refused.conflicts).toEqual([expect.objectContaining({ path: v.note('AC-1') })]);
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
		expect(result.leftControls![0].stillCounts).toBe(true);
		expect(removedControlsText(result.leftControls!)).toBeNull();
	});

	it('never fails an import over this record, and never takes a control out without it', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		v.failWrite = v.note('AC-1');
		const result = await v.refresh(entry, without('AC-1'));
		expect(result).toMatchObject({ success: true, conflicts: [{ path: v.note('AC-1'), code: 'removed-mark-not-written' }] });
		expect(result.leftControls![0].stillCounts).toBe(true);
	});
});

it('keeps a control that a recipe now shows inside its parent note', async () => {
	const nested = (leaf?: 'section'): Recipe => ({
		recipe: 'mine',
		source: { ontology: 'mine', levels: ['control', 'part'], nest: [{ level: 'control', id: '{id}', children: 'parts' }, { level: 'part', id: '{id}', ...(leaf ? { leaf } : {}) }] },
		target: { layout: leaf
			? [{ level: 'control', mechanism: 'file', template: '{id}.md' }, { level: 'part', mechanism: 'heading', level_depth: 2, template: '{id}' }]
			: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] },
	} as Recipe);
	const v = vault();
	const rows = [{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }];
	const first = await v.refresh('recipe', rows, { recipe: nested(), set: 'new' });
	expect([first.errors, first.created.length]).toEqual([[], 3]);
	const folded = await v.refresh('recipe', [{ id: 'C1', parts: [{ id: 'P1' }] }], { recipe: nested('section'), set: first.importSetId });
	// P1 is a section now. P2 left the source.
	expect(v.marked()).toEqual(['Set/P2.md']);
	expect(folded.leftControls!.map((control) => control.curie)).toEqual(['mine:P2']);
	expect(folded.otherLeft!.leftOut!.map((control) => control.curie)).toEqual(['mine:P1']);
});

it('takes nothing out while the source holds a record it cannot place', async () => {
	const parts = (rows: Row[]) => ({ kind: 'workbook' as const, sheetNames: ['Parts'], readSheet: async () => rows });
	const nested = {
		recipe: 'mine',
		source: { ontology: 'mine', levels: ['control', 'part'], nest: [{ level: 'control', id: '{id}', children: { sheet: 'Parts' } }, { level: 'part', id: '{id}', parent_key: 'control' }] },
		target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] },
	} as unknown as Recipe;
	const all = [{ id: 'P1', control: 'C1' }, { id: 'P2', control: 'C1' }, { id: 'P3', control: 'C1' }];
	const v = vault();
	const first = await v.refresh('recipe', [{ id: 'C1' }], { recipe: nested, set: 'new', container: parts(all) });
	expect([first.errors, first.created.length]).toEqual([[], 4]);
	// P2 names a control that is not there, so nobody can say what else is missing.
	const unclear = await v.refresh('recipe', [{ id: 'C1' }], { recipe: nested, set: first.importSetId, container: parts([all[0], { id: 'P2', control: 'C9' }]) });
	expect(unclear.orphansChecked).toBe(true);
	expect(v.marked()).toEqual([]);
	expect(unclear.leftControls!.map((control) => [control.curie, control.stillCounts])).toEqual([['mine:P2', true], ['mine:P3', true]]);
	const clear = await v.refresh('recipe', [{ id: 'C1' }], { recipe: nested, set: first.importSetId, container: parts(all.slice(0, 2)) });
	expect(clear.leftControls!.map((control) => control.curie)).toEqual(['mine:P3']);
	expect(v.marked()).toEqual(['Set/P3.md']);
});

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
