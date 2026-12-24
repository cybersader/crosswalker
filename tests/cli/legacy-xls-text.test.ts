/** @jest-environment node */
/**
 * Text in Excel 5.0/95 files through a real `cw` process. Jest loads a different
 * SheetJS build than Bun does, so an in-process test cannot see this problem.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import { REPO, readTree, tempDir } from './helpers';

it('reads Cyrillic text from an Excel 95 workbook', () => {
	const dir = tempDir('legacy-xls');
	const name = '\u041F\u0440\u0438\u043C\u0435\u0440'; // Cyrillic for "Example"
	// SheetJS cannot write Cyrillic to this format. Write a placeholder, then put in
	// the Windows-1251 bytes and mark the file as using that code page, as Excel does.
	const placeholder = 'QZXWVK';
	const book = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['id', 'name'], ['LAB-1', placeholder], ['LAB-2', `${placeholder} 2`]]), 'Data');
	const bytes = XLSX.write(book, { type: 'buffer', bookType: 'biff5' }) as Buffer;
	const swap = (from: Buffer, to: number[]): number => {
		let count = 0;
		for (let at = bytes.indexOf(from); at !== -1; at = bytes.indexOf(from, at + to.length)) { Buffer.from(to).copy(bytes, at); count++; }
		return count;
	};
	expect(swap(Buffer.from(placeholder, 'latin1'), [0xcf, 0xf0, 0xe8, 0xec, 0xe5, 0xf0])).toBe(2);
	const codePage = [0x42, 0x00, 0x02, 0x00];
	expect(swap(Buffer.from([...codePage, 0xe4, 0x04]), [...codePage, 0xe3, 0x04])).toBe(1); // 1252 to 1251
	fs.writeFileSync(path.join(dir, 'invented.xls'), bytes);

	const result = spawnSync('bun', ['--preload', './cli/preload.ts', 'cli/main.ts', 'import', '--vault', path.join(dir, 'vault'),
		'--source', path.join(dir, 'invented.xls'), '--ontology', 'invented', '--destination', 'F'], { cwd: REPO, encoding: 'utf8', timeout: 15_000 });

	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	const notes = [...readTree(path.join(dir, 'vault')).values()].map(String);
	expect(notes.filter((note) => note.includes(`name: ${name}`))).toHaveLength(2);
});
