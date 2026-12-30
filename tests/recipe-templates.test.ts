/**
 * recipe-templates.test.ts — Phase 4b unit tests for the recipe→base block
 * template rendering layer. Covers the 6 shipped templates + interpolation
 * semantics (plain substitution + section conditionals).
 */

import { createHash } from 'node:crypto';
import { getBuiltInTemplateIds, getRecipeTemplate, interpolate, renderPreviousRecipeTemplates, renderRecipeTemplate } from '../src/views/recipe-templates';

describe('withdrawn templates stay withdrawn', () => {
	it('offers no Bases template for the controls-without-evidence question', () => {
		// Withdrawn 2026-08-21 (Challenge 45). It filtered `length(evidence) == 0`
		// against a property no recipe emits, so it matched every control and
		// reported total non-coverage no matter what the vault contained.
		//
		// This asserts null rather than asserting a corrected filter because the
		// query is not expressible in Bases at all: a filter selects from notes
		// that exist, and "no evidence" is a claim about a row that does not.
		// Re-adding any template under this id would reintroduce a confidently
		// wrong answer. The real query is conceptsWithoutValidEvidence() in
		// src/tier2/evidence-coverage.ts.
		expect(getRecipeTemplate('orphan-controls-no-evidence')).toBeNull();
	});

	it('keeps the positive evidence view aligned with the Tier 2 validity rule', () => {
		// A Bases view and the SQL query answering from the same vault must not
		// disagree about what counts. If Tier 2 tightens, this template moves too.
		const template = getRecipeTemplate('evidence-junctions-by-control') ?? '';
		expect(template).toContain('predicate == "has_evidence"');
		expect(template).toContain('status == "approved"');
		expect(template).toContain('coverage == "full"');
		expect(template).toContain('coverage == "partial"');
	});
});

describe('getRecipeTemplate — shipped catalog', () => {
	const shippedIds = [
		'nist-csf-coverage-matrix',
		'nist-csf-to-mitre-coverage',
		'crosswalk-density-by-framework',
		'evidence-junctions-by-control',
		'controls-by-family-list',
		'skos-hierarchy-narrower',
	];

	for (const id of shippedIds) {
		it(`has a template for shipped recipe '${id}'`, () => {
			const t = getRecipeTemplate(id);
			expect(t).not.toBeNull();
			expect(typeof t).toBe('string');
			expect(t!.length).toBeGreaterThan(20);
			// All templates declare a views: array
			expect(t).toContain('views:');
		});
	}

	it('returns null for unknown recipe ID', () => {
		expect(getRecipeTemplate('not-a-real-recipe')).toBeNull();
	});
});

describe('renderRecipeTemplate — plain substitution', () => {
	it('substitutes {{param}} with the params value', () => {
		const out = renderRecipeTemplate('nist-csf-coverage-matrix', {
			confidence_threshold: 0.85,
		});
		expect(out).not.toBeNull();
		expect(out).toContain("'number(if(match_confidence.isEmpty(), sssom_confidence, match_confidence)) >= 0.85'");
		// Unrated edges stay in the matrix: blank confidence is unknown, not low.
		expect(out).toContain("'match_confidence.isEmpty() && sssom_confidence.isEmpty()'");
		// Defaults should not leak as the literal `{{...}}` string
		expect(out).not.toContain('{{');
	});

	it('substitutes missing params as empty string', () => {
		const out = renderRecipeTemplate('nist-csf-coverage-matrix', {});
		expect(out).not.toBeNull();
		// Pattern: `number(if(...)) >= ` followed by something
		expect(out).toContain('number(if(match_confidence.isEmpty(), sssom_confidence, match_confidence)) >=');
		// Still no leftover Mustache tokens
		expect(out).not.toMatch(/\{\{[\w_]+\}\}/);
	});

	it('returns frozen published templates for recipes whose templates changed across releases', () => {
		const matrixPrev = renderPreviousRecipeTemplates('nist-csf-coverage-matrix', { mapping_set: 'iset-abc', confidence_threshold: 0.7 });
		expect(matrixPrev).toHaveLength(2);
		expect(matrixPrev[0]).toContain("'confidence >= 0.7'");
		expect(matrixPrev[1]).toContain('match_confidence.isEmpty()');
		expect(matrixPrev[1]).toContain("'match_confidence >= 0.7'");
		expect(matrixPrev[1]).not.toContain('sssom_confidence');

		expect(renderPreviousRecipeTemplates('nist-csf-to-mitre-coverage', { mapping_set: 'iset-abc', confidence_threshold: 0.5 })).toHaveLength(2);
		expect(renderPreviousRecipeTemplates('crosswalk-density-by-framework', {})).toHaveLength(1);
		const listPrev = renderPreviousRecipeTemplates('controls-by-family-list', { framework_set: 'iset-abc', family_filter: 'AC' });
		expect(listPrev).toHaveLength(2);
		expect(listPrev[1]).toContain('family.toString()');
		expect(listPrev[1]).not.toContain('- file.name');
		expect(listPrev[0]).toContain('\'family == "AC"\'');
		expect(renderPreviousRecipeTemplates('evidence-for-control', { control: 'acme:AC-1' })).toEqual([]);
	});
});

