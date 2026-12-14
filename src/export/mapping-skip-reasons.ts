import { LINEAGE_NOT_REPRESENTABLE_REASON } from '../tier2/predicate-characteristics';
import type { SkippedNote } from './vault-reader';

export const NO_RELATIONSHIP_REASON = 'This file format cannot state that two concepts are not related. Use the typed mapping table instead.';
export const DOUBLE_NEGATIVE_REASON = 'This file format cannot express the double negative “not (not related)”. Keep that claim in the vault.';
export const TYPED_NEGATION_REASON = 'explicit negation is not representable in OLIR/STRM TSV; use the crosswalk mapping file export';

// Only describe known mapping omissions. Reader diagnostics may contain raw errors.
const explanations = new Map([
	[NO_RELATIONSHIP_REASON, NO_RELATIONSHIP_REASON],
	[DOUBLE_NEGATIVE_REASON, DOUBLE_NEGATIVE_REASON],
	[TYPED_NEGATION_REASON, 'A typed mapping table cannot express negation. Keep negated claims in the vault.'],
	[LINEAGE_NOT_REPRESENTABLE_REASON, 'This format cannot describe replacements between releases. Keep replacement records in the vault.'],
]);

/** Show each reason once, even when thousands of rows share it. */
export function mappingSkipReasons(skipped: SkippedNote[]): string[] {
	const messages = new Set<string>();
	for (const { reason } of skipped) {
		const message = explanations.get(reason);
		if (message) messages.add(message);
	}
	return [...messages];
}
