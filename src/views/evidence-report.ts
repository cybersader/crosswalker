/**
 * evidence-report.ts — render an evidence-coverage report as Markdown.
 *
 * Pure: takes already-queried rows and returns a string. No vault or database
 * access, so the wording and the honesty rules below are unit-testable without
 * a sidecar.
 *
 * WHY A GENERATED NOTE
 *
 * The coverage question cannot be answered by a Bases view (see the withdrawal
 * note in `recipe-templates.ts`), so there is nothing for a user to open and
 * watch update. The report is therefore a point-in-time artifact: it states
 * when it was generated, what index it was generated from, and how much data it
 * had to set aside. A reader who cannot see those three things cannot tell a
 * current posture from a stale one.
 *
 * DISPOSABLE
 *
 * The note is fully regenerated on each run and carries `crosswalker_generated:
 * true`. It is a rendering of the index, never a place to record anything —
 * anything typed into it is lost on the next run, so the header says so.
 */

import {
	linkPlace,
	type BaselineGap,
	type ControlOutsideTotal,
	type CoverageState,
	type EvidenceCoverageRow,
	type EvidenceCoverageSummary,
	type ExcludedJunction,
	type ExclusionReason,
	type ReviewChangeKind,
	type SupersededSubject,
	type UnbaselinedJunction,
} from '../tier2/evidence-coverage';
import { sourceWarning, type CoverageSource } from './coverage-sources';
import { literal } from './markdown-literal';
import { parseEvidenceTarget } from '../tier2/evidence-documents';
import type { ProjectionStatus, UnreadableLink } from '../tier2/projector';

/** Everything the renderer needs. Assembled by the command; never fetched here. */
export interface EvidenceReportInput {
	ontologyId: string;
	summary: EvidenceCoverageSummary;
	rows: EvidenceCoverageRow[];
	sources?: readonly CoverageSource[];
	excluded: ExcludedJunction[];
	/** Controls the source no longer has or marks as withdrawn. Not in the totals, and listed apart with their evidence. */
	outsideTotal?: readonly ControlOutsideTotal[];
	outsideFramework?: ReadonlyMap<string, number>;
	unreadableLinks?: readonly UnreadableLink[];
	/**
	 * Valid links with no comparable review baseline, and why (Ch 43 §2.3).
	 * These COUNT toward the numbers above; they are listed so a reader knows
	 * which part of the total Crosswalker cannot verify. Omitted by a caller
	 * that did not query them, which renders no section rather than claiming
	 * zero.
	 */
	unbaselined?: UnbaselinedJunction[];
	/** Counted links to a file, app or email address outside the vault. */
	outsideVault?: readonly string[];
	/**
	 * Superseded controls that attestations still point at, with the successor
	 * candidates the vault asserts (Ch 43 section 7). Omitted by a caller that did
	 * not query them, which renders no section rather than implying there are none.
	 */
	superseded?: SupersededSubject[];
	status: ProjectionStatus;
	/** ISO timestamp for "generated at". Injected so tests are deterministic. */
	generatedAt: string;
	/** Cap on summary tables and on examples per exclusion reason. */
	limit?: number;
}

const DEFAULT_LIMIT = 500;

export const WEB_CAVEAT = 'Crosswalker cannot check whether a web page still exists or has changed.';

/**
 * Plain-language explanation per exclusion reason. Deliberately phrased as the
 * fix rather than the rule: a reader looking at this table wants to know what
 * to change, not to be told their data is invalid.
 */
export const REASON_HELP: Record<ExclusionReason, string> = {
	'predicate-not-canonical':
		'The link does not use `has_evidence`, so it is not a claim that this evidence satisfies the control.',
	'no-subject-identity':
		'The link has no stable control identifier, so it cannot be matched to a control reliably.',
	'subject-is-a-group':
		'The link points at a note Crosswalker made to group controls, not at a control from your source. Link the evidence to each control it supports.',
	'subject-superseded':
		'The control this link points at is no longer in the vault, no longer in its source or withdrawn, and a later release says it was replaced. See [[#Links whose control was superseded]] for the replacements, then decide which one this evidence belongs to.',
	'control-removed':
		'The control is no longer in its source, so neither it nor this link counts. Keep the link as a record, or link the evidence to a control that is still in the list.',
	'control-withdrawn':
		'The publisher marks this control as withdrawn, so neither it nor this link counts. Keep the link as a record, or link the evidence to the control that replaces it.',
	'subject-not-a-known-concept':
		'The link points at something that is not an imported control. A link written the wrong way round lands here.',
	'no-review-decision': 'No review decision yet. Open the link and review it.',
	'not-approved': 'The status is not `approved`. It must be in lower case. Open the link and check the review decision.',
	'coverage-not-asserted':
		'The link does not claim `full` or `partial` coverage. Check its coverage setting.',
	'unusable-date': 'Crosswalker cannot use a date on this link, so the evidence does not count until the date is fixed. Write dates like 2026-12-31.',
	expired: 'The evidence is past its expiry date.',
	'different-control-reviewed':
		'This link was approved for a different control and now points at this one. Check the evidence against this control, then approve it again.',
	'subject-changed':
		'The control changed after this link was approved. Re-review the evidence against the current control text, then re-approve.',
	stale: 'The evidence has not been reviewed recently enough.',
	'evidence-missing':
		'The evidence document this link points at is not in the vault. It may have been deleted, moved or renamed. Restore the document, or edit this link to point at where it is now.',
	'evidence-unchecked':
		'Crosswalker could not confirm that the evidence document exists, so this link was not counted. Wait for the vault to finish loading, then run the report again.',
};

