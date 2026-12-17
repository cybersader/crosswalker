/** @jest-environment node */
/**
 * sssom-conformance.test.ts — pinned upstream SSSOM 1.0 conformance validation.
 *
 * Validates emitted SSSOM TSV files (both API and `cw export --format sssom` CLI
 * bytes) directly against the vendored, SHA-256-pinned official upstream SSSOM
 * 1.0.0 JSON Schema (`tests/fixtures/sssom-1.0.0/sssom_schema.schema.json`,
 * `#/$defs/MappingSet`, compiled with Draft 2019-09 AJV + ajv-formats), plus
 * LinkML URI/CURIE checks that JSON Schema leaves as `type: "string"`:
 *   - Embedded `# ` YAML metadata block parses cleanly with js-yaml.
 *   - MappingSet + Mapping rows validate against official `#/$defs/MappingSet`
 *     (`additionalProperties: false`, required `mapping_set_id` and `license`,
 *     required `predicate_id` and `mapping_justification` in the SEMAPV
 *     vocabulary, `predicate_modifier` enum `["Not"]`, `confidence` in [0, 1],
 *     ISO 8601 `mapping_date`, optional `curie_map` and `creator_id`).
 *   - URI/CURIE checks: `mapping_set_id`, `license`, and optional
 *     `mapping_provider` are valid URIs; `subject_id`, `predicate_id`,
 *     `object_id` are valid CURIEs or URIs.
 *   - Incomplete inputs report explicit warnings/omissions and NEVER fabricate
 *     a fake `mapping_set_id`, `license`, `curie_map`, `mapping_justification`,
 *     or `confidence`.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2019 from 'ajv/dist/2019';
import addFormats from 'ajv-formats';
import * as yaml from 'js-yaml';
import Papa from 'papaparse';
import { runCli } from '../../cli/crosswalker';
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
import { captureIo, tempDir } from '../cli/helpers';

const FIXTURE_PATH = join(__dirname, '..', '..', 'tools', 'fixtures', 'realistic', 'moonwharf-to-glowbuoy.sssom.tsv');
const SSSOM_SCHEMA_PATH = join(__dirname, '..', 'fixtures', 'sssom-1.0.0', 'sssom_schema.schema.json');
const SSSOM_SCHEMA_SHA256 = '1034a8c60e3063f8f621b15a3dcea9f8745040a13e32f0fb91c1ee5244512bb8';

const sssomSchemaBytes = readFileSync(SSSOM_SCHEMA_PATH);
const ajv = addFormats(new Ajv2019({ allErrors: true, strict: false }));
ajv.addSchema(JSON.parse(sssomSchemaBytes.toString('utf8')));
const validateOfficialMappingSet = ajv.compile({
	$ref: 'https://w3id.org/sssom/schema/#/$defs/MappingSet',
});

const URI_PATTERN = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|urn:[A-Za-z0-9][A-Za-z0-9-]{0,31}:\S+)$/i;
const CURIE_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*:[^\s]+$/;

interface ParsedSssomDocument {
	metadata: Record<string, unknown>;
	mappings: Record<string, unknown>[];
	columns: string[];
	parseErrors: string[];
}

/**
 * Parse an emitted embedded-metadata SSSOM TSV into a MappingSet object ready
 * for validation against the official upstream SSSOM 1.0 JSON Schema.
 */
