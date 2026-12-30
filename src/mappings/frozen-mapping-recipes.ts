/**
 * Every recipe a released Crosswalker used for a mapping file, frozen as written.
 *
 * Never a reconstruction rule: a caller accepts one of these only when its
 * recipe id and effective hash (and its document digest, when one is recorded)
 * equal what the set recorded. Keep them independent of the current default in
 * `sssom-importer.ts`. When that default changes, append the old one here.
 */
import type { CrosswalkerImportRecipe } from '../types/generated/recipe';

const HASHED_NAME = '{_crosswalker_curie_local_part|slug}.md';
const READABLE_NAME = '{subject_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} · {object_id|regex(^(?:[^:]*:)?([\\s\\S]*)$)|truncate(60)|name-safe|trim(.)|default(unnamed)} ({_crosswalker_curie_local_part|hash(8)}).md';
const NUMBER: Record<string, string> = { match_confidence: '{confidence|optional|number}' };

function frozen(source: string, target: string, template: string, confidence: Record<string, string>): CrosswalkerImportRecipe {
	return {
		recipe: `sssom-${source}-to-${target}`,
		source: { ontology: source, levels: ['mapping'] },
		target: {
			layout: [{ level: 'mapping', mechanism: 'file', template, kind: 'crosswalk-edge' }],
			also_emit: {
				tags: [`crosswalk/${source}-to-${target}`],
				frontmatter: {
					managed: {
						title: '{subject_id} -> {object_id}', predicate_id: '{predicate_id}', subject_id: '{subject_id}', object_id: '{object_id}',
						subject_note: '{subject_note|optional}', object_note: '{object_note|optional}', subject_label: '{subject_label}', object_label: '{object_label}',
						mapping_justification: '{mapping_justification}', mapping_provider: '{mapping_provider}', mapping_set_id: '{mapping_set_id}', predicate_modifier: '{predicate_modifier}',
						source_framework: source, target_framework: target, sssom_predicate: '{sssom_predicate}', ...confidence,
					},
					user_preserve: ['review_status', 'reviewer', '*notes*'],
				},
				body: [{ template: '{edge_body}', position: 'append', format: 'text' }],
			},
		},
	};
}

/** Oldest names first within each confidence form: 2026-10-30, 2026-10-31, then releases 0.1.3 to 0.1.6. */
export function frozenMappingRecipes(source: string, target: string): CrosswalkerImportRecipe[] {
	return [
		frozen(source, target, HASHED_NAME, NUMBER),
		frozen(source, target, READABLE_NAME, NUMBER),
		frozen(source, target, HASHED_NAME, { sssom_confidence: '{confidence}' }),
	];
}