/** Names the date as it was written, because that is what the person has to look for. */
export function exclusionHelp(reason: ExclusionReason, badDate?: string): string {
	if (badDate) {
		return `Crosswalker cannot use the ${badDate}, so the evidence does not count until the date is fixed. Write dates like 2026-12-31.${badDate.includes('which is in the future') ? ' A review date later than tomorrow does not count, because that review has not happened yet.' : ''}`;
	}
	return REASON_HELP[reason] ?? '';
}

/**
 * The explanation for one excluded link. For the evidence-document reasons it
 * also names what the link expected, because "the document is missing" is not
 * actionable until the reader knows which document.
 */
function reasonHelp(item: ExcludedJunction): string {
	const help = exclusionHelp(item.reason, item.date_problem);
	if (!item.evidence_target) return help;
	return `${help} Expected: \`${cell(item.evidence_target)}\`.`;
}

/**
 * What to do about each kind of missing baseline. Phrased as the fix, like
 * REASON_HELP, and never as reassurance: none of these states says the control
 * is unchanged, only that nobody can check.
 */
export const BASELINE_HELP: Record<BaselineGap, string> = {
	unrecorded:
		'Re-approve this link to record the baseline. Links approved from now on record it automatically.',
	'subject-absent':
		'The control this link was approved against is not in the index. Re-import it, or re-point the link and re-approve.',
	'subject-unhashed':
		'The control carries no content fingerprint. Re-import it with a current version of Crosswalker, then re-approve this link.',
};

/** How, because picking `Approved` again in the window changes nothing. */
export const APPROVE_AGAIN = 'To approve a link again, run **Crosswalker: Evidence: link evidence to a control**, choose its control and document, and turn on **Approve again**.';

/** Escape the pipe character so a value containing one cannot break the table. */
function cell(value: string): string {
	return value.replace(/\|/g, '\\|');
}

/** Percentage of `total`, or a dash when there is nothing to divide by. */
function percent(part: number, total: number): string {
	if (total === 0) return '—';
	// Never round a gap away: 1,999 of 2,000 is not 100%, and 1 of 2,000 is not 0%.
	const share = Math.round((part / total) * 1000) / 10;
	return `${part < total ? Math.min(share, 99.9) : 100}%`.replace(/^0%$/, part ? '0.1%' : '0%');
}

/**
 * The freshness line. Never claims a freshness it cannot substantiate: an
 * unstamped index says so plainly rather than defaulting to something reassuring.
 */
function renderStatusLine(status: ProjectionStatus): string {
	if (!status.lastProjectedAt) {
		return '> [!warning] Index freshness unknown\n'
			+ '> This report was built from an index that has no record of when it was last rebuilt. '
			+ 'Run a re-import or clear the fast query index to rebuild it, then regenerate this report.';
	}

	const parts = [`Index last rebuilt **${status.lastProjectedAt}**`];
	if (status.mode === 'partial') {
		parts.push('from a **partial** pass, which may not have seen every note');
	} else if (status.mode === 'unknown') {
		parts.push('with unknown coverage');
	}
	if (status.succeeded === false) {
		parts.push('and that rebuild reported errors');
	}

	const admonition = status.mode === 'full' && status.succeeded !== false ? 'note' : 'warning';
	const title = admonition === 'note' ? 'Index freshness' : 'Index may be incomplete';
	return `> [!${admonition}] ${title}\n> ${parts.join(', ')}.`;
}