function parseTsvToMappingSetDocument(tsv: string): ParsedSssomDocument {
	const parseErrors: string[] = [];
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
			const loaded = yaml.load(yamlLines.join('\n'), { schema: yaml.JSON_SCHEMA });
			if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
				parseErrors.push('Embedded YAML metadata block did not parse as a mapping.');
			} else {
				metadata = loaded as Record<string, unknown>;
			}
		} catch (error) {
			parseErrors.push(`Embedded YAML metadata block is invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	const bodyText = lines.slice(bodyStart).join('\n');
	const parsed = Papa.parse<Record<string, string>>(bodyText, {
		header: true,
		delimiter: '\t',
		skipEmptyLines: 'greedy',
	});
	if (parsed.errors.length > 0) {
		parseErrors.push(`TSV parse errors: ${parsed.errors.map((e) => e.message).join('; ')}`);
	}
	const columns = parsed.meta.fields ?? [];
	const mappings = parsed.data.map((raw) => {
		const mapping: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(raw)) {
			const trimmed = (value ?? '').trim();
			if (trimmed === '') continue;
			if (key === 'confidence') {
				const num = Number(trimmed);
				mapping[key] = Number.isFinite(num) ? num : trimmed;
			} else {
				mapping[key] = trimmed;
			}
		}
		return mapping;
	});

	return { metadata, mappings, columns, parseErrors };
}

/**
 * Validate an emitted SSSOM TSV against BOTH the pinned official upstream
 * SSSOM 1.0.0 JSON Schema (`#/$defs/MappingSet`) and LinkML URI/CURIE rules.
 * Returns a list of violations (empty means conformant).
 */
function validateSssom10Tsv(tsv: string): string[] {
	const doc = parseTsvToMappingSetDocument(tsv);
	const violations = [...doc.parseErrors];

	for (const required of ['subject_id', 'predicate_id', 'object_id', 'mapping_justification']) {
		if (!doc.columns.includes(required)) violations.push(`Missing required SSSOM 1.0 column: ${required}`);
	}
	if (doc.mappings.length === 0) {
		violations.push('No mapping rows emitted.');
	}

	const mappingSetObject = { ...doc.metadata, mappings: doc.mappings };
	if (!validateOfficialMappingSet(mappingSetObject)) {
		for (const err of validateOfficialMappingSet.errors ?? []) {
			violations.push(`SSSOM 1.0 schema ${err.instancePath || '/'}: ${err.message}`);
		}
	}

	if (typeof doc.metadata.mapping_set_id === 'string' && !URI_PATTERN.test(doc.metadata.mapping_set_id)) {
		violations.push(`Non-URI required header mapping_set_id: ${doc.metadata.mapping_set_id}`);
	}
	if (typeof doc.metadata.license === 'string' && !URI_PATTERN.test(doc.metadata.license)) {
		violations.push(`Non-URI required header license: ${doc.metadata.license}`);
	}
	if (typeof doc.metadata.mapping_provider === 'string' && !URI_PATTERN.test(doc.metadata.mapping_provider)) {
		violations.push(`Non-URI header mapping_provider: ${doc.metadata.mapping_provider}`);
	}

	doc.mappings.forEach((row, idx) => {
		const rowNum = idx + 1;
		for (const slot of ['subject_id', 'predicate_id', 'object_id'] as const) {
			const val = typeof row[slot] === 'string' ? row[slot] : '';
			if (!val) {
				violations.push(`Row ${rowNum}: missing required ${slot}`);
			} else if (!CURIE_PATTERN.test(val) && !URI_PATTERN.test(val)) {
				violations.push(`Row ${rowNum}: ${slot} "${val}" is not a CURIE or URI`);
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
		curie_map: {
			'demo-a': 'https://example.test/demo-a/',
			'demo-b': 'https://example.test/demo-b/',
			semapv: 'https://w3id.org/semapv/vocab/',
			skos: 'http://www.w3.org/2004/02/skos/core#',
		},
		mapping_set_id: 'https://example.test/mappings/demo-a-to-demo-b',
		id_origin: 'declared',
		license: 'https://creativecommons.org/publicdomain/zero/1.0/',
		mapping_set_version: '1.0.0',
		mapping_set_title: 'Demo A to Demo B',
		mapping_provider: 'https://example.test/providers/demo',
		mapping_date: '2026-05-15',
		subject_source: 'demo-a',
		object_source: 'demo-b',
		importSetId: 'iset-demo01',
		...digests,
		...overrides,
	};
}

describe('SSSOM 1.0 conformance (pinned official schema)', () => {
	it('pins the unmodified upstream SSSOM 1.0.0 JSON Schema by SHA-256', () => {
		expect(createHash('sha256').update(sssomSchemaBytes).digest('hex')).toBe(SSSOM_SCHEMA_SHA256);
	});

	it('emits a fully valid SSSOM 1.0 TSV (including Not modifier and curie_map) with zero warnings for complete recorded inputs', () => {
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
		expect(result.tsv).toContain('# curie_map:');
		expect(result.tsv).toContain('\tNot\t');
		expect(result.tsv).not.toContain('\tNOT\t');
	});

	it('keeps a row provider and source set without inventing a mapping_set_id column', () => {
		const edges = [edge({ mapping_provider: 'https://example.test/other', mapping_set_id: 'urn:example:other' })];
		const { tsv } = crosswalkEdgesToSssomTsv(edges, { record: recordFor(edges, { mapping_provider: undefined }) });
		expect(validateSssom10Tsv(tsv)).toEqual([]);
		expect(parseSssomTsv(tsv).rows[0]).toMatchObject({ mapping_provider: 'https://example.test/other', mapping_source: 'urn:example:other' });
	});

	it('validates emitted cw export --format sssom CLI bytes for complete recorded inputs and preserves curie_map and Not negation', async () => {
		const vault = tempDir('sssom-cli-complete');
		const srcDir = tempDir('sssom-cli-src');
		const outDir = tempDir('sssom-cli-out');
		const srcPath = join(srcDir, 'complete.sssom.tsv');
		const outPath = join(outDir, 'exported.sssom.tsv');
		writeFileSync(
			srcPath,
			[
				'# curie_map:',
				'#   demo-a: "https://example.test/demo-a/"',
				'#   demo-b: "https://example.test/demo-b/"',
				'#   demo: "https://example.test/demo/"',
				'#   semapv: "https://w3id.org/semapv/vocab/"',
				'#   skos: "http://www.w3.org/2004/02/skos/core#"',
				'# mapping_set_id: "https://example.test/mappings/demo-cli/v1"',
				'# mapping_set_version: "1.0.0"',
				'# mapping_set_title: "Demo CLI Mapping Set"',
				'# license: "https://creativecommons.org/publicdomain/zero/1.0/"',
				'# mapping_provider: "https://example.test/providers/demo"',
				'# mapping_date: "2026-05-15"',
				'# creator_id:',
				'#   - "demo:creator-1"',
				'# subject_source: "demo-a"',
				'# object_source: "demo-b"',
				'subject_id\tpredicate_id\tobject_id\tpredicate_modifier\tmapping_justification\tconfidence\tsubject_label\tobject_label',
				'demo-a:C-1\tskos:exactMatch\tdemo-b:D-1\t\tsemapv:ManualMappingCuration\t0.9\tControl 1\tTarget 1',
				'demo-a:C-2\tskos:broadMatch\tdemo-b:D-2\tNot\tsemapv:LexicalMatching\t0.4\tControl 2\tTarget 2',
			].join('\n'),
			'utf8',
		);

		expect(await runCli(['import', '--vault', vault, '--source', srcPath, '--destination', 'Maps', '--deterministic'], captureIo().io)).toBe(0);

		const exp = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'sssom', '--out', outPath], exp.io)).toBe(0);
		expect(exp.err).toEqual([]);

		const emitted = readFileSync(outPath, 'utf8');
		expect(validateSssom10Tsv(emitted)).toEqual([]);
		const parsed = parseSssomTsv(emitted);
		expect(parsed.errors).toEqual([]);
		expect(parsed.header.curie_map).toEqual({
			demo: 'https://example.test/demo/',
			'demo-a': 'https://example.test/demo-a/',
			'demo-b': 'https://example.test/demo-b/',
			semapv: 'https://w3id.org/semapv/vocab/',
			skos: 'http://www.w3.org/2004/02/skos/core#',
		});
		expect(parsed.rows.map((r) => r.predicate_modifier)).toEqual([undefined, 'NOT']);
	});

	it('emits warnings without fabricating license or justification for incomplete cw export --format sssom inputs', async () => {
		const vault = tempDir('sssom-cli-incomplete');
		const srcDir = tempDir('sssom-cli-incomplete-src');
		const outDir = tempDir('sssom-cli-incomplete-out');
		const srcPath = join(srcDir, 'incomplete.sssom.tsv');
		const outPath = join(outDir, 'incomplete-exported.sssom.tsv');
		writeFileSync(
			srcPath,
			[
				'subject_id\tpredicate_id\tobject_id\tconfidence',
				'demo-a:C-1\tskos:exactMatch\tdemo-b:D-1\t0.9',
			].join('\n'),
			'utf8',
		);

		expect(await runCli(['import', '--vault', vault, '--source', srcPath, '--destination', 'Maps', '--deterministic'], captureIo().io)).toBe(0);

		const exp = captureIo();
		expect(await runCli(['export', '--vault', vault, '--folder', 'Maps', '--format', 'sssom', '--out', outPath], exp.io)).toBe(0);
		expect(exp.err.join('\n')).toContain('Omitted required license header');
		expect(exp.err.join('\n')).toContain('omitted required mapping_justification');

		const emitted = readFileSync(outPath, 'utf8');
		expect(emitted).not.toContain('UnspecifiedMatching');
		expect(emitted).not.toContain('# license:');
		expect(emitted).not.toContain('# curie_map:');
		const violations = validateSssom10Tsv(emitted);
		expect(violations.join('\n')).toContain("must have required property 'license'");
		expect(violations.join('\n')).toContain("must have required property 'mapping_justification'");
	});

	it('preserves curie_map on the imported Moonwharf -> Glowbuoy fixture, flags a prose mapping_provider, and passes schema validation with a URI mappingProvider', async () => {
		const app = createFsApp(tempDir('sssom-conformance-fixture'));
		// Exercise an invalid provider without shipping one in the sample.
		const fixture = readFileSync(FIXTURE_PATH, 'utf8').replace(/^# mapping_provider: .*$/m, '# mapping_provider: "Sample team"');
		const imported = await importSssom(app as never, fixture, null, null, {
			runTier2Projection: false,
			importSet: 'new-set-qualified',
		});
		expect(imported.generation?.success).toBe(true);

		const exportedAsIs = await exportFolderAsSssomTsv(app as never, imported.folder!);
		expect(exportedAsIs.rowCount).toBe(10);
		expect(exportedAsIs.release_record).toBe('recorded');
		expect(exportedAsIs.conformanceWarnings.map((w) => w.code)).toEqual(['invalid_mapping_provider']);
		expect(parseSssomTsv(exportedAsIs.tsv).header.curie_map).toEqual({
			moonwharf: 'https://example.org/moonwharf/',
			semapv: 'https://w3id.org/semapv/vocab/',
			skos: 'http://www.w3.org/2004/02/skos/core#',
			glowbuoy: 'https://example.org/glowbuoy/',
		});

		const exportedWithUriProvider = await exportFolderAsSssomTsv(app as never, imported.folder!, {
			mappingProvider: 'https://example.org/crosswalks/moonwharf-to-glowbuoy',
		});
		expect(exportedWithUriProvider.warnings).toEqual([]);
		expect(exportedWithUriProvider.conformanceWarnings).toEqual([]);
		expect(validateSssom10Tsv(exportedWithUriProvider.tsv)).toEqual([]);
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

	it('reports explicit omissions without fabricating mapping_set_id, license, curie_map, or mapping_justification', () => {
		const incomplete = edge({
			path: 'edges/incomplete.md',
			mapping_justification: undefined,
		});
		const result = crosswalkEdgesToSssomTsv([incomplete]);

		expect(result.rowCount).toBe(1);
		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.header.mapping_set_id).toBeUndefined();
		expect(parsed.header.license).toBeUndefined();
		expect(parsed.header.curie_map).toBeUndefined();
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

	it('warns on non-URI mapping_set_id/license/mapping_provider, non-ISO mapping_date, and non-SEMAPV mapping_justification without mutating user values', () => {
		const prose = edge({
			path: 'edges/prose.md',
			mapping_justification: 'Reviewed by analyst',
		});
		const nonSemapvCurie = edge({
			path: 'edges/non-semapv.md',
			subject_id: 'demo-a:C-2',
			object_id: 'demo-b:D-2',
			mapping_justification: 'foo:bar',
		});
		const result = crosswalkEdgesToSssomTsv([prose, nonSemapvCurie], {
			mappingSetId: 'local-set-id',
			license: 'MIT',
			mappingProvider: 'Local analyst spreadsheet',
			mappingDate: 'May 2026',
		});

		const parsed = parseSssomTsv(result.tsv);
		expect(parsed.header.mapping_set_id).toBe('local-set-id');
		expect(parsed.header.license).toBe('MIT');
		expect(parsed.header.mapping_provider).toBe('Local analyst spreadsheet');
		expect(parsed.header.mapping_date).toBe('May 2026');
		expect(parsed.rows.map((r) => r.mapping_justification)).toEqual(['Reviewed by analyst', 'foo:bar']);
		expect(result.conformanceWarnings.map((w) => w.code)).toEqual([
			'invalid_mapping_set_id',
			'invalid_license',
			'invalid_mapping_provider',
			'invalid_mapping_date',
			'invalid_mapping_justification',
		]);
		const violations = validateSssom10Tsv(result.tsv).join('\n');
		expect(violations).toContain('mapping_date');
		expect(violations).toContain('mapping_justification');
		expect(violations).toContain('Non-URI header mapping_provider');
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
