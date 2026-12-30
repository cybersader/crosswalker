/**
 * approval-changes.ts: what a refresh did to the approvals people had recorded.
 *
 * Failure mode prevented: a refresh that makes approved evidence stop counting and
 * says nothing. The person then finds out from a lower coverage number, or not at all.
 *
 * It only reads, and only looks at evidence links when a control's requirement
 * changed. A problem while looking is reported and never fails the refresh.
 */

import { parseYaml, type App, type TFile } from 'obsidian';
import type { Recipe } from '../render';
import { parseTemplateSegments } from '../render/template';
import { evidenceClock, evidenceDateText, evidenceDateVerdict, type EvidenceClock } from '../tier2/evidence-dates';
import { CANONICAL_EVIDENCE_PREDICATE } from '../tier2/evidence-coverage';
import { plural } from '../utils/plural';
import { canonicalStringify } from './hash';
import { findIdentityHeader } from './identity-column';
import type { ImportSetReference } from './import-set';
import { extractControlTitle, formatControlLabel } from './left-controls';
import { isRemovedFromSource, isWithdrawnInSource } from './removed-controls';
import { missingTrackingColumns, templateColumns, trackedHeaders } from './tracking-columns';

export interface AffectedControl {
	curie: string;
	title: string | null;
	path: string;
	/** Approved links to this control that counted until now. */
	links: number;
}

export interface ApprovalChanges {
	/** Controls where nothing but tracking columns changed, and which of those columns did. */
	tracking?: { count: number; columns: string[] };
	affected?: {
		links: number;
		controls: AffectedControl[];
		/** What the fingerprint covers in this set, so the cause can be named truthfully. */
		reason: 'requirement' | 'every-column' | 'unclear-columns';
		/** Recorded tracking columns this file does not have. A renamed one counts as a change. */
		missingColumns: string[];
	};
	/** Controls the publisher withdrew, as of this run, that had approved links counting until now. */
	withdrawn?: { links: number; controls: AffectedControl[] };
	/** Notes that might be evidence links but could not be read. */
	unread?: number;
	/** The set's notes disagree about its tracking columns, or a record is damaged. */
	columnsUnclear?: true;
}

type Properties = Record<string, unknown>;
const asObject = (value: unknown): Properties => value && typeof value === 'object' && !Array.isArray(value) ? value as Properties : {};
const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/** Reading notes Obsidian has not indexed is bounded, so this can never hold a refresh up for long. */
const READ_BUDGET_MS = 2000;

/** What one run changed, collected as its notes are written. */
export class ApprovalChangeLog {
	/** This file's spelling of the set's tracking columns. */
	readonly tracked: ReadonlySet<string>;
	private readonly watched: ReadonlySet<string>;
	private readonly missing: string[];
	private readonly outputs: Array<{ column: string; read: (properties: Properties) => unknown }> = [];
	private readonly changedColumns = new Set<string>();
	private trackingOnly = 0;
	private readonly changed = new Map<string, { before: string | null; title: string | null; path: string; withdrawn: boolean }>();