/** Render the whole report. */
export function renderEvidenceReport(input: EvidenceReportInput): string {
	const limit = Math.min(input.limit ?? DEFAULT_LIMIT, DEFAULT_LIMIT);
	const { summary, rows } = input;
	// Everything said about this framework's totals must come from its own links.
	const placed = (place: ReturnType<typeof linkPlace>) => input.excluded.filter((link) => linkPlace(link, input.ontologyId) === place);
	const excluded = placed('here');
	const unmatched = placed('unmatched');
	const gaps = rows.filter((r) => r.coverage_state === 'uncovered');
	const partial = rows.filter((r) => r.coverage_state === 'partial');
	const webOnly = rows.filter((r) => r.web_only_links?.length);
	const uncheckable = rows.filter((r) => r.checkable_state);
	const outsideTotal = input.outsideTotal ?? [];
	const removed = outsideTotal.filter((control) => control.why === 'removed');
	const withdrawn = outsideTotal.filter((control) => control.why === 'withdrawn');

	const out: string[] = [];

	out.push('---');
	out.push('crosswalker_generated: true');
	out.push(`ontology: ${input.ontologyId}`);
	out.push(`generated_at: ${input.generatedAt}`);
	out.push('---');
	out.push('');
	out.push(`# Evidence coverage — ${input.ontologyId}`);
	out.push('');

	const sources = input.sources ?? [];
	const unowned = rows.length - sources.reduce((sum, source) => sum + source.count, 0);
	const combined = sources.length > 1 || (sources.length === 1 && unowned > 0);
	for (const source of sources) {
		if (!source.incomplete) continue;
		out.push('> [!warning] The control total may be inaccurate',
			`> ${sourceWarning(source.incomplete, combined ? literal(source.name) : undefined)}`, '');
	}
	if (combined) {
		out.push(sources.length > 1 ? `This report combines ${sources.length} import sets.` : 'Some controls have no recorded import set.', '');
		for (const { name, count } of sources) out.push(`- ${literal(name)}: ${count} ${count === 1 ? 'control' : 'controls'}`);
		if (unowned) out.push(`- No recorded import set: ${unowned} ${unowned === 1 ? 'control' : 'controls'}`);
		out.push('');
	}

	const unreadable = input.unreadableLinks ?? [];
	if (unreadable.length) {
		const selected = new Set(rows.map(row => row.curie));
		const gone = new Set(outsideTotal.map(control => control.curie));
		const local = new Set<string>();
		let outside = 0;
		let unknown = false;
		for (const { subject_curie: id } of unreadable) {
			if (!id) unknown = true;
			else if (selected.has(id)) local.add(id);
			else if (!gone.has(id)) outside++;
		}
		if (local.size || unknown) {
			out.push('> [!warning] Incomplete coverage report');
			if (local.size) out.push(`> Coverage may be understated for: ${[...local].join(', ')}.`);
			if (unknown) out.push('> Crosswalker could not identify every affected control. Treat the totals as incomplete.');
			out.push('> Unreadable links did not count. See [[#Links that could not be read]], fix the notes and run the report again.', '');
		}
		if (outside) out.push(`${outside} damaged ${outside === 1 ? 'link points' : 'links point'} outside this framework. See [[#Links that could not be read]].`, '');
	}

	// Above the disposability note: a report with
	// unconfirmed links undercounts, and a reader who misses that reads the
	// shortfall as real gaps.
	const unconfirmed = excluded.filter((item) => item.reason === 'evidence-unchecked').length;
	if (unconfirmed > 0) {
		out.push(
			'> [!warning] Some evidence could not be checked\n'
			+ `> Crosswalker could not confirm that the evidence document for ${unconfirmed} link${unconfirmed === 1 ? '' : 's'} exists, `
			+ `so ${unconfirmed === 1 ? 'that link was' : 'those links were'} not counted. `
			+ 'The totals below may understate your coverage. Wait for the vault to finish loading, then run the report again. '
			+ 'See [[#Links that did not count]].',
		);
		out.push('');
	}
	out.push(
		'> [!caution] This note is regenerated from scratch every time the report runs. '
		+ 'Anything written here will be lost. Record findings in a note of your own.',
	);
	out.push('');
	out.push(renderStatusLine(input.status));
	out.push('');
	out.push(`Generated **${input.generatedAt}**.`);
	out.push('');

	// ---- Summary ----------------------------------------------------------
	out.push('## Summary');
	out.push('');
	// The third column appears only when it would differ from the first.
	const extra = (text: string) => uncheckable.length ? ` ${text} |` : '';
	const checkable = (state: CoverageState) => extra(String(rows.filter((r) => (r.checkable_state ?? r.coverage_state) === state).length));
	out.push(`| | Controls | Share |${extra('Counting only approvals that match the control today')}`);
	out.push(`|---|---:|---:|${uncheckable.length ? '---:|' : ''}`);
	out.push(`| Fully covered | ${summary.covered} | ${percent(summary.covered, summary.total_concepts)} |${checkable('covered')}`);
	out.push(`| Partially covered | ${summary.partial} | ${percent(summary.partial, summary.total_concepts)} |${checkable('partial')}`);
	out.push(`| No valid evidence | ${summary.uncovered} | ${percent(summary.uncovered, summary.total_concepts)} |${checkable('uncovered')}`);
	out.push(`| **Total** | **${summary.total_concepts}** | |${extra('')}`);
	out.push('');

	if (removed.length > 0) {
		const n = removed.length;
		out.push(
			`${n} ${n === 1 ? 'control is' : 'controls are'} not in this total because ${n === 1 ? 'it is' : 'they are'} no longer in the source. `
			+ 'See [[#Controls no longer in the source]].',
			'',
		);
	}
	if (withdrawn.length > 0) {
		const n = withdrawn.length;
		out.push(
			`${n} ${n === 1 ? 'control is' : 'controls are'} not in this total because the publisher marks ${n === 1 ? 'it' : 'them'} as withdrawn. `
			+ 'See [[#Withdrawn controls]].',
			'',
		);
	}

	if (uncheckable.length > 0) {
		const n = uncheckable.length;
		out.push(
			`> [!warning] ${n} ${n === 1 ? 'control relies' : 'controls rely'} on approvals Crosswalker cannot check\n`
			+ `> Crosswalker cannot tell whether ${n === 1 ? 'it has' : 'they have'} changed since the evidence was approved. `
			+ 'The approvals still count in the first two columns. See [[#Coverage that cannot be checked]] for what to review first.',
			'',
		);
	}

	if (webOnly.length > 0) {
		out.push(
			`${webOnly.length} ${webOnly.length === 1 ? 'control with coverage relies' : 'controls with coverage rely'} only on web links. `
			+ WEB_CAVEAT,
		);
		out.push('');
	}

	const dates = excluded.filter((item) => item.reason === 'unusable-date').length;
	if (dates > 0) {
		out.push(
			`> [!warning] ${dates} ${dates === 1 ? 'link does' : 'links do'} not count because of a date Crosswalker cannot use\n`
			+ `> Fix the date so Crosswalker can check the evidence again. See [[#Dates to fix]].`,
			'',
		);
	}
	const outside = input.outsideVault ?? [];
	if (outside.length > 0) {
		out.push(
			`${outside.length} counted ${outside.length === 1 ? 'link points' : 'links point'} to a file, app or email address outside the vault. `
			+ 'Crosswalker cannot check whether the evidence is there. See [[#Evidence outside the vault]].',
			'',
		);
	}

	if (summary.total_concepts === 0) {
		// An empty ontology and a broken query look identical in a table of
		// zeroes, so say which one this is.
		out.push(outsideTotal.length > 0
			? `Every control imported under this name ${withdrawn.length === 0 ? 'has left its source' : withdrawn.length === outsideTotal.length ? 'is marked as withdrawn by its publisher' : 'has left its source or was withdrawn'}, so there is nothing to cover.`
			: 'No controls were found for this ontology in the index. '
				+ 'That means nothing has been imported under this name, not that nothing is covered.');
		out.push('');
	}

	if (summary.unbaselined_valid_junctions > 0 && !uncheckable.length) {
		// Deliberate wording: "cannot tell". Never "unchanged", "verified",
		// "current", or "up to date" — none of which was measured.
		const n = summary.unbaselined_valid_junctions;
		out.push(
			`> [!important] ${n} of the links counted above ${n === 1 ? 'has' : 'have'} no recorded review baseline. `
			+ `Their subjects may have changed since approval; Crosswalker cannot tell. No control's result depends on them. `
			+ 'See [[#Links with no review baseline]].',
		);
		out.push('');
	}

	if (excluded.length > 0) {
		out.push(
			`> [!important] ${excluded.length} evidence link`
			+ `${excluded.length === 1 ? ' was' : 's were'} set aside and did not count. `
			+ 'See [[#Links that did not count]] before drawing conclusions from the numbers above.',
		);
		out.push('');
	}
	if (unmatched.length > 0) {
		out.push(
			`> [!important] ${unmatched.length} evidence link${unmatched.length === 1 ? ' does' : 's do'} not match any imported control, `
			+ `so ${unmatched.length === 1 ? 'it counts' : 'they count'} nowhere. See [[#Links that match no control]].`,
		);
		out.push('');
	}

	// ---- Gaps -------------------------------------------------------------
	out.push('## Controls with no valid evidence');
	out.push('');
	if (summary.total_concepts === 0) {
		out.push('There are no controls to check.');
	} else if (gaps.length === 0) {
		out.push('Every control has at least one valid evidence link.');
	} else {
		// “Valid links: 0” says nothing here. A control with evidence waiting for
		// review is a different job from one nobody has looked at.
		const setAside = new Map<string, number>();
		for (const link of excluded) if (link.subject_curie) setAside.set(link.subject_curie, (setAside.get(link.subject_curie) ?? 0) + 1);
		out.push('| Control | Links that did not count |', '|---|---:|');
		for (const row of gaps.slice(0, limit)) out.push(`| ${controlLink(row)} | ${setAside.get(row.curie) ?? 0} |`);
		if (gaps.length > limit) out.push('', `_${gaps.length - limit} more not listed (showing the first ${limit})._`);
	}
	out.push('');

	if (removed.length > 0) {
		renderOutsideTotal(out, removed, limit, 'Controls no longer in the source',
			'A complete refresh did not find these controls in the source, so they and their evidence do not count above. '
			+ 'Their notes and evidence links are still in the vault. If a control comes back, the next refresh counts it again.');
	}

	// ---- Partial ----------------------------------------------------------
	out.push('## Partially covered');
	out.push('');
	out.push(
		'These controls have valid evidence, but none of it claims to cover the control fully.',
	);
	out.push('');
	if (partial.length === 0) {
		out.push('None.');
	} else {
		out.push(...renderConceptTable(partial, limit));
	}
	out.push('');

	if (webOnly.length > 0) {
		out.push('## Controls covered only by web links');
		out.push('');
		out.push(
			'This list includes both full and partial coverage. Open an evidence link note to see the full address. '
			+ 'To let Crosswalker check that a document is present, save a copy in the vault and link to that copy.',
		);
		out.push('');
		out.push(...renderConceptTable(webOnly, limit, 'web'));
		out.push('');
	}

	if (outside.length > 0) {
		out.push('## Evidence outside the vault', '',
			'These links count. To let Crosswalker check that a document is present, save a copy in the vault and link to that copy.', '');
		for (const link of outside.slice(0, limit)) out.push(`- [[${cell(link)}]]`);
		if (outside.length > limit) out.push('', moreLinks(outside.length - limit));
		out.push('');
	}

	if (uncheckable.length > 0) {
		const label: Record<CoverageState, string> = { covered: 'Fully covered', partial: 'Partially covered', uncovered: 'No valid evidence' };
		out.push('## Coverage that cannot be checked', '',
			'Without the approvals listed under [[#Links with no review baseline]], these controls would drop to the result on the right. '
			+ 'Review them first. The **What to do** column there says how to make each approval checkable.', '',
			'| Control | Shown as | Without those approvals |', '|---|---|---|');
		for (const row of uncheckable.slice(0, limit)) {
			out.push(`| ${controlLink(row)} | ${label[row.coverage_state]} | ${label[row.checkable_state!]} |`);
		}
		if (uncheckable.length > limit) out.push('', `_${uncheckable.length - limit} more not listed (showing the first ${limit})._`);
		out.push('');
	}

	// ---- No review baseline -----------------------------------------------
	// Its own section, not a row in the exclusions table: these links DID count.
	// Filing them under "did not count" would be a second wrong answer.
	if (input.unbaselined !== undefined) {
		out.push('## Links with no review baseline');
		out.push('');
		if (input.unbaselined.length === 0) {
			out.push('Every counted link records the control state it was approved against.');
		} else {
			out.push(
				'These links count toward the numbers above. What Crosswalker cannot tell you is '
				+ 'whether the control changed after they were approved, because no baseline was recorded.',
			);
			out.push('');
			out.push(APPROVE_AGAIN, '');
			out.push('| Link | Control | Why | What to do |');
			out.push('|---|---|---|---|');
			for (const item of input.unbaselined.slice(0, limit)) {
				out.push(
					`| [[${cell(item.vault_path)}]] | ${cell(item.subject_curie ?? item.subject)} `
					+ `| \`${cell(item.baseline)}\` | ${BASELINE_HELP[item.baseline]} |`,
				);
			}
			if (input.unbaselined.length > limit) {
				out.push('');
				out.push(`_${input.unbaselined.length - limit} more not listed (showing the first ${limit})._`);
			}
		}
		out.push('');
	}

	// ---- Superseded controls ----------------------------------------------
	// These links ALSO appear under "match no control" (as `subject-superseded`).
	// The duplication is deliberate: the exclusions table answers "why did my
	// number move", this section answers "what do I do about it", and a reader
	// looking at one is not looking at the other.
	if (input.superseded !== undefined) {
		out.push('## Links whose control was superseded');
		out.push('');
		if (input.superseded.length === 0) {
			out.push('No links point at a control that a later release says was replaced.');
		} else {
			out.push(
				'This list covers every framework in the vault. The control these links were approved against is no longer in the vault, no longer in its source or withdrawn, and a '
				+ 'later release says it was replaced. Crosswalker lists the replacements it was '
				+ 'told about; it does not move your evidence. Deciding which replacement this '
				+ 'evidence belongs to, and whether it still holds, is a review.',
			);
			out.push('');
			out.push('| Control (no longer current) | Links | Replaced by |');
			out.push('|---|---:|---|');
			for (const item of input.superseded.slice(0, limit)) {
				out.push(
					`| \`${cell(item.subject_curie)}\` | ${item.attestation_count} `
					+ `| ${renderSuccessors(item.successors)} |`,
				);
			}
			if (input.superseded.length > limit) {
				out.push('');
				out.push(`_${input.superseded.length - limit} more not listed (showing the first ${limit})._`);
			}
		}
		out.push('');
	}

	const setAsideElsewhere = new Map<string, number>();
	for (const link of placed('elsewhere')) for (const id of link.frameworks ?? []) setAsideElsewhere.set(id, (setAsideElsewhere.get(id) ?? 0) + 1);
	const others = [...new Set([...input.outsideFramework?.keys() ?? [], ...setAsideElsewhere.keys()])].sort((a, b) => a.localeCompare(b));
	if (others.length) {
		out.push('## Outside this framework', '');
		for (const id of others) {
			const count = input.outsideFramework?.get(id) ?? 0;
			const aside = setAsideElsewhere.get(id) ?? 0;
			if (count) out.push(`- ${count} ${count === 1 ? 'link counts' : 'links count'} toward ${cell(id)}.`);
			if (aside) out.push(`- ${aside} ${aside === 1 ? 'link was' : 'links were'} set aside for ${cell(id)}. Run its report for the reasons.`);
		}
		out.push('');
	}

	if (unreadable.length) {
		out.push('## Links that could not be read', '', `Total: ${unreadable.length}`, '', '| Link | Control | Cause and repair |', '|---|---|---|');
		for (const link of unreadable.slice(0, limit)) {
			const help = link.fields.length
				? 'Link details are missing or invalid. ' + link.fields.map(field => `Restore the \`${field}\` property.`).join(' ')
				: 'The properties block could not be read. Fix the formatting at the top of the note.';
			out.push(`| [[${cell(link.vault_path)}]] | ${cell(link.subject_curie ?? 'Unknown')} | ${help} |`);
		}
		if (unreadable.length > limit) out.push('', moreLinks(unreadable.length - limit));
		out.push('');
	}

	// ---- Exclusions -------------------------------------------------------
	out.push('## Links that did not count');
	out.push('');
	if (excluded.length === 0) {
		out.push(unreadable.length
			? 'No readable link that names a control in this framework failed the evidence checks.'
			: 'Every link that names a control in this framework counted toward the numbers above.');
	} else {
		out.push(
			'Each of these belongs to this framework but was not counted. The reason names what to change.',
		);
		out.push('');
		if (excluded.some(item => item.reason === 'subject-changed' || item.reason === 'different-control-reviewed')) out.push(APPROVE_AGAIN, '');

		// Count first, then budget examples per primary reason across both
		// changed and ordinary tables. A review backlog cannot hide a missing file.
		const examples = renderReasonTotals(out, excluded, limit);

		// A link approved for another control, or for one outside the total, is not a
		// change to compare or dismiss.
		const isChange = (item: ExcludedJunction) => item.reason !== 'unusable-date' && item.subject_baseline === 'changed' && !item.different_control && !item.control_outside_total;
		const changed = examples.filter(item => isChange(item) && item.reason !== 'not-approved');
		const pendingChanges = examples.filter(item => isChange(item) && item.reason === 'not-approved');
		const ordinary = examples.filter(item => !isChange(item) && item.reason !== 'unusable-date');
		const badDates = examples.filter(item => item.reason === 'unusable-date');
		const early = ordinary.filter(item => priority(item.reason) === 0);
		if (early.length) renderExcludedTable(out, early);
		if (badDates.length) {
			out.push('### Dates to fix', '',
				'Crosswalker cannot use these dates, so the evidence does not count until they are fixed. Open the link, write the date like 2026-12-31 and run the report again. A review date later than tomorrow does not count, because that review has not happened yet.', '',
				'| Link | Control | Date as written |', '|---|---|---|');
			for (const item of badDates) out.push(`| [[${cell(item.vault_path)}]] | ${cell(item.subject_curie ?? item.subject)} | ${cell(item.date_problem ?? 'Unknown')} |`);
			out.push('');
		}
		if (changed.length > 0) {
			out.push(
				'Changed controls are grouped by the highest-priority recipe-declared source area that moved: '
				+ 'wording, then scope, then housekeeping. Each listed link appears in exactly one group.',
			);
			out.push('');
			for (const kind of ['wording', 'scope', 'housekeeping'] as const) {
				const group = changed.filter((item) => (item.change_kind ?? 'wording') === kind);
				out.push(`### ${changeKindHeading(kind)} (${group.length})`);
				out.push('');
				out.push(CHANGE_KIND_HELP[kind]);
				out.push('');
				if (kind === 'housekeeping' && group.length > 0) {
					out.push(
						'> [!tip] Dismiss selected housekeeping changes\n'
						+ '> Select one or more rows in this table, then run **Crosswalker: Maintenance: record selected housekeeping changes as baseline**. '
						+ 'Crosswalker asks for confirmation and updates only the recorded fingerprints. It does not change status, reviewer, or review date.',
					);
					out.push('');
				}
				if (group.length === 0) {
					out.push('None.');
				} else {
					renderChangedJunctionTable(out, group);
				}
				out.push('');
			}
		}

		const other = ordinary.filter(item => priority(item.reason) !== 0).sort((a, b) => priority(a.reason) - priority(b.reason));
		if (other.length) {
			if (changed.length || badDates.length) out.push(`### Other reasons (${other.length})`, '');
			renderExcludedTable(out, other);
		}
		if (pendingChanges.length) {
			out.push(`### Unapproved links to changed controls (${pendingChanges.length})`, '');
			renderChangedJunctionTable(out, pendingChanges);
		}
	}
	if (out[out.length - 1] !== '') out.push('');

	if (unmatched.length) {
		out.push('## Links that match no control', '',
			'Crosswalker could not match these links to any imported control, so they count nowhere and appear in every report. '
			+ 'The last column says what to fix.', '');
		renderExcludedTable(out, renderReasonTotals(out, unmatched, limit));
	}
	// Last, because a framework can have more withdrawn controls than gaps.
	if (withdrawn.length > 0) {
		renderOutsideTotal(out, withdrawn, limit, 'Withdrawn controls',
			'The publisher still lists these controls and marks them as withdrawn, so they and their evidence do not count above. '
			+ 'Their notes and evidence links are still in the vault. If the publisher brings a control back, the next refresh counts it again.');
	}
	return out.join('\n');
}

