/**
 * recipe-templates.ts — Phase 4b reference templates per shipped recipe.
 *
 * Each shipped recipe in `recipes/v0-1/*.json` is paired with a `` ```base ``
 * codeblock template here. The Phase 4b picker uses these to translate
 * recipe + user params → the block text that gets inserted at cursor.
 *
 * Templates use `{{param_name}}` Mustache-style placeholders. The picker's
 * parameter editor's output (`Record<string, unknown>`) flows through
 * `renderRecipeTemplate(id, params)` to produce the final block text.
 *
 * NOTE: These templates are intentionally MINIMAL — they include the
 * essential `views:` block for the shape but skip the heavy comments from
 * `templates/coverage-matrix.base`. Comments live in the .base file shipped
 * by Phase 3's first-run write; the picker's inserted block is meant to be
 * concise inline content in a user's note.
 *
 * WITHDRAWN (2026-08-21, Challenge 45): `orphan-controls-no-evidence`.
 *
 * It filtered control notes on `length(evidence) == 0`. No recipe has ever
 * emitted an `evidence` property, so the filter matched every control and the
 * view reported total non-coverage regardless of the truth — a confident,
 * well-formatted, wrong answer on exactly the question a compliance reader
 * trusts most.
 *
 * The deeper reason it is not simply fixed: a Bases filter selects from the set
 * of notes that exist. "Controls with no evidence" is a claim about a
 * relationship that does NOT exist, so there is no row for the filter to keep.
 * No property name would have rescued it. That query lives in Tier 2, where a
 * LEFT JOIN can report absence — see `conceptsWithoutValidEvidence` in
 * `src/tier2/evidence-coverage.ts`.
 */

// Only Bases recipes ship in the picker. The orphan-controls reference
// describes an evidence report, not a view (query.output.target = tier2).
import { extractTier1Curie } from '../validation/validator';
import { frozenQueryTemplates } from './frozen-query-templates';
import evidenceForControl from '../../recipes/v0-1/evidence-for-control.json';
import coverageMatrix from '../../recipes/v0-1/coverage-matrix.json';
import crosswalkDensity from '../../recipes/v0-1/crosswalk-density.json';
import hierarchyView from '../../recipes/v0-1/hierarchy-view.json';
import listView from '../../recipes/v0-1/list-view.json';
import mappingsByFamily from '../../recipes/v0-1/mappings-by-family.json';
import mitreCoverage from '../../recipes/v0-1/mitre-coverage.json';

export const SHIPPED_RECIPES = [coverageMatrix, crosswalkDensity, hierarchyView, listView, mappingsByFamily, mitreCoverage, evidenceForControl] as const;

const CONFIDENCE_FILTER_NEW = [
	"        - 'match_confidence.isEmpty() && sssom_confidence.isEmpty()'",
	"        - 'number(if(match_confidence.isEmpty(), sssom_confidence, match_confidence)) >= {{confidence_threshold}}'",
].join('\n');

