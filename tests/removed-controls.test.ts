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
import { runCli } from '../cli/crosswalker';
import { createFsApp } from '../cli/fs-app';
import { generateFromRecipe, generateNotes, type GenerationResult } from '../src/generation/generation-engine';
import { approvalChangeLines, withdrawnControlsText } from '../src/generation/approval-changes';
import { leftControlDoubtText, leftControlsIntro, removedControlsText } from '../src/generation/left-controls';
import { conflictCountText, conflictLine } from '../src/generation/managed-body';
import { isRemovedFromSource, isWithdrawnInSource, withRemovedMark } from '../src/generation/removed-controls';
import type { Recipe } from '../src/render';
import { applyMigrations } from '../src/tier2/migrations';
import { diagnoseExcludedJunctions, listControlsOutsideTotal, listSupersededSubjects } from '../src/tier2/evidence-coverage';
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
import { captureIo, installByteFile, tempDir } from './cli/helpers';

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
			const write = app.vault.adapter.write;
			app.vault.adapter.write = (file: string, text: string) => file === v.failWrite ? Promise.reject(new Error('disk full')) : write(file, text);
			const process = app.vault.process;
			app.vault.process = (file: { path: string }, edit: (text: string) => string) => file.path === v.failWrite ? Promise.reject(new Error('disk full')) : process(file, edit);
			return app;
		},
		read: (file: string) => fs.readFileSync(at(file), 'utf8'),
		write: (file: string, text: string) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), text); },
		note: (id: string, base = 'Set') => `${base}/${id}.md`,
		marked: () => (v.app.vault.getMarkdownFiles() as { path: string }[]).map((file) => file.path).filter((file) => v.read(file).includes(MARK)).sort(),
		async refresh(entry: Entry, rows: Row[], opts: { where?: string; mode?: 'skip' | 'replace' | 'error'; set?: string; base?: string; recipe?: Recipe; container?: SourceContainer; template?: string; data?: ParsedData; onProgress?: (current: number, total: number, message: string) => void } = {}): Promise<GenerationResult> {
			const data: ParsedData = opts.data ?? { columns: Object.keys(rows[0] ?? LIST[0]), rows: rows.map((row) => ({ ...row })), rowCount: rows.length, ...(opts.container ? { container: opts.container } : {}) };
			const shared = { onProgress: opts.onProgress, basePath: opts.base ?? 'Set', importSet: opts.set === 'new' ? 'new' as const : { id: opts.set ?? SET }, overwriteMode: opts.mode ?? 'replace' as const, createFolders: true };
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

const INCOMPLETE = 'Controls no longer in the source may still be counted.';

it('carries a failed cw import into a later report even without run history', async () => {
	const v = vault();
	const source = path.join(tempDir('controls-source'), 'mine.csv');
	const run = async (numbers: number[], ...flags: string[]) => {
		fs.writeFileSync(source, ['Control ID,Control Name,Description', ...numbers.map(n => `AC-${n},${TITLES[n - 1]},Review this each month and keep a record for the next audit.`)].join('\n'));
		const io = captureIo();
		const code = await runCli(['import', '--vault', v.root, '--source', source, ...flags], io.io);
		return { code, out: io.out.join('\n'), err: io.err.join('\n') };
	};
	const first = await run([1, 2, 3], '--ontology', 'mine', '--destination', 'Set');
	expect(first).toMatchObject({ code: 0 });
	const set = /Set id: (iset-[a-z0-9]+)/.exec(first.out)![1];
	expect(await run([2, 3, 3], '--set', set)).toMatchObject({ code: 1, err: expect.stringContaining('Missing controls were not checked') });
	fs.renameSync(path.join(v.root, '_crosswalker/executions'), path.join(v.root, 'Archived runs'));
	expect((await v.coverage()).text).toContain(INCOMPLETE);
	expect(await run([2, 3], '--set', set)).toMatchObject({ code: 0 });
	expect((await v.coverage()).text).not.toContain(INCOMPLETE);
});

it('names the sets behind one framework and clears only the one that finished checking', async () => {
	const v = vault();
	const a = { base: 'North/List' };
	const b = { base: 'South/List', set: 'iset-def123' };
	await v.refresh('recipe', LIST.slice(0, 2), a);
	await v.refresh('recipe', LIST.slice(2), b);
	await v.refresh('recipe', [LIST[0], LIST[0]], a);
	await v.refresh('recipe', [LIST[2]], b);
	const report = await v.coverage();
	expect(report.total).toBe(3);
	const intro = report.text.split('## Summary')[0];
	expect(intro).toContain('This report combines 2 import sets.');
	expect(intro).toContain('North/List: 2 controls');
	expect(intro).toContain('South/List: 1 control');
	expect(intro).toContain('last recorded refresh of North/List');
	expect(intro).not.toContain('iset-');
	await v.refresh('recipe', [LIST[0]], a);
	expect((await v.coverage()).text).not.toContain(INCOMPLETE);
});

describe.each<Entry>(['wizard', 'recipe'])('a refresh through the %s entry point', (entry) => {
	it.each(['empty', 'unclosed quote', 'changed IDs', 'refused mark', 'composite name'])('keeps the warning after a successful row pass with %s', async (cause) => {
		const v = vault();
		const use = recipe();
		const template = cause === 'composite name' ? '{id}-{level}.md' : '{id}.md';
		use.target.layout[0].template = template;
		const opts = { recipe: use, template };
		await v.refresh(entry, LIST, opts);
		await v.refresh(entry, [LIST[1], LIST[1]], opts);
		if (cause === 'refused mark') v.failWrite = v.note('AC-1');
		const data = cause === 'unclosed quote' ? await parseCSVFile(new File(['id,title,text,level\nAC-2,Two,Text,basic\nAC-3,Three,Text,"basic\nAC-4,Four,Text,basic\n'], 'list.csv')) : undefined;
		const rows = cause === 'empty' ? [] : cause === 'changed IDs' ? LIST.slice(0, 2).map(row => ({ ...row, id: `BR-${row.id}` })) : without('AC-1');
		const result = await v.refresh(entry, rows, { ...opts, data });
		expect(result).toMatchObject({ orphansChecked: true, errors: [] });
		const doubt = cause === 'unclosed quote' ? 'unreadable' : cause === 'refused mark' ? 'unrecorded' : 'unproven';
		expect(result.leftControls?.[0].doubt).toBe(doubt);
		const report = await v.coverage();
		expect(report.total).toBe(cause === 'changed IDs' ? 6 : 4);
		const intro = report.text.split('## Summary')[0];
		expect(intro).toContain('The control total may be inaccurate');
		if (cause === 'empty') expect(intro).toContain('found no rows');
		if (cause === 'unclosed quote') expect(intro).toContain('could not read the whole source');
		else if (cause === 'refused mark') expect(intro).toContain('could not update');
		else expect(intro).toContain(cause === 'composite name' ? '1 control still counted' : '4 controls still counted');
		v.failWrite = '';
		if (cause !== 'changed IDs') {
			await v.refresh(entry, LIST, opts);
			expect((await v.coverage()).text).not.toContain('The control total may be inaccurate');
		}
	});

	it.each(['import', 'refresh', 'callback', 'save failure'])('records interrupted writes without hiding the original error (%s)', async (cause) => {
		const v = vault();
		if (cause !== 'import') await v.refresh(entry, LIST);
		if (cause === 'save failure') v.failWrite = `_crosswalker/import-sets/${SET}/source-columns.json`;
		const fail = () => { throw new Error('EIO interrupted'); };
		const rows = Array.from({ length: 12 }, (_, i) => ({ ...LIST[0], id: `BR-${i}` }));
		const data = { columns: Object.keys(LIST[0]), rows: (async function* () { yield rows[0]; yield rows[1]; fail(); })(), rowCount: -1 };
		const run = v.refresh(entry, rows, cause === 'callback' ? { onProgress: current => { if (current === 10) fail(); } } : { data });
		if (entry === 'recipe') await expect(run).rejects.toThrow('EIO interrupted');
		else {
			const result = await run;
			expect(result.errors[0].message).toContain('EIO interrupted');
			if (cause === 'save failure') expect(result.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('could not save the source check') })]));
		}
		if (cause === 'save failure') return;
		const report = await v.coverage();
		expect(report.total).toBeGreaterThan(cause === 'import' ? 0 : 4);
		expect(report.text).toContain(cause === 'import' ? 'Some controls may be missing' : INCOMPLETE);
	});

	it('warns on an unreadable first file even when every parsed row produced a note', async () => {
		const v = vault();
		const data = await parseCSVFile(new File(['id,title,text,level\nAC-1,One,Text,"basic\nAC-2,Two,Text,basic\n'], 'list.csv'));
		const result = await v.refresh(entry, [], { data });
		expect(result).toMatchObject({ orphansChecked: true, errors: [] });
		const report = await v.coverage();
		expect(report.total).toBe(1);
		expect(report.text).toContain('could not read the whole source');
		expect(report.text).toContain('Some controls may be missing');
		expect(report.text).not.toContain(INCOMPLETE);
	});

	it('does not undo a settled check if the final notification throws', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		await v.refresh(entry, [LIST[1], LIST[1]]);
		const run = v.refresh(entry, without('AC-1'), { onProgress: (_, __, message) => {
			if (message === 'Complete') throw new Error('notification failed');
		} });
		if (entry === 'recipe') await expect(run).rejects.toThrow('notification failed');
		else expect((await run).errors[0].message).toContain('notification failed');
		const report = await v.coverage();
		expect(report.total).toBe(3);
		expect(report.text).not.toContain('The control total may be inaccurate');
	});

	it('keeps both uncertainties across incomplete retries', async () => {
		const v = vault();
		await v.refresh(entry, [LIST[0], LIST[0]]);
		for (const row of LIST.slice(1, 3)) {
			await v.refresh(entry, [LIST[0], LIST[0], row]);
			const report = await v.coverage();
			expect(report.text).toContain(INCOMPLETE);
			expect(report.text).toContain('Some controls may be missing');
		}
		await v.refresh(entry, LIST);
		expect((await v.coverage()).text).not.toContain('The control total may be inaccurate');
	});

	it('explains controls with no recorded import beside a named set', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		const path = v.note('AC-1');
		v.write(path, v.read(path).replace(/^  import_set:\n(?:    .*\n)+/m, ''));
		const intro = (await v.coverage()).text.split('## Summary')[0];
		expect(intro).toContain('No recorded import set: 1 control');
		expect(intro).toContain('Set: 3 controls');
		expect(intro).not.toContain('2 import sets');
	});

	it('reserves real folder names before numbering duplicate set names', async () => {
		const v = vault();
		for (const [i, base] of ['Team', 'Team (2)', 'Team'].entries()) await v.refresh(entry, [LIST[i]], { set: 'new', base });
		const intro = (await v.coverage()).text.split('## Summary')[0];
		for (const name of ['Team', 'Team (2)', 'Team (3)']) expect(intro).toContain(`${name}: 1 control`);
	});

	it('warns about a partial first import without implying any controls left', async () => {
		const v = vault();
		const result = await v.refresh(entry, [LIST[0], LIST[0]], { set: 'new' });
		expect(result.orphansChecked).toBe(false);
		const report = await v.coverage();
		expect(report.text).toContain('Some controls may be missing from the total.');
		expect(report.text).not.toContain(INCOMPLETE);
		await v.refresh(entry, LIST, { set: result.importSetId });
		expect((await v.coverage()).text).not.toContain('Some controls may be missing');
	});

	it('records an unchecked refresh even when every row fails and clears it on a complete pass', async () => {
		const v = vault();
		await v.refresh(entry, LIST);
		expect((await v.coverage()).text).not.toContain(INCOMPLETE);
		const failed = await v.refresh(entry, without('AC-1'), { mode: 'error' });
		expect(failed).toMatchObject({ orphansChecked: false, created: [], updated: [] });
		const report = await v.coverage();
		expect(report.total).toBe(4);
		const intro = report.text.split('## Summary')[0];
		expect(intro).toContain(INCOMPLETE);
		expect(intro).toMatch(/last recorded refresh on \d{4}-\d\d-\d\d at \d\d:\d\d UTC did not finish checking/);
		expect(intro).toContain('Refresh this framework again with the complete source file. If the results list problems, fix those first.');
		const deps = { app: v.app, openTier2: async () => ({ db: report.db }), refreshForReport: async () => ({ success: true }) };
		expect(await readControlEvidence(deps, 'mine:AC-1')).toMatchObject({ sourceWarning: expect.stringContaining(INCOMPLETE) });
		await v.refresh(entry, without('AC-1'));
		const checked = await v.coverage();
		expect(checked.total).toBe(3);
		expect(checked.text).not.toContain(INCOMPLETE);
	});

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
 * A control left only if its own ID is nowhere in the file, and only where looking
 * is proven to work. Each case loses a note in another way.
 */