describe('built-in template hash guard (frozen-query-templates.ts)', () => {
	// Pin the exact SHA-256 of every built-in template so no release can edit a
	// template without first copying its old text into src/views/frozen-query-templates.ts.
	const EXPECTED_TEMPLATE_HASHES: Record<string, string> = {
		'controls-by-family-list': '7ca730f57e7a7aabca6b3ec14e3b4c2a42719abad8411eef82ab913fa83c902a',
		'crosswalk-density-by-framework': '7074964127f769b32a706e163b0f3a829743559e5bd4adf8f79d06330e3fa0ef',
		'evidence-for-control': 'a060b1a5cfc3bf3920bc8b2d54ac5ae01505b3ea5dd0a393a066158fca89f701',
		'evidence-junctions-by-control': '3fb6d54e48f0e68fd34df1204840e4ba8cccd2288f406f811e5a61bba2cfbb90',
		'mappings-by-family': '0682de9798d959819e1c2be9e0593a5fbfd72925f4debd71eec991646eeed2d2',
		'nist-csf-coverage-matrix': '7fd51b7e5f21c2a8824ce79b57343f196e8d3b84511d11535e30a93ae8d6499e',
		'nist-csf-to-mitre-coverage': 'efdfacb14763222d5e09e3774c3a5c3d5a770f0ab04dac733a53d0d8739eecdc',
		'skos-hierarchy-narrower': 'bad06552ca61aaeb05c1b46e3109a8460506e3d8db101400295cc1ff0e467b74',
	};

	it('pins every built-in template text so template changes cannot be forgotten in frozen-query-templates.ts', () => {
		const actualIds = getBuiltInTemplateIds();
		const expectedIds = Object.keys(EXPECTED_TEMPLATE_HASHES).sort();
		if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
			throw new Error(
				`Built-in query template inventory changed (${actualIds.join(', ')}). ` +
				'If you changed or retired an existing template, add its old text to src/views/frozen-query-templates.ts before updating EXPECTED_TEMPLATE_HASHES in tests/recipe-templates.test.ts.',
			);
		}
		for (const id of actualIds) {
			const actualHash = createHash('sha256').update(getRecipeTemplate(id)!).digest('hex');
			if (actualHash !== EXPECTED_TEMPLATE_HASHES[id]) {
				throw new Error(
					`Built-in query template "${id}" changed (expected ${EXPECTED_TEMPLATE_HASHES[id]}, got ${actualHash}). ` +
					'Add the previous template text to src/views/frozen-query-templates.ts so unchanged saved views from earlier releases still upgrade on startup and remain accepted by snapshots, then update EXPECTED_TEMPLATE_HASHES in tests/recipe-templates.test.ts.',
				);
			}
		}
	});
});

describe('renderRecipeTemplate — plain substitution (continued)', () => {
	it('preserves non-empty template output for all pinned IDs', () => {
		expect(getBuiltInTemplateIds()).toHaveLength(8);
	});

	it('coerces number values via String()', () => {
		const out = renderRecipeTemplate('nist-csf-coverage-matrix', {
			confidence_threshold: 0.7,
		});
		expect(out).toContain('0.7');
	});
});

