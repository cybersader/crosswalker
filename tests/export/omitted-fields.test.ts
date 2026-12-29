/** @jest-environment node */
import { OmittedFields, omissionLines, omissionRecords } from '../../src/export/omitted-fields';
import type { CrosswalkEdgeRow } from '../../src/export/vault-reader';

const edge = (frontmatter: Record<string, unknown>): CrosswalkEdgeRow => ({
	kind: 'crosswalk-edge', path: 'Maps/a.md', curie: 'sssom:a', subject_id: 'demo-a:1', predicate_id: 'is_equivalent_to', object_id: 'demo-b:1', tags: [], frontmatter,
});
const line = (rows: Record<string, unknown>[], folder = 'Maps', extra?: ConstructorParameters<typeof OmittedFields>[0]) => {
	const omitted = new OmittedFields(extra);
	for (const row of rows) { omitted.add(edge(row)); omitted.addExported(edge(row)); }
	return omissionLines(omitted.result(), folder).find(text => text.startsWith('Not in this file'));
};
const reviewed = (exported: unknown[], skipped: unknown[] = []) => {
	const omitted = new OmittedFields();
	for (const review_status of exported) { omitted.add(edge({ review_status })); omitted.addExported(edge({ review_status })); }
	for (const review_status of skipped) omitted.add(edge({ review_status }));
	return omissionLines(omitted.result(), 'Maps').find(text => !text.startsWith('Not in this file'));
};

describe('omitted fields', () => {
	it('never reports a property Crosswalker wrote itself, including older versions', () => {
		expect(line([{
			curie: 'sssom:a', kind: 'crosswalk-edge', title: 'a -> b', tags: ['crosswalk/demo-a-to-demo-b'], _crosswalker: {},
			subject_id: 'x', predicate_id: 'x', object_id: 'x', predicate_modifier: 'NOT', sssom_predicate: 'x', mapping_set_id: 'x',
			mapping_provider: 'x', mapping_justification: 'x', match_confidence: 1, sssom_confidence: '1', confidence: 1,
			subject_label: 'x', object_label: 'x', subject_note: 'x', object_note: 'x', source_framework: 'x', target_framework: 'x',
			subject_group: 'x', object_group: 'x', lineage_disposition: 'x',
		}])).toBeUndefined();
	});
	it('counts tags the person added', () => {
		expect(line([{ tags: ['crosswalk/demo', 'follow-up'] }])).toContain('your own fields on 1 mapping (tags)');
		expect(line([{ tags: 'crosswalk/demo' }])).toBeUndefined();
	});
	it('ignores blank values of every kind', () => {
		expect(line([{ owner: '  ', a: null, b: undefined, c: [], d: {}, review_status: ' ', review_notes: '' }])).toBeUndefined();
	});
	it('counts dates, a review status that is not text and a blank property name', () => {
		expect(line([{ review_date: new Date('2026-12-24'), due: new Date('2027-01-01') }])).toContain('review dates on 1 mapping, your own fields on 1 (due)');
		expect(line([{ review_status: true }])).toContain('review decisions on 1 mapping');
		expect(line([{ '  ': 'x', owner: 'y' }])).toContain('(blank name, owner)');
	});
	it('counts a confidence score stored under its older name', () => {
		expect(line([{ confidence: 0.8 }], 'Maps', { also: ['confidence scores'] })).toContain('confidence scores on 1 mapping');
	});
	it('keeps false and zero, which are answers', () => {
		expect(line([{ done: false, score: 0 }])).toContain('(done, score)');
	});
	it('keeps an odd property name on one readable line', () => {
		const text = line([{ ['bad\n\u001b[31mname']: 1, ['x'.repeat(200)]: 1 }])!;
		expect(text).not.toMatch(/\p{Cc}/u);
		expect(text.length).toBeLessThan(330);
	});
	it('names the whole vault when the export starts at its root', () => {
		for (const root of ['', '/']) expect(line([{ owner: 'x' }], root)).toContain('share a copy of your vault, which keeps them.');
	});
	it('keeps private field names out of the run record text', () => {
		const omitted = new OmittedFields();
		omitted.add(edge({ secret_project: 'x', comment: 'y' }));
		omitted.addExported(edge({}));
		expect(omissionRecords(omitted.result())).toEqual([{ code: 'export.fields_omitted', message: 'Not in this file: source details on 1 mapping (comment), your own fields on 1.' }]);
		expect(omissionRecords({ groups: [] })).toEqual([]);
	});
	it('lets a format add the fields only it leaves out', () => {
		expect(line([{ subject_label: 'Name' }, { subject_label: 'demo-a:1' }], 'Maps', { also: ['labels'] })).toContain('Not in this file: labels on 1 mapping.');
		expect(line([{ mapping_justification: 'x', match_confidence: 0 }], 'Maps', { also: ['justifications', 'confidence scores'] }))
			.toContain('justifications on 1 mapping, confidence scores on 1.');
	});
	it('says nothing when no mapping reaches the file', () => {
		const omitted = new OmittedFields();
		omitted.add(edge({ review_status: 'proposed', owner: 'x' }));
		expect(omissionLines(omitted.result(), 'Maps')).toEqual([]);
	});
});

