/**
 * xlsx-reader-parity.test.ts — pins SheetJS reader behavior across the project's
 * three workbook readers (xlsx-parser, mapping-readers, licensed-workbook-readers)
 * using made-up data only, plus prototype-pollution guards for __proto__ headers,
 * sheet names, and comment refs (CVE-2023-30533).
 */

import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { TextEncoder, TextDecoder } from 'node:util';
import * as XLSX from 'xlsx';
import { listXLSXSheets, parseXLSXFile, peekXLSXBytes } from '../src/import/parsers/xlsx-parser';
import { readOlirWorkbookDetails } from '../src/import/stack/mapping-readers';
import { workbookTable } from '../src/import/stack/licensed-workbook-readers';

Object.assign(globalThis, { TextDecoder, TextEncoder });

function makeFile(bytes: Uint8Array, name: string): File {
	const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
	const file = new File([ab], name);
	if (typeof file.arrayBuffer !== 'function') {
		(file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () => ab.slice(0);
	}
	return file;
}

/** Excel keeps typed text in a shared table (`shared`). SheetJS writes it as formula text unless asked. */
function writeBytes(wb: XLSX.WorkBook, bookType: XLSX.BookType = 'xlsx', shared = false): Uint8Array {
	const raw = XLSX.write(wb, { type: 'array', bookType, bookSST: shared }) as ArrayBuffer | Uint8Array;
	return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
}

/** Rename a sheet directly in xl/workbook.xml so the bytes carry an authentic sheet name (e.g. __proto__). */
function renameSheetInXlsxBytes(bytes: Uint8Array, fromName: string, toName: string): Uint8Array {
	const entries = unzipSync(bytes);
	const xml = strFromU8(entries['xl/workbook.xml']);
	const updated = xml.replace(`name="${fromName}"`, `name="${toName}"`);
	if (updated === xml) throw new Error(`Sheet name "${fromName}" not found in xl/workbook.xml`);
	entries['xl/workbook.xml'] = strToU8(updated);
	return zipSync(entries);
}

/** Rewrite a worksheet comment's cell ref in xl/comments1.xml (CVE-2023-30533 vector). */
function rewriteCommentRefInXlsxBytes(bytes: Uint8Array, fromRef: string, toRef: string): Uint8Array {
	const entries = unzipSync(bytes);
	const commentPath = Object.keys(entries).find((p) => /^xl\/comments\d+\.xml$/.test(p));
	if (!commentPath) throw new Error('Expected a worksheet comments XML entry in workbook');
	const xml = strFromU8(entries[commentPath]);
	const updated = xml.replace(`ref="${fromRef}"`, `ref="${toRef}"`);
	if (updated === xml) throw new Error(`Comment ref "${fromRef}" not found in ${commentPath}`);
	entries[commentPath] = strToU8(updated);
	return zipSync(entries);
}

describe('SheetJS workbook reader parity (made-up data)', () => {
	it('preserves text-like numbers, 2-decimal formats, dates/times, percentages, and cached formula results', async () => {
		const wb = XLSX.utils.book_new();
		const ws: XLSX.WorkSheet = {
			'!ref': 'A1:K5',
			A1: { t: 's', v: 'id' },
			B1: { t: 's', v: 'text_code' },
			C1: { t: 's', v: 'two_dec' },
			D1: { t: 's', v: 'grouped' },
			E1: { t: 's', v: 'date_iso' },
			F1: { t: 's', v: 'date_us' },
			G1: { t: 's', v: 'time_only' },
			H1: { t: 's', v: 'datetime' },
			I1: { t: 's', v: 'pct_int' },
			J1: { t: 's', v: 'pct_dec' },
			K1: { t: 's', v: 'formula_cached' },

			A2: { t: 's', v: 'R-1' },
			B2: { t: 's', v: '4.10' },
			C2: { t: 'n', v: 4.1, z: '0.00' },
			D2: { t: 'n', v: 1234.5, z: '#,##0.00' },
			E2: { t: 'n', v: 45292, z: 'yyyy-mm-dd' },
			F2: { t: 'n', v: 45657, z: 'mm/dd/yyyy' },
			G2: { t: 'n', v: 0.5625, z: 'hh:mm:ss' },
			H2: { t: 'n', v: 45292.375, z: 'yyyy-mm-dd hh:mm' },
			I2: { t: 'n', v: 0.25, z: '0%' },
			J2: { t: 'n', v: 0.125, z: '0.00%' },
			K2: { t: 'n', f: 'SUM(1,2)', v: 3, z: '0.00' },

			A3: { t: 's', v: 'R-2' },
			B3: { t: 's', v: '1.0' },
			C3: { t: 'n', v: 1, z: '0.00' },
			D3: { t: 'n', v: -42.5, z: '#,##0.00' },
			E3: { t: 'n', v: 44927, z: 'yyyy-mm-dd' },
			F3: { t: 'n', v: 45000, z: 'm/d/yy' },
			G3: { t: 'n', v: 0.25, z: 'h:mm AM/PM' },
			H3: { t: 'n', v: 45658.999305555555, z: 'yyyy-mm-dd hh:mm:ss' },
			I3: { t: 'n', v: 1, z: '0%' },
			J3: { t: 'n', v: 0.005, z: '0.00%' },
			K3: { t: 's', f: '"AC-"&"01"', v: 'AC-01' },

			A4: { t: 's', v: 'R-3' },
			B4: { t: 's', v: '007' },
			C4: { t: 'n', v: 0.05, z: '0.00' },
			D4: { t: 'n', v: 0, z: '#,##0.00' },
			E4: { t: 'n', v: 45351, z: 'yyyy-mm-dd' },
			F4: { t: 's', v: '2026-06-15' },
			G4: { t: 'n', v: 0, z: 'hh:mm:ss' },
			H4: { t: 'n', v: 45292.5, z: 'm/d/yyyy h:mm' },
			I4: { t: 'n', v: 0, z: '0%' },
			J4: { t: 'n', v: 0.9999, z: '0.00%' },
			K4: { t: 'b', f: 'TRUE()', v: true },

			A5: { t: 's', v: 'R-4' },
			B5: { t: 'n', v: 7, z: '000' },
			C5: { t: 'n', v: 10.1, z: '0.00' },
			D5: { t: 'n', v: 9876543.21, z: '#,##0.00' },
			E5: { t: 'n', v: 46022, z: 'yyyy-mm-dd' },
			F5: { t: 'n', v: 45351, z: 'mm/dd/yyyy' },
			G5: { t: 'n', v: 0.75, z: 'hh:mm' },
			H5: { t: 'n', v: 45351.75, z: 'yyyy-mm-dd hh:mm' },
			I5: { t: 'n', v: 0.3333, z: '0%' },
			J5: { t: 'n', v: 0.3333, z: '0.00%' },
			K5: { t: 'n', f: '1/4', v: 0.25, z: '0.0%' },
		};
		XLSX.utils.book_append_sheet(wb, ws, 'Types');

		const parsed = await parseXLSXFile(makeFile(writeBytes(wb), 'types.xlsx'));
		expect(parsed.columns).toEqual([
			'id', 'text_code', 'two_dec', 'grouped',
			'date_iso', 'date_us', 'time_only', 'datetime',
			'pct_int', 'pct_dec', 'formula_cached',
		]);
		expect(parsed.rows).toEqual([
			{
				id: 'R-1', text_code: '4.10', two_dec: '4.10', grouped: '1,234.50',
				date_iso: '2024-01-01', date_us: '12/31/2024', time_only: '13:30:00', datetime: '2024-01-01 09:00',
				pct_int: '25%', pct_dec: '12.50%', formula_cached: '3.00',
			},
			{
				id: 'R-2', text_code: '1.0', two_dec: '1.00', grouped: '-42.50',
				date_iso: '2023-01-01', date_us: '3/15/23', time_only: '6:00 AM', datetime: '2025-01-01 23:59:00',
				pct_int: '100%', pct_dec: '0.50%', formula_cached: 'AC-01',
			},
			{
				id: 'R-3', text_code: '007', two_dec: '0.05', grouped: '0.00',
				date_iso: '2024-02-29', date_us: '2026-06-15', time_only: '00:00:00', datetime: '1/1/2024 12:00',
				pct_int: '0%', pct_dec: '99.99%', formula_cached: 'TRUE',
			},
			{
				id: 'R-4', text_code: '007', two_dec: '10.10', grouped: '9,876,543.21',
				date_iso: '2025-12-31', date_us: '02/29/2024', time_only: '18:00', datetime: '2024-02-29 18:00',
				pct_int: '33%', pct_dec: '33.33%', formula_cached: '25.0%',
			},
		]);
	});

	it.each([['as Excel stores typed text', true], ['as formula text', false]])('handles merged cells, Unicode headers, line breaks, whitespace, and non-first header rows %s', async (_label, shared) => {
		const wb = XLSX.utils.book_new();
		const ws = XLSX.utils.aoa_to_sheet([
			['Banner title', '', '', '', ''],
			['Second banner line', '', '', '', ''],
			['  Référence\r\nCode  ', 'Κωδικός\nLabel', 'Идентификатор', '項目番号', 'Status — ✓'],
			['  M-01  ', 'Line one\nLine two\r\nLine three', '  leading and trailing  ', '4.10', 'Active'],
			['', 'Second merged row\nwith break', '\tTabbed text\t', '1.0', '  Pending  '],
			['', 'Unmerged blank ref', 'Plain', '007', 'Closed'],
		]);
		ws['!merges'] = [XLSX.utils.decode_range('A4:A5')];
		ws['D4'] = { t: 's', v: '4.10' };
		ws['D5'] = { t: 's', v: '1.0' };
		ws['D6'] = { t: 's', v: '007' };
		XLSX.utils.book_append_sheet(wb, ws, 'MergedUnicode');

		const bytes = writeBytes(wb, 'xlsx', shared);
		const parsed = await parseXLSXFile(makeFile(bytes, 'merged.xlsx'), { sheet: 'MergedUnicode', headerRow: 2 });
		expect(parsed.columns).toEqual(['Référence Code', 'Κωδικός Label', 'Идентификатор', '項目番号', 'Status — ✓']);
		// SheetJS 0.18.7+ normalizes CRLF to LF inside .xlsx string cells (0.18.5 kept \r\n).
		expect(parsed.rows).toEqual([
			{
				'Référence Code': 'M-01',
				'Κωδικός Label': 'Line one\nLine two\nLine three',
				'Идентификатор': 'leading and trailing',
				'項目番号': '4.10',
				'Status — ✓': 'Active',
			},
			{
				'Référence Code': 'M-01',
				'Κωδικός Label': 'Second merged row\nwith break',
				'Идентификатор': 'Tabbed text',
				'項目番号': '1.0',
				'Status — ✓': 'Pending',
			},
			{
				'Référence Code': '',
				'Κωδικός Label': 'Unmerged blank ref',
				'Идентификатор': 'Plain',
				'項目番号': '007',
				'Status — ✓': 'Closed',
			},
		]);

		const reloaded = XLSX.read(bytes.slice(), { type: 'array' });
		const collapsed = workbookTable(reloaded, 'MergedUnicode', ['Référence Code', 'Κωδικός Label'], false);
		expect(collapsed.map((r) => r['Référence Code'])).toEqual(['M-01', 'M-01', '']);
		expect(collapsed[0]['Κωδικός Label']).toBe('Line one Line two Line three');

		const preserved = workbookTable(reloaded, 'MergedUnicode', ['Référence Code', 'Κωδικός Label'], true);
		expect(preserved.map((r) => r['Référence Code'])).toEqual(['M-01', 'M-01', '']);
		expect(preserved[0]['Κωδικός Label']).toBe('Line one\nLine two\nLine three');
	});

	it('handles empty and hidden sheets in sheet listing, peeking, and parsing', async () => {
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, {}, 'EmptySheet');
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['id', 'note'], ['H-1', 'Hidden']]), 'HiddenSheet');
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['id', 'note'], ['V-1', 'Visible'], [], ['', ''], ['V-2', 'Visible two']]), 'VisibleSheet');
		wb.Workbook = {
			Sheets: [
				{ name: 'EmptySheet', Hidden: 0 },
				{ name: 'HiddenSheet', Hidden: 1 },
				{ name: 'VisibleSheet', Hidden: 0 },
			],
		};

		const bytes = writeBytes(wb);
		const file = makeFile(bytes, 'empty-hidden.xlsx');
		expect(await listXLSXSheets(file)).toEqual(['EmptySheet', 'HiddenSheet', 'VisibleSheet']);

		const peeks = peekXLSXBytes(bytes);
		expect(peeks.find((p) => p.table === 'EmptySheet')?.rows).toEqual([]);
		expect(peeks.find((p) => p.table === 'HiddenSheet')?.rows).toEqual([['id', 'note'], ['H-1', 'Hidden']]);

		const emptyParsed = await parseXLSXFile(file, { sheet: 'EmptySheet' });
		expect(emptyParsed.columns).toEqual([]);
		expect(emptyParsed.rows).toEqual([]);

		const visibleParsed = await parseXLSXFile(file, { sheet: 'VisibleSheet' });
		expect(visibleParsed.rows).toEqual([
			{ id: 'V-1', note: 'Visible' },
			{ id: '', note: '' },
			{ id: 'V-2', note: 'Visible two' },
		]);
	});

	it('reads legacy .xls (BIFF8) workbooks with banner rows, formatted numbers, dates, percentages, and formulas', async () => {
		const wb = XLSX.utils.book_new();
		const ws: XLSX.WorkSheet = {
			'!ref': 'A1:F4',
			A1: { t: 's', v: 'Legacy Banner' },
			A2: { t: 's', v: 'Référence' },
			B2: { t: 's', v: 'TextCode' },
			C2: { t: 's', v: 'TwoDec' },
			D2: { t: 's', v: 'DateVal' },
			E2: { t: 's', v: 'PctVal' },
			F2: { t: 's', v: 'FormulaVal' },

			A3: { t: 's', v: '  L-01  ' },
			B3: { t: 's', v: '4.10' },
			C3: { t: 'n', v: 4.1, z: '0.00' },
			D3: { t: 'n', v: 45292, z: 'yyyy-mm-dd' },
			E3: { t: 'n', v: 0.25, z: '0%' },
			F3: { t: 'n', f: '2+3', v: 5, z: '0.00' },

			A4: { t: 's', v: 'L-02' },
			B4: { t: 's', v: '007' },
			C4: { t: 'n', v: 1, z: '0.00' },
			D4: { t: 'n', v: 0.5625, z: 'hh:mm:ss' },
			E4: { t: 'n', v: 0.125, z: '0.00%' },
			F4: { t: 's', f: '"X"&"1"', v: 'X1' },
		};
		XLSX.utils.book_append_sheet(wb, ws, 'LegacySheet');

		const bytes = writeBytes(wb, 'biff8');
		const parsed = await parseXLSXFile(makeFile(bytes, 'legacy.xls'), { sheet: 'LegacySheet', headerRow: 1 });
		expect(parsed.columns).toEqual(['Référence', 'TextCode', 'TwoDec', 'DateVal', 'PctVal', 'FormulaVal']);
		expect(parsed.rows).toEqual([
			{ Référence: 'L-01', TextCode: '4.10', TwoDec: '4.10', DateVal: '2024-01-01', PctVal: '25%', FormulaVal: '5.00' },
			{ Référence: 'L-02', TextCode: '007', TwoDec: '1.00', DateVal: '13:30:00', PctVal: '12.50%', FormulaVal: 'X1' },
		]);
	});

	it('reads OLIR mapping workbooks with banner rows, formatted strengths, and skipped sheets', () => {
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Overview'], ['Notes']]), 'Overview');
		const rels = XLSX.utils.aoa_to_sheet([
			['Banner'],
			['Focal Document\r\nElement', 'Reference Document\nElement', 'Relationship', 'Strength of Relationship'],
			['GV.XX-01', 'AC-02(01)', 'Subset Of', 8],
			['GV.XX-02', 'AU-03', 'Equal', ''],
		]);
		rels['D3'] = { t: 'n', v: 8, z: '0.00' };
		XLSX.utils.book_append_sheet(wb, rels, 'Relationships');

		const result = readOlirWorkbookDetails(writeBytes(wb), {
			subjectOntology: 'nist-csf-2',
			objectOntology: 'nist-800-53',
			depad: 'object',
		});
		expect(result.included).toEqual(['Relationships']);
		expect(result.skipped).toEqual([
			{ sheet: 'Overview', reason: 'Missing Focal Document Element / Reference Document Element header columns' },
		]);
		expect(result.rows).toEqual([
			{
				subject_id: 'nist-csf-2:GV.XX-01',
				predicate_id: 'skos:broadMatch',
				object_id: 'nist-800-53:AC-2(1)',
				mapping_justification: 'semapv:ManualMappingCuration',
				confidence: 0.8,
			},
			{
				subject_id: 'nist-csf-2:GV.XX-02',
				predicate_id: 'skos:exactMatch',
				object_id: 'nist-800-53:AU-3',
				mapping_justification: 'semapv:ManualMappingCuration',
			},
		]);
	});
});

