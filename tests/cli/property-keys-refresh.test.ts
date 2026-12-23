/**
 * Property keys that need quotes, and headers that share a default key, through
 * the default `cw import` recipe and a refresh of the same set.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

// eslint-disable-next-line @typescript-eslint/no-var-requires
const yaml = require('js-yaml') as { load: (s: string) => unknown };

it('keeps every column once and leaves notes unchanged when the same file is refreshed', async () => {
	const vault = tempDir('property-keys');
	const source = path.join(tempDir('property-keys-source'), 'invented.csv');
	fs.writeFileSync(source, [
		'id,012,Yes,Title,TITLE,Remark',
		'LAB-1,seen,ok,Sample badge,SAMPLE BADGE,?',
		'LAB-2,open,ok,Sample roster,SAMPLE ROSTER,~',
	].join('\n') + '\n');
	const args = ['import', '--vault', vault, '--source', source, '--ontology', 'invented', '--destination', 'Frameworks/Invented', '--deterministic'];

	const first = captureIo();
	expect(await runCli(args, first.io)).toBe(0);
	const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
	const before = readTree(path.join(vault, 'Frameworks'));
	const note = [...before.values()].map(String).find((text) => text.includes('Sample badge'))!;
	const properties = yaml.load(/^---\n([\s\S]*?)\n---/.exec(note)![1]) as Record<string, unknown>;
	expect(properties).toMatchObject({ '012': 'seen', yes: 'ok', title: 'Sample badge', title_2: 'SAMPLE BADGE', remark: '?' });
	expect(note).toContain('\n"012": seen\nyes: ok\n');

	// A property the user adds, including an unquoted date, survives a refresh as typed.
	const [file, bytes] = [...before].find(([, text]) => String(text).includes('Sample badge'))!;
	const target = path.join(vault, 'Frameworks', file);
	fs.writeFileSync(target, String(bytes).replace('\ntitle:', '\ncreated: 2024-01-05\ntitle:'));
	expect(await runCli([...args, '--set', setId], captureIo().io)).toBe(0);
	expect(fs.readFileSync(target, 'utf8')).toMatch(/^created: "?2024-01-05"?$/m);
	fs.writeFileSync(target, bytes);

	for (let run = 0; run < 2; run++) {
		const again = captureIo();
		expect(await runCli([...args, '--set', setId], again.io)).toBe(0);
		expect(again.out.join('\n')).toContain('0 updated');
		expect(readTree(path.join(vault, 'Frameworks'))).toEqual(before);
	}
});