const TEMPLATES: Record<string, string> = {
	'evidence-for-control': `filters:
  and:
    - 'kind == "junction-note"'
    - 'subject_curie == "{{control}}"'
views:
  - type: crosswalker-evidence
    name: "Counts today"
  - type: table
    name: "Recorded links (no counts)"
    order:
      - object
      - coverage
      - status
      - reviewer
      - review_date
      - expires_at
      - file.name`,

	'nist-csf-coverage-matrix': `filters:
  and:
{{#mapping_set}}    - 'note._crosswalker.import_set.id == "{{mapping_set}}"'
    - 'kind == "crosswalk-edge"'
{{/mapping_set}}{{^mapping_set}}    - file.inFolder("_crosswalker/mappings/csf-to-800-53")
{{/mapping_set}}    - or:
${CONFIDENCE_FILTER_NEW}
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
views:
  - type: crosswalker-pivot
    name: "{{#mapping_set}}Mapping coverage matrix{{/mapping_set}}{{^mapping_set}}NIST CSF → 800-53 coverage matrix{{/mapping_set}}"
    config:
      rowsBy: "subject_id"
      colsBy: "object_id"
      cellOp: "count"
      empty: "gap"
      heatmap: true`,

	'mappings-by-family': `filters:
  and:
    - 'note._crosswalker.import_set.id == "{{mapping_set}}"'
    - 'kind == "crosswalk-edge"'
views:
  - type: crosswalker-mappings
    name: "Mappings to a family"
    side: {{json:group_side}}
    family: {{json:family}}`,

	'nist-csf-to-mitre-coverage': `filters:
  and:
{{#mapping_set}}    - 'note._crosswalker.import_set.id == "{{mapping_set}}"'
    - 'kind == "crosswalk-edge"'
{{/mapping_set}}{{^mapping_set}}    - file.inFolder("_crosswalker/mappings/csf-to-mitre{{#illustrative_set}}-illustrative{{/illustrative_set}}")
{{/mapping_set}}    - or:
${CONFIDENCE_FILTER_NEW}
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
{{#tactic_filter}}    - 'tactic == "{{tactic_filter}}"'
{{/tactic_filter}}views:
  - type: crosswalker-pivot
    name: "{{#illustrative_set}}Illustrative CSF to ATT&CK links (not coverage){{/illustrative_set}}{{^illustrative_set}}{{#mapping_set}}Mapping coverage matrix by tactic{{/mapping_set}}{{^mapping_set}}NIST CSF → MITRE ATT&CK coverage{{/mapping_set}}{{/illustrative_set}}"
    config:
      rowsBy: "subject_id"
      colsBy: "object_id"
      cellOp: "count"
      empty: "gap"
      heatmap: true`,

	// Spans all notes-form sets, so it selects mapping notes by identity (every
	// crosswalk edge carries kind: crosswalk-edge, whichever writer made it),
	// not by the demo folder it used to name. It has no set param, so a saved
	// query regenerates with this filter. That is the one deliberate exception
	// to byte-identical regeneration: the old folder filter found nothing outside
	// the demo vault, and the release record note (kind: mapping-set) that sits
	// beside the edges is no longer counted as a mapping.
	'crosswalk-density-by-framework': `filters:
  and:
    - 'kind == "crosswalk-edge"'
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
formulas:
  pair: '{{#illustrative_set}}if(note._crosswalker.import_set.id == "{{illustrative_set}}", "Illustrative CSF to ATT&CK links (not coverage)", {{/illustrative_set}}source_framework + " → " + target_framework{{#illustrative_set}}){{/illustrative_set}}'
views:
  - type: table
    name: "Crosswalk density by framework pair (notes only)"
    order:
      - formula.pair
      - file.name
    summaries:
      file.name: Count`,

	// 'orphan-controls-no-evidence' is DELIBERATELY ABSENT. See the withdrawal
	// note in this module's doc comment. Use conceptsWithoutValidEvidence() in
	// src/tier2/evidence-coverage.ts instead; a Bases filter cannot express it.

	// Legacy, template-only listing of recorded approvals. It cannot check
	// validity. Use evidence-for-control above for the report's actual verdicts.
	'evidence-junctions-by-control': `filters:
  and:
    - 'kind == "junction-note"'
    - 'predicate == "has_evidence"'
    - 'status == "approved"'
    - or:
        - 'coverage == "full"'
        - 'coverage == "partial"'
views:
  - type: table
    name: "Approved evidence links by control"
    order:
      - subject
      - object
      - coverage
      - review_date
    summaries:
      subject: Count`,

	'controls-by-family-list': `filters:
  and:
{{#framework_set}}    - 'note._crosswalker.import_set.id == "{{framework_set}}"'
{{/framework_set}}{{^framework_set}}    - file.inFolder("Frameworks/CIS-Controls-v8")
{{/framework_set}}{{family_prefix:family_filter}}views:
  - type: list
    name: "{{#framework_set}}Controls by family{{/framework_set}}{{^framework_set}}CIS Controls by family{{/framework_set}}"
    order:
      - file.name
      - family
      - id`,

	'skos-hierarchy-narrower': `filters:
  and:
{{#framework_set}}    - 'note._crosswalker.import_set.id == "{{framework_set}}"'
{{/framework_set}}{{^framework_set}}    - file.inFolder("Frameworks/MITRE-ATT&CK")
{{/framework_set}}views:
  # Hierarchy renderer ships in v0.1.7-v0.1.8 — Bases falls back to
  # table view until then. The data + structure are correct; only the
  # custom visualization is "renderer coming soon".
{{#framework_set}}  - type: table
    name: "Framework hierarchy"
    order:
      - file.folder
      - parent
      - file.name
{{/framework_set}}{{^framework_set}}  - type: table
    name: "MITRE ATT&CK tactic → technique hierarchy"
    order:
      - tactic
      - parent
      - id
      - title{{/framework_set}}`,
};