describe('SheetJS prototype pollution guards (CVE-2023-30533)', () => {
	const baselineKeys = new Set(Object.getOwnPropertyNames(Object.prototype));

	afterEach(() => {
		for (const key of Object.getOwnPropertyNames(Object.prototype)) {
			if (!baselineKeys.has(key)) {
				delete (Object.prototype as Record<string, unknown>)[key];
			}
		}
	});

	it('does not alter Object.prototype when reading a workbook with a __proto__ column header', async () => {
		const wb = XLSX.utils.book_new();
		const ws = XLSX.utils.aoa_to_sheet([
			['__proto__', 'id', 'constructor', 'prototype'],
			['polluted-value', 'A-1', 'ctor-val', 'proto-val'],
		]);
		XLSX.utils.book_append_sheet(wb, ws, 'Data');
		const bytes = writeBytes(wb);

		const beforeKeys = Object.getOwnPropertyNames(Object.prototype);
		const parsed = await parseXLSXFile(makeFile(bytes, 'proto-header.xlsx'));
		readOlirWorkbookDetails(bytes, { subjectOntology: 'a', objectOntology: 'b' });
		const decoded = XLSX.read(bytes.slice(), { type: 'array' });
		workbookTable(decoded, 'Data', ['id']);

		expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(beforeKeys);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(parsed.rowCount).toBe(1);
		expect((parsed.rows as Record<string, string>[])[0].id).toBe('A-1');
	});

	it('does not alter Object.prototype when reading a workbook with a __proto__ sheet name', async () => {
		const wb = XLSX.utils.book_new();
		const ws = XLSX.utils.aoa_to_sheet([
			['id', 'title'],
			['P-1', 'Synthetic sheet row'],
		]);
		ws['!ref'] = 'A1:B2';
		XLSX.utils.book_append_sheet(wb, ws, 'PLACEHOLDER');
		const craftedBytes = renameSheetInXlsxBytes(writeBytes(wb), 'PLACEHOLDER', '__proto__');

		const beforeKeys = Object.getOwnPropertyNames(Object.prototype);
		await listXLSXSheets(makeFile(craftedBytes, 'proto-sheet.xlsx'));
		peekXLSXBytes(craftedBytes);
		readOlirWorkbookDetails(craftedBytes, { subjectOntology: 'a', objectOntology: 'b' });
		await parseXLSXFile(makeFile(craftedBytes, 'proto-sheet.xlsx'));

		expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(beforeKeys);
		expect(({} as Record<string, unknown>).A1).toBeUndefined();
		expect(({} as Record<string, unknown>)['!ref']).toBeUndefined();
	});

	it('does not alter Object.prototype when reading a workbook with a __proto__ comment ref (CVE-2023-30533)', async () => {
		const wb = XLSX.utils.book_new();
		const ws = XLSX.utils.aoa_to_sheet([
			['id', 'title'],
			['C-1', 'Commented synthetic row'],
		]);
		XLSX.utils.cell_add_comment(ws['A2'], 'Synthetic comment text', 'Tester');
		XLSX.utils.book_append_sheet(wb, ws, 'Data');
		const craftedBytes = rewriteCommentRefInXlsxBytes(writeBytes(wb), 'A2', '__proto__');

		const beforeKeys = Object.getOwnPropertyNames(Object.prototype);
		const parsed = await parseXLSXFile(makeFile(craftedBytes, 'proto-comment.xlsx'));
		peekXLSXBytes(craftedBytes);
		readOlirWorkbookDetails(craftedBytes, { subjectOntology: 'a', objectOntology: 'b' });

		expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(beforeKeys);
		expect(({} as Record<string, unknown>).c).toBeUndefined();
		expect(parsed.rows).toEqual([{ id: 'C-1', title: 'Commented synthetic row' }]);
	});
});

it('reads only vertical data merges, clips oversized ranges and never creates blank records', async () => {
	const wb = XLSX.utils.book_new();
	const sheet = XLSX.utils.aoa_to_sheet([['Banner'], ['ID', 'Family', 'Group', 'Other'], ['1', 'Access', 'East'], [], ['2'], ['3', 'Keys']]);
	sheet['!merges'] = ['A1:D1', 'D2:D3', 'C3:D5', 'B3:B1048576'].map(XLSX.utils.decode_range);
	XLSX.utils.book_append_sheet(wb, sheet, 'List');
	const data = await parseXLSXFile(makeFile(writeBytes(wb), 'mine.xlsx'), { headerRow: 1 });
	expect(data.rows).toEqual([
		{ ID: '1', Family: 'Access', Group: 'East', Other: '' },
		{ ID: '2', Family: 'Access', Group: '', Other: '' },
		{ ID: '3', Family: 'Keys', Group: '', Other: '' },
	]);
	expect(data.unmerged?.[1].Family).toBe('');
});
