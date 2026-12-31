/**
 * `cw import` suggests, records and reports tracking columns as the wizard does.
 * Invented data only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { runCli } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { generateNotes } from '../../src/generation/generation-engine';
import { parseCSVFile } from '../../src/import/parsers/csv-parser';
import type { Recipe } from '../../src/render';
import { captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown; dump: (v: unknown) => string };

const LIST = ['Control ID,Control Name,Requirement,Owner,Last Reviewed,"Team, site"', 'AC-1,Review access,Review it monthly.,IT,2026-01-05,HQ',
	'AC-2,Remove leavers,Within a day.,HR,2026-01-05,HQ', 'AC-3,Lock screens,After ten minutes.,IT,2026-01-05,HQ', ''].join('\n');

async function cw(vault: string, text: string, ...extra: string[]) {
	const file = path.join(tempDir('tracking-source'), 'mine.csv');
	fs.writeFileSync(file, text);
	const io = captureIo();
	const code = await runCli(['import', '--vault', vault, '--source', file, '--destination', 'F', ...extra], io.io);
	return { code, out: io.out.join('\n'), err: io.err.join('\n') };
}

function controls(vault: string): Array<{ curie: string; block: Record<string, any> }> {
	return [...readTree(vault)].flatMap(([file, bytes]) => {
		const match = file.startsWith('F/') ? /^---\n([\s\S]*?)\n---/.exec(bytes.toString()) : null;
		const fm = match ? yaml.load(match[1]) as Record<string, any> : null;
		return fm?.source_order ? [{ curie: fm.curie as string, block: fm._crosswalker }] : [];
	});
}
const recorded = (vault: string) => controls(vault)[0].block.import_set.tracking_columns as string[] | undefined;

function approveAll(vault: string): void {
	fs.mkdirSync(path.join(vault, 'Evidence'));
	controls(vault).forEach(({ curie, block }, i) => fs.writeFileSync(path.join(vault, 'Evidence', `${i}.md`), `---\n${yaml.dump({
		kind: 'junction-note', _crosswalker: { producer: { kind: 'plugin-engine' } }, curie: `cwk:${i}`, subject: 's', object: 'o', subject_curie: curie, predicate: 'has_evidence', coverage: 'full', status: 'approved',
		reviewed_against: { curie, review_cid: block.review_cid },
	})}---\n`));
}

describe('cw import with tracking columns', () => {
	it('suggests them, says so, and reports what a refresh did to approvals', async () => {
		const vault = tempDir('tracking');
		const first = await cw(vault, LIST);
		expect(first).toMatchObject({ code: 0, err: '' });
		expect(first.out).toContain('Changes to these columns do not affect approvals: Owner, Last Reviewed.');
		expect(recorded(vault)).toEqual(['Owner', 'Last Reviewed']);
		approveAll(vault);
		const set = controls(vault)[0].block.import_set.id as string;

		const upkeep = await cw(vault, LIST.replace('monthly.,IT', 'monthly.,Facilities').replace('HR,2026-01-05', 'HR,2026-06-01'), '--set', set);
		expect(upkeep.out).toContain('Only tracking details changed on 2 controls (Owner, Last Reviewed). This does not affect approvals.');
		expect(upkeep.out).not.toContain('another look');

		const changed = await cw(vault, LIST.replace('ten minutes', 'five minutes'), '--set', set);
		expect(changed.out).toContain('1 approved evidence link needs another look because the requirement changed on 1 control:\n- mine:AC-3 (Lock screens) [F/');

		// A run stopped by one bad row still says what the good rows changed.
		const partial = await cw(vault, `${LIST.replace('Within a day', 'Within an hour')}AC-1,Again,x,IT,,HQ\n`, '--set', set);
		expect(partial.code).toBe(1);
		expect(partial.err).toContain('needs another look because the requirement changed on 1 control:\n- mine:AC-2');
	});

	it('takes the columns named by hand, or none, and explains a wrong one', async () => {
		const byHand = tempDir('tracking-flag');
		expect((await cw(byHand, LIST, '--tracking-columns', 'Owner, "Team, site"')).code).toBe(0);
		expect(recorded(byHand)).toEqual(['Owner', 'Team, site']);
		const whole = tempDir('tracking-whole');
		await cw(whole, LIST, '--tracking-columns', 'Team, site');
		expect(recorded(whole)).toEqual(['Team, site']);
		const none = tempDir('tracking-none');
		const result = await cw(none, LIST, '--tracking-columns', 'none');
		expect(result.out).not.toContain('do not affect approvals');
		expect(recorded(none)).toBeUndefined();

		const refused = async (...extra: string[]) => (await cw(tempDir('tracking-refused'), LIST, ...extra)).err;
		expect(await refused('--tracking-columns', 'Owners')).toContain('no column headed "Owners". Its columns are: Control ID');
		expect(await refused('--tracking-columns', 'Owner,Control Name')).toContain('"Control Name" names or describes the control itself');
		expect(await refused('--tracking-columns', 'Control ID,Requirement')).toContain('"Control ID" and "Requirement" name or describe');
		expect((await cw(byHand, LIST, '--set', String(controls(byHand)[0].block.import_set.id), '--tracking-columns', 'Owner')).err).toContain('remove --tracking-columns');
	});

	it('names only the tracking column that changed, when both are also tags', async () => {
		const vault = tempDir('tracking-tags');
		const list = 'Control ID,Control Name,Requirement,Owner,Status\nAC-1,Review access,Review it monthly.,IT,Done\nAC-2,Lock doors,Lock them.,HR,Open\n';
		await cw(vault, list);
		expect(recorded(vault)).toEqual(['Owner', 'Status']);
		const { out } = await cw(vault, list.replace(',IT,', ',Legal,'), '--set', String(controls(vault)[0].block.import_set.id));
		expect(out).toContain('Only tracking details changed on 1 control (Owner). This');
	});

	it('refuses tracking columns for a mapping file, and a list that names none', async () => {
		const mapping = 'name,subject_curie,predicate_id,object_curie,subject_id,object_id,Owner\nm,a:1,is_equivalent_to,b:1,a:1,b:1,IT\n';
		expect((await cw(tempDir('tracking-mapping'), mapping, '--tracking-columns', 'Owner')).err).toContain('This file holds mappings or nested records');
		expect((await cw(tempDir('tracking-empty'), LIST, '--tracking-columns', ',')).err).toContain('names no column');
	});

	it('refreshes with cw import --set and cw replay when a recorded tracking column is dropped from CSV or XLSX, and restores when added back (#336)', async () => {
		const noOwner = [
			'Control ID,Control Name,Requirement,Last Reviewed,"Team, site"',
			'AC-1,Review access,Review it monthly.,2026-01-05,HQ',
			'AC-2,Remove leavers,Within a day.,2026-01-05,HQ',
			'AC-3,Lock screens,After ten minutes.,2026-01-05,HQ',
			'AC-4,Encrypt laptops,Encrypt every laptop.,2026-01-05,HQ',
			'',
		].join('\n');
		const approvalMatches = (vault: string) => controls(vault).slice(0, 3).map(({ curie, block }) => {
			const links = [...readTree(vault)].filter(([f]) => f.startsWith('Evidence/')).map(([, b]) => yaml.load(/^---\n([\s\S]*?)\n---/.exec(b.toString())![1]) as Record<string, any>);
			const link = links.find((l) => l.subject_curie === curie);
			return link?.reviewed_against?.review_cid === block.review_cid;
		});

		// 1. CSV via cw import --set, then restore.
		const vault = tempDir('tracking-drop-csv');
		expect((await cw(vault, LIST)).code).toBe(0);
		approveAll(vault);
		const setId = String(controls(vault)[0].block.import_set.id);
		const recipeFile = [...readTree(vault).keys()].find((f) => f.includes(`/import-sets/${setId}/recipe-`))!;
		const recipeBefore = fs.readFileSync(path.join(vault, recipeFile), 'utf8');
		expect(fs.existsSync(path.join(vault, 'F/IT.md'))).toBe(true);

		const dropped = await cw(vault, noOwner, '--set', setId);
		expect(dropped).toMatchObject({ code: 0, err: '' });
		expect(dropped.out).toContain('Only tracking details changed on 3 controls (Owner). This does not affect approvals.');
		expect(dropped.out).toContain('Group notes no longer in use (1):');
		expect(dropped.out).toContain('- F/IT.md');
		expect(approvalMatches(vault)).toEqual([true, true, true]);
		expect(fs.readFileSync(path.join(vault, recipeFile), 'utf8')).toBe(recipeBefore);
		const ac1 = yaml.load(/^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(vault, 'F/AC/AC-1.md'), 'utf8'))![1]) as Record<string, any>;
		expect(ac1).not.toHaveProperty('Owner');
		const ac4 = yaml.load(/^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(vault, 'F/AC/AC-4.md'), 'utf8'))![1]) as Record<string, any>;
		expect(ac4).not.toHaveProperty('Owner');
		expect(ac4.tags ?? []).not.toContain('owner/');
		expect(ac4.tags ?? []).toEqual(expect.not.arrayContaining([expect.stringMatching(/^owner\//)]));

		// Add Owner back: properties return and approvals still stand.
		const restored = await cw(vault, LIST, '--set', setId);
		expect(restored).toMatchObject({ code: 0, err: '' });
		expect(restored.out).toContain('Only tracking details changed on 3 controls (Owner). This does not affect approvals.');
		expect(restored.out).not.toContain('Group notes no longer in use');
		expect(approvalMatches(vault)).toEqual([true, true, true]);
		const ac1Restored = yaml.load(/^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(vault, 'F/AC/AC-1.md'), 'utf8'))![1]) as Record<string, any>;
		expect(ac1Restored.Owner).toBe('IT');

		// 2. CSV via cw replay.
		const replayVault = tempDir('tracking-drop-replay');
		expect((await cw(replayVault, LIST)).code).toBe(0);
		approveAll(replayVault);
		const replaySetId = String(controls(replayVault)[0].block.import_set.id);
		const dropFile = path.join(tempDir('tracking-replay-src'), 'v2.csv');
		fs.writeFileSync(dropFile, noOwner);
		const replayIo = captureIo();
		const replayCode = await runCli(['replay', '--vault', replayVault, '--source', dropFile, '--set', replaySetId], replayIo.io);
		expect({ code: replayCode, err: replayIo.err }).toEqual({ code: 0, err: [] });
		expect(replayIo.out.join('\n')).toContain('Only tracking details changed on 3 controls (Owner). This does not affect approvals.');
		expect(approvalMatches(replayVault)).toEqual([true, true, true]);

		// 3. XLSX workbook via cw import --set and cw replay.
		const writeXlsx = (filePath: string, rows: Record<string, string>[]) => {
			const wb = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Controls');
			XLSX.writeFile(wb, filePath);
		};
		const xlsxDir = tempDir('tracking-drop-xlsx-src');
		const v1Xlsx = path.join(xlsxDir, 'controls.xlsx');
		const v2Xlsx = path.join(xlsxDir, 'controls-v2.xlsx');
		writeXlsx(v1Xlsx, [
			{ 'Control ID': 'AC-1', 'Control Name': 'Review access', Requirement: 'Review it monthly.', Owner: 'IT', 'Last Reviewed': '2026-01-05' },
			{ 'Control ID': 'AC-2', 'Control Name': 'Remove leavers', Requirement: 'Within a day.', Owner: 'HR', 'Last Reviewed': '2026-01-05' },
			{ 'Control ID': 'AC-3', 'Control Name': 'Lock screens', Requirement: 'After ten minutes.', Owner: 'IT', 'Last Reviewed': '2026-01-05' },
		]);
		writeXlsx(v2Xlsx, [
			{ 'Control ID': 'AC-1', 'Control Name': 'Review access', Requirement: 'Review it monthly.', 'Last Reviewed': '2026-01-05' },
			{ 'Control ID': 'AC-2', 'Control Name': 'Remove leavers', Requirement: 'Within a day.', 'Last Reviewed': '2026-01-05' },
			{ 'Control ID': 'AC-3', 'Control Name': 'Lock screens', Requirement: 'After ten minutes.', 'Last Reviewed': '2026-01-05' },
		]);
		const xlsxVault = tempDir('tracking-drop-xlsx');
		const x1 = captureIo();
		expect(await runCli(['import', '--vault', xlsxVault, '--source', v1Xlsx, '--destination', 'F'], x1.io)).toBe(0);
		approveAll(xlsxVault);
		const xSetId = String(controls(xlsxVault)[0].block.import_set.id);
		const x2 = captureIo();
		expect(await runCli(['import', '--vault', xlsxVault, '--source', v2Xlsx, '--set', xSetId], x2.io)).toBe(0);
		expect(x2.err).toEqual([]);
		expect(x2.out.join('\n')).toContain('Only tracking details changed on 3 controls (Owner). This does not affect approvals.');
		expect(approvalMatches(xlsxVault)).toEqual([true, true, true]);
	});

	it('still stops cw import --set for missing non-tracking, folder, damaged, mixed, 0.1.9 lists, and cancels approvals on rename (#336)', async () => {
		const noOwner = [
			'Control ID,Control Name,Requirement,Last Reviewed,"Team, site"',
			'AC-1,Review access,Review it monthly.,2026-01-05,HQ',
			'AC-2,Remove leavers,Within a day.,2026-01-05,HQ',
			'AC-3,Lock screens,After ten minutes.,2026-01-05,HQ',
			'',
		].join('\n');

		// 1. Missing Requirement stops with today's message.
		const vault = tempDir('tracking-must-not');
		expect((await cw(vault, LIST)).code).toBe(0);
		approveAll(vault);
		const setId = String(controls(vault)[0].block.import_set.id);
		const noReq = LIST.replace(',Requirement,', ',').replace(/,Review it monthly\.,/, ',').replace(/,Within a day\.,/, ',').replace(/,After ten minutes\.,/, ',');
		const reqStop = await cw(vault, noReq, '--set', setId);
		expect(reqStop.code).toBe(1);
		expect(reqStop.err).toContain('This file does not have the column "Requirement"');
		expect(reqStop.err).toContain('Nothing was changed.');

		// 2. Renamed Owner -> Control Owner cancels approvals with today's message, and renaming back recovers.
		const renamed = LIST.replace(',Owner,', ',Control Owner,');
		const renRes = await cw(vault, renamed, '--set', setId);
		expect(renRes.code).toBe(0);
		expect(renRes.out).toContain('3 approved evidence links need another look');
		expect(renRes.out).toContain('could not find exactly one column named "Owner"');
		expect(renRes.out).toContain('Control Owner');
		expect((await cw(vault, LIST, '--set', setId)).out).not.toContain('another look');

		// 3. 0.1.9-style set (no tracking_columns) still stops when Owner is dropped.
		const noListVault = tempDir('tracking-019');
		expect((await cw(noListVault, LIST, '--tracking-columns', 'none')).code).toBe(0);
		const noListSet = String(controls(noListVault)[0].block.import_set.id);
		const noListStop = await cw(noListVault, noOwner, '--set', noListSet);
		expect(noListStop.code).toBe(1);
		expect(noListStop.err).toContain('This file does not have the column "Owner"');
		expect(noListStop.err).toContain('Nothing was changed.');

		// 4. Mixed tracking_columns across notes still stops when Owner is dropped.
		const mixedVault = tempDir('tracking-mixed-cli');
		expect((await cw(mixedVault, LIST)).code).toBe(0);
		const mixedSet = String(controls(mixedVault)[0].block.import_set.id);
		const notePath = path.join(mixedVault, 'F/AC/AC-2.md');
		fs.writeFileSync(notePath, fs.readFileSync(notePath, 'utf8').replace(/    tracking_columns:\n      - Owner\n      - Last Reviewed\n/, ''));
		const mixedStop = await cw(mixedVault, noOwner, '--set', mixedSet);
		expect(mixedStop.code).toBe(1);
		expect(mixedStop.err).toContain('This file does not have the column "Owner"');
		expect(mixedStop.err).toContain('Nothing was changed.');

		// 5. Damaged tracking_columns list stops when Owner is dropped.
		const damagedVault = tempDir('tracking-damaged-cli');
		expect((await cw(damagedVault, LIST)).code).toBe(0);
		const damagedSet = String(controls(damagedVault)[0].block.import_set.id);
		for (const [rel] of readTree(damagedVault)) {
			if (!rel.startsWith('F/') || !rel.endsWith('.md')) continue;
			const full = path.join(damagedVault, rel);
			fs.writeFileSync(full, fs.readFileSync(full, 'utf8').replace(/    tracking_columns:\n      - Owner\n      - Last Reviewed\n/, '    tracking_columns: Owner\n'));
		}
		const damagedStop = await cw(damagedVault, noOwner, '--set', damagedSet);
		expect(damagedStop.code).toBe(1);
		expect(damagedStop.err).toContain('This file does not have the column "Owner"');
		expect(damagedStop.err).toContain('Nothing was changed.');

		// 6. Tracking column used in a folder template stops in both cw import --set and cw replay without moving notes.
		const folderVault = tempDir('tracking-folder-cli');
		const folderRecipe: Recipe = {
			recipe: 'owner-folders',
			source: { ontology: 'mine', levels: ['owner', 'control'] },
			target: {
				layout: [
					{ level: 'owner', mechanism: 'folder', template: '{Owner}' },
					{ level: 'control', mechanism: 'file', template: '{Control Name}.md' },
				],
				also_emit: {
					frontmatter: { managed: { control_id: '{Control ID}', owner: '{Owner}', requirement: '{Requirement}' } },
				},
			},
		};
		const folderData = await parseCSVFile(new File([LIST], 'mine.csv'), {});
		const folderFirst = await generateNotes(createFsApp(folderVault) as never, folderData, {
			name: 'mine', mapping: { hierarchy: [], frontmatter: [], links: [], body: [], filename: { template: '{Control Name}', sanitize: true } },
		}, {
			basePath: 'F', importSet: 'new', overwriteMode: 'replace', createFolders: true, sourceFileName: 'mine.csv',
			identityColumn: 'Control ID', trackingColumns: ['Owner'], recipeOverride: folderRecipe,
		});
		expect(folderFirst.errors).toEqual([]);
		const folderSet = folderFirst.importSetId!;
		const folderStop = await cw(folderVault, noOwner, '--set', folderSet);
		expect(folderStop.code).toBe(1);
		expect(folderStop.err).toContain('This file does not have the column "Owner"');
		expect(folderStop.err).toContain('Nothing was changed.');
		expect(fs.existsSync(path.join(folderVault, 'F/IT/Review access.md'))).toBe(true);
		expect(fs.existsSync(path.join(folderVault, 'F/Review access.md'))).toBe(false);
		const noOwnerFile = path.join(tempDir('tracking-folder-replay-src'), 'v2.csv');
		fs.writeFileSync(noOwnerFile, noOwner);
		const folderReplayIo = captureIo();
		expect(await runCli(['replay', '--vault', folderVault, '--source', noOwnerFile, '--set', folderSet], folderReplayIo.io)).toBe(1);
		expect(folderReplayIo.err.join('\n')).toContain('Template variable "Owner"');
	});
});

it.each(['csv', 'xlsx'])('fills categories under inferred ID-prefix folders and reports each count in %s', async extension => {
	const vault = tempDir('id-prefix');
	const source = path.join(tempDir('id-prefix-source'), `plain.${extension}`);
	const lines = ['Control ID,Family,Subfamily,Title', 'P-1,Doors,Locks,A', 'P-2,,,B', 'P-3,Alarms,,C', 'P-4,,Sirens,D', 'P-5,,,E'];
	if (extension === 'xlsx') {
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(lines.map(line => line.split(','))), 'Controls');
		XLSX.writeFile(wb, source);
	} else fs.writeFileSync(source, lines.join('\n'));
	const run = async (...args: string[]) => {
		const io = captureIo();
		const code = await runCli(['import', '--vault', vault, '--source', source, '--ontology', 'plain', ...args], io.io);
		expect({ code, err: io.err }).toEqual({ code: 0, err: [] });
		const actual = io.out.join('\n');
		expect(actual).toContain('Filled 3 blank cells in “Family”.');
		expect(actual).toContain('Filled 2 blank cells in “Subfamily”.');
		expect(actual).toContain('No blank cells were filled in “Title”.');
	};
	await run('--fill-down', 'Family,Subfamily,Title');
	const values = () => [...readTree(vault)].flatMap(([file, bytes]) => {
		if (!file.endsWith('.md')) return [];
		const fm = yaml.load(/^---\n([\s\S]*?)\n---/.exec(bytes.toString())![1]) as Record<string, any>;
		if (!fm.source_order) return [];
		expect(fm._crosswalker.import_set.fill_down_groups).toBeUndefined();
		return [[fm.curie, fm.Family, fm.Subfamily ?? null, fm._crosswalker.import_set.id]];
	}).sort();
	const id = values()[0][3];
	const expected = [['plain:P-1', 'Doors', 'Locks', id], ['plain:P-2', 'Doors', 'Locks', id],
		['plain:P-3', 'Alarms', null, id], ['plain:P-4', 'Alarms', 'Sirens', id], ['plain:P-5', 'Alarms', 'Sirens', id]];
	expect(values()).toEqual(expected);
	await run('--set', id);
	expect(values()).toEqual(expected);
});

it.each([true, false])('keeps nested repeats within their source groups across a partial refresh (repeat parent: %s)', async repeatParent => {
	const vault = tempDir('nested');
	const file = path.join(tempDir('layout'), 'folders.json');
	const recipe = {
		recipe: 'folders', source: { ontology: 'mine', levels: ['zone', 'control'] },
		target: {
			layout: [{ level: 'zone', mechanism: 'folder', template: '{Zone|optional}' },
				{ level: 'control', mechanism: 'file', template: '{Control Name}.md' }],
			also_emit: { frontmatter: { managed: { area: '{Area|optional}' } } },
			enrichment: { level_hubs: 'notes' },
		},
	};
	fs.writeFileSync(file, JSON.stringify(recipe));
	const csv = ['Control ID,Control Name,Zone,Area', '1,Gate,Doors,Locks', '2,Latch,Doors,',
		'3,Bell,Alarms,', '4,Sensor,Alarms,Sirens'].join('\n');
	const first = await cw(vault, csv, '--recipe', file, '--fill-down', repeatParent ? 'Zone,Area' : 'Area');
	expect(first).toMatchObject({ code: 0, err: '' });
	const pin = controls(vault)[0].block.import_set;
	expect(pin.fill_down).toEqual(repeatParent ? ['Area', 'Zone'] : ['Area']);
	expect(pin.fill_down_groups).toEqual(repeatParent ? undefined : ['Zone']);
	const read = (name: string) => fs.readFileSync(path.join(vault, `F/${name}.md`), 'utf8');
	expect(read('Doors/Latch')).toContain('area: Locks');
	expect(read('Alarms/Bell')).not.toContain('Locks');
	const before = read('Doors/Gate');
	const more = csv.replace('Locks', 'Keys') + '\n5,Horn,Alarms,';
	expect(await cw(vault, more, '--set', pin.id, '--skip-existing')).toMatchObject({ code: 0 });
	expect(read('Doors/Gate')).toBe(before);
	expect(read('Alarms/Horn')).toContain('area: Sirens');
	const owned = [...readTree(vault)].filter(([p]) => p.startsWith('F/') && p.endsWith('.md'));
	expect(owned.length).toBeGreaterThan(5); // Includes the category hubs.
	for (const [, bytes] of owned) {
		const fm = yaml.load(/^---\n([\s\S]*?)\n---/.exec(bytes.toString())![1]) as Record<string, any>;
		expect(fm._crosswalker.import_set).toEqual(pin);
	}
	expect(await cw(vault, more, '--set', pin.id)).toMatchObject({ code: 0 });
	if (!repeatParent) {
		const original = readTree(vault);
		const missing = await cw(vault, more.replace('Zone', 'Renamed'), '--set', pin.id);
		expect(missing.err).toContain('Restore that column');
		expect(readTree(vault)).toEqual(original);
	}
});

it('repeats only requested columns on new imports and reuses the choice on refresh', async () => {
	const csv = ['Control ID,Control Name,Family', '1,Gate,Doors', '2,Latch,', '3,Bell,Alarms', '4,Sensor,'].join('\n');
	const vault = tempDir('repeat');
	const first = await cw(vault, csv, '--fill-down', 'Family');
	expect(first).toMatchObject({ code: 0, err: '' });
	const latch = (dir: string) => controls(dir).find(item => item.curie === 'mine:2')!.block;
	const block = latch(vault);
	const notes = (dir: string) => [...readTree(dir).keys()].filter(file => file.startsWith('F/')).sort();
	const latchPath = notes(vault).find(file => /^curie: "?mine:2"?$/m.test(fs.readFileSync(path.join(vault, file), 'utf8')))!;
	const family = () => fs.readFileSync(path.join(vault, latchPath), 'utf8');
	expect(family()).toContain('Family: Doors');
	// The same notes in the same places as a sheet somebody filled in by hand.
	const byHand = tempDir('by-hand');
	await cw(byHand, csv.replace('Latch,', 'Latch,Doors').replace('Sensor,', 'Sensor,Alarms'));
	expect(notes(vault)).toEqual(notes(byHand));
	expect(latch(vault).review_cid).toBe(latch(byHand).review_cid);
	expect(block.import_set.fill_down).toEqual(['Family']);
	approveAll(vault);
	const next = await cw(vault, csv, '--set', block.import_set.id);
	expect(next.code).toBe(0);
	expect(next.out).not.toContain('another look');
	expect(latch(vault).review_cid).toBe(block.review_cid);
	expect(family()).toContain('Family: Doors');
	expect((await cw(vault, csv, '--set', block.import_set.id, '--fill-down', 'Family')).err).toContain('Remove --fill-down');
	const other = tempDir('no-repeat');
	await cw(other, csv);
	expect(latch(other).review_cid).not.toBe(block.review_cid);
});

it('chooses the layout from the repeated values, so a category never names the notes', async () => {
	// Written once per group, Family is unique per filled row and used to become the note name.
	const csv = ['Control ID,Family,Title', '1,Doors,Gate', '2,,Latch', '3,Alarms,Bell'].join('\n');
	const vault = tempDir('repeat-layout');
	const first = await cw(vault, csv, '--fill-down', 'Family');
	expect(first).toMatchObject({ code: 0, err: '' });
	expect(first.out).toContain('3 rows');
	expect(first.out).toContain('Filled 1 blank cell in “Family”.');
	expect(controls(vault).map(item => item.curie).sort()).toEqual(['mine:1', 'mine:2', 'mine:3']);
});
