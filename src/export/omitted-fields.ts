/**
 * omitted-fields.ts: what an exported file does not say about its mappings.
 *
 * Mapping files are made to be shared, so a person's review work and their own
 * fields never go into one. This is the one place that notices them and words
 * the message, for the plugin and `cw`, every mapping format and both storage
 * forms. Only groups really present in the set are named.
 *
 * Names of a person's own fields may be private. They appear on that person's
 * screen (`omissionLines`) and never in a run record (`omissionRecords`) or an
 * exported file.
 *
 * Exports do not filter on review status, so an unapproved mapping looks the
 * same as an approved one in the file. If a set uses reviews, say how many of
 * the exported mappings are not approved. If nobody has reviewed anything there
 * is no approval to mistake, so nothing is said.
 *
 * Limit: text typed in the body of a mapping note is not noticed. Export reads
 * properties from Obsidian's index and does not open every note.
 */

import type { MappingSetRecord } from '../mappings/mapping-set';
import { REVIEW_STATUSES, statusLabel } from '../mappings/mapping-table';
import { plural } from '../utils/plural';
import type { CrosswalkEdgeRow } from './vault-reader';

const OWN_FIELDS = 'your own fields';
const MAX_NAMES = 5;
const MAX_NAME_LENGTH = 40;

/** Properties Crosswalker writes on a mapping, in this version or an earlier one. */
const WRITTEN_BY_CROSSWALKER = new Set([
	'curie', 'kind', 'title', '_crosswalker', 'subject_id', 'predicate_id', 'object_id', 'predicate_modifier',
	'sssom_predicate', 'mapping_set_id', 'mapping_provider', 'mapping_justification', 'match_confidence',
	'sssom_confidence', 'confidence', 'subject_label', 'object_label', 'subject_note', 'object_note',
	'source_framework', 'target_framework', 'subject_group', 'object_group', 'lineage_disposition',
]);

const SOURCE_DETAILS = new Map([
	['creator_id', 'creator'], ['mapping_date', 'mapping date'], ['match_type', 'match type'], ['comment', 'comment'],
]);

/** Fields some formats carry and others do not. A format names the ones it leaves out. */
const FORMAT_FIELDS = {
	justifications: edge => present(edge.mapping_justification ?? edge.frontmatter.mapping_justification),
	'confidence scores': edge => edge.match_confidence !== undefined || present(edge.frontmatter.match_confidence) || present(edge.frontmatter.sssom_confidence) || present(edge.frontmatter.confidence),
	// Import fills a blank label with the identifier, which the file does carry.
	labels: ({ frontmatter: fm, subject_id, object_id }) =>
		(present(fm.subject_label) && fm.subject_label !== subject_id) || (present(fm.object_label) && fm.object_label !== object_id),
	'mapping providers': edge => present(edge.mapping_provider ?? edge.frontmatter.mapping_provider),
} satisfies Record<string, (edge: CrosswalkEdgeRow) => boolean>;

export interface OmittedGroup {
	label: string;
	/** Mappings that hold at least one field of this group. */
	count: number;
	/** The fields behind the label, when the label alone does not say. */
	names: string[];
}

export type ExportConversionKind =
	| 'approximate_to_overlap'
	| 'confidence_rounded'
	| 'unknown_relationship_replaced';

export interface ExportConversion {
	kind: ExportConversionKind;
	count: number;
}

const CONVERSION_ORDER: readonly ExportConversionKind[] = [
	'approximate_to_overlap',
	'confidence_rounded',
	'unknown_relationship_replaced',
];

export interface ExportOmissions {
	groups: OmittedGroup[];
	/** Exported mappings that are not approved, by status. Absent when the set does not use reviews. */
	unapproved?: { exported: number; statuses: { label: string; count: number }[] };
	/** Exported mapping values that had to be changed to fit the target format. Absent when none changed. */
	conversions?: ExportConversion[];
}

const REVIEW_FIELDS = ['review_status', 'reviewer', 'review_date', 'review_notes'];

function present(value: unknown): boolean {
	if (value === undefined || value === null) return false;
	if (typeof value === 'string') return value.trim() !== '';
	return typeof value !== 'object' || value instanceof Date || Object.keys(value).length > 0;
}