/** Controls outside the total, those with evidence first: a long list must not bury the one that needs a person. */
function renderOutsideTotal(out: string[], controls: readonly ControlOutsideTotal[], limit: number, heading: string, why: string): void {
	out.push(`## ${heading}`, '', why, '', '| Control | Evidence link | Document |', '|---|---|---|');
	const lines = [...controls].sort((a, b) => Number(b.links.length > 0) - Number(a.links.length > 0)).flatMap((control) => control.links.length === 0 ? [`| ${controlLink(control)} | None | |`]
		: control.links.map((link) => `| ${controlLink(control)} | [[${cell(link.vault_path)}]] | ${documentCell(link.object)} |`));
	out.push(...lines.slice(0, limit));
	if (lines.length > limit) out.push('', `_${lines.length - limit} more not listed (showing the first ${limit})._`);
	out.push('');
}

function priority(reason: ExclusionReason): number {
	if (reason === 'no-review-decision' || reason === 'evidence-missing' || reason === 'evidence-unchecked') return 0;
	return reason === 'not-approved' ? 2 : 1;
}

/** Totals per reason, then up to `limit` examples of each, so a long list of one
 * problem cannot hide a different one. */
function renderReasonTotals(out: string[], links: readonly ExcludedJunction[], limit: number): ExcludedJunction[] {
	const totals = new Map<ExclusionReason, number>();
	const examples: ExcludedJunction[] = [];
	for (const link of links) {
		const n = (totals.get(link.reason) ?? 0) + 1;
		totals.set(link.reason, n);
		if (n <= limit) examples.push(link);
	}
	const reasons = [...totals].sort(([a], [b]) => priority(a) - priority(b));
	out.push('| Reason | Links |', '|---|---:|');
	for (const [reason, count] of reasons) out.push(`| \`${reason}\` | ${count} |`);
	out.push('');
	for (const [reason, count] of reasons) {
		if (count > limit) out.push(`\`${reason}\`: ${moreLinks(count - limit)}`, '');
	}
	return examples;
}

