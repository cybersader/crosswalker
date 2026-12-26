/**
 * `cw import` recognizes the controls of a new list by the same column the
 * plugin does, so either one can refresh what the other imported.
 * Invented data only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { generateNotes } from '../../src/generation/generation-engine';
import { parseCSVFile } from '../../src/import/parsers/csv-parser';
import { captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

const LIST = ['Control ID,Control Name,Owner', 'AC-1,Review access,IT', 'AC-2,Remove leavers,HR', 'AC-3,Lock screens,IT', ''].join('\n');
const REWORDED = LIST.replace('Review access', 'Review access every quarter');

function write(text: string): string {
	const file = path.join(tempDir('id-column-source'), 'mine.csv');
	fs.writeFileSync(file, text);
	return file;
}

async function cw(vault: string, text: string, ...extra: string[]) {
	const io = captureIo();
	const code = await runCli(['import', '--vault', vault, '--source', write(text), '--destination', 'F', ...extra], io.io);
	return { code, out: io.out.join('\n'), err: io.err.join('\n') };
}

function concepts(vault: string): Array<{ file: string; curie: string; block: Record<string, unknown> }> {
	return [...readTree(vault)].flatMap(([file, bytes]) => {
		const match = file.startsWith('F/') ? /^---\n([\s\S]*?)\n---/.exec(bytes.toString()) : null;
		const fm = match ? yaml.load(match[1]) as Record<string, any> : null;
		// Only a note made from a source row carries its place in the source.
		return fm?.source_order ? [{ file, curie: fm.curie as string, block: fm._crosswalker.import_set }] : [];
	});
}
const curies = (vault: string): string[] => concepts(vault).map((note) => note.curie).sort();

describe('cw import of a list with an ID column', () => {
	it('records the column and gives the plugin\'s identities', async () => {
		const vault = tempDir('id-column');
		expect(await cw(vault, LIST)).toMatchObject({ code: 0, err: '' });
		expect(curies(vault)).toEqual(['mine:AC-1', 'mine:AC-2', 'mine:AC-3']);
		expect(concepts(vault)[0].block).toMatchObject({ derivation: 'declared-column-v1', identity_column: 'Control ID' });

		const plugin = tempDir('id-column-plugin');
		const data = await parseCSVFile(new File([LIST], 'mine.csv'), {});
		const result = await generateNotes(createFsApp(plugin) as never, data, {
			mapping: { hierarchy: [], links: [], body: [], frontmatter: [{ column: 'Control ID', key: 'control_id' }], filename: { template: '{Control Name}', sanitize: true } },
		}, { basePath: 'F', importSet: 'new', overwriteMode: 'skip', createFolders: true, sourceFileName: 'mine.csv', identityColumn: 'Control ID' });
		expect(result.errors).toEqual([]);
		expect(concepts(plugin).map((note) => note.file)).toContain('F/Review access.md');
		expect(curies(plugin)).toEqual(curies(vault));

		// Refreshed by the command line, the plugin's notes stay the same three controls.
		expect(await cw(plugin, REWORDED, '--set', result.importSetId!)).toMatchObject({ code: 0, err: '' });
		expect(curies(plugin)).toEqual(['mine:AC-1', 'mine:AC-2', 'mine:AC-3']);
	});

	it('names a repeated ID and a blank one, and imports the rest', async () => {
		const vault = tempDir('id-column-refused');
		const many = Array.from({ length: 25 }, (_, i) => `B-${i},Rule ${i},IT`).join('\n');
		const result = await cw(vault, `${LIST}${many}\nAC-1,Approve access,IT\n,Encrypt laptops,IT\n`);
		expect(result.code).toBe(1);
		expect(result.err).toContain('"Approve access" uses the Control ID "AC-1", which row 1 already uses');
		expect(result.err).toContain('"Encrypt laptops" has no value in the "Control ID" column');
		expect(result.err).not.toContain('..');
		expect(curies(vault)).toHaveLength(28);
	});

	it('takes the column named by hand, or none, and refuses it where it cannot apply', async () => {
		const owner = tempDir('id-column-flag');
		expect((await cw(owner, LIST, '--identity-column', 'Control Name')).code).toBe(0);
		expect(concepts(owner)[0].block.identity_column).toBe('Control Name');
		const none = tempDir('id-column-none');
		expect((await cw(none, LIST, '--identity-column', 'none')).code).toBe(0);
		expect(concepts(none)[0].block).not.toHaveProperty('identity_column');
		expect((await cw(tempDir('id-column-typo'), LIST, '--identity-column', 'Controll')).err).toContain('Its columns are: Control ID, Control Name, Owner');
		expect((await cw(owner, LIST, '--set', String(concepts(owner)[0].block.id), '--identity-column', 'Owner')).err).toContain('remove --identity-column');
	});

	it('stops a refresh whose file no longer has the column', async () => {
		const vault = tempDir('id-column-lost');
		await cw(vault, LIST);
		const before = readTree(vault);
		const result = await cw(vault, LIST.replace('Control ID', 'Reference'), '--set', String(concepts(vault)[0].block.id));
		expect(result.code).toBe(1);
		expect(result.err).toContain('Rename the matching column in your file back to "Control ID"');
		expect([...readTree(vault)].filter(([file]) => file.startsWith('F/'))).toEqual([...before].filter(([file]) => file.startsWith('F/')));
	});
});