describe('unapproved mappings in the file', () => {
	it.each([
		[['approved', 'proposed', 'in_review', 'deprecated', '', undefined], [], '5 of the 6 mappings in this file are not approved: 1 proposed, 1 in review, 1 deprecated, 2 unset (no review status). The file does not mark which ones. Check them before you send the file.'],
		[['approved', 'approved', 'deprecated'], [], '1 of the 3 mappings in this file is not approved: 1 deprecated. The file does not mark which one. Check it before you send the file.'],
		[['proposed', undefined], [], 'None of the 2 mappings in this file are approved: 1 proposed, 1 unset (no review status). The file does not say so. Check them before you send the file.'],
		[['deprecated'], [], 'The only mapping in this file is not approved: 1 deprecated. The file does not say so. Check it before you send the file.'],
		[['approved', 'Signed off by hand'], [], '1 of the 2 mappings in this file is not approved: 1 other. The file does not mark which one. Check it before you send the file.'],
		// Exported mappings only, but a review anywhere in the set means reviews are in use.
		[['approved'], ['proposed', 'deprecated'], undefined],
		[[undefined, undefined], ['approved'], 'None of the 2 mappings in this file are approved: 2 unset (no review status). The file does not say so. Check them before you send the file.'],
		[['approved', 'approved'], [], undefined],
		[[undefined, ''], [], undefined],
	] as [unknown[], unknown[], string | undefined][])('%j exported and %j skipped', (exported, skipped, text) => {
		expect(reviewed(exported, skipped)).toBe(text);
	});
	it('counts a reviewer or a review note as using reviews', () => {
		for (const field of ['reviewer', 'review_date', 'review_notes']) {
			const omitted = new OmittedFields();
			omitted.add(edge({ [field]: 'x' })); omitted.addExported(edge({ [field]: 'x' }));
			expect(omissionLines(omitted.result(), 'Maps')[0]).toMatch(/^The only mapping in this file is not approved: 1 unset/);
		}
	});
});

describe('format conversions in the file', () => {
	it('reports singular and plural counts in fixed order for both screen lines and run records', () => {
		const omitted = new OmittedFields();
		omitted.add(edge({}));
		omitted.addExported(edge({}));
		omitted.addConversion('unknown_relationship_replaced');
		omitted.addConversion('confidence_rounded');
		omitted.addConversion('confidence_rounded');
		omitted.addConversion('approximate_to_overlap');

		const result = omitted.result();
		expect(omissionLines(result, 'Maps')).toEqual([
			'Changed to fit this table format: 1 approximate match written as an overlap, 2 confidence scores rounded to tenths, 1 original relationship name replaced with an overlap. Your vault keeps the original values. Use the crosswalk mapping file export to share them without these changes.',
		]);
		expect(omissionRecords(result)).toEqual([{
			code: 'export.values_changed',
			message: 'Changed to fit this table format: 1 approximate match written as an overlap, 2 confidence scores rounded to tenths, 1 original relationship name replaced with an overlap.',
		}]);
	});

	it('says nothing when no rows reached the file or no values changed', () => {
		const empty = new OmittedFields();
		empty.addConversion('approximate_to_overlap');
		expect(omissionLines(empty.result(), 'Maps')).toEqual([]);
		expect(omissionRecords(empty.result())).toEqual([]);

		const exact = new OmittedFields();
		exact.add(edge({}));
		exact.addExported(edge({}));
		expect(omissionLines(exact.result(), 'Maps')).toEqual([]);
		expect(omissionRecords(exact.result())).toEqual([]);
	});
});