function hasOwnTag(tags: unknown): boolean {
	const list: unknown[] = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(/[\s,]+/) : [];
	return list.some(tag => present(tag) && !String(tag).replace(/^#/, '').startsWith('crosswalk/'));
}

export class OmittedFields {
	private readonly found = new Map<string, { count: number; names: Set<string> }>();
	private readonly statuses = new Map<string, number>();
	private readonly conversionCounts = new Map<ExportConversionKind, number>();
	private exported = 0;
	private usesReviews = false;

	/** `carried` is the release record written with the file: a row value it repeats is not lost. */
	constructor(private readonly options: { carried?: MappingSetRecord; also?: readonly (keyof typeof FORMAT_FIELDS)[] } = {}) {}

	/** Call when an exported row's value had to be changed to fit the output format. */
	addConversion(kind: ExportConversionKind): void {
		this.conversionCounts.set(kind, (this.conversionCounts.get(kind) ?? 0) + 1);
	}

	/** Call for a mapping the file does hold. */
	addExported(edge: CrosswalkEdgeRow): void {
		const status = edge.frontmatter.review_status;
		const key = !present(status) ? 'unset' : REVIEW_STATUSES.find(known => known === status) ?? 'other';
		this.statuses.set(key, (this.statuses.get(key) ?? 0) + 1);
		this.exported++;
	}

	/** Call for every mapping read, exported or not. */
	add(edge: CrosswalkEdgeRow): void {
		this.usesReviews ||= REVIEW_FIELDS.some(key => present(edge.frontmatter[key]));
		const groups = new Map<string, string[]>();
		const note = (label: string, name?: string) => {
			const names = groups.get(label) ?? [];
			if (name) names.push(name);
			groups.set(label, names);
		};
		for (const label of this.options.also ?? []) if (FORMAT_FIELDS[label](edge)) note(label);
		for (const [key, value] of Object.entries(edge.frontmatter)) {
			if (WRITTEN_BY_CROSSWALKER.has(key) || !present(value)) continue;
			const detail = SOURCE_DETAILS.get(key);
			// A mapping marked proposed is waiting for review, the same as a blank one.
			if (key === 'review_status') { if (value !== 'proposed') note('review decisions'); }
			else if (key === 'reviewer') note('reviewer names');
			else if (key === 'review_date') note('review dates');
			else if (key.includes('notes')) note('notes');
			else if (detail) { if (!this.isCarried(key, value)) note('source details', detail); }
			else if (key !== 'tags' || hasOwnTag(value)) note(OWN_FIELDS, key);
		}
		for (const [label, names] of groups) {
			const total = this.found.get(label) ?? { count: 0, names: new Set<string>() };
			total.count++;
			for (const name of names) total.names.add(name);
			this.found.set(label, total);
		}
	}

	private isCarried(key: string, value: unknown): boolean {
		const { carried } = this.options;
		if (key === 'mapping_date') return carried?.mapping_date === value;
		return key === 'creator_id' && carried?.creator_id?.length === 1 && carried.creator_id[0] === value;
	}

	/** Empty when no file will be written. */
	result(): ExportOmissions {
		if (!this.exported) return { groups: [] };
		const statuses = [...REVIEW_STATUSES, 'other', 'unset'].flatMap(status => {
			const count = status === 'approved' ? 0 : this.statuses.get(status) ?? 0;
			const label = statusLabel(status).toLowerCase();
			return count ? [{ label: status === 'unset' ? `${label} (no review status)` : label, count }] : [];
		});
		const conversions = CONVERSION_ORDER.flatMap(kind => {
			const count = this.conversionCounts.get(kind) ?? 0;
			return count ? [{ kind, count }] : [];
		});
		return {
			groups: this.groups(),
			...(this.usesReviews && statuses.length ? { unapproved: { exported: this.exported, statuses } } : {}),
			...(conversions.length ? { conversions } : {}),
		};
	}

	/** Always in the same order, so both storage forms read the same. */
	private groups(): OmittedGroup[] {
		const order = ['review decisions', 'reviewer names', 'review dates', 'notes', ...Object.keys(FORMAT_FIELDS), 'source details', OWN_FIELDS];
		const details = [...SOURCE_DETAILS.values()];
		return order.flatMap(label => {
			const group = this.found.get(label);
			if (!group) return [];
			const names = label === OWN_FIELDS ? [...group.names].sort((a, b) => a.localeCompare(b)) : details.filter(name => group.names.has(name));
			return [{ label, count: group.count, names }];
		});
	}
}

/** A property name is free text. Keep it on one line and short enough to read. */
function readable(name: string): string {
	const line = name.replace(/[\p{Cc}\s]+/gu, ' ').trim();
	return line.length > MAX_NAME_LENGTH ? `${line.slice(0, MAX_NAME_LENGTH)}…` : line || 'blank name';
}

function sentence(groups: readonly OmittedGroup[], showOwnNames: boolean): string {
	return `Not in this file: ${groups.map(({ label, count, names }, i) => {
		const shown = label === OWN_FIELDS && !showOwnNames ? [] : names;
		const more = shown.length > MAX_NAMES ? ` and ${shown.length - MAX_NAMES} more` : '';
		return `${label} on ${i ? count.toLocaleString() : plural(count, 'mapping')}`
			+ (shown.length ? ` (${shown.slice(0, MAX_NAMES).map(readable).join(', ')}${more})` : '');
	}).join(', ')}.`;
}

function unapprovedSentences({ exported, statuses }: NonNullable<ExportOmissions['unapproved']>): string {
	const total = statuses.reduce((sum, { count }) => sum + count, 0);
	const split = statuses.map(({ label, count }) => `${count.toLocaleString()} ${label}`).join(', ');
	if (total === exported) {
		const who = total === 1 ? 'The only mapping in this file is not approved' : `None of the ${total.toLocaleString()} mappings in this file are approved`;
		return `${who}: ${split}. The file does not say so.`;
	}
	return `${total.toLocaleString()} of the ${exported.toLocaleString()} mappings in this file ${total === 1 ? 'is' : 'are'} not approved: ${split}. The file does not mark ${total === 1 ? 'which one' : 'which ones'}.`;
}

function describeConversion({ kind, count }: ExportConversion): string {
	const n = count.toLocaleString();
	switch (kind) {
		case 'approximate_to_overlap':
			return count === 1
				? '1 approximate match written as an overlap'
				: `${n} approximate matches written as overlaps`;
		case 'confidence_rounded':
			return count === 1
				? '1 confidence score rounded to tenths'
				: `${n} confidence scores rounded to tenths`;
		case 'unknown_relationship_replaced':
			return count === 1
				? '1 original relationship name replaced with an overlap'
				: `${n} original relationship names replaced with overlaps`;
	}
}

function conversionSentence(conversions: readonly ExportConversion[]): string {
	return `Changed to fit this table format: ${conversions.map(describeConversion).join(', ')}.`;
}

/**
 * The lines a person reads before sharing the file: what in it is not approved,
 * which mappings were skipped, what values changed to fit the format, then which fields it lacks. Every exported mapping is stored under `folder`, so
 * a copy of it does keep the fields the file leaves out.
 */
export function omissionLines({ groups, unapproved, conversions }: ExportOmissions, folder: string, skipReasons: readonly string[] = []): string[] {
	const lines: string[] = [];
	if (unapproved) {
		const one = unapproved.statuses.length === 1 && unapproved.statuses[0].count === 1;
		lines.push(`${unapprovedSentences(unapproved)} Check ${one ? 'it' : 'them'} before you send the file.`);
	}
	lines.push(...skipReasons);
	if (conversions?.length) {
		lines.push(`${conversionSentence(conversions)} Your vault keeps the original values. Use the crosswalk mapping file export to share them without these changes.`);
	}
	if (groups.length) {
		const path = folder.replace(/^\/+|\/+$/g, '');
		lines.push(`${sentence(groups, true)} These stay in your vault. If the recipient should have them too, share a copy of ${path ? `the folder “${path}”` : 'your vault'}, which keeps them.`);
	}
	return lines;
}

/** The same facts for the run record, without the person's own field names. */
export function omissionRecords({ groups, unapproved, conversions }: ExportOmissions): { code: string; message: string }[] {
	return [
		...(unapproved ? [{ code: 'export.unapproved_mappings', message: unapprovedSentences(unapproved) }] : []),
		...(conversions?.length ? [{ code: 'export.values_changed', message: conversionSentence(conversions) }] : []),
		...(groups.length ? [{ code: 'export.fields_omitted', message: sentence(groups, false) }] : []),
	];
}
