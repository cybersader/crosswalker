import * as fs from 'node:fs';
import * as path from 'node:path';
import { runCli } from '../../cli/crosswalker';
import { captureIo, REPO, tempDir } from './helpers';

describe('cw validate', () => {
	it('reports that nothing was validated on an empty folder and keeps exit code 0', async () => {
		const vault = tempDir('validate-empty');
		const { io, out, err } = captureIo();
		const code = await runCli(['validate', '--vault', vault], io);
		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out).toEqual([
			'Checked 0 Crosswalker notes (0 other notes not checked). Nothing was validated. Check the folder path and confirm that Crosswalker notes have been imported there.',
		]);
		expect(out.join('\n')).not.toContain('all valid');
	});

	it('reports that nothing was validated on a folder with only ordinary Markdown notes and keeps exit code 0', async () => {
		const vault = tempDir('validate-ordinary');
		fs.mkdirSync(path.join(vault, 'Notes'), { recursive: true });
		fs.writeFileSync(path.join(vault, 'Notes/plain.md'), '# Plain note\nNot managed by Crosswalker.\n');
		const { io, out, err } = captureIo();
		const code = await runCli(['validate', '--vault', vault, '--folder', 'Notes'], io);
		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out).toEqual([
			'Checked 0 Crosswalker notes (1 other note not checked). Nothing was validated. Check the folder path and confirm that Crosswalker notes have been imported there.',
		]);
		expect(out.join('\n')).not.toContain('all valid');
	});

	it('reports all valid with exit code 0 for a valid imported vault', async () => {
		const vault = tempDir('validate-valid');
		const source = path.join(REPO, 'tests/fixtures/mapping-exchange/common.sssom.tsv');
		const imported = captureIo();
		expect(await runCli(['import', '--vault', vault, '--source', source, '--destination', 'Maps'], imported.io)).toBe(0);
		const checked = captureIo();
		const code = await runCli(['validate', '--vault', vault, '--folder', 'Maps'], checked.io);
		expect(code).toBe(0);
		expect(checked.err).toEqual([]);
		expect(checked.out.join('\n')).toMatch(/^Checked [1-9]\d* Crosswalker notes \(0 other notes not checked\): all valid\.$/);
	});

	it('returns exit code 2 and names problems for an invalid Crosswalker note', async () => {
		const vault = tempDir('validate-invalid');
		fs.mkdirSync(path.join(vault, 'Broken'), { recursive: true });
		fs.writeFileSync(path.join(vault, 'Broken/bad.md'), '---\nkind: concept\n_crosswalker:\n  version: 1\n---\n');
		const { io, out, err } = captureIo();
		const code = await runCli(['validate', '--vault', vault, '--folder', 'Broken'], io);
		expect(code).toBe(2);
		expect(out.join('\n')).toContain('Broken/bad.md:');
		expect(err[0]).toBe('Checked 1 Crosswalker notes (0 other notes not checked): 1 with problems.');
	});
});