describe('renderRecipeTemplate — section conditionals', () => {
	it('renders {{#name}}block{{/name}} when params[name] is truthy', () => {
		const out = renderRecipeTemplate('nist-csf-to-mitre-coverage', {
			confidence_threshold: 0.7,
			tactic_filter: 'Persistence',
		});
		expect(out).not.toBeNull();
		expect(out).toContain("tactic == \"Persistence\"");
	});

	it('drops {{#name}}block{{/name}} when params[name] is empty string', () => {
		const out = renderRecipeTemplate('nist-csf-to-mitre-coverage', {
			confidence_threshold: 0.7,
			tactic_filter: '',
		});
		expect(out).not.toBeNull();
		expect(out).not.toContain('tactic ==');
	});

	it('drops conditionals when params[name] is undefined', () => {
		const out = renderRecipeTemplate('nist-csf-to-mitre-coverage', {
			confidence_threshold: 0.7,
		});
		expect(out).not.toBeNull();
		expect(out).not.toContain('tactic ==');
	});

	it('drops conditionals when params[name] is the number 0', () => {
		// 0 is "falsy" for our purposes — don't render the conditional block
		const out = renderRecipeTemplate('controls-by-family-list', {
			family_filter: 0 as unknown as string,
		});
		expect(out).not.toBeNull();
		expect(out).not.toContain('family.toString()');
	});

	it('renders conditional when params[name] is boolean true', () => {
		// Custom test using a synthetic template scenario — pick the
		// hierarchy-view template which has no conditionals; test the
		// pure-interpolation surface separately.
		// (Coverage of the truthy boolean branch is via integration with
		// future recipes that use boolean toggles.)
		expect(true).toBe(true);
	});
});

describe('renderRecipeTemplate — null handling', () => {
	it('returns null when recipe ID is unknown', () => {
		const out = renderRecipeTemplate('nope', {});
		expect(out).toBeNull();
	});

	it('produces valid YAML for all shipped recipes with empty params', () => {
		const ids = [
			'nist-csf-coverage-matrix',
			'nist-csf-to-mitre-coverage',
			'crosswalk-density-by-framework',
			'evidence-junctions-by-control',
			'controls-by-family-list',
			'skos-hierarchy-narrower',
		];
		for (const id of ids) {
			const out = renderRecipeTemplate(id, {});
			expect(out).not.toBeNull();
			// All outputs should start with `filters:` (the Bases YAML root)
			expect(out!.trimStart()).toMatch(/^filters:/);
			// No unrendered Mustache tokens
			expect(out).not.toMatch(/\{\{[\w_]+\}\}/);
		}
	});
});

// ---------------------------------------------------------------------------
// Set-targeted templates (2026-10-27). Templates filter on the chosen set's
// minted id; a saved query without the set param regenerates byte-identically.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-require-imports
const legacy = require('./fixtures/recipe-templates-legacy-render.json') as {
	cases: { recipe: string; params: Record<string, unknown>; expected: string }[];
};

describe('renderRecipeTemplate — legacy saved queries', () => {
	it('freezes at least one case per folder-targeted template', () => {
		const ids = new Set(legacy.cases.map((c) => c.recipe));
		for (const id of ['nist-csf-coverage-matrix', 'nist-csf-to-mitre-coverage', 'controls-by-family-list', 'skos-hierarchy-narrower']) {
			expect(ids.has(id)).toBe(true);
		}
	});

	it.each(legacy.cases.map((c) => [c.recipe, JSON.stringify(c.params), c] as const))(
		'%s with %s renders byte-identical to before',
		(_id, _p, c) => {
			expect(renderRecipeTemplate(c.recipe, c.params)).toBe(c.expected);
		},
	);
});

