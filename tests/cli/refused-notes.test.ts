/**
 * CW-H3: a note the run refuses to overwrite is named on the command line and in
 * the run record, for a framework refresh and for a mapping refresh. The exit
 * code stays 0: the rest of the import landed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { REPO, captureIo, installByteFile, readTree, tempDir } from './helpers';

installByteFile();

const CASES = [
	['framework', ['--source', path.join(REPO, 'tools/fixtures/synthetic/nist-mini.csv'), '--ontology', 'nist-mini', '--destination', 'Notes'], 'err'],
	['mapping', ['--source', path.join(REPO, 'tests/fixtures/mapping-exchange/common.sssom.tsv'), '--destination', 'Notes'], 'out'],
] as const;

it.each(CASES)('a %s refresh names the note it refused and keeps it byte for byte', async (_kind, source, stream) => {
	const vault = tempDir('refused-note');
	const first = captureIo();
	expect(await runCli(['import', '--vault', vault, ...source], first.io)).toBe(0);
	const setId = /Set id: (iset-[a-z0-9]+)\./.exec(first.out.join('\n'))![1];
	const note = [...readTree(vault)].find(([file, bytes]) => file.startsWith('Notes/') && /^curie:/m.test(bytes.toString()) && !/^kind: mapping-set/m.test(bytes.toString()))![0];
	// A pasted copy of the body leaves two managed regions, which nothing can merge safely.
	const target = path.join(vault, note);
	const original = fs.readFileSync(target, 'utf8');
	const broken = original + original.split('\n---\n')[1];
	fs.writeFileSync(target, broken);

	const second = captureIo();
	const code = await runCli(['import', '--vault', vault, ...source, '--set', setId], second.io);

	expect(fs.readFileSync(target, 'utf8')).toBe(broken);
	const line = second[stream].find((text) => text.includes(note));
	expect(line).toContain("could not read this note's body markers");
	expect(line).toContain('then import again');
	expect(code).toBe(0);
	const records = path.join(vault, '_crosswalker/executions');
	const warned = fs.readdirSync(records).filter((name) => name.endsWith('.json'))
		.map((name) => JSON.parse(fs.readFileSync(path.join(records, name), 'utf8')))
		.flatMap((record) => record.warnings ?? []);
	expect(warned).toEqual([expect.objectContaining({ code: 'generation.duplicate-region', path: note })]);
}, 60000);
