/**
 * Every built-in Bases query template that a published Crosswalker release
 * wrote before the current template, frozen verbatim.
 *
 * Startup refresh (`onlyUnchanged: true` in `regenerate-query-views.ts`) and
 * snapshots (`materialize.ts`) recognize an existing `view.base` only when its
 * YAML matches either the current template or one of these frozen templates
 * rendered with the exact `params` in `index.md`. Never recognize by version
 * number or date.
 *
 * How to add the next one: before editing any template in `recipe-templates.ts`,
 * append the old template string to that recipe's array below, then update the
 * pinned SHA-256 hash in `tests/recipe-templates.test.ts` (which fails with
 * instructions if a template changes without updating this file).
 *
 * Published releases covered (all distinct template versions in git tags):
 *   - 0.1.0 to 0.1.6 (identical across all seven tags)
 *   - 0.1.7 to 0.1.9 (identical across all three tags)
 *   - 0.1.10 and 0.1.11
 *
 * Recipes whose template has never changed since release (`evidence-for-control`,
 * `mappings-by-family`, `evidence-junctions-by-control`) need no frozen entry.
 */

const MATRIX_CONFIDENCE_0_1_7_TO_10 = [
	'        - match_confidence.isEmpty()',
	"        - 'match_confidence >= {{confidence_threshold}}'",
].join('\n');

export const FROZEN_QUERY_TEMPLATES: Readonly<Record<string, readonly string[]>> = {
	'nist-csf-coverage-matrix': [
		// 0.1.0 to 0.1.6
		`filters:
  and:
    - file.inFolder("_crosswalker/mappings/csf-to-800-53")
    - 'confidence >= {{confidence_threshold}}'
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
views:
  - type: crosswalker-pivot
    name: "NIST CSF → 800-53 coverage matrix"
    config:
      rowsBy: "subject_id"
      colsBy: "object_id"
      cellOp: "count"
      empty: "gap"
      heatmap: true`,

		// 0.1.7 to 0.1.10
		`filters:
  and:
{{#mapping_set}}    - 'note._crosswalker.import_set.id == "{{mapping_set}}"'
    - 'kind == "crosswalk-edge"'
{{/mapping_set}}{{^mapping_set}}    - file.inFolder("_crosswalker/mappings/csf-to-800-53")
{{/mapping_set}}    - or:
${MATRIX_CONFIDENCE_0_1_7_TO_10}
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
	],

	'nist-csf-to-mitre-coverage': [
		// 0.1.0 to 0.1.6
		`filters:
  and:
    - file.inFolder("_crosswalker/mappings/csf-to-mitre")
    - 'confidence >= {{confidence_threshold}}'
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
{{#tactic_filter}}    - 'tactic == "{{tactic_filter}}"'
{{/tactic_filter}}views:
  - type: crosswalker-pivot
    name: "NIST CSF → MITRE ATT&CK coverage"
    config:
      rowsBy: "subject_id"
      colsBy: "object_id"
      cellOp: "count"
      empty: "gap"
      heatmap: true`,

		// 0.1.7 to 0.1.10
		`filters:
  and:
{{#mapping_set}}    - 'note._crosswalker.import_set.id == "{{mapping_set}}"'
    - 'kind == "crosswalk-edge"'
{{/mapping_set}}{{^mapping_set}}    - file.inFolder("_crosswalker/mappings/csf-to-mitre{{#illustrative_set}}-illustrative{{/illustrative_set}}")
{{/mapping_set}}    - or:
${MATRIX_CONFIDENCE_0_1_7_TO_10}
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
	],

	'crosswalk-density-by-framework': [
		// 0.1.0 to 0.1.6
		`filters:
  and:
    - file.inFolder("_crosswalker/mappings")
    - or:
        - predicate_modifier.isEmpty()
        - 'predicate_modifier != "NOT"'
formulas:
  pair: 'source_framework + " → " + target_framework'
views:
  - type: table
    name: "Crosswalk density by framework pair"
    order:
      - formula.pair
      - file.name
    summaries:
      file.name: Count`,
	],

	'controls-by-family-list': [
		// 0.1.0 to 0.1.9 (renders byte-identically to 0.1.0 to 0.1.6 when framework_set is absent)
		`filters:
  and:
{{#framework_set}}    - 'note._crosswalker.import_set.id == "{{framework_set}}"'
{{/framework_set}}{{^framework_set}}    - file.inFolder("Frameworks/CIS-Controls-v8")
{{/framework_set}}{{#family_filter}}    - 'family == "{{family_filter}}"'
{{/family_filter}}views:
  - type: list
    name: "{{#framework_set}}Controls by family{{/framework_set}}{{^framework_set}}CIS Controls by family{{/framework_set}}"
    order:
      - family
      - id`,
		// 0.1.10 and 0.1.11
		`filters:
  and:
{{#framework_set}}    - 'note._crosswalker.import_set.id == "{{framework_set}}"'
{{/framework_set}}{{^framework_set}}    - file.inFolder("Frameworks/CIS-Controls-v8")
{{/framework_set}}{{family_prefix:family_filter}}views:
  - type: list
    name: "{{#framework_set}}Controls by family{{/framework_set}}{{^framework_set}}CIS Controls by family{{/framework_set}}"
    order:
      - family
      - id`,
	],

	'skos-hierarchy-narrower': [
		// 0.1.0 to 0.1.6 (matches the current template's {{^framework_set}} branch)
		`filters:
  and:
    - file.inFolder("Frameworks/MITRE-ATT&CK")
views:
  # Hierarchy renderer ships in v0.1.7-v0.1.8 — Bases falls back to
  # table view until then. The data + structure are correct; only the
  # custom visualization is "renderer coming soon".
  - type: table
    name: "MITRE ATT&CK tactic → technique hierarchy"
    order:
      - tactic
      - parent
      - id
      - title`,
	],
};

export function frozenQueryTemplates(recipeId: string): readonly string[] {
	return FROZEN_QUERY_TEMPLATES[recipeId] ?? [];
}
