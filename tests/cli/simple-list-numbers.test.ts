/**
 * Issue 294: an ordinary control list stays a control list when a column holds
 * plain numbers. `cw import` with no recipe read `3` as an identifier, so it took
 * the file for a mapping file, or the column for links to another framework.
 * Invented data only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

type Note = Record<string, unknown>;

async function importTwice(rows: string[]): Promise<{ concepts: Map<string, Note>; files: string[] }> {
	const vault = tempDir('simple-list');
	const source = path.join(tempDir('simple-list-source'), 'invented.csv');
	fs.writeFileSync(source, rows.join('\n') + '\n');
	const args = ['import', '--vault', vault, '--source', source, '--ontology', 'invented', '--destination', 'F', '--deterministic'];

	const first = captureIo();
	const code = await runCli(args, first.io);
	expect({ code, err: first.err }).toEqual({ code: 0, err: [] });
	const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
	const notes = (): Map<string, Buffer> => new Map([...readTree(vault)].filter(([file]) => file.endsWith('.md')));
	const before = notes();

	const again = captureIo();
	expect(await runCli([...args, '--set', setId], again.io)).toBe(0);
	expect(again.err).toEqual([]);
	expect(again.out.join('\n')).toMatch(/\b0 created, 0 updated\b/);
	expect(notes()).toEqual(before);

	const checked = captureIo();
	expect(await runCli(['validate', '--vault', vault], checked.io)).toBe(0);

	const concepts = new Map<string, Note>();
	for (const [file, bytes] of before) {
		const match = /^---\n([\s\S]*?)\n---/.exec(bytes.toString());
		if (!match) continue;
		const fm = yaml.load(match[1]) as Note;
		if (typeof fm.title === 'string' && typeof fm.curie === 'string' && file.startsWith('F/')) concepts.set(path.basename(file, '.md'), fm);
	}
	return { concepts, files: [...before.keys()] };
}

/** The notes for the rows, without folder index notes and shared-value hubs. */
function rowsOf(concepts: Map<string, Note>, ids: string[]): Note[] {
	return ids.map((id) => {
		const note = concepts.get(id);
		if (!note) throw new Error(`No note for ${id}; have ${[...concepts.keys()].join(', ')}`);
		return note;
	});
}

/** A column with repeated values keeps its header's capitals as the key; others are lowercase. */
function property(note: Note, column: string): unknown {
	const key = Object.keys(note).find((name) => name.toLowerCase() === column.toLowerCase());
	return key === undefined ? undefined : note[key];
}