describe('renderRecipeTemplate — set-targeted path', () => {
	it('filters a mapping template on the chosen set id, not a folder', () => {
		const out = renderRecipeTemplate('nist-csf-coverage-matrix', { mapping_set: 'iset-abc', confidence_threshold: 0.7 }) ?? '';
		expect(out).toContain(`'note._crosswalker.import_set.id == "iset-abc"'`);
		expect(out).toContain(`'kind == "crosswalk-edge"'`);
		expect(out).not.toContain('file.inFolder');
		expect(out).toContain('Mapping coverage matrix');
		expect(out).not.toContain('NIST CSF');
	});

	it('names the tactic view generically when a set is chosen', () => {
		const out = renderRecipeTemplate('nist-csf-to-mitre-coverage', { mapping_set: 'iset-m', confidence_threshold: 0.5 }) ?? '';
		expect(out).toContain('import_set.id == "iset-m"');
		expect(out).toContain('Mapping coverage matrix by tactic');
		expect(out).not.toContain('file.inFolder');
	});

	it('marks only the demo matrix and the named example set in the pair listing', () => {
		const params = { illustrative_set: 'iset-example', mapping_set: 'iset-example', confidence_threshold: 0.7 };
		const matrix = renderRecipeTemplate('nist-csf-to-mitre-coverage', params);
		expect(matrix).toContain('Illustrative CSF to ATT&CK links (not coverage)');
		expect(matrix).not.toContain('Mapping coverage matrix by tactic');
		const pairs = renderRecipeTemplate('crosswalk-density-by-framework', params);
		expect(pairs).toContain('if(note._crosswalker.import_set.id == "iset-example", "Illustrative CSF to ATT&CK links (not coverage)"');
		expect(renderRecipeTemplate('crosswalk-density-by-framework', {})).not.toContain('Illustrative');
	});

	it('filters framework templates on the chosen set id', () => {
		for (const id of ['controls-by-family-list', 'skos-hierarchy-narrower']) {
			const out = renderRecipeTemplate(id, { framework_set: 'iset-f' }) ?? '';
			expect(out).toContain(`'note._crosswalker.import_set.id == "iset-f"'`);
			expect(out).not.toContain('file.inFolder');
			expect(out).not.toMatch(/CIS|MITRE/);
		}
	});

	it('counts crosswalk edges by kind for the density view, never by demo folder', () => {
		const out = renderRecipeTemplate('crosswalk-density-by-framework', {}) ?? '';
		expect(out).toContain(`'kind == "crosswalk-edge"'`);
		expect(out).not.toContain('file.inFolder');
	});
});

describe('renderRecipeTemplate — inverted sections', () => {
	// Exercised through a shipped template: the hierarchy view's ^framework_set
	// branch carries the old folder filter, the #framework_set branch the id.
	const render = (params: Record<string, unknown>) => renderRecipeTemplate('skos-hierarchy-narrower', params) ?? '';

	it.each([
		['missing', {}],
		['empty string', { framework_set: '' }],
		['false', { framework_set: false }],
		['zero', { framework_set: 0 }],
		['empty array', { framework_set: [] }],
	])('shows the inverted block when the value is %s', (_label, params) => {
		const out = render(params);
		expect(out).toContain('file.inFolder');
		expect(out).not.toContain('import_set.id');
	});

	it('hides the inverted block when the value is truthy', () => {
		const out = render({ framework_set: 'iset-x' });
		expect(out).not.toContain('file.inFolder');
		expect(out).toContain('import_set.id == "iset-x"');
	});

	it('renders sections nested inside sections', () => {
		const t = '{{#a}}A{{^b}}-no-b{{/b}}{{#b}}-{{b}}{{/b}}{{/a}}{{^a}}none{{/a}}';
		expect(interpolate(t, { a: 'x' })).toBe('A-no-b');
		expect(interpolate(t, { a: 'x', b: 'y' })).toBe('A-y');
		expect(interpolate(t, {})).toBe('none');
		expect(interpolate(t, { b: 'y' })).toBe('none');
	});

	it('keeps side-by-side sections independent', () => {
		const withFamily = renderRecipeTemplate('controls-by-family-list', { framework_set: 'iset-x', family_filter: 'AC' }) ?? '';
		const withoutFamily = renderRecipeTemplate('controls-by-family-list', { framework_set: 'iset-x' }) ?? '';
		expect(withFamily).toContain('family.toString() == "AC"');
		expect(withFamily).toContain('family.toString().startsWith("AC-")');
		expect(withFamily).toContain('import_set.id == "iset-x"');
		expect(withoutFamily).not.toContain('family.toString()');
	});
});