describe('a control without a note is looked up in the file by its ID', () => {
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
	const sheets = (tables: Record<string, Row[]>) => ({ kind: 'workbook' as const, sheetNames: Object.keys(tables), readSheet: async (name: string) => tables[name] });
	const parts = (...rows: Row[]) => sheets({ Parts: rows });
	const part = (id: string, status = 'active', control = 'C1') => ({ id, control, status });
	const C1 = [{ id: 'C1' }];
	const left = (result: GenerationResult) => ({
		gone: (result.leftControls ?? []).map((control) => control.doubt ? `${control.curie} ${control.doubt}` : control.curie),
		inFile: (result.otherLeft?.leftOut ?? []).map((control) => control.curie),
	});
	/** A flat list whose notes are named by a template, as lists without a recorded ID column are. */
	const byName = (template: string, source: Record<string, unknown> = {}): Recipe => ({
		recipe: 'mine', source: { ontology: 'mine', levels: ['control'], ...source },
		target: { layout: [{ level: 'control', mechanism: 'file', template: `${template}.md` }] },
	} as unknown as Recipe);
	const sets = new WeakMap<object, string>();
	const flat = async (v: ReturnType<typeof vault>, rows: Row[], template: string, source?: Record<string, unknown>, container?: SourceContainer) => {
		const result = await v.refresh('wizard', rows, { recipe: byName(template, source), template: `${template}.md`, container, set: sets.get(v) ?? 'new' });
		sets.set(v, result.importSetId!);
		expect(result).toMatchObject({ errors: [], orphansChecked: true });
		return left(result);
	};

	async function start(rows: Row[], use: Recipe, container?: SourceContainer) {
		const v = vault();
		const first = await v.refresh('recipe', rows, { recipe: use, set: 'new', container });
		expect(first.errors).toEqual([]);
		return { v, again: async (next: Row[], recipe: Recipe, container?: SourceContainer) => {
			const result = await v.refresh('recipe', next, { recipe, set: first.importSetId, container });
			expect(result).toMatchObject({ errors: [], orphansChecked: true });
			return left(result);
		} };
	}

	it('finds a joined child that children.where drops, and one that comes back behind it', async () => {
		const { v, again } = await start(C1, joined(), parts(part('P1'), part('P2'), part('P3')));
		expect(await again(C1, joined("status = 'active'"), parts(part('P1'), part('P2', 'draft')))).toEqual({ gone: ['mine:P3'], inFile: ['mine:P2'] });
		expect(v.marked()).toEqual(['Set/P3.md']);
		await again(C1, joined("status = 'active'"), parts(part('P1'), part('P2', 'draft'), part('P3', 'draft')));
		expect(v.marked()).toEqual([]);
	});

	it('finds a child whose parent is not there, and clears its mark', async () => {
		const { v, again } = await start(C1, joined(), parts(part('P1'), part('P2'), part('P3')));
		await again(C1, joined(), parts(part('P1'), part('P3')));
		expect(v.marked()).toEqual(['Set/P2.md']);
		expect(await again(C1, joined(), parts(part('P1'), part('P2', 'active', 'C9')))).toEqual({ gone: ['mine:P3'], inFile: ['mine:P2'] });
		expect(v.marked()).toEqual(['Set/P3.md']);
	});

	it('looks up every ID on the way to a control named by its place', async () => {
		const rows = (...controls: [string, ...string[]][]) => controls.map(([id, ...ids]) => ({ id, parts: ids.map((part) => ({ id: part })) }));
		const byPlace = { ...nested({ ...CONTROL, children: 'parts' }, { ...PART, identity: 'path' }), target: { layout: [{ level: 'control', mechanism: 'file', template: '{_cw.path|join(-)|fs-safe}.md' }] } } as unknown as Recipe;
		const { v, again } = await start(rows(['C1', 'a/1 x', 'b'], ['C2', 'a/1 x', 'c']), byPlace);
		// `a/1 x` is still a value, but C2 is not, so nothing can be at C2 any more. `b` is gone everywhere.
		const { gone, inFile } = await again(rows(['C1', 'a/1 x']), byPlace);
		expect([gone.length, inFile, v.marked().length]).toEqual([4, [], 4]);
		expect(gone.some((name) => name.includes(' '))).toBe(false);
	});

	it('finds a control that a recipe now shows inside its parent note', async () => {
		const inline = (leaf?: 'section') => ({ ...nested({ ...CONTROL, children: 'parts' }, { ...PART, ...(leaf ? { leaf } : {}) }),
			...(leaf ? { target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }, { level: 'part', mechanism: 'heading', level_depth: 2, template: '{id}' }] } } : {}) } as Recipe);
		const { v, again } = await start([{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], inline());
		expect(await again([{ id: 'C1', parts: [{ id: 'P1' }] }], inline('section'))).toEqual({ gone: ['mine:P2'], inFile: ['mine:P1'] });
		expect(v.marked()).toEqual(['Set/P2.md']);
	});

	it.each<[string, Row, Recipe | null]>([
		['a list holds bare IDs instead of records', { parts: [{ id: 'P1' }, 'P2'] }, null],
		['the field with the list has another name now', { statements: [{ id: 'P1' }, { id: 'P2' }] }, null],
		['the recipe no longer reads that level', { parts: [{ id: 'P1' }, { id: 'P2' }] }, nested(CONTROL)],
		['the recipe reads no levels at all', { parts: [{ id: 'P1' }, { id: 'P2' }] }, recipeWithoutLevels()],
		['the recipe names that level another way', { parts: [{ id: 'P1', code: 'X1' }, { id: 'P2', code: 'X2' }] },
			{ ...nested({ ...CONTROL, children: 'parts' }, { ...PART, id: '{code}' }), target: { layout: [{ level: 'control', mechanism: 'file', template: '{code|optional}{id}.md' }] } } as Recipe],
	])('finds them when %s', async (_case, fields, use) => {
		const both = nested({ ...CONTROL, children: 'parts' }, PART);
		const { v, again } = await start([{ id: 'C1', parts: [{ id: 'P1' }, { id: 'P2' }] }], both);
		const { gone, inFile } = await again([{ id: 'C1', ...fields }], use ?? both);
		expect([gone, inFile.includes('mine:P2'), v.marked()]).toEqual([[], true, []]);
	});

	it('still takes out a control when no record has the list below it (case 6)', async () => {
		const three = nested({ ...CONTROL, children: 'parts' }, { ...PART, children: 'points' }, { level: 'point', id: '{id}' });
		const row = (id: string) => ({ id, props: [{ name: 'label', value: `Label of ${id}` }] });
		const { v, again } = await start([row('C1'), row('C2')], three);
		expect(await again([row('C1')], three)).toEqual({ gone: ['mine:C2'], inFile: [] });
		expect(v.marked()).toEqual(['Set/C2.md']);
	});

	it('claims nothing about a table this run did not read', async () => {
		const { v, again } = await start(C1, joined(), parts(part('P1'), part('P2')));
		expect((await again(C1, nested(CONTROL), parts(part('P1')))).gone).toEqual(['mine:P1 unproven', 'mine:P2 unproven']);
		expect(v.marked()).toEqual([]);
	});

	const REFS = [1, 2, 3].map((n) => ({ ref: `r${n}`, title: `Rule ${n}`, keep: 'yes' }));

	it('knows a control by its old name after the recipe names controls another way (case 1)', async () => {
		const v = vault();
		await flat(v, REFS, '{ref}');
		expect(await flat(v, REFS, '{title}')).toEqual({ gone: [], inFile: ['mine:r1', 'mine:r2', 'mine:r3'] });
		expect(v.marked()).toEqual([]);
	});

	it.each(['{ref} - {title}', 'CTRL-{ref}', '{ref}{title|optional}'])('claims nothing about names like %s, filtered or not (case 2)', async (template) => {
		const blank = [REFS[0], { ...REFS[1], ref: '', keep: 'no' }, REFS[2]];
		for (const where of [undefined, "keep = 'yes'"]) {
			const v = vault();
			await flat(v, REFS, template);
			const { gone } = await flat(v, blank, template, where ? { where } : {});
			expect(gone).toHaveLength(1);
			expect(gone[0]).toContain(' unproven');
			// Nor after the recipe that made them was replaced by a simple one.
			await flat(v, [{ ...REFS[0], title: 'x' }, { ...REFS[1], title: 'y', keep: 'no' }], '{ref}', where ? { where } : {});
			await flat(v, [{ ...REFS[0], title: 'x' }, { ...REFS[1], title: 'y', keep: 'no' }], '{ref}', { where: "keep = 'yes'" });
			expect(v.marked()).toEqual([]);
		}
	});

	it('claims nothing about a control known only by its position, nor beside one', async () => {
		const row = (note: string, code = '', keep = 'yes') => ({ ...(code ? { code } : {}), note, keep });
		const beside = await start([row('a', 'A'), row('b'), row('c', 'C')], byName('{note}'));
		expect((await beside.again([row('a', 'A'), row('b')], byName('{note}'))).gone).toEqual(['mine:C unproven']);
		const filtered = await start([row('a', 'A'), row('b'), row('c', 'C')], byName('{note}'));
		expect((await filtered.again([row('a', 'A'), row('b', '', 'no'), row('c', 'C')], byName('{note}', { where: "keep = 'yes'" }))).gone).toEqual(['mine:row-2 unproven']);
		expect([...beside.v.marked(), ...filtered.v.marked()]).toEqual([]);
	});

	it('says plainly that it could not look', async () => {
		const v = vault();
		await v.refresh('wizard', REFS, { recipe: byName('CTRL-{ref}'), template: 'CTRL-{ref}.md' });
		const { leftControls } = await v.refresh('wizard', REFS.slice(1), { recipe: byName('CTRL-{ref}'), template: 'CTRL-{ref}.md' });
		const { heading, guidance } = leftControlsIntro(leftControls!);
		expect(heading).toBe('Controls that may have left the source');
		expect(guidance).toContain('Crosswalker could not look for every one of these controls in your file by its ID');
		expect(guidance).not.toContain('recorded');
		expect(leftControlDoubtText(leftControls![0])).toBe('It still counts in the coverage report.');
	});

	it('reads a name out of the part of a cell the recipe takes it from', async () => {
		const v = vault();
		const row = (n: number) => ({ Subcategory: `GV.OC-0${n}: Text of ${n}`, keep: n === 2 ? 'no' : 'yes' });
		await flat(v, [row(1), row(2), row(3)], '{Subcategory|split(:,0)|fs-safe}');
		expect(await flat(v, [row(1), row(2)], '{Subcategory|split(:,0)|fs-safe}', { where: "keep = 'yes'" })).toEqual({ gone: ['mine:GV.OC-03'], inFile: ['mine:GV.OC-02'] });
	});

	it('is not stopped by filtered banner rows without an ID, or by a join that has no key for them (cases 4 and 5)', async () => {
		const v = vault();
		const joins = { extra: { from: { sheet: 'Extra' }, on: { primary: 'ref', secondary: 'key' }, cardinality: 'one' } };
		const extra = sheets({ Extra: [{ key: 'r1', note: 'x' }] });
		const banner = { ref: '', title: 'A heading', keep: 'no' };
		await flat(v, [banner, ...REFS], '{ref}', { where: "keep = 'yes'", joins }, extra);
		expect(await flat(v, [banner, REFS[0], REFS[2]], '{ref}', { where: "keep = 'yes'", joins }, extra)).toEqual({ gone: ['mine:r2'], inFile: [] });
		expect(v.marked()).toEqual(['Set/r2.md']);
	});

	it('looks in the sheet a joined name comes from', async () => {
		const v = vault();
		const source = (where?: string) => ({ ...(where ? { where } : {}), joins: { extra: { from: { sheet: 'Extra' }, on: { primary: 'ref', secondary: 'key' }, cardinality: 'one' } } });
		const extra = (...ns: number[]) => sheets({ Extra: ns.map((n) => ({ key: `r${n}`, ext_id: `EXT-${n}` })) });
		await flat(v, REFS, '{extra.ext_id}', source(), extra(1, 2, 3));
		expect(await flat(v, [REFS[0], { ...REFS[1], keep: 'no' }], '{extra.ext_id}', source("keep = 'yes'"), extra(1, 2))).toEqual({ gone: ['mine:EXT-3'], inFile: ['mine:EXT-2'] });
		expect(v.marked()).toEqual(['Set/EXT-3.md']);
	});

	it.each<Entry>(['wizard', 'recipe'])('lets a control go when its ID is blanked or replaced (case 7, %s)', async (entry) => {
		const v = vault();
		await v.refresh(entry, LIST);
		const result = await v.refresh(entry, [{ ...LIST[0], id: 'AC-10' }, ...LIST.slice(1)]);
		expect(left(result)).toEqual({ gone: ['mine:AC-1'], inFile: [] });
	});

	it('keeps a control whose ID only another column still has, and one it had taken out before', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		await v.refresh('recipe', without('AC-1'));
		expect(v.marked()).toEqual([v.note('AC-1')]);
		const result = await v.refresh('recipe', LIST.slice(1).map((row) => ({ ...row, level: 'AC-1' })));
		expect(left(result)).toEqual({ gone: [], inFile: ['mine:AC-1'] });
		expect(v.marked()).toEqual([]);
	});

	it('proves nothing from a file with none of the controls it had', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		const result = await v.refresh('recipe', [{ ...LIST[0], id: 'ZZ-1' }]);
		expect(left(result).gone).toHaveLength(4);
		expect(left(result).gone.every((name) => name.endsWith(' unproven'))).toBe(true);
		expect(v.marked()).toEqual([]);
	});

	it.each(['IDs of any shape', 'names of any script'])('finds %s in the raw cells', async (kind) => {
		const ids = kind === 'IDs of any shape' ? ['A.1 (2)/b', ' spaced  out ', 'nist:AC 2', '10', 'x..0123456789', 'Übung'] : ['アクセス', '監査', 'Доступ', 'a:b'];
		const v = vault();
		const rows = ids.map((ref, i) => ({ ref, keep: i === 0 ? 'yes' : 'no' }));
		await flat(v, rows, '{ref|name-safe}');
		expect((await flat(v, rows, '{ref|name-safe}', { where: "keep = 'yes'" })).inFile).toHaveLength(ids.length - 1);
		expect((await flat(v, rows.slice(0, 1), '{ref|name-safe}')).gone).toHaveLength(ids.length - 1);
		expect(v.marked()).toHaveLength(ids.length - 1);
	});

	const FILES: [string, string, string][] = [
		['a quote is never closed', 'id,title\nAC-1,One\nAC-2,"Two\nAC-3,Three\nAC-4,Four\n', 'AC-3'],
		['a quote is closed some rows later', 'id,title\nAC-1,One\nAC-2,"Two\nAC-3,Three"\nAC-4,Four\n', 'AC-3'],
		['a quote in the header is never closed', 'id,"title\nAC-1,One\nAC-2,Two\n', 'AC-1'],
		['a quote in the header is closed later', 'id,"title\nAC-1,"One"\nAC-2,Two\nAC-3,Three\nAC-4,Four\n', 'AC-1'],
		['there are no rows', 'id,title\n', 'AC-1'],
	];
	it.each(FILES.flatMap(([name, text, hidden]) => [false, true].map((streaming) => [name, streaming ? 'streamed' : 'whole', text, hidden] as const)))('takes nothing out when %s (%s, case 3)', async (_name, how, text, hidden) => {
		const v = vault();
		await v.refresh('recipe', LIST);
		const file = new File([text], 'list.csv');
		const data = how === 'streamed' ? streamOf(file) : await parseCSVFile(file);
		const use = { ...recipe(), target: { layout: [{ level: 'control', mechanism: 'file', template: '{id}.md' }] } } as Recipe;
		await generateFromRecipe(v.app, data, use, { basePath: 'Set', importSet: { id: SET }, overwriteMode: 'replace', createFolders: true });
		expect(v.marked()).not.toContain(v.note(hidden));
	});

	it.each([
		['a tab-separated file', 'title\towner\n', '\t', 'Access Policy, Procedures; and Review'],
		['a comma-separated file', 'title,owner\n', ',', 'Access; Part 1'],
		['a semicolon-separated file', 'title;owner\n', ';', 'Access, Part 1 | Remote'],
	])('finds a title with punctuation in rows that a late quote swallowed (%s)', async (_name, header, by, title) => {
		const v = vault();
		const load = async (rows: string[]) => {
			const { rows: parsed } = await parseCSVFile(new File([header + rows.join('\n') + '\n'], 'list.csv'), { delimiter: by });
			return flat(v, parsed as Row[], '{title|name-safe}');
		};
		await load([`One${by}a`, `Two${by}b`, `${title}${by}c`, `Four${by}d`]);
		const { gone, inFile } = await load([`One${by}a`, `Two${by}"b`, `${title}${by}c`, `Four${by}d"`]);
		expect(gone).toEqual([]);
		expect(inFile).toHaveLength(2);
		expect(v.marked()).toEqual([]);
	});

	it('claims nothing about a name made of several items of a list', async () => {
		const v = vault();
		const template = '{codes|join(-)}';
		const rows = [{ codes: ['AC-1'], keep: 'yes' }, { codes: ['AC', '2'], keep: 'no' }, { codes: ['AC-3'], keep: 'yes' }];
		await flat(v, rows, template);
		await flat(v, rows, template, { where: "keep = 'yes'" });
		expect(v.marked()).toEqual([]);
	});

	it('tells apart two tables on one sheet', async () => {
		const v = vault();
		const source = (where?: string) => ({ ...(where ? { where } : {}), joins: Object.fromEntries([['low', 2], ['top', 0]].map(([name, header_row]) =>
			[name, { from: { sheet: 'Extra', header_row }, on: { primary: 'ref', secondary: 'key' }, cardinality: 'one', optional: true }])) });
		const extra = { kind: 'workbook' as const, sheetNames: ['Extra'], readSheet: async (_sheet: string, headerRow: number) => (headerRow ? [1, 3] : [1, 2, 3]).map((n) => ({ key: `r${n}`, ext_id: `EXT-${n}` })) };
		await flat(v, REFS, '{top.ext_id}', source(), extra);
		const { inFile } = await flat(v, [REFS[0], { ...REFS[1], keep: 'no' }, REFS[2]], '{top.ext_id}', source("keep = 'yes'"), extra);
		expect(inFile).toEqual(['mine:EXT-2']);
		expect(v.marked()).toEqual([]);
	});

	it('takes nothing out when a list holds something that is no record', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		const data = await parseJSONFile(new File([JSON.stringify([LIST[0], 'AC-2'])], 'list.json'));
		const result = await generateFromRecipe(v.app, data, recipe(), { basePath: 'Set', importSet: { id: SET }, overwriteMode: 'replace', createFolders: true });
		expect(left(result).gone.every((name) => name.endsWith(' unreadable'))).toBe(true);
		expect(v.marked()).toEqual([]);
	});

	it('reads a stream once and holds none of it', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		let read = 0;
		const rows = { async *[Symbol.asyncIterator]() { for (const row of [{ ...LIST[0], level: 'extra' }, ...LIST.slice(1, 3)]) { read += 1; yield row; } } };
		const result = await generateFromRecipe(v.app, { columns: Object.keys(LIST[0]), rows, rowCount: -1 }, recipe("level = 'basic'"), { basePath: 'Set', importSet: { id: SET }, overwriteMode: 'replace', createFolders: true });
		expect(left(result)).toEqual({ gone: ['mine:AC-4'], inFile: ['mine:AC-1'] });
		expect(read).toBe(3);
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
		expect(withRemovedMark(marked.replace('removed_from_source:', '"removed_from_source":'), false)).toBe(text);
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
		expect(await listControlsOutsideTotal(db, 'mine')).toMatchObject([{ curie: 'mine:AC-1', links: [{ vault_path: 'Links/AC-1.md' }] }]);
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

/** Rows in the shape of a publisher that marks a withdrawn control where its text starts. */
describe('controls the publisher withdrew', () => {
	const WITHDRAWN = '  withdrawn_in_source: true\n';
	const STATES = { where: "$substring($trim(text), 0, 11) = '[Withdrawn:'" };
	const stating = (withdrawn: unknown = STATES, managed: Record<string, string> = {}): Recipe => {
		const base = recipe() as any;
		return { ...base, source: { ...base.source, withdrawn }, target: { ...base.target, also_emit: { ...base.target.also_emit, frontmatter: { managed: { title: '{title}', ...managed } } } } };
	};
	const withdraw = (...ids: string[]): Row[] => LIST.map((row) => ids.includes(row.id as string) ? { ...row, text: `[Withdrawn: Moved to ZZ-9]` } : row);
	const marks = (v: ReturnType<typeof vault>) => LIST.map((row) => row.id as string).filter((id) => v.read(v.note(id)).includes(WITHDRAWN));
	const section = (text: string, heading: string) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';

	it.each<Entry>(['wizard', 'recipe'])('leave the total through the %s entry point, are listed apart, and count again with their approval', async (entry) => {
		const v = vault();
		// Imported by a recipe that says nothing, then approved: an existing vault.
		await v.refresh(entry, LIST);
		v.approve('AC-1', 'AC-2', 'AC-3');
		const silent = await v.refresh(entry, withdraw('AC-1'));
		expect([silent.withdrawn, marks(v)]).toEqual([undefined, []]);
		expect(await v.coverage()).toMatchObject({ covered: 2, total: 4 });

		const result = await v.refresh(entry, withdraw('AC-1'), { recipe: stating() });
		expect(result).toMatchObject({ withdrawn: 1, errors: [], orphansChecked: true });
		expect(result.leftControls).toBeUndefined();
		expect(marks(v)).toEqual(['AC-1']);
		expect(validateTier1Frontmatter(frontmatter(v.read(v.note('AC-1'))))).toMatchObject({ valid: true });
		const report = await v.coverage();
		expect(report).toMatchObject({ covered: 2, total: 3, apart: '' });
		expect(report.text).toContain('1 control is not in this total because the publisher marks it as withdrawn. See [[#Withdrawn controls]].');
		expect(section(report.text, 'Withdrawn controls')).toContain('| [[Set/AC-1.md\\|Review access (mine:AC-1)]] | [[Links/AC-1.md]] | [[Evidence/Audit log]] |');
		expect(section(report.text, 'Links that did not count')).toContain('| [[Links/AC-1.md]] | `control-withdrawn` | The publisher marks this control as withdrawn');

		// The publisher brings it back with the words it had. Nobody approved it again.
		await v.refresh(entry, LIST, { recipe: stating() });
		expect(marks(v)).toEqual([]);
		expect(await v.coverage()).toMatchObject({ covered: 3, total: 4 });
	});

	it('changes nothing an approval is compared with, nor the name or text of a note', async () => {
		const v = vault();
		const rows = withdraw('AC-1');
		await v.refresh('recipe', rows);
		v.approve('AC-1', 'AC-2');
		const before = LIST.map((row) => v.read(v.note(row.id as string)));
		const result = await v.refresh('recipe', rows, { recipe: stating() });
		const own = (text: string) => { const { _crosswalker: { recipe: _r, produced_at: _p, withdrawn_in_source: _w, ...block }, ...rest } = frontmatter(text) as any; return [block, rest, text.split('\n---\n')[1]]; };
		expect(LIST.map((row) => own(v.read(v.note(row.id as string))))).toEqual(before.map(own));
		expect(before.map((text) => (frontmatter(text) as any)._crosswalker.review_cid)).toEqual(expect.arrayContaining([expect.stringMatching(/^sha256-/)]));
		// Only the recipe changed, so the one thing to say is which evidence stopped counting.
		expect(result.approvalChanges).toEqual({ withdrawn: { links: 1, controls: [{ curie: 'mine:AC-1', title: 'Review access', path: 'Set/AC-1.md', links: 1 }] } });
		expect(approvalChangeLines(result.approvalChanges!)).toEqual(['1 approved evidence link no longer counts because the publisher withdrew its control:', '- mine:AC-1 (Review access) [Set/AC-1.md]']);
		expect(await v.coverage()).toMatchObject({ covered: 1, total: 3 });
		// Said once. The next refresh changed nothing.
		expect((await v.refresh('recipe', rows, { recipe: stating() })).approvalChanges).toBeUndefined();
	});

	it('is never read out of a sentence, a property of the source or a property of the person', async () => {
		const v = vault();
		const rows: Row[] = [
			{ ...LIST[0], text: 'Keep a record of every [Withdrawn: reason] entry.' },
			{ ...LIST[1], text: 'Withdrawn consent is honored within a day.' },
			{ ...LIST[2], status: 'withdrawn' }, LIST[3],
		].map((row) => ({ status: '', ...row }));
		const use = stating(STATES, { status: '{status}' });
		expect((await v.refresh('recipe', rows, { recipe: use })).withdrawn).toBeUndefined();
		v.write(v.note('AC-4'), v.read(v.note('AC-4')).replace('\n---\n', '\nwithdrawn: true\nwithdrawn_in_source: true\nmy_status: withdrawn\n---\n'));
		expect(frontmatter(v.read(v.note('AC-3'))).status).toBe('withdrawn');
		expect(await v.coverage()).toMatchObject({ total: 4 });
		for (const value of ['"true"', 'yes', '1', 'false', '[true]']) {
			expect(isWithdrawnInSource(frontmatter(`---\n_crosswalker:\n  withdrawn_in_source: ${value}\n---\n`))).toBe(false);
		}
	});

	it('still counts them all when the file lacks what the recipe asks for, and says so', async () => {
		const v = vault();
		const lookup = { where: '$exists(gone)', joins: { gone: { from: { iterator: '$.gone[*]' }, on: { primary: 'id', secondary: 'id' }, cardinality: 'many', select: ['id'] } } };
		for (const withdrawn of [{ where: "$substring(notes, 0, 4) = 'Gone'" }, lookup]) {
			const result = await v.refresh('recipe', LIST, { recipe: stating(withdrawn) });
			expect(result).toMatchObject({ success: true, errors: [] });
			expect(result.warnings!.map((warning) => warning.message).join()).toContain('could not tell from this file which controls the publisher withdrew, so they all count');
		}
		expect(await v.coverage()).toMatchObject({ total: 4 });
		// A recipe that is itself wrong stops before it writes anything.
		const wrong = await v.refresh('recipe', LIST, { recipe: stating({ where: 'text ~> /x/' }), set: 'new', base: 'Other' });
		expect(wrong).toMatchObject({ success: false, created: [], errors: [{ declaration: 'source.withdrawn.where' }] });
		const badLookup = { ...lookup, joins: { gone: { ...lookup.joins.gone, from: { iterator: '$.gone[*]', where: '$eval("1")' } } } };
		expect(await v.refresh('recipe', LIST, { recipe: stating(badLookup), set: 'new', base: 'Other' })).toMatchObject({ success: false, created: [], errors: [{ declaration: 'source.withdrawn.joins.gone.from.where' }] });
	});

	it('names approvals that stop counting even when nothing could be compared with the control', async () => {
		const v = vault();
		await v.refresh('recipe', LIST);
		v.approve('AC-1', 'AC-2', 'AC-3', 'AC-4');
		// AC-1 has no record of what was reviewed; AC-2 is a note from before fingerprints.
		v.write('Links/AC-1.md', v.read('Links/AC-1.md').replace(/reviewed_against:\n(?:  .*\n)+/, ''));
		v.write(v.note('AC-2'), v.read(v.note('AC-2')).replace(/  review_cid: .*\n/, ''));
		// Approved for another control, so it never counted.
		v.write('Links/AC-3.md', v.read('Links/AC-3.md').replace(/(reviewed_against:\n  curie: ).*\n/, '$1"mine:AC-9"\n'));
		expect(await v.coverage()).toMatchObject({ covered: 3, total: 4 });
		const result = await v.refresh('recipe', withdraw('AC-1', 'AC-2', 'AC-3'), { recipe: stating() });
		expect(result.approvalChanges?.withdrawn?.controls.map(({ curie, links }) => [curie, links])).toEqual([['mine:AC-1', 1], ['mine:AC-2', 1]]);
		expect(await v.coverage()).toMatchObject({ covered: 1, total: 1 });
	});

	it('says why a total is zero when the publisher withdrew every control', async () => {
		const v = vault();
		await v.refresh('recipe', withdraw('AC-1', 'AC-2', 'AC-3', 'AC-4'), { recipe: stating() });
		expect((await v.coverage()).text).toContain('Every control imported under this name is marked as withdrawn by its publisher, so there is nothing to cover.');
	});

	it('reads a separate list of withdrawals without adding it to the control', async () => {
		const v = vault();
		const gone = [{ kind: 'reason', id: 'WR-AC-2' }, { kind: 'reason', id: 'WR-ZZ-1' }, { kind: 'other', id: 'WR-AC-3' }];
		const container: SourceContainer = { kind: 'json', readDocument: async () => ({ gone }) };
		const lookup = { where: '$exists(gone)', joins: { gone: { from: { iterator: '$.gone[*]', where: "kind = 'reason'" }, on: { primary: "'WR-' & id", secondary: 'id' }, cardinality: 'many', select: ['id'] } } };
		await v.refresh('recipe', LIST);
		const cids = () => LIST.map((row) => (frontmatter(v.read(v.note(row.id as string))) as any)._crosswalker).map((block) => [block.concept_cid, block.review_cid, block.review_groups]);
		const before = cids();
		expect(await v.refresh('recipe', LIST, { recipe: stating(lookup), container })).toMatchObject({ withdrawn: 1, errors: [] });
		expect(marks(v)).toEqual(['AC-2']);
		expect(cids()).toEqual(before);
		// A file whose list names no withdrawal is an ordinary file.
		const none: SourceContainer = { kind: 'json', readDocument: async () => ({ gone: [gone[2]] }) };
		const quiet = await v.refresh('recipe', LIST, { recipe: stating(lookup), container: none });
		expect([quiet.withdrawn, quiet.warnings ?? [], marks(v)]).toEqual([undefined, [], []]);
	});

	it('appears once when it also leaves the source, as a control that is gone', async () => {
		const v = vault();
		await v.refresh('recipe', withdraw('AC-1'), { recipe: stating() });
		v.approve('AC-1');
		await v.refresh('recipe', withdraw('AC-1').slice(1), { recipe: stating() });
		expect([marks(v), v.marked()]).toEqual([['AC-1'], ['Set/AC-1.md']]);
		const { text, apart, total, db } = await v.coverage();
		expect([total, section(text, 'Withdrawn controls')]).toEqual([3, '']);
		expect(apart.match(/AC-1\.md\\\|/g)).toHaveLength(1);
		expect(await listControlsOutsideTotal(db, 'mine')).toMatchObject([{ why: 'removed', curie: 'mine:AC-1' }]);
		const back = await v.refresh('recipe', LIST, { recipe: stating(), mode: 'skip' });
		expect(back.updated).toEqual([v.note('AC-1')]);
		expect([marks(v), v.marked()]).toEqual([[], []]);
	});

	it.each<Entry>(['wizard', 'recipe'])('says through the %s entry point that withdrawn controls still count when their notes were skipped', async (entry) => {
		const v = vault();
		const rows = withdraw('AC-1', 'AC-2');
		await v.refresh(entry, rows);
		const kept = await v.refresh(entry, rows, { recipe: stating(), mode: 'skip' });
		expect(kept.skippedChanges).toMatchObject({ withdrawnKept: 2, changed: [], uncomparable: [] });
		expect(withdrawnControlsText(kept.withdrawn!, kept.skippedChanges!.withdrawnKept)).toBe('The publisher marks 2 controls in this file as withdrawn. They still count in the coverage report, because existing notes were skipped. To leave withdrawn controls out, refresh this set again and replace existing notes.');
		expect(await v.coverage()).toMatchObject({ total: 4 });
		await v.refresh(entry, rows, { recipe: stating() });
		expect(await v.coverage()).toMatchObject({ total: 2 });
		// Now the notes say it, so skipping them again says nothing more.
		expect((await v.refresh(entry, rows, { recipe: stating(), mode: 'skip' })).skippedChanges).toBeUndefined();
	});

	it('takes the mark off when existing notes are skipped, and never adds one there', async () => {
		const v = vault();
		await v.refresh('recipe', withdraw('AC-1'), { recipe: stating() });
		const kept = await v.refresh('recipe', LIST.map((row, i) => i === 1 ? withdraw('AC-2')[1] : row), { recipe: stating(), mode: 'skip' });
		expect(kept).toMatchObject({ withdrawn: 1, updated: [v.note('AC-1')] });
		expect(marks(v)).toEqual([]);
	});

	it('counts as long as another set of an older vault still has it as current', async () => {
		const v = vault();
		await v.refresh('recipe', withdraw('AC-1'), { recipe: stating() });
		const live = v.read(v.note('AC-1')).replace(WITHDRAWN, '');
		for (const [here, there] of [[live, v.read(v.note('AC-1'))], [v.read(v.note('AC-1')), live]]) {
			v.write(v.note('AC-1'), here);
			v.write('Second/AC-1.md', there.replace(SET, 'iset-zzz999'));
			expect(await v.coverage()).toMatchObject({ total: 4 });
		}
	});

	it('are named with the reason wherever evidence is linked or looked up', async () => {
		const v = vault();
		await v.refresh('recipe', withdraw('AC-1'), { recipe: stating() });
		v.approve('AC-1');
		const { db } = await v.coverage();
		const deps = { app: v.app, openTier2: async () => ({ db }), refreshForReport: async () => ({ success: true }) } as any;
		expect((await listEvidenceControls(deps) as any).controls).toHaveLength(3);
		expect((await readControlEvidence(deps, 'mine:AC-1') as any).message).toMatch(/^mine:AC-1 is marked as withdrawn by its publisher, so it has no coverage/);
		expect((await scanControlCandidates(v.app)).withdrawn).toEqual(['Set/AC-1.md']);
		for (const [path, text] of [['Set/AC-1.md', '(Set/AC-1.md) is marked as withdrawn by its publisher, so evidence linked to it would not count'],
			['Set/AC-2.md', '1 control is not offered here, because the publisher marks it as withdrawn']]) {
			const modal = new EvidenceLinkModal({ app: v.app, folder: 'Links', initialControlPath: path }) as any;
			const said = jest.spyOn(modal.contentEl, 'createEl');
			await modal.loadControls();
			expect(said.mock.calls.map((call: any) => call[1]?.text).join(' ')).toContain(text);
		}
		db.exec(`INSERT INTO mappings (subject_id, predicate_id, object_id, source_path, source_hash) VALUES ('mine:AC-1', 'superseded_by', 'mine:AC-2', 'Lineage.md', 'h')`);
		const excluded = await diagnoseExcludedJunctions(db);
		expect(excluded).toMatchObject([{ reason: 'subject-superseded' }]);
		expect(await listSupersededSubjects(db, excluded)).toMatchObject([{ successors: [{ curie: 'mine:AC-2' }] }]);
	});
});
