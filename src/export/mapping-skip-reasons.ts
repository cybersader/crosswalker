import { LINEAGE_NOT_REPRESENTABLE_REASON } from '../tier2/predicate-characteristics';
import type { CrosswalkEdgeRow, SkippedNote } from './vault-reader';

export const NO_RELATIONSHIP_REASON = 'This file format cannot state that two concepts are not related. Use the typed mapping table instead.';
export const DOUBLE_NEGATIVE_REASON = 'This file format cannot express the double negative “not (not related)”. Keep that claim in the vault.';
export const TYPED_NEGATION_REASON = 'explicit negation is not representable in OLIR/STRM TSV; use the crosswalk mapping file export';
export const MISSING_ENDPOINT_REASON = 'missing subject_id/object_id';

// What the folder reader records. The run record keeps these exact words.
export const NO_PROPERTIES_REASON = 'no parsable YAML frontmatter block';
export const NO_CURIE_REASON = 'missing required `curie` field (not a Tier 1 note)';
export const INCOMPLETE_EDGE_REASON = 'crosswalk edge missing one of subject_id/predicate_id/object_id';
export const INCOMPLETE_EVIDENCE_REASON = 'junction-note missing one of subject/predicate/object';
export const TABLE_READ_INSTEAD_REASON = 'mapping set is being converted; its table is read instead';
export const NOTES_READ_INSTEAD_REASON = 'mapping set is being converted; its notes are read instead';
export const UNREADABLE_CONVERSION_REASON = 'mapping set has a conversion marker Crosswalker cannot read, so neither of its forms is exported';
export const TABLE_ROW_WITHOUT_CURIE_REASON = 'mapping table row has no derivable `curie` (its header records no usable import set)';

const INCOMPLETE_MAPPING = 'This mapping is missing its subject, relationship or object. Fill it in, then export again.';
const CONVERTING = 'This mapping set is being converted to another storage form, so its other copy was exported instead. Finish the conversion under Installed stacks in the workspace.';
const UNREADABLE_CONVERSION = 'Crosswalker cannot read how far this mapping set got in its storage conversion, so neither copy was exported. Check the conversion under Installed stacks in the workspace, then export again.';
const UNREADABLE_TABLE = 'Part of this mapping table cannot be read, so the whole table was left out. Run “Review a mapping table” to see what to fix, then export again.';
const UNREADABLE_NEGATION = 'The negation setting on this mapping cannot be read, so it was not exported as a positive claim. Set predicate_modifier to NOT or remove it, then export again.';
const UNREADABLE = 'Crosswalker could not read this item. Check it in the vault, then export again.';

const explanations = new Map([
	[NO_RELATIONSHIP_REASON, NO_RELATIONSHIP_REASON],
	[DOUBLE_NEGATIVE_REASON, DOUBLE_NEGATIVE_REASON],
	[TYPED_NEGATION_REASON, 'A typed mapping table cannot express negation. Use the crosswalk mapping file export for negated equivalent, broader, narrower, approximate and overlapping matches. Keep other negated claims in the vault.'],
	[LINEAGE_NOT_REPRESENTABLE_REASON, 'This format cannot describe replacements between releases. Keep replacement records in the vault.'],
	[NO_PROPERTIES_REASON, 'Crosswalker found no properties it can read here. If you expected this in the file, fix the note’s properties, then export again.'],
	[NO_CURIE_REASON, 'Crosswalker did not create this note. You can ignore this unless you expected it in the file. In that case, import it again.'],
	[MISSING_ENDPOINT_REASON, INCOMPLETE_MAPPING],
	[INCOMPLETE_EDGE_REASON, INCOMPLETE_MAPPING],
	[INCOMPLETE_EVIDENCE_REASON, 'This evidence link does not name both its control and its document. Complete the link in the vault.'],
	[TABLE_READ_INSTEAD_REASON, CONVERTING],
	[NOTES_READ_INSTEAD_REASON, CONVERTING],
	[UNREADABLE_CONVERSION_REASON, UNREADABLE_CONVERSION],
	[TABLE_ROW_WITHOUT_CURIE_REASON, 'The table does not record which import set owns this mapping. Convert the set to a table again, then export again.'],
]);

/** Recorded reasons that vary can hold raw errors, so explain those by what was skipped. */
function explain({ path, reason }: SkippedNote): string {
	const known = explanations.get(reason);
	if (known) return known;
	if (path.endsWith('.converting.json')) return UNREADABLE_CONVERSION;
	if (path.endsWith('.mapping-table.tsv')) return UNREADABLE_TABLE;
	return reason.includes('predicate_modifier') ? UNREADABLE_NEGATION : UNREADABLE;
}

/** For pre-write refusals only, never for failures during a write. */
export const NO_MAPPING_FILES_WRITTEN = 'No files were written. Any earlier export at this location is unchanged and out of date.';

const MAX_EXAMPLES = 3;

/** One line per reason: how many, up to three examples, and one next step. */
class SkipLines {
	private readonly groups = new Map<string, { count: number; examples: string[] }>();

	add(skipped: SkippedNote, example: string): void {
		const message = explain(skipped);
		const group = this.groups.get(message) ?? { count: 0, examples: [] };
		group.count++;
		if (group.examples.length < MAX_EXAMPLES) group.examples.push(example);
		this.groups.set(message, group);
	}

	lines(): string[] {
		return [...this.groups].map(([message, { count, examples }]) => {
			const more = count > examples.length ? ` and ${(count - examples.length).toLocaleString()} more` : '';
			return `${count.toLocaleString()} skipped (${examples.join(', ')}${more}): ${message}`;
		});
	}
}

/** What the folder reader could not use, explained by path. */
export function explainSkippedNotes(skipped: readonly SkippedNote[]): string[] {
	const lines = new SkipLines();
	for (const note of skipped) lines.add(note, note.path);
	return lines.lines();
}

/** Mappings the reader understood but the file cannot hold. Keeps every path for the run record. */
export class MappingOmissions {
	readonly skipped: SkippedNote[] = [];
	private readonly explained = new SkipLines();

	skip(edge: CrosswalkEdgeRow, reason: string): void {
		const note = { path: edge.path, reason };
		this.skipped.push(note);
		this.explained.add(note, edge.subject_id && edge.object_id ? `${edge.subject_id} → ${edge.object_id}` : edge.path);
	}

	messages(): string[] {
		return this.explained.lines();
	}
}