function moreLinks(count: number): string {
	return `${count} more not listed. Fix the listed links and run the report again.`;
}

function renderExcludedTable(out: string[], rows: ExcludedJunction[]): void {
	out.push('| Link | Reason | What it means |', '|---|---|---|');
	for (const item of rows) out.push(`| [[${cell(item.vault_path)}]] | \`${cell(item.reason)}\` | ${reasonHelp(item)} |`);
	out.push('');
}

const CHANGE_KIND_HELP: Record<ReviewChangeKind, string> = {
	wording: 'Recipe body-projected source content changed. Re-review the evidence against the current control wording.',
	scope: 'Recipe-managed frontmatter or managed link source content changed. Re-check whether the evidence still applies to the current control scope.',
	housekeeping: 'Only source content outside recipe body and managed frontmatter declarations changed.',
};

function changeKindHeading(kind: ReviewChangeKind): string {
	if (kind === 'wording') return 'Wording changes';
	if (kind === 'scope') return 'Scope changes';
	return 'Housekeeping changes';
}

/** One changed-baseline table. The first cell is intentionally selection-safe. */
function renderChangedJunctionTable(out: string[], rows: ExcludedJunction[]): void {
	out.push(
		'| Link | Subject baseline | Change kind | Primary exclusion | What it means |',
		'|---|---|---|---|---|',
	);
	for (const item of rows) {
		out.push(
			`| [[${cell(item.vault_path)}]] | \`${cell(item.subject_baseline)}\` `
			+ `| \`${cell(item.change_kind ?? 'wording')}\` | \`${cell(item.reason)}\` | ${reasonHelp(item)} |`,
		);
	}
}