	constructor(private readonly set: ImportSetReference, columns: readonly string[], recipe: Pick<Recipe, 'target' | 'source'>) {
		const { headers, missing } = trackedHeaders(set.tracking_columns, columns, recipe, set.identity_column);
		const dropped = missingTrackingColumns(set.tracking_columns, columns, recipe, set.identity_column);
		this.tracked = headers;
		this.watched = dropped.size === 0 ? headers : new Set((set.tracking_columns ?? []).flatMap((column) => {
			if (dropped.has(column)) return [column];
			const match = findIdentityHeader(column, columns);
			return 'header' in match && headers.has(match.header) ? [match.header] : [];
		}));
		this.missing = missing;
		const { layout, also_emit: emit } = recipe.target;
		const watch = (template: string, read: (properties: Properties) => unknown): void => {
			for (const column of new Set(templateColumns(template))) if (this.watched.has(column)) this.outputs.push({ column, read });
		};
		for (const [key, template] of Object.entries(emit?.frontmatter?.managed ?? {})) watch(template, (note) => note[key]);
		for (const [key, link] of Object.entries(emit?.frontmatter?.managed_links ?? {})) watch(link.template, (note) => note[key]);
		// Several columns share the tag list and the folder levels, so each column is
		// read by its own part: the text before the value, and the level's name.
		for (const template of emit?.tags ?? []) {
			const [first] = parseTemplateSegments(template);
			if (first?.kind === 'lit') watch(template, (note) => asList(note.tags).filter((tag) => typeof tag === 'string' && tag.startsWith(first.text)));
		}
		for (const level of layout) {
			if (level.mechanism === 'folder') watch(level.template, (note) => asList(asObject(note._crosswalker).layout_values).filter((value) => asObject(value).level === level.level));
		}
	}

	/** One existing note this run rewrote. */
	record(curie: string, path: string, previous: Properties, next: Properties): void {
		if (next.kind === 'junction-note' || next.kind === 'crosswalk-edge') return;
		const [before, after] = [asObject(previous._crosswalker), asObject(next._crosswalker)];
		const withdrawn = isWithdrawnInSource(next);
		const reviewCid = typeof before.review_cid === 'string' ? before.review_cid : null;
		// Without a fingerprint nobody can say the requirement changed, but a withdrawal is certain.
		if (reviewCid === null && !withdrawn) return;
		// Its links did not count before this run either.
		if (withdrawn && (isWithdrawnInSource(previous) || isRemovedFromSource(previous))) return;
		if (withdrawn || reviewCid !== after.review_cid) {
			this.changed.set(curie, { before: reviewCid, title: extractControlTitle(next), path, withdrawn });
			return;
		}
		if (before.concept_cid === after.concept_cid) return;
		// The exact fingerprint also moves for formatting, such as a doubled space in
		// the requirement. Only a tracking value that really differs is reported.
		const columns = this.outputs.filter(({ read }) => canonicalStringify(read(previous)) !== canonicalStringify(read(next)));
		if (columns.length === 0) return;
		this.trackingOnly += 1;
		for (const { column } of columns) this.changedColumns.add(column);
	}

	/** Look up the approvals the changed controls had. Undefined when there is nothing to say. */
	async finish(app: App, written: Iterable<string>, moved: ReadonlyArray<{ curie: string; path: string }> = []): Promise<ApprovalChanges | undefined> {
		const out: ApprovalChanges = {};
		if (this.trackingOnly > 0) out.tracking = { count: this.trackingOnly, columns: [...this.watched].filter((column) => this.changedColumns.has(column)) };
		if (this.set.trackingColumnsUnclear) out.columnsUnclear = true;
		if (this.changed.size > 0) {
			for (const { curie, path } of moved) {
				const control = this.changed.get(curie);
				if (control) control.path = path;
			}
			const { links, unread } = await this.countApprovals(app, new Set(written));
			const counted = (withdrawn: boolean) => [...links].flatMap(([curie, count]) => {
				const { title, path, withdrawn: is } = this.changed.get(curie)!;
				return is === withdrawn ? [{ curie, title, path, links: count }] : [];
			}).sort((a, b) => a.curie.localeCompare(b.curie, undefined, { numeric: true }));
			const total = (controls: AffectedControl[]) => controls.reduce((sum, control) => sum + control.links, 0);
			const withdrawn = counted(true);
			if (withdrawn.length > 0) out.withdrawn = { links: total(withdrawn), controls: withdrawn };
			const controls = counted(false);
			if (controls.length > 0) {
				out.affected = {
					links: total(controls),
					controls,
					reason: this.set.trackingColumnsUnclear ? 'unclear-columns' : this.set.tracking_columns ? 'requirement' : 'every-column',
					missingColumns: this.missing,
				};
			}
			if (unread > 0) out.unread = unread;
		}
		return Object.keys(out).length > 0 ? out : undefined;
	}

