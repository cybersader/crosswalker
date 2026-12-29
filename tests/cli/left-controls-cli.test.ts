/**
 * `cw import` reporting for controls that left the source on refresh.
 *
 * Covers:
 * - Id-named refresh listing controls that left with possible matches in the same
 *   plain words as the plugin, adding only the removed mark to old notes (exit 0).
 * - Title-named same-file-name refusal listing the old and new pair while keeping
 *   exit code 1 and never printing "none" when missing controls were not checked.
 * - Limiting CLI output to 20 entries plus a remaining count.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { captureIo, installByteFile, tempDir } from './helpers';

installByteFile();

function writeCsv(dir: string, name: string, rows: Array<{ id: string; title: string; description: string }>): string {
	const filePath = path.join(dir, name);
	const lines = [
		'id,title,description',
		...rows.map((r) => `${r.id},"${r.title}","${r.description}"`),
	];
	fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
	return filePath;
}

describe('cw import controls that left the source', () => {
	it('lists renumbered, retitled, and removed controls and adds only its own record to old notes', async () => {
		const work = tempDir('cw-left-controls-id');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		const v1 = writeCsv(work, 'controls-v1.csv', [
			{ id: 'A-1', title: 'Access Control Policy', description: 'Maintain access control policy.' },
			{ id: 'A-2', title: 'Account Management', description: 'Manage user accounts.' },
			{ id: 'A-3', title: 'Access Enforcement', description: 'Enforce logical access.' },
			{ id: 'A-4', title: 'Audit Logging', description: 'Record security events.' },
			{ id: 'A-5', title: 'Legacy Check', description: 'Retired check.' },
		]);

		const first = captureIo();
		const code1 = await runCli(
			['import', '--vault', vault, '--source', v1, '--ontology', 'policy', '--destination', 'Frameworks/Policy', '--deterministic'],
			first.io,
		);
		expect(code1).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		// Add user text to A-1.md and record exact bytes.
		const oldA1 = path.join(vault, 'Frameworks/Policy/A/A-1.md');
		const altOldA1 = fs.existsSync(oldA1) ? oldA1 : path.join(vault, 'Frameworks/Policy/A-1.md');
		expect(fs.existsSync(altOldA1)).toBe(true);
		const editedBytes = `${fs.readFileSync(altOldA1, 'utf8')}\nLocal assessment: approved by team.\n`;
		fs.writeFileSync(altOldA1, editedBytes, 'utf8');

		const v2 = writeCsv(work, 'controls-v2.csv', [
			{ id: 'A-01', title: 'Access Control Policy', description: 'Maintain access control policy.' },
			{ id: 'B-2', title: 'Account Management', description: 'Manage user accounts.' },
			{ id: 'A-03', title: 'System Access Enforcement', description: 'Enforce logical access.' },
			{ id: 'A-4', title: 'Audit Logging', description: 'Record security events.' },
		]);

		const second = captureIo();
		const code2 = await runCli(
			['import', '--vault', vault, '--source', v2, '--set', setId, '--ontology', 'policy', '--destination', 'Frameworks/Policy', '--deterministic'],
			second.io,
		);
		expect(code2).toBe(0);
		const output = second.out.join('\n');
		expect(output).toContain('Controls no longer in the source (4):');
		expect(output).toContain('Nothing was moved or deleted, and your own text, properties and evidence links stay as they are.');
		expect(output).toContain('Evidence: link evidence to a control');
		expect(output).toContain('policy:A-1 (Access Control Policy)');
		expect(output).toContain('Possible match: policy:A-01 (Access Control Policy)');
		expect(output).toContain('Same title, and the control numbers differ only by zero padding, punctuation, or case.');
		expect(output).toContain('Possible match: policy:B-2 (Account Management)');
		expect(output).toContain('Same title with a different control number.');
		expect(output).toContain('Possible match: policy:A-03 (System Access Enforcement)');
		expect(output).toContain('the titles differ');
		expect(output).toContain('policy:A-5 (Legacy Check)');
		expect(output).toContain('No likely match was found in the updated source.');
		expect(output).not.toMatch(/orphan|—|·|•/i);

		// One line in the old note.
		expect(fs.readFileSync(altOldA1, 'utf8')).toBe(editedBytes.replace('_crosswalker:\n', '_crosswalker:\n  removed_from_source: true\n'));
	}, 60000);

	it('lists same-file-name refusals on title-named recipes without changing exit code 1', async () => {
		const work = tempDir('cw-left-controls-title');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		const recipePath = path.join(work, 'title-named.recipe.json');
		fs.writeFileSync(recipePath, JSON.stringify({
			recipe: 'policy-by-title',
			source: { ontology: 'policy', levels: ['control'] },
			target: {
				layout: [{ level: 'control', mechanism: 'file', template: '{title|fs-safe}.md' }],
				also_emit: {
					frontmatter: { managed: { title: '{title}' } },
					body: [{ template: '{description}', position: 'section', heading: 'Description' }],
				},
			},
		}, null, 2), 'utf8');

		const v1 = writeCsv(work, 'v1.csv', [
			{ id: 'A-1', title: 'Account Management', description: 'Manage accounts.' },
			{ id: 'A-2', title: 'Access Enforcement', description: 'Enforce access.' },
		]);
		const first = captureIo();
		expect(await runCli(
			['import', '--vault', vault, '--source', v1, '--recipe', recipePath, '--destination', 'Frameworks/Policy', '--deterministic'],
			first.io,
		)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		const oldNote = path.join(vault, 'Frameworks/Policy/Account Management.md');
		const before = `${fs.readFileSync(oldNote, 'utf8')}\nDo not overwrite me.\n`;
		fs.writeFileSync(oldNote, before, 'utf8');

		const v2 = writeCsv(work, 'v2.csv', [
			{ id: 'A-01', title: 'Account Management', description: 'Manage accounts.' },
			{ id: 'A-2', title: 'Access Enforcement', description: 'Enforce access.' },
		]);
		const second = captureIo();
		const code2 = await runCli(
			['import', '--vault', vault, '--source', v2, '--recipe', recipePath, '--set', setId, '--destination', 'Frameworks/Policy', '--deterministic'],
			second.io,
		);
		// Exit code stays 1 on refusal error.
		expect(code2).toBe(1);
		const errOut = second.err.join('\n');
		expect(errOut).toContain('Missing controls were not checked across the whole set');
		expect(errOut).toContain('Controls that may have left the source (1):');
		expect(errOut).not.toContain('recorded in each note');
		expect(errOut).toContain('policy:A-1 (Account Management)');
		expect(errOut).toContain('Possible match: policy:A-01 (Account Management) (not created yet)');
		expect(errOut).toContain('same file name');
		expect(fs.readFileSync(oldNote, 'utf8')).toBe(before);
	}, 60000);

	it('caps CLI output at 20 controls plus a remaining count', async () => {
		const work = tempDir('cw-left-controls-cap');
		const vault = path.join(work, 'vault');
		fs.mkdirSync(vault, { recursive: true });

		const rows1 = Array.from({ length: 26 }, (_, i) => ({
			id: `C-${i + 1}`,
			title: `Control ${i + 1}`,
			description: `Requirement ${i + 1}.`,
		}));
		const v1 = writeCsv(work, 'v1.csv', rows1);
		const first = captureIo();
		expect(await runCli(
			['import', '--vault', vault, '--source', v1, '--ontology', 'policy', '--destination', 'Frameworks/Cap', '--deterministic'],
			first.io,
		)).toBe(0);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];

		// Keep only C-26 so 25 controls leave.
		const v2 = writeCsv(work, 'v2.csv', [rows1[25]]);
		const second = captureIo();
		expect(await runCli(
			['import', '--vault', vault, '--source', v2, '--set', setId, '--ontology', 'policy', '--destination', 'Frameworks/Cap', '--deterministic'],
			second.io,
		)).toBe(0);
		const out = second.out.join('\n');
		expect(out).toContain('Controls no longer in the source (25):');
		expect(out).toContain('And 5 more controls no longer in the source.');
		const bulletLines = second.out.filter((line) => line.startsWith('- policy:C-'));
		expect(bulletLines).toHaveLength(20);
	}, 60000);
});

it('lists a group note that is no longer needed apart from the controls, and never marks it', async () => {
	const work = tempDir('cw-left-groups');
	const vault = path.join(work, 'vault');
	fs.mkdirSync(vault, { recursive: true });
	const write = (rows: string[]) => {
		const file = path.join(work, 'owned.csv');
		fs.writeFileSync(file, ['Control ID,Control Name,Description,Owner', ...rows].join('\n') + '\n', 'utf8');
		return file;
	};
	const rows = ['AC-1,Review access,Review access every quarter.,dana', ...['AC-2,Remove leavers', 'AC-3,Lock screens'].map((row) => `${row},Done without exception.,sam`)];
	const first = captureIo();
	expect(await runCli(['import', '--vault', vault, '--source', write(rows), '--ontology', 'mine', '--destination', 'Set', '--deterministic'], first.io)).toBe(0);
	expect(fs.existsSync(path.join(vault, 'Set/sam.md'))).toBe(true);
	const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
	const second = captureIo();
	// Drop one of sam's two controls so sam.md genuinely falls out of use under the same kept recipe.
	expect(await runCli(['import', '--vault', vault, '--source', write([rows[0], rows[2]]), '--set', setId, '--ontology', 'mine', '--deterministic'], second.io)).toBe(0);
	const output = second.out.join('\n');
	const [controls, groups] = output.split(/Group notes no longer in use \(\d+\):/);
	expect(controls).toContain('Controls no longer in the source (1):');
	expect(controls).toContain('mine:AC-2 (Remove leavers)');
	expect(controls).not.toContain('sam.md');
	expect(groups).toContain('They are not controls');
	expect(groups).toContain('- Set/sam.md');
	expect(fs.readFileSync(path.join(vault, 'Set/sam.md'), 'utf8')).not.toContain('removed_from_source');
}, 60000);
