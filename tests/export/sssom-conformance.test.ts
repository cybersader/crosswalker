/**
 * sssom-conformance.test.ts — pinned SSSOM 1.0 conformance validation.
 *
 * Validates emitted SSSOM TSV files directly against SSSOM 1.0 requirements:
 *   - Embedded `# ` YAML metadata block parses cleanly with a real YAML parser
 *     (js-yaml) and uses only standard SSSOM 1.0 MappingSet slots.
 *   - Required MappingSet slots: `mapping_set_id` (URI) and `license` (URI).
 *   - Required Mapping row columns and values: `subject_id`, `predicate_id`,
 *     `object_id`, and `mapping_justification` (CURIE or URI).
 *   - Optional row value rules: `predicate_modifier` in { '', 'NOT' };
 *     `confidence` empty or finite double in [0.0, 1.0].
 *   - Incomplete inputs report explicit warnings/omissions and NEVER fabricate
 *     a fake `mapping_set_id`, `license`, `mapping_justification`, or `confidence`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as yaml from 'js-yaml';
import Papa from 'papaparse';
import { createFsApp } from '../../cli/fs-app';
import {
	crosswalkEdgesToSssomTsv,
	exportFolderAsSssomTsv,
	SSSOM_COLUMNS,
} from '../../src/export/sssom-exporter';
import { importSssom } from '../../src/import/sssom-importer';
import { parseSssomTsv } from '../../src/import/sssom-parser';
import { computeMappingSetDigests, type MappingSetRecord } from '../../src/mappings/mapping-set';
import type { CrosswalkEdgeRow } from '../../src/export/vault-reader';
import { tempDir } from '../cli/helpers';

const FIXTURE_PATH = join(__dirname, '..', '..', 'tools', 'fixtures', 'realistic', 'iso27001-to-soc2.sssom.tsv');

/** Pinned SSSOM 1.0 MappingSet header keys Crosswalker emits. */
const ALLOWED_SSSOM_1_0_HEADER_KEYS = new Set([
	'curie_map',
	'mapping_set_id',
	'mapping_set_version',
	'mapping_set_title',
	'mapping_set_description',
	'license',
	'mapping_provider',
	'mapping_date',
	'creator_id',
	'subject_source',
	'subject_source_version',
	'object_source',
	'object_source_version',
]);

const URI_PATTERN = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|urn:[A-Za-z0-9][A-Za-z0-9-]{0,31}:\S+)$/i;
const CURIE_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*:[^\s]+$/;

/**
 * Direct SSSOM 1.0 conformance validator for emitted embedded-metadata TSV.
 * Returns a list of violations (empty means conformant with pinned SSSOM 1.0 rules).
 */
