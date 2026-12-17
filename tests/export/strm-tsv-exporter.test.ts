/**
 * strm-tsv-exporter.test.ts — v0.1.7 exporters: crosswalk-edge notes -> OLIR/STRM-shaped TSV.
 */

import Papa from 'papaparse';
import { crosswalkEdgesToStrmTsv, STRM_COLUMNS } from '../../src/export/strm-tsv-exporter';
import { strmToSssomDocument } from '../../src/import/strm-importer';
import type { CrosswalkEdgeRow } from '../../src/export/vault-reader';

function edge(overrides: Partial<CrosswalkEdgeRow> = {}): CrosswalkEdgeRow {
	return {
		kind: 'crosswalk-edge',
		path: 'edges/a.md',
		curie: 'xwalk:a',
		subject_id: 'nist-800-53:AC-2',
		predicate_id: 'is_narrower_than',
		object_id: 'cri-profile:GV.OC-03.01',
		tags: [],
		frontmatter: {},
		...overrides,
	};
}

describe('crosswalkEdgesToStrmTsv', () => {
	it('emits the OLIR template column header exactly', () => {
		const result = crosswalkEdgesToStrmTsv([edge()]);
		const header = result.tsv.split('\n')[0];
		expect(header.split('\t')).toEqual([
			'Focal Document',
			'Focal Document Element',
			'Reference Document',
			'Reference Document Element',
			'Relationship',
			'Strength of Relationship (Optional)',
			'Rationale',
		]);
	});

	it.each(['mapping_provider', 'mapping_set_id'])('refuses mixed %s even without a release record', key => {
		const rows = [edge({ [key]: 'urn:example:first' }), edge({ [key]: 'urn:example:second' })];
		expect(() => crosswalkEdgesToStrmTsv(rows)).toThrow(key === 'mapping_provider' ? /crosswalk mapping file/i : /row.*set id.*separately/i);
	});

	it('warns when a recordless table omits agreed attribution, ignoring skipped rows', () => {
		const result = crosswalkEdgesToStrmTsv([
			edge({ mapping_provider: 'https://example.test/team', mapping_set_id: 'urn:example:first' }),
			edge({ mapping_set_id: 'urn:example:other', predicate_modifier: 'NOT' }),
		]);
		expect(result.rowCount).toBe(1);
		expect(result.skipReasons).toContainEqual(expect.stringMatching(/provider.*set id.*crosswalk mapping file/i));
	});

	it('reverse-maps every STRM predicate to its OLIR relationship label', () => {
		const cases: [string, string][] = [
			['is_equivalent_to', 'equal'],
			['is_narrower_than', 'subset of'],
			['is_broader_than', 'superset of'],
			['intersects_with', 'intersects with'],
			['is_approximate_to', 'intersects with'], // documented lossy fallback
			['no_relationship', 'not related'],
		];
		for (const [strm, olir] of cases) {
			const result = crosswalkEdgesToStrmTsv([edge({ predicate_id: strm })]);
			const dataLine = result.tsv.split('\n')[1];
			expect(dataLine.split('\t')[4]).toBe(olir);
		}
	});

	it('splits CURIEs into Focal/Reference Document + Element via the CURIE prefix', () => {
		const result = crosswalkEdgesToStrmTsv([edge()]);
		const cols = result.tsv.split('\n')[1].split('\t');
		expect(cols[0]).toBe('nist-800-53'); // Focal Document (from subject_id prefix, no source_framework field set)
		expect(cols[1]).toBe('AC-2'); // Focal Document Element
		expect(cols[2]).toBe('cri-profile');
		expect(cols[3]).toBe('GV.OC-03.01');
	});

	it('uses endpoint prefixes even when source_framework/target_framework name different documents', () => {
		const result = crosswalkEdgesToStrmTsv([
			edge({ frontmatter: { source_framework: 'nist-800-53-r5', target_framework: 'cri-v2-2' } }),
		]);
		const cols = result.tsv.split('\n')[1].split('\t');
		expect(cols[0]).toBe('nist-800-53');
		expect(cols[2]).toBe('cri-profile');
	});

	it('converts 0-1 match_confidence to OLIR\'s 0-10 strength scale', () => {
		const result = crosswalkEdgesToStrmTsv([edge({ match_confidence: 0.8 })]);
		const cols = result.tsv.split('\n')[1].split('\t');
		expect(cols[5]).toBe('8');
	});

	it('honors the stored modifier and ignores a stale original predicate', () => {
		const frontmatter = { sssom_predicate: 'skos:narrowMatch' };
		expect(crosswalkEdgesToStrmTsv([edge({ frontmatter })]).tsv).toContain('\tsubset of\t');
		const denied = edge({ frontmatter: { ...frontmatter, predicate_modifier: 'NOT' } });
		expect(crosswalkEdgesToStrmTsv([denied])).toMatchObject({ rowCount: 0, skipped: [{ reason: expect.stringMatching(/negation/) }] });
	});

	it('skips explicit negation because OLIR/STRM TSV cannot represent it', () => {
		const result = crosswalkEdgesToStrmTsv([edge({ predicate_modifier: 'NOT' })]);
		expect(result.rowCount).toBe(0);
		expect(result.skipped).toEqual([{
			path: 'edges/a.md',
			reason: 'explicit negation is not representable in OLIR/STRM TSV; use the crosswalk mapping file export',
		}]);
		expect(result.tsv).not.toContain('equal');
	});

	it('skips rows missing subject_id/object_id', () => {
		const result = crosswalkEdgesToStrmTsv([edge({ subject_id: '' })]);
		expect(result.rowCount).toBe(0);
		expect(result.skipped).toHaveLength(1);
	});

	it('locks the exact 7-column OLIR header and column order', () => {
		expect(STRM_COLUMNS).toEqual([
			'Focal Document',
			'Focal Document Element',
			'Reference Document',
			'Reference Document Element',
			'Relationship',
			'Strength of Relationship (Optional)',
			'Rationale',
		]);
		const result = crosswalkEdgesToStrmTsv([
			edge({
				match_confidence: 0.7,
				mapping_justification: 'Shared control objective',
			}),
		]);
		const parsed = Papa.parse<Record<string, string>>(result.tsv, {
			header: true,
			delimiter: '\t',
			skipEmptyLines: 'greedy',
		});
		expect(parsed.meta.fields).toEqual([...STRM_COLUMNS]);
		expect(parsed.data).toEqual([{
			'Focal Document': 'nist-800-53',
			'Focal Document Element': 'AC-2',
			'Reference Document': 'cri-profile',
			'Reference Document Element': 'GV.OC-03.01',
			Relationship: 'subset of',
			'Strength of Relationship (Optional)': '7',
			Rationale: 'Shared control objective',
		}]);
	});

	it('clamps finite out-of-range confidence values to 0..10 so strm-importer accepts them', () => {
		const edges = [
			edge({ path: 'edges/01.md', subject_id: 'demo-a:C-1', object_id: 'demo-b:D-1', match_confidence: 1.5 }),
			edge({ path: 'edges/02.md', subject_id: 'demo-a:C-2', object_id: 'demo-b:D-2', match_confidence: 95 }),
			edge({ path: 'edges/03.md', subject_id: 'demo-a:C-3', object_id: 'demo-b:D-3', match_confidence: -0.2 }),
			edge({ path: 'edges/04.md', subject_id: 'demo-a:C-4', object_id: 'demo-b:D-4', match_confidence: -0.01 }),
			edge({ path: 'edges/05.md', subject_id: 'demo-a:C-5', object_id: 'demo-b:D-5', frontmatter: { sssom_confidence: '1.8' } }),
			edge({ path: 'edges/06.md', subject_id: 'demo-a:C-6', object_id: 'demo-b:D-6', frontmatter: { sssom_confidence: '-0.4' } }),
			edge({ path: 'edges/07.md', subject_id: 'demo-a:C-7', object_id: 'demo-b:D-7', match_confidence: 0 }),
			edge({ path: 'edges/08.md', subject_id: 'demo-a:C-8', object_id: 'demo-b:D-8', match_confidence: 1 }),
		];
		const result = crosswalkEdgesToStrmTsv(edges);
		const parsed = Papa.parse<Record<string, string>>(result.tsv, {
			header: true,
			delimiter: '\t',
			skipEmptyLines: 'greedy',
		});
		expect(parsed.data.map((row) => row['Strength of Relationship (Optional)'])).toEqual([
			'10', '10', '0', '0', '10', '0', '0', '10',
		]);

		const imported = strmToSssomDocument(result.tsv);
		expect(imported.ok).toBe(true);
		if (imported.ok) expect(imported.rowCount).toBe(8);
	});

	it('emits empty strength for non-finite or non-numeric confidence values', () => {
		const edges = [
			edge({ path: 'edges/01.md', subject_id: 'demo-a:C-1', object_id: 'demo-b:D-1', match_confidence: Number.NaN }),
			edge({ path: 'edges/02.md', subject_id: 'demo-a:C-2', object_id: 'demo-b:D-2', match_confidence: Number.POSITIVE_INFINITY }),
			edge({ path: 'edges/03.md', subject_id: 'demo-a:C-3', object_id: 'demo-b:D-3', match_confidence: Number.NEGATIVE_INFINITY }),
			edge({ path: 'edges/04.md', subject_id: 'demo-a:C-4', object_id: 'demo-b:D-4', frontmatter: { sssom_confidence: '0.8abc' } }),
		];
		const result = crosswalkEdgesToStrmTsv(edges);
		const parsed = Papa.parse<Record<string, string>>(result.tsv, {
			header: true,
			delimiter: '\t',
			skipEmptyLines: 'greedy',
		});
		expect(parsed.data.map((row) => row['Strength of Relationship (Optional)'])).toEqual(['', '', '', '']);
		expect(strmToSssomDocument(result.tsv).ok).toBe(true);
	});

	it('escapes tabs, newlines, and quotes in Excel-safe RFC 4180 TSV format and round-trips through strm-importer', () => {
		const trickyRationale = 'Line 1\twith tab\nLine 2 with "quotes"\r\nLine 3';
		const result = crosswalkEdgesToStrmTsv([
			edge({
				path: 'edges/a.md',
				subject_id: 'demo-a:AC-2',
				object_id: 'demo-b:GV.OC-03',
				match_confidence: 0.9,
				mapping_justification: trickyRationale,
			}),
		]);
		// RFC 4180 / Excel-safe TSV quotes cells containing tabs, newlines, or double quotes
		// and doubles embedded quotes inside the quoted field.
		expect(result.tsv).toContain('"Line 1\twith tab\nLine 2 with ""quotes""\r\nLine 3"');

		const parsed = Papa.parse<Record<string, string>>(result.tsv, {
			header: true,
			delimiter: '\t',
			skipEmptyLines: 'greedy',
		});
		expect(parsed.errors).toEqual([]);
		expect(parsed.meta.fields).toEqual([...STRM_COLUMNS]);
		expect(parsed.data).toHaveLength(1);
		expect(parsed.data[0].Rationale).toBe(trickyRationale);

		const imported = strmToSssomDocument(result.tsv);
		expect(imported.ok).toBe(true);
		if (imported.ok) {
			expect(imported.rowCount).toBe(1);
			const sssomParsed = Papa.parse<Record<string, string>>(imported.sssomTsv, {
				header: true,
				delimiter: '\t',
				skipEmptyLines: 'greedy',
			});
			expect(sssomParsed.data[0].mapping_justification).toBe(trickyRationale);
		}
	});
});