/**
 * A saved definition or stack step names a built-in by ID. A vault file
 * declares its own query, which we cannot execute even if its ID matches.
 */
export function resolveQueryTemplate(request: {
	id: string;
	title?: string;
	source?: 'shipped' | 'user';
	validationError?: string;
	params?: Record<string, unknown>;
}): { ok: true; template: string } | { ok: false; message: string } {
	if (request.validationError) return { ok: false, message: request.validationError };
	const name = request.title?.trim() || request.id;
	if (request.source === 'user') {
		// Point only to entries the picker offers, not template-only views.
		const builtIn = SHIPPED_RECIPES.find(recipe => recipe.recipe === request.id);
		if (builtIn) {
			return { ok: false, message: `“${name}” reuses a built-in ID. Use the built-in “${builtIn.query.title}” in this list instead; a copy in your vault is not applied.` };
		}
		return { ok: false, message: `“${name}” is a custom recipe. The picker can apply only built-in queries.` };
	}
	if (request.id === 'evidence-for-control' && request.params) {
		const control = request.params.control;
		if (typeof control !== 'string' || extractTier1Curie(control) !== control) {
			return { ok: false, message: `Choose an imported control for “${name}” before refreshing the query.` };
		}
	}
	if (request.id === 'orphan-controls-no-evidence') {
		return { ok: false, message: `“${name}” was withdrawn because a saved view cannot find missing evidence links. Run “Evidence: create coverage report” instead.` };
	}
	const template = TEMPLATES[request.id];
	if (typeof template !== 'string' || !template) {
		return { ok: false, message: `No template is available for “${name}”. Choose a built-in query instead.` };
	}
	return { ok: true, template };
}

export function getRecipeTemplate(recipeId: string): string | null {
	const result = resolveQueryTemplate({ id: recipeId });
	return result.ok ? result.template : null;
}

export function getBuiltInTemplateIds(): string[] {
	return Object.keys(TEMPLATES).sort();
}

/**
 * Render a recipe template with user-supplied param values. Supports:
 *   - Simple substitution: `{{name}}` → params[name]
 *   - Section conditional: `{{#name}}...{{/name}}` → block content only if
 *     params[name] is truthy (non-empty string, non-zero number, true)
 *   - Inverted section: `{{^name}}...{{/name}}` → block content only if
 *     params[name] is NOT truthy. Templates pair the two so a saved query
 *     whose params predate a new param (e.g. the chosen set) regenerates
 *     byte-identically to the template it was created from.
 *
 * Unknown params in the template (no value in `params`) substitute as empty
 * string — the picker's UI should ensure all params have at least their
 * default, so unknown-param case is defensive.
 */
export function renderRecipeTemplate(
	recipeId: string,
	params: Record<string, unknown>,
): string | null {
	const resolved = resolveQueryTemplate({ id: recipeId, params });
	return resolved.ok ? interpolate(resolved.template, params) : null;
}

