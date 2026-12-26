/**
 * `cw import` suggests, records and reports tracking columns as the wizard does.
 * Invented data only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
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
});
