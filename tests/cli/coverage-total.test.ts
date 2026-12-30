/**
 * What the coverage total counts, checked through a real import: the rows of the
 * source, never the notes Crosswalker makes to group them, and never fewer.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { createFsApp } from '../../cli/fs-app';
import { evidenceCoverageByConcept } from '../../src/tier2/evidence-coverage';
import { applyMigrations } from '../../src/tier2/migrations';
import { projectFromTier1 } from '../../src/tier2/projector';
import { scanControlCandidates } from '../../src/views/evidence-link-modal';
import { captureIo, installByteFile, tempDir } from './helpers';

import { generateFromRecipe } from '../../src/generation/generation-engine';
import { parseJSONFile } from '../../src/import/parsers/json-parser';

const { DatabaseSync } = require('node:sqlite');
installByteFile();

async function totals(csv: string[][], flags: string[], framework: string) {
	const vault = tempDir('coverage-total-');
	const source = path.join(tempDir('coverage-source-'), 'list.csv');
	fs.writeFileSync(source, csv.map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n'));
	const io = captureIo();
	expect([await runCli(['import', '--vault', vault, '--source', source, '--destination', 'Set', ...flags], io.io), io.err]).toEqual([0, expect.anything()]);
	const sqlite = new DatabaseSync(':memory:');
	const db = { exec(input: any) {
		if (typeof input === 'string') { sqlite.exec(input); return; }
		const statement = sqlite.prepare(input.sql);
		if (input.rowMode === 'array') statement.setReturnArrays(true);
		const bind = input.bind ?? {};
		return input.returnValue === 'resultRows' ? statement.all(bind) : void statement.run(bind);
	} };
	await applyMigrations(db as any);
	const app = createFsApp(vault);
	expect(await projectFromTier1(app as any, db as any, { projectionMode: 'coverage' })).toMatchObject({ success: true });
	const counted = (await evidenceCoverageByConcept(db as any, framework)).map((row) => row.curie).sort();
	const offered = (await scanControlCandidates(app as any)).controls.map((control) => control.curie).sort();
	sqlite.close();
	const notes = fs.readdirSync(path.join(vault, 'Set'), { recursive: true }).filter((file) => String(file).endsWith('.md')).length;
	return { counted, offered, notes };
}

const text = (n: string) => `The organization documents and maintains rule ${n} for every system in scope and checks it each year.`;

it('counts a plain list, not its folder and category notes', async () => {
	const rows = ['AC-1', 'AC-2', 'AU-1', 'AU-2'];
	const result = await totals([['ID', 'Control Name', 'Category', 'Description'],
		...rows.map((id) => [id, `Rule ${id}`, id.startsWith('AC') ? 'Access' : 'Audit', text(id)])], ['--ontology', 'acme'], 'acme');
	expect(result.notes).toBeGreaterThan(rows.length);
	expect(result.counted).toEqual(rows.map((id) => `acme:${id}`));
	expect(result.offered).toEqual(result.counted);
});

it('counts published controls with the recommended recipe, not the families it adds', async () => {
	const rows = ['AC-1', 'AC-2', 'AC-2(1)', 'AU-1'];
	const result = await totals([['identifier', 'name', 'control_text', 'discussion', 'related'],
		...rows.map((id) => [id, `Rule ${id}`, text(id), 'Made up.', ''])], ['--recipe', 'nist-800-53-linked'], 'nist-800-53');
	expect(result.notes).toBeGreaterThan(rows.length);
	expect(result.counted).toHaveLength(rows.length);
	expect(result.offered).toEqual(result.counted);
});

it('never drops a requirement because the source has its own kind column', async () => {
	const result = await totals([['ID', 'Name', 'kind', 'Description'],
		['XX-1', 'One', 'control', text('1')], ['XX-2', 'Two', 'facet', text('2')], ['XX-3', 'Three', 'hub', text('3')]], ['--ontology', 'odd'], 'odd');
	expect(result.counted).toEqual(['odd:XX-1', 'odd:XX-2', 'odd:XX-3']);
});

/** Every bundled recipe whose publisher file marks withdrawn entries, on invented rows of the same shape. */
describe('entries the publisher marks as withdrawn', () => {
	const csf = [['Function', 'Category', 'Subcategory', 'Implementation Examples'],
		['', '', 'ZZ.AA-01: Records marked [Withdrawn: by request] are kept', 'Ex1: Made up'],
		['', '', 'ZZ.AA-02: [Withdrawn: Incorporated into ZZ.AA-01]', ''],
		['', '', 'ZZ.AA-03: Withdrawn consent is honored', 'Ex1: Made up']];
	it.each(['nist-csf-2-flat', 'nist-csf-2-linked'])('%s leaves out the marker after the ID, not the word in an outcome', async (id) => {
		const { counted, offered } = await totals(csf, ['--recipe', id], 'nist-csf-2');
		expect(counted).toEqual(['nist-csf-2:ZZ.AA-01', 'nist-csf-2:ZZ.AA-03']);
		expect(offered).toEqual(counted);
	});

	const catalog = [['identifier', 'name', 'control_text', 'discussion', 'related'],
		['ZZ-1', 'Rule one', 'Handle requests Withdrawn: by the sender.', 'Withdrawn requests are common.', ''],
		['ZZ-2', 'Rule two', 'Withdrawn: incorporated into ZZ-1.', '', ''],
		['ZZ-3', 'Rule three', 'Addressed elsewhere.', 'Withdrawn: incorporated into .', ''],
		// NIST's Excel catalog writes the same marker with a bracket.
		['ZZ-4', 'Rule four', '[Withdrawn: Incorporated into ZZ-1.]', '', ''],
		['ZZ-5', 'Rule five', 'Keep every [Withdrawn: reason] entry.', '', '']];
	it.each(['nist-800-53-r5-flat', 'nist-800-53-r5-nested', 'nist-800-53-linked'])('%s reads the marker at the start of either text', async (id) => {
		expect((await totals(catalog, ['--recipe', id], 'nist-800-53')).counted).toEqual(['nist-800-53:ZZ-1', 'nist-800-53:ZZ-5']);
	});

	it.each(['nist-csf-2-cprt', 'nist-csf-2-cprt-linked', 'nist-csf-2-cprt-hierarchical'])('%s reads the separate list of reasons', async (id) => {
		const element = (element_type: string, element_identifier: string, text: string) => ({ element_type, element_identifier, title: '', text, doc_identifier: 'X' });
		const elements = [element('subcategory', 'ZZ.AA-01', 'Withdrawn consent is honored'), element('subcategory', 'ZZ.AA-02', 'An outcome'), element('withdraw_reason', 'WR-ZZ.AA-02', 'Moved to ZZ.AA-01')];
		const data = await parseJSONFile(new File([JSON.stringify({ response: { elements: { elements } } })], 'export.json'), { iterator: '$.response.elements.elements[*]' });
		const vault = tempDir('coverage-cprt-');
		const app = createFsApp(vault) as any;
		const recipe = JSON.parse(fs.readFileSync(path.join(__dirname, `../../recipes/import/${id}.json`), 'utf8'));
		expect(await generateFromRecipe(app, data, recipe, { basePath: 'Set', importSet: 'new', overwriteMode: 'replace', createFolders: true })).toMatchObject({ errors: [], withdrawn: 1 });
		expect((await scanControlCandidates(createFsApp(vault) as any)).withdrawn).toEqual([expect.stringContaining('/ZZ.AA-02.md')]);
	});

	it('tells someone with an earlier copy of the recipe how to leave them out', async () => {
		const vault = tempDir('coverage-copy-');
		const source = path.join(tempDir('coverage-copy-source-'), 'list.csv');
		fs.writeFileSync(source, csf.map((row) => row.map((cell) => `"${cell}"`).join(',')).join('\n'));
		const old = JSON.parse(fs.readFileSync(path.join(__dirname, '../../recipes/import/nist-csf-2.json'), 'utf8'));
		delete old.source.withdrawn;
		const file = path.join(path.dirname(source), 'old.json');
		fs.writeFileSync(file, JSON.stringify(old));
		const run = async (...flags: string[]) => {
			const io = captureIo();
			expect([await runCli(['import', '--vault', vault, '--source', source, ...flags], io.io), io.err]).toEqual([0, []]);
			return String(io.out);
		};
		const set = /iset-[a-z0-9]{6}/.exec(await run('--recipe', file, '--destination', 'Set'))![0];
		expect(await run('--set', set)).toContain('refresh once with --recipe nist-csf-2-flat.');
		expect(await run('--set', set, '--recipe', 'nist-csf-2-flat')).toContain('The publisher marks 1 control in this file as withdrawn.');
		// From here on the set's own copy says it.
		const again = await run('--set', set);
		expect(again).toContain('The publisher marks 1 control');
		expect(again).not.toContain('refresh once with');
	});
});
