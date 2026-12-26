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