describe('cw import of a control list with a column of plain numbers', () => {
	it.each([
		['the reported file', ['3', '4']],
		['repeated ranks', ['3', '4', '4']],
		['distinct ranks', ['1', '2', '3']],
	])('writes one note per control with its rank: %s', async (_label, ranks) => {
		const titles = ['Sample', 'Other', 'Third'];
		const ids = ranks.map((_, i) => `LAB-${i + 1}`);
		const { concepts, files } = await importTwice(['id,Rank,Title', ...ranks.map((rank, i) => `${ids[i]},${rank},${titles[i]}`)]);
		rowsOf(concepts, ids).forEach((note, i) => {
			expect(note).toMatchObject({ curie: `invented:${ids[i]}`, title: titles[i] });
			expect(property(note, 'rank')).toBe(ranks[i]);
			expect(note).not.toHaveProperty('subject_id');
		});
		expect(files.filter((file) => file.includes('mappings/'))).toEqual([]);
	}, 60000);

	it.each([
		['Year', ['2021', '2022', '2022', '2023']],
		['Order', ['1', '2', '3', '4']],
		['Count', ['12', '0', '1,200', '7']],
		['Level', ['1', '2', '2', '1']],
		['Score', ['7.5', '8.1', '8.1', '9.9']],
		['Reviewed', ['2024-01-02', '2024-02-03', '2024-02-03', '2024-03-04']],
	])('accepts a %s column in any position', async (header, values) => {
		const titles = ['Sample', 'Other', 'Third', 'Fourth'];
		const cell = (v: string): string => (v.includes(',') ? `"${v}"` : v);
		for (const numberFirst of [false, true]) {
			const { concepts, files } = await importTwice([
				numberFirst ? `${header},id,Title` : `id,${header},Title`,
				...values.map((v, i) => (numberFirst ? `${cell(v)},LAB-${i + 1},${titles[i]}` : `LAB-${i + 1},${cell(v)},${titles[i]}`)),
			]);
			rowsOf(concepts, values.map((_, i) => `LAB-${i + 1}`)).forEach((note, i) => {
				expect(note).toMatchObject({ curie: `invented:LAB-${i + 1}`, title: titles[i] });
				expect(property(note, header)).toBe(values[i]);
				expect(note).not.toHaveProperty('parent');
			});
			expect(files.filter((file) => file.includes('mappings/'))).toEqual([]);
		}
	}, 120000);

	it('does not turn ranks into CIS Controls mappings when the titles are long', async () => {
		const { files } = await importTwice([
			'id,Rank,Title',
			'LAB-1,3,Keep a written list of every invented badge',
			'LAB-2,4,Return every invented badge at the end of the day',
			'LAB-3,4,Report an invented badge that has gone missing',
		]);
		expect(files.filter((file) => file.includes('mappings/'))).toEqual([]);
	}, 60000);

	it('names links an earlier version invented, and changes none of them, when the list is refreshed', async () => {
		const vault = tempDir('invented-links');
		const source = path.join(tempDir('invented-links-source'), 'invented.csv');
		const list = (withLinks: boolean): void => fs.writeFileSync(source, [['id', 'CIS Controls', 'Title'],
			['LAB-1', '3', 'Keep a written list of every invented badge'],
			['LAB-2', '4', 'Return every invented badge at the end of the day'],
			['LAB-3', '4', 'Report an invented badge that has gone missing'],
		].map(([id, link, title]) => (withLinks ? [id, link, title] : [id, title]).join(',')).join('\n') + '\n');
		const args = ['import', '--vault', vault, '--source', source, '--ontology', 'invented', '--destination', 'F', '--deterministic'];
		// A column headed for CIS still makes the links 0.1.8 also made from a rank.
		list(true);
		const first = captureIo();
		expect(await runCli(args, first.io)).toBe(0);
		expect(first.err).toEqual([]);
		const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
		const links = (): string[] => [...readTree(vault)].filter(([file]) => file.includes('mappings/')).map(([file, bytes]) => `${file}\n${bytes}`);
		const before = links();
		expect(before.length).toBeGreaterThan(0);

		list(false);
		const again = captureIo();
		expect(await runCli([...args, '--set', setId, '--recipe', 'default'], again.io)).toBe(0);
		expect(again.err.filter((line) => line.includes('Mapping links from an earlier import were left as they are'))).toHaveLength(1);
		expect(links()).toEqual(before);

		// A damaged set id elsewhere in the vault does not fail a finished import.
		fs.writeFileSync(path.join(vault, 'Damaged.md'), '---\ntitle: Damaged\n_crosswalker:\n  import_set:\n    id: iset-not-valid\n---\n');
		const damaged = captureIo();
		const code = await runCli([...args, '--set', setId, '--recipe', 'default'], damaged.io);
		expect({ code, stopped: damaged.err.filter((line) => /failed/i.test(line)) }).toEqual({ code: 0, stopped: [] });
	}, 60000);

	it('two number columns do not link to each other', async () => {
		const { concepts } = await importTwice(['id,Order,Level,Title', 'LAB-1,1,1,Sample', 'LAB-2,2,2,Other', 'LAB-3,3,2,Third', 'LAB-4,4,1,Fourth']);
		for (const note of rowsOf(concepts, ['LAB-1', 'LAB-2', 'LAB-3', 'LAB-4'])) expect(note).not.toHaveProperty('parent');
	}, 60000);

	it.each([
		['ranks', ['3', '4', '4']],
		['levels that repeat the ids', ['1', '2', '2', '1']],
	])('names the notes by the id column when the ids are plain numbers too, with %s', async (_label, values) => {
		const ids = values.map((_, i) => String(i + 1));
		const { concepts } = await importTwice(['id,Rank,Title', ...ids.map((id, i) => `${id},${values[i]},Title ${'ABCD'[i]}`)]);
		rowsOf(concepts, ids).forEach((note, i) => {
			expect(note.curie).toBe(`invented:${ids[i]}`);
			expect(note).not.toHaveProperty('parent');
			expect(property(note, 'rank')).toBe(values[i]);
		});
	}, 60000);
});