function validateSssom10Tsv(tsv: string): string[] {
	const violations: string[] = [];
	const lines = tsv.replace(/\n$/, '').split('\n');
	const yamlLines: string[] = [];
	let bodyStart = 0;
	while (bodyStart < lines.length && lines[bodyStart].startsWith('# ')) {
		yamlLines.push(lines[bodyStart].slice(2));
		bodyStart++;
	}

	let metadata: Record<string, unknown> = {};
	if (yamlLines.length > 0) {
		try {
			const loaded = yaml.load(yamlLines.join('\n'));
			if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
				violations.push('Embedded YAML metadata block did not parse as a mapping.');
			} else {
				metadata = loaded as Record<string, unknown>;
			}
		} catch (error) {
			violations.push(`Embedded YAML metadata block is invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	for (const key of Object.keys(metadata)) {
		if (!ALLOWED_SSSOM_1_0_HEADER_KEYS.has(key)) {
			violations.push(`Non-standard SSSOM 1.0 header key: ${key}`);
		}
	}

	if (typeof metadata.mapping_set_id !== 'string' || !URI_PATTERN.test(metadata.mapping_set_id)) {
		violations.push(`Missing or non-URI required header mapping_set_id: ${String(metadata.mapping_set_id)}`);
	}
	if (typeof metadata.license !== 'string' || !URI_PATTERN.test(metadata.license)) {
		violations.push(`Missing or non-URI required header license: ${String(metadata.license)}`);
	}

	const bodyText = lines.slice(bodyStart).join('\n');
	const parsed = Papa.parse<Record<string, string>>(bodyText, {
		header: true,
		delimiter: '\t',
		skipEmptyLines: 'greedy',
	});
	if (parsed.errors.length > 0) {
		violations.push(`TSV parse errors: ${parsed.errors.map((e) => e.message).join('; ')}`);
	}
	const columns = parsed.meta.fields ?? [];
	for (const required of ['subject_id', 'predicate_id', 'object_id', 'mapping_justification']) {
		if (!columns.includes(required)) violations.push(`Missing required SSSOM 1.0 column: ${required}`);
	}
	if (parsed.data.length === 0) {
		violations.push('No mapping rows emitted.');
	}

	parsed.data.forEach((row, idx) => {
		const rowNum = idx + 1;
		for (const slot of ['subject_id', 'predicate_id', 'object_id', 'mapping_justification'] as const) {
			const val = (row[slot] ?? '').trim();
			if (!val) {
				violations.push(`Row ${rowNum}: missing required ${slot}`);
			} else if (!CURIE_PATTERN.test(val) && !URI_PATTERN.test(val)) {
				violations.push(`Row ${rowNum}: ${slot} "${val}" is not a CURIE or URI`);
			}
		}
		const mod = (row.predicate_modifier ?? '').trim();
		if (mod !== '' && mod !== 'NOT') {
			violations.push(`Row ${rowNum}: invalid predicate_modifier "${mod}"`);
		}
		const conf = (row.confidence ?? '').trim();
		if (conf !== '') {
			const n = Number(conf);
			if (!Number.isFinite(n) || n < 0 || n > 1) {
				violations.push(`Row ${rowNum}: confidence "${conf}" is outside [0, 1]`);
			}
		}
	});

	return violations;
}

function edge(overrides: Partial<CrosswalkEdgeRow> = {}): CrosswalkEdgeRow {
	return {
		kind: 'crosswalk-edge',
		path: 'edges/a.md',
		curie: 'xwalk:a',
		subject_id: 'demo-a:C-1',
		predicate_id: 'is_equivalent_to',
		object_id: 'demo-b:D-1',
		mapping_justification: 'semapv:ManualMappingCuration',
		match_confidence: 0.9,
		tags: [],
		frontmatter: {},
		...overrides,
	};
}

function recordFor(edges: CrosswalkEdgeRow[], overrides: Partial<MappingSetRecord> = {}): MappingSetRecord {
	const digests = computeMappingSetDigests(edges.map((e) => ({
		subject_id: e.subject_id,
		predicate_id: e.predicate_id,
		object_id: e.object_id,
		predicate_modifier: e.predicate_modifier ?? '',
		mapping_justification: e.mapping_justification,
		confidence: e.match_confidence,
		mapping_provider: e.mapping_provider,
	})));
	return {
		mapping_set_id: 'https://example.test/mappings/demo-a-to-demo-b',
		id_origin: 'declared',
		license: 'https://creativecommons.org/publicdomain/zero/1.0/',
		mapping_set_version: '1.0.0',
		mapping_set_title: 'Demo A to Demo B',
		subject_source: 'demo-a',
		object_source: 'demo-b',
		importSetId: 'iset-demo01',
		...digests,
		...overrides,
	};
}

describe('SSSOM 1.0 conformance', () => {
	it('emits a fully valid SSSOM 1.0 TSV with zero warnings for complete recorded inputs', () => {
		const edges = [
			edge({ path: 'edges/1.md', subject_id: 'demo-a:C-1', object_id: 'demo-b:D-1', match_confidence: 0.9 }),
			edge({
				path: 'edges/2.md',
				subject_id: 'demo-a:C-2',
				predicate_id: 'is_narrower_than',
				object_id: 'demo-b:D-2',
				predicate_modifier: 'NOT',
				mapping_justification: 'semapv:LexicalMatching',
				match_confidence: 0.4,
			}),
		];
		const result = crosswalkEdgesToSssomTsv(edges, { record: recordFor(edges) });

		expect(result.warnings).toEqual([]);
		expect(result.conformanceWarnings).toEqual([]);
		expect(result.release_record).toBe('recorded');
		expect(validateSssom10Tsv(result.tsv)).toEqual([]);
		expect(result.tsv).toContain([...SSSOM_COLUMNS].join('\t'));
	});

	it('emits a fully valid SSSOM 1.0 TSV with zero warnings for the imported ISO 27001 -> SOC 2 fixture', async () => {
		const app = createFsApp(tempDir('sssom-conformance-fixture'));
		const fixture = readFileSync(FIXTURE_PATH, 'utf8');
		const imported = await importSssom(app as never, fixture, null, null, {
			runTier2Projection: false,
			importSet: 'new-set-qualified',
		});
		expect(imported.generation?.success).toBe(true);

		const exported = await exportFolderAsSssomTsv(app as never, imported.folder!);
		expect(exported.rowCount).toBe(10);
		expect(exported.release_record).toBe('recorded');
		expect(exported.warnings).toEqual([]);
		expect(exported.conformanceWarnings).toEqual([]);
		expect(validateSssom10Tsv(exported.tsv)).toEqual([]);
	});

	it('emits a valid SSSOM 1.0 TSV for derived inputs when mappingSetId and license URIs are supplied', () => {
		const result = crosswalkEdgesToSssomTsv([edge()], {
			mappingSetId: 'urn:crosswalker:mapping-set:abcdefghij',
			license: 'https://creativecommons.org/licenses/by/4.0/',
		});
		expect(result.warnings).toEqual([]);
		expect(result.conformanceWarnings).toEqual([]);
		expect(validateSssom10Tsv(result.tsv)).toEqual([]);
	});

	it('escapes quotes, backslashes, and newlines in embedded YAML header values and round-trips through parseSssomTsv', () => {
		const title = 'Demo "Quoted" \\ Mapping\nSet';
		const edges = [edge()];
		const record = recordFor(edges, { mapping_set_title: title });
		const result = crosswalkEdgesToSssomTsv(edges, { record });

		expect(validateSssom10Tsv(result.tsv)).toEqual([]);
		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.errors).toEqual([]);
		expect(parsed.header.mapping_set_title).toBe('Demo "Quoted" \\ Mapping Set');
	});

	it('reports explicit omissions without fabricating mapping_set_id, license, or mapping_justification', () => {
		const incomplete = edge({
			path: 'edges/incomplete.md',
			mapping_justification: undefined,
		});
		const result = crosswalkEdgesToSssomTsv([incomplete]);

		expect(result.rowCount).toBe(1);
		// Neither mapping_set_id nor license was fabricated in the header.
		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.header.mapping_set_id).toBeUndefined();
		expect(parsed.header.license).toBeUndefined();
		// Row justification was left empty rather than fabricated.
		expect(parsed.rows[0].mapping_justification).toBeUndefined();
		expect(result.tsv).not.toContain('UnspecifiedMatching');

		expect(result.conformanceWarnings.map((w) => w.code)).toEqual([
			'missing_mapping_set_id',
			'missing_license',
			'missing_mapping_justification',
		]);
		expect(result.conformanceWarnings[2].paths).toEqual(['edges/incomplete.md']);
		expect(result.warnings).toHaveLength(3);
	});

	it('warns without fabricating when a release record lacks license', () => {
		const edges = [edge()];
		const record = recordFor(edges, { license: undefined });
		const result = crosswalkEdgesToSssomTsv(edges, { record });

		expect(parseSssomTsv(result.tsv).header.license).toBeUndefined();
		expect(result.conformanceWarnings.map((w) => w.code)).toEqual(['missing_license']);
	});

	it('warns on non-URI mapping_set_id/license and non-CURIE mapping_justification without mutating user values', () => {
		const prose = edge({
			path: 'edges/prose.md',
			mapping_justification: 'Reviewed by analyst',
		});
		const result = crosswalkEdgesToSssomTsv([prose], {
			mappingSetId: 'local-set-id',
			license: 'MIT',
		});

		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.header.mapping_set_id).toBe('local-set-id');
		expect(parsed.header.license).toBe('MIT');
		expect(parsed.rows[0].mapping_justification).toBe('Reviewed by analyst');
		expect(result.conformanceWarnings.map((w) => w.code)).toEqual([
			'invalid_mapping_set_id',
			'invalid_license',
			'invalid_mapping_justification',
		]);
	});

	it('omits out-of-range confidence values and warns rather than emitting invalid SSSOM 1.0 numbers', () => {
		const edges = [
			edge({ path: 'edges/high.md', subject_id: 'demo-a:C-1', object_id: 'demo-b:D-1', match_confidence: 1.5 }),
			edge({ path: 'edges/low.md', subject_id: 'demo-a:C-2', object_id: 'demo-b:D-2', match_confidence: -0.2 }),
			edge({ path: 'edges/nan.md', subject_id: 'demo-a:C-3', object_id: 'demo-b:D-3', match_confidence: Number.NaN }),
		];
		const result = crosswalkEdgesToSssomTsv(edges, { record: recordFor(edges) });

		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.rows.every((r) => r.confidence === undefined)).toBe(true);
		expect(validateSssom10Tsv(result.tsv)).toEqual([]);
		expect(result.conformanceWarnings).toEqual([
			expect.objectContaining({
				code: 'out_of_range_confidence',
				field: 'confidence',
				paths: ['edges/high.md', 'edges/low.md'],
			}),
		]);
	});

	it('emits no conformance warnings when zero rows are exported', () => {
		const result = crosswalkEdgesToSssomTsv([edge({ subject_id: '' })]);
		expect(result.rowCount).toBe(0);
		expect(result.warnings).toEqual([]);
		expect(result.conformanceWarnings).toEqual([]);
	});
});