	private async countApprovals(app: App, written: ReadonlySet<string>): Promise<{ links: Map<string, number>; unread: number }> {
		const links = new Map<string, number>();
		let unread = 0;
		const deadline = Date.now() + READ_BUDGET_MS;
		const clock = evidenceClock();
		for (const file of app.vault.getMarkdownFiles()) {
			if (written.has(file.path)) continue;
			const cache = app.metadataCache.getFileCache(file);
			let properties: Properties | undefined = cache?.frontmatter;
			if (!cache) {
				const read = Date.now() < deadline ? await readUnindexedLink(app, file) : 'unread';
				if (read === 'unread') { unread += 1; continue; }
				properties = read ?? undefined;
			}
			if (properties?.kind !== 'junction-note') continue;
			const curie = text(properties.subject_curie);
			const control = this.changed.get(curie);
			if (control && countedBefore(properties, curie, control, clock)) links.set(curie, (links.get(curie) ?? 0) + 1);
		}
		return { links, unread };
	}
}

/** A note Obsidian has not indexed: its properties if it is an evidence link, null if not, or that it could not be read. */
async function readUnindexedLink(app: App, file: TFile): Promise<Properties | null | 'unread'> {
	try {
		const content = await app.vault.cachedRead(file);
		const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
		if (!block?.includes('junction-note')) return null;
		return asObject(parseYaml(block));
	} catch {
		return 'unread';
	}
}

/**
 * Did this link count until now? The same conditions the coverage report applies
 * (`VALID_JUNCTION_CONDITIONS` in evidence-coverage.ts), except that it does not
 * look for the evidence document. Whether a date can be used is one shared answer.
 *
 * An approval that cannot be compared with the control counts in the report. After a
 * changed requirement it still does, so it is not reported. After a withdrawal it stops.
 */
function countedBefore(link: Properties, curie: string, control: { before: string | null; withdrawn: boolean }, clock: EvidenceClock): boolean {
	const against = asObject(link.reviewed_against);
	const [reviewedCurie, reviewedCid] = [text(against.curie), text(against.review_cid)];
	const matches = reviewedCurie === curie && reviewedCid !== '' && reviewedCid === control.before;
	const cannotCompare = (reviewedCurie === '' || reviewedCurie === curie) && (reviewedCid === '' || control.before === null);
	// A link without Crosswalker's own record, its ID or either end is never indexed, so it never counted.
	return !!link._crosswalker && !!text(link.curie) && !!link.subject && !!link.object && link.predicate === CANONICAL_EVIDENCE_PREDICATE && link.status === 'approved'
		&& (link.coverage === 'full' || link.coverage === 'partial')
		&& (matches || (control.withdrawn && cannotCompare))
		&& evidenceDateVerdict(evidenceDateText(link.expires_at), evidenceDateText(link.review_date), clock) === null;
}

// ============================================================================
// Shared wording (the results screen and `cw import`)
// ============================================================================

export const AFFECTED_CONTROLS_DISPLAY_LIMIT = 20;
export const AFFECTED_CONTROLS_HEADING = 'Evidence that needs another look';

const NEXT_STEP = 'Read each control again. If the evidence still supports it, run "Evidence: link evidence to a control", choose the same control and evidence, and turn on Approve again. '
	+ 'Until then these links do not count in the coverage report.';

export function trackingChangeText({ count, columns }: NonNullable<ApprovalChanges['tracking']>): string {
	return `Only tracking details changed on ${plural(count, 'control')} (${columns.join(', ')}). This does not affect approvals.`;
}