/** The document a link names. A web address is never copied into a report. */
function documentCell(object: string): string {
	const target = parseEvidenceTarget(object);
	return target.kind === 'vault' ? `[[${cell(target.linkpath)}]]` : target.kind === 'empty' ? 'None named' : 'Outside the vault';
}

function controlLink(row: Pick<EvidenceCoverageRow, 'title' | 'curie' | 'vault_path'>): string {
	const label = row.title && row.title !== row.curie ? `${row.title} (${row.curie})` : row.curie;
	return `[[${cell(row.vault_path)}\\|${cell(label)}]]`;
}

/** A control table, truncated loudly rather than silently. */
function renderConceptTable(rows: EvidenceCoverageRow[], limit: number, columns: 'count' | 'web' = 'count'): string[] {
	const out = columns === 'web'
		? ['| Control | Evidence links | Site |', '|---|---|---|']
		: ['| Control | Valid links |', '|---|---:|'];
	for (const row of rows.slice(0, limit)) {
		const control = controlLink(row);
		if (columns === 'web') {
			const links = row.web_only_links ?? [];
			const notes = links.map(link => `[[${cell(link.vault_path)}]]`);
			const sites = new Set(links.map(({ site }) => site ? `\`${cell(site.replace(/`/g, '%60'))}\`` : 'web address'));
			out.push(`| ${control} | ${notes.join('; ')} | ${[...sites].join('; ')} |`);
		} else {
			out.push(`| ${control} | ${row.valid_count} |`);
		}
	}
	if (rows.length > limit) {
		out.push('');
		out.push(`_${rows.length - limit} more not listed (showing the first ${limit})._`);
	}
	return out;
}

/**
 * The replacement cell for one superseded control.
 *
 * Two things this must never do. It must not drop a successor that is asserted
 * but not imported here: that would print "no successor known" over an
 * assertion the vault actually holds. And it must not present a multi-hop chain
 * as a direct replacement, because a control three releases away has been
 * through three rounds of editing and the reviewer needs to know that before
 * they trust the link.
 */
function renderSuccessors(successors: SupersededSubject['successors']): string {
	if (successors.length === 0) {
		// Reachable only if a caller hands in a row with no candidates. Say so
		// plainly rather than leaving an empty cell that reads as a rendering bug.
		return 'No successor known.';
	}
	return successors
		.map((s) => {
			const label = s.title && s.title !== s.curie ? `${s.title} (${s.curie})` : s.curie;
			const notes = [s.depth === 1 ? 'direct' : `via ${s.depth} releases`];
			if (!s.vault_path) notes.push('not imported in this vault');
			const link = s.vault_path
				? `[[${cell(s.vault_path)}\\|${cell(label)}]]`
				: `\`${cell(s.curie)}\``;
			return `${link} (${notes.join(', ')})`;
		})
		.join('; ');
}
