import { LINEAGE_NOT_REPRESENTABLE_REASON } from '../tier2/predicate-characteristics';
import type { CrosswalkEdgeRow, SkippedNote } from './vault-reader';

export const NO_RELATIONSHIP_REASON = 'This file format cannot state that two concepts are not related. Use the typed mapping table instead.';
export const DOUBLE_NEGATIVE_REASON = 'This file format cannot express the double negative “not (not related)”. Keep that claim in the vault.';
export const TYPED_NEGATION_REASON = 'explicit negation is not representable in OLIR/STRM TSV; use the crosswalk mapping file export';

// Only describe known mapping omissions. Reader diagnostics may contain raw errors.
const explanations = new Map([
	[NO_RELATIONSHIP_REASON, NO_RELATIONSHIP_REASON],
	[DOUBLE_NEGATIVE_REASON, DOUBLE_NEGATIVE_REASON],
	[TYPED_NEGATION_REASON, 'A typed mapping table cannot express negation. Use the crosswalk mapping file export for negated equivalent, broader, narrower, approximate and overlapping matches. Keep other negated claims in the vault.'],
	[LINEAGE_NOT_REPRESENTABLE_REASON, 'This format cannot describe replacements between releases. Keep replacement records in the vault.'],
]);

/** For pre-write refusals only, never for failures during a write. */
export const NO_MAPPING_FILES_WRITTEN = 'No files were written. Any earlier export at this location is unchanged and out of date.';

/** Keep every skipped path for the record, but only three examples per reason for people. */
export class MappingOmissions {
	readonly skipped: SkippedNote[] = [];
	private readonly groups = new Map<string, { count: number; examples: string[] }>();

	skip(edge: CrosswalkEdgeRow, reason: string): void {
		this.skipped.push({ path: edge.path, reason });
		const message = explanations.get(reason);
		if (!message) return;
		const group = this.groups.get(message) ?? { count: 0, examples: [] };
		group.count++;
		if (group.examples.length < 3) group.examples.push(`${edge.subject_id} → ${edge.object_id}`);
		this.groups.set(message, group);
	}

	messages(): string[] {
		return [...this.groups].map(([message, { count, examples }]) => `${count} skipped (${examples.join(', ')}): ${message}`);
	}
}