export function affectedSummaryText({ links, controls, reason }: NonNullable<ApprovalChanges['affected']>): string {
	const where = plural(controls.length, 'control');
	return `${plural(links, 'approved evidence link')} ${links === 1 ? 'needs' : 'need'} another look because `
		+ (reason === 'requirement' ? `the requirement changed on ${where}`
			: reason === 'every-column' ? `${where} changed in your file`
				: `Crosswalker could not tell which columns are tracking details on ${where}`);
}

/** Why it happened, where that is not obvious, and what to do. */
export function affectedGuidance({ reason, missingColumns }: NonNullable<ApprovalChanges['affected']>): string[] {
	return [
		...(reason === 'every-column' ? ['This import counts every column in the file as part of the requirement.'] : []),
		...(missingColumns.length > 0 ? [
			`Crosswalker could not find exactly one column named ${missingColumns.map((column) => `"${column}"`).join(' or ')} in your file. If you renamed it, or the file has it twice, it counts as part of the requirement. `
			+ 'Put back a single column with that name and refresh again, and approvals that lapsed only for that reason count again.',
		] : []),
		NEXT_STEP,
	];
}

/** What the recipe said about this file. Said on every run, because it explains the size of the total. */
export function withdrawnControlsText(count: number, kept = 0): string {
	const marks = `The publisher marks ${plural(count, 'control')} in this file as withdrawn. `;
	// A skipped note was not told that its control is withdrawn, so the report still counts it.
	if (kept > 0) return `${marks}${kept === count ? count === 1 ? 'It still counts' : 'They still count' : `${kept} of them still ${kept === 1 ? 'counts' : 'count'}`} in the coverage report, because existing notes were skipped. To leave withdrawn controls out, refresh this set again and replace existing notes.`;
	return `${marks}${count === 1 ? 'Its note is' : 'Their notes are'} in the vault, and the coverage report lists ${count === 1 ? 'it' : 'them'} separately instead of counting ${count === 1 ? 'it' : 'them'}.`;
}

export function withdrawnSummaryText({ links, controls }: NonNullable<ApprovalChanges['withdrawn']>): string {
	return `${plural(links, 'approved evidence link')} no longer ${links === 1 ? 'counts' : 'count'} because the publisher withdrew ${controls.length === 1 ? 'its control' : `${controls.length} controls`}`;
}

export function columnsUnclearText(): string {
	return 'Crosswalker could not tell which columns are tracking details for this import, because its notes record different lists or a damaged one. '
		+ 'It counted every column as part of the requirement. To choose tracking details again, import the file as a new set.';
}

export function unreadLinksText(unread: number): string {
	return `${plural(unread, 'note')} could not be read yet, so more approvals may be affected. Wait a moment, then run "Evidence: create coverage report" to see every link that no longer counts.`;
}

/** The lines `cw import` prints. */
export function approvalChangeLines(changes: ApprovalChanges, limit = AFFECTED_CONTROLS_DISPLAY_LIMIT): string[] {
	const lines: string[] = [];
	if (changes.columnsUnclear) lines.push(columnsUnclearText());
	if (changes.tracking) lines.push(trackingChangeText(changes.tracking));
	const { affected, withdrawn } = changes;
	const list = (controls: AffectedControl[]): void => {
		for (const control of controls.slice(0, limit)) {
			lines.push(`- ${formatControlLabel(control)} [${control.path}]${control.links > 1 ? `, ${plural(control.links, 'link')}` : ''}`);
		}
		const rest = controls.length - limit;
		if (rest > 0) lines.push(`And ${plural(rest, 'more control')}. In Obsidian, "Evidence: create coverage report" lists the links that no longer count.`);
	};
	if (withdrawn) {
		lines.push(`${withdrawnSummaryText(withdrawn)}:`);
		list(withdrawn.controls);
	}
	if (affected) {
		lines.push(`${affectedSummaryText(affected)}:`);
		list(affected.controls);
		lines.push(...affectedGuidance(affected));
	}
	if (changes.unread) lines.push(unreadLinksText(changes.unread));
	return lines;
}
