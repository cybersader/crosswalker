import { builtInMappingTsv } from '../src/import/stack/stack-run';
import coverage from '../recipes/v0-1/coverage-matrix.json';
import { readVaultTree } from '../src/export/vault-reader';
import { RECIPE_REGISTRY } from '../src/import/recipe-registry';
import { importSssom, normalizePredicate } from '../src/import/sssom-importer';
import { parseSssomTsv } from '../src/import/sssom-parser';
import { BUNDLED_FIXTURES } from '../src/views/bundled-fixtures';
import { createFsApp } from '../cli/fs-app';
import { tempDir } from './cli/helpers';

// Check names throughout the file (including headers and labels), not just the
// endpoint prefixes. ISO and SOC are in the corpus but have no registry entry.
const names = new Set(RECIPE_REGISTRY.flatMap(({ ontology, ontologyAliases, label }) => [
	ontology, ontology.split('-')[0], ...ontologyAliases, label,
	...ontologyAliases.map(alias => alias.split(' ')[0]).filter(word => /^[A-Z]{3,}$/.test(word)),
]));
const registeredName = new RegExp(`\\b(?:${[...names].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
const otherNames = /\b(?:iso(?:[ /-]iec)?[ -]*2700[12]|aicpa|soc[ -]*2|trust services criteria)\b/i;
const patterns = new Set(RECIPE_REGISTRY.flatMap(({ idPattern }) => idPattern ? [idPattern] : []));
const localIds = [...patterns].map(pattern => new RegExp(pattern, 'i'));
localIds.push(/^(?:A\.\d+|CC\d+|[APC]\d+)(?:\.\d+)+$/i);

function publisherTerms(text: string): string[] {
	// The registry also recognizes bare numbers. In free text, skip numbers
	// (dates, licence versions and confidence); check numeric endpoints below.
	const tokens = text.match(/\b[\w.-]+\b(?:\(\d+\))?/g) ?? [];
	return [text.match(registeredName)?.[0], text.match(otherNames)?.[0],
		...tokens.filter(token => /[a-z]/i.test(token) && localIds.some(pattern => pattern.test(token))),
	].filter(Boolean) as string[];
}

describe('bundled developer samples', () => {
	it.each(['ISO 27001', 'SOC 2', 'ATT&CK', 'Cybersecurity Framework', 'nist-csf-2', 'T1059', 'PR.AA-01', 'A.5.15', 'CC6.1'])('detects %s even without a known prefix', value => {
		expect(publisherTerms(`sample: ${value}`)).not.toEqual([]);
	});

	it('does not describe the separate embedded publisher mapping as invented', () => {
		const table = builtInMappingTsv();
		expect(publisherTerms(table).length).toBeGreaterThan(0);
		expect(table).not.toMatch(/invented|synthetic|CC0/i);
	});

	it.each(BUNDLED_FIXTURES)('$id uses only invented frameworks, identifiers and labels', fixture => {
		expect(publisherTerms(`${fixture.id} ${fixture.displayName}\n${fixture.tsv}`)).toEqual([]);
		const { header, rows, warnings, errors } = parseSssomTsv(fixture.tsv);
		expect({ warnings, errors }).toEqual({ warnings: [], errors: [] });
		expect(header.mapping_set_description).toMatch(/frameworks and labels are invented for testing.*public domain \(CC0\)/i);
		expect(header.license).toBe('https://creativecommons.org/publicdomain/zero/1.0/');
		expect(header.mapping_set_title).toBe(fixture.displayName);
		expect([header.subject_source, header.object_source]).toEqual([fixture.subjectOntology, fixture.objectOntology]);
		expect(rows).toHaveLength(fixture.rowCount);
		for (const row of rows) {
			expect(row.mapping_justification).toBeTruthy();
			for (const side of ['subject', 'object'] as const) {
				const [prefix, local] = row[`${side}_id`].split(':');
				expect(prefix).toBe(header[`${side}_source`]);
				expect(header.curie_map?.[prefix]).toMatch(/^https:\/\/example\.org\//);
				expect(localIds.some(pattern => pattern.test(local))).toBe(false);
				expect(row[`${side}_label`]).toBeTruthy();
			}
		}
	});

	it('exercises all six relationships, a negation, a repeated pair and the pivot threshold', () => {
		const rows = BUNDLED_FIXTURES.flatMap(fx => parseSssomTsv(fx.tsv).rows);
		expect(new Set(rows.map(row => normalizePredicate(row.predicate_id).strm))).toEqual(new Set([
			'is_equivalent_to', 'is_broader_than', 'is_narrower_than', 'is_approximate_to', 'intersects_with', 'no_relationship',
		]));
		expect(rows.some(row => row.predicate_modifier === 'NOT')).toBe(true);
		const threshold = coverage.query.params.confidence_threshold.default;
		expect(rows.some(row => row.confidence! < threshold)).toBe(true);
		expect(rows.some(row => row.confidence! > threshold)).toBe(true);
		const pairs = rows.map(row => `${row.subject_id}|${row.object_id}`);
		expect(new Set(pairs).size).toBeLessThan(rows.length);
	});

	it.each(BUNDLED_FIXTURES)('$id preserves every assertion in the chosen storage form', async fixture => {
		const app = createFsApp(tempDir(fixture.id)) as never;
		const result = await importSssom(app, fixture.tsv, null, null, {
			importSet: 'new', overwriteMode: 'skip', mappingForm: fixture.mappingForm, runTier2Projection: false,
		});
		expect(result.generation?.errors).toEqual([]);
		expect(result.mappingForm).toBe(fixture.mappingForm);
		const { crosswalkEdges } = await readVaultTree(app, result.folder!);
		const { rows } = parseSssomTsv(fixture.tsv);
		expect(crosswalkEdges).toHaveLength(fixture.rowCount);
		for (const row of rows) {
			const { strm, warning } = normalizePredicate(row.predicate_id);
			expect(warning).toBeUndefined();
			expect(crosswalkEdges).toContainEqual(expect.objectContaining({
				subject_id: row.subject_id, object_id: row.object_id, predicate_id: strm,
				predicate_modifier: row.predicate_modifier, mapping_justification: row.mapping_justification,
			}));
		}
	});
});
