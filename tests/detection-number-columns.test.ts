/**
 * Plain numbers and dates are quantities, not identifiers, unless something says
 * otherwise (issue 294). The same detection drives the import wizard and `cw`.
 * Invented data only.
 */
import { detectStructure, type Detection } from '../src/import/detection';
import { analyzeColumns } from '../src/import/parsers/csv-parser';
import { MappingWorkbench } from '../src/import/workbench';
import type { ParsedData } from '../src/types/config';
import type { DebugLog } from '../src/utils/debug';

const debug = { info() {}, trace() {}, warn() {}, error() {} } as unknown as DebugLog;

function table(header: string, ...lines: string[]): ParsedData {
	const columns = header.split('|');
	const rows = lines.map((line) => Object.fromEntries(line.split('|').map((value, i) => [columns[i], value])));
	return { columns, rows, rowCount: rows.length };
}
const detect = (data: ParsedData): Detection[] => detectStructure(data, analyzeColumns(data));
function find<K extends Detection['kind']>(found: Detection[], kind: K): Extract<Detection, { kind: K }> | undefined {
	return found.find((d) => d.kind === kind) as Extract<Detection, { kind: K }> | undefined;
}
/** The setup a fresh source opens with in the import wizard. */
function wizard(parsedData: ParsedData): MappingWorkbench {
	return new MappingWorkbench({
		parsedData, columnInfos: analyzeColumns(parsedData), outputPath: 'F', debug,
		defaultPresetId: 'browsable-framework', sourceOntology: 'invented', onChange: () => {},
	});
}

describe('the import wizard opens a plain list as notes', () => {
	it.each([
		['two rows', table('id|Rank|Title', 'LAB-1|3|Sample', 'LAB-2|4|Other')],
		['three rows', table('id|Rank|Title', 'LAB-1|3|Sample', 'LAB-2|4|Other', 'LAB-3|4|Third')],
		['numeric ids', table('id|Rank|Title', '1|3|Sample', '2|4|Other', '3|4|Third')],
	])('%s', (_label, data) => {
		const { recipe } = wizard(data).patchForSave().result as unknown as { recipe: { target: { layout: Array<{ mechanism: string; template?: string; kind?: string }>; crosswalk_columns?: unknown[] } } };
		const leaf = recipe.target.layout.at(-1)!;
		expect(leaf).toMatchObject({ mechanism: 'file', template: '{id}.md' });
		expect(leaf.kind ?? 'concept').toBe('concept');
		expect(JSON.stringify(recipe.target)).not.toContain('crosswalk');
	});
});

describe('columns that really refer to other concepts are still recognized', () => {
	it('a mapping file with number ids named as the object side', () => {
		const edge = find(detect(table('subject_id|object_id', 'AC-1|4', 'AC-2|5', 'AC-3|5')), 'edge-file');
		expect(edge).toMatchObject({ subjectColumn: 'subject_id', objectColumn: 'object_id' });
	});

	it('strength and confidence columns are not taken for either side, wherever they stand', () => {
		for (const data of [
			table('strength|subject_id|predicate_id|object_id|confidence', '8|LAB-1|broader|DEMO-1|0.9', '5|LAB-2|broader|DEMO-2|0.8', '5|LAB-3|broader|DEMO-3|0.8'),
			table('subject_id|confidence|object_id|strength', 'LAB-1|0.9|DEMO-1|8', 'LAB-2|0.8|DEMO-2|5', 'LAB-3|0.7|DEMO-3|5'),
		]) {
			const found = detect(data);
			expect(find(found, 'edge-file')).toMatchObject({ subjectColumn: 'subject_id', objectColumn: 'object_id' });
			expect(found.filter((d) => d.kind === 'packed-hierarchy')).toEqual([]);
			expect(find(found, 'crosswalk-column')).toBeUndefined();
		}
	});

	const long = ['Keep a written list of every invented badge', 'Return every invented badge at the end of the day', 'Report an invented badge that has gone missing'];
	it.each([
		['a header that names the framework', 'CIS Controls', ['3', '4', '4'], 'cis-v8'],
		['a header that says it is a mapping', 'Maps to', ['3.1', '4.2', '4.2'], 'cis-v8'],
		['cells that list several numbers', 'Ref', ['3.1; 3.2', '4.2', '4.2'], 'cis-v8'],
	])('%s', (_label, header, values, ontology) => {
		const found = detect(table(`id|${header}|Title`, ...values.map((v, i) => `LAB-${i + 1}|${v}|${long[i]}`)));
		expect(find(found, 'crosswalk-column')).toMatchObject({ column: header, targetOntology: ontology });
	});

	it('a parent column of number ids', () => {
		const found = detect(table('id|parent|Title', '1||Sample', '2|1|Other', '3|1|Third', '4|2|Fourth'));
		expect(find(found, 'parent-column')).toMatchObject({ column: 'parent', idColumn: 'id' });
	});

	it.each(['Control', 'Clause', 'Safeguard', 'Control ID', 'Number'])('a list numbered under %s keeps its name when another column holds unique codes', (header) => {
		const rows = ['5.1|GRC-101', '5.2|GRC-102', '6.1|GRC-103'].map((ids, i) => `${ids.split('|')[0]}|${long[i]}|${ids.split('|')[1]}`);
		const { recipe } = wizard(table(`${header}|Title|Ticket`, ...rows)).patchForSave().result as unknown as { recipe: { target: { layout: Array<{ template?: string }> } } };
		expect(recipe.target.layout.at(-1)!.template).toBe(`{${header}}.md`);
	});

	it('dotted number ids still make folders', () => {
		const found = detect(table('Safeguard|Title', '1.1|Sample', '1.2|Other', '2.1|Third'));
		expect(find(found, 'packed-hierarchy')).toMatchObject({ column: 'Safeguard', delimiter: '.' });
	});
});