/**
 * Render every frozen template a published release wrote for this recipe and
 * params, so startup refresh and snapshot checks recognize unchanged
 * `view.base` files from earlier releases without overwriting manual edits.
 */
export function renderPreviousRecipeTemplates(
	recipeId: string,
	params: Record<string, unknown>,
): string[] {
	const resolved = resolveQueryTemplate({ id: recipeId, params });
	if (!resolved.ok) return [];
	return frozenQueryTemplates(recipeId).map((template) => interpolate(template, params));
}

export function interpolate(template: string, params: Record<string, unknown>): string {
	// 1. Sections: {{#name}}...{{/name}} renders when params[name] is truthy,
	//    {{^name}}...{{/name}} when it is not. Blocks may nest other names.
	// 2. Plain substitutions: {{name}}
	return interpolatePlain(renderSections(template, params), params);
}

function renderSections(s: string, params: Record<string, unknown>): string {
	return s.replace(/\{\{([#^])([\w_]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (_match, sigil: string, name: string, block: string) => {
		const show = sigil === '#' ? isTruthy(params[name]) : !isTruthy(params[name]);
		return show ? renderSections(block, params) : '';
	});
}

function isTruthy(v: unknown): boolean {
	return (
		(typeof v === 'string' && v.length > 0) ||
		(typeof v === 'number' && v !== 0) ||
		(typeof v === 'boolean' && v) ||
		(Array.isArray(v) && v.length > 0)
	);
}

/**
 * Delimiters that separate a family prefix from a child code in bundled
 * framework recipes: `-` (NIST 800-53, CSF, CRI, SCF), `.` (CSF, CRI, CIS,
 * ATT&CK, SCF), `/` (CRI), `(` (NIST 800-53 enhancements), and space.
 */
export const FAMILY_PREFIX_SEPARATORS = ['-', '.', '/', '(', ' '] as const;

function yamlSingleQuoted(expression: string): string {
	return `'${expression.replace(/'/g, "''")}'`;
}

/**
 * Render the Bases YAML filter lines for an optional `family` prefix.
 * Matches the exact value or a value starting with the prefix followed by a
 * hierarchy separator, so `AC` matches `AC` and `AC-1` without matching `ACX`.
 */
export function buildFamilyPrefixFilterYaml(rawPrefix: unknown): string {
	if (typeof rawPrefix !== 'string') return '';
	const prefix = rawPrefix.trim();
	if (!prefix) return '';
	const endsWithSeparator = FAMILY_PREFIX_SEPARATORS.some((sep) => prefix.endsWith(sep));
	if (endsWithSeparator) {
		return [
			"    - '!family.isEmpty()'",
			`    - ${yamlSingleQuoted(`family.toString().startsWith(${JSON.stringify(prefix)})`)}`,
			'',
		].join('\n');
	}
	const branches = [
		`        - ${yamlSingleQuoted(`family.toString() == ${JSON.stringify(prefix)}`)}`,
		...FAMILY_PREFIX_SEPARATORS.map((sep) =>
			`        - ${yamlSingleQuoted(`family.toString().startsWith(${JSON.stringify(prefix + sep)})`)}`),
	];
	return [
		"    - '!family.isEmpty()'",
		'    - or:',
		...branches,
		'',
	].join('\n');
}

function interpolatePlain(s: string, params: Record<string, unknown>): string {
	// JSON strings are quoted YAML scalars, including family names with quotes or newlines.
	return s.replace(/\{\{(json:|family_prefix:)?([\w_]+)\}\}/g, (_match, modifier: string | undefined, name: string) => {
		if (modifier === 'json:') return JSON.stringify(params[name] ?? '');
		if (modifier === 'family_prefix:') return buildFamilyPrefixFilterYaml(params[name]);
		const v = params[name];
		if (v === undefined || v === null) return '';
		return String(v);
	});
}
