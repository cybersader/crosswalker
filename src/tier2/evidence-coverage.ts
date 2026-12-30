/**
 * evidence-coverage.ts — the authoritative answer to "which controls have
 * evidence, and which do not" (2026-08-21, Challenge 45 §4.3).
 *
 * WHY THIS EXISTS
 *
 * The question a compliance reader actually asks is a NEGATIVE one: which
 * controls have *no* valid evidence. That question cannot be answered from
 * Markdown alone. Obsidian Bases filters a set of notes; it cannot report on
 * the notes that are missing a relationship, because the row it would need to
 * emit does not exist. Two earlier attempts got this wrong in ways that both
 * produced confident, well-formatted, wrong answers:
 *
 *   - A Base filtering `length(evidence) == 0` over control notes. No recipe
 *     ever emitted an `evidence` property, so the filter matched every control
 *     and the report read "nothing has evidence" regardless of the truth.
 *   - Counting backlinks. Hierarchy links, index links, and crosswalk links are
 *     all backlinks, so nearly every control looked covered.
 *
 * The anti-join belongs here, in SQL, where "no matching row" is expressible.
 *
 * WHAT COUNTS AS EVIDENCE
 *
 * Deliberately strict, because the failure mode of a coverage report is someone
 * concluding a control is satisfied when it is not. A junction counts only when
 * all of the following hold:
 *
 *   1. Its predicate is exactly `has_evidence`. Other predicates are real data
 *      and may be perfectly valid relationships, but they are not a claim that
 *      evidence satisfies a control, so they never count toward coverage.
 *   2. It resolves to a concept BY IDENTITY (`subject_curie` matching a
 *      concept's `curie`), never by wikilink text. Text matching is how a
 *      renamed note silently detaches its evidence.
 *   3. `status` is `approved`. Proposed and in-review evidence is not evidence.
 *   4. `coverage` is `full` or `partial`. `none` and `n/a` are explicit
 *      statements that this artifact does NOT cover the control.
 *   5. It is not expired or stale under the review policy.
 *   6. Its subject has not CHANGED since it was approved. An attestation
 *      records the control's content fingerprint at approval
 *      (`reviewed_against`); when the control is re-imported with different
 *      content, the link still RESOLVES but stops being a valid claim, because
 *      the reviewer approved evidence against text that no longer exists.
 *      Freshness therefore has three drivers, not two: expiry, time, and
 *      content.
 *      The control approved must also be the control the link names now. If
 *      someone points the link elsewhere, the approval does not go with it.
 *      The control must also still be in its source. One that a refresh
 *      confirmed is gone leaves the total together with its evidence, and both
 *      are listed apart (`listControlsOutsideTotal`). So does one the recipe says
 *      its publisher withdrew, although the source still lists it.
 *   7. Its evidence document EXISTS (2026-12-12). The rollout decision requires
 *      both ends of a link to resolve. The document is an ordinary vault file
 *      with no row in the index, so this rule is checked against the host by
 *      `checkEvidenceDocuments` and handed to every query here as an
 *      `EvidenceDocumentCheck`. A document that is missing, or whose existence
 *      the host cannot confirm, is set aside with its own reason. Omitting the
 *      check means existence was not asked about; every caller that shows a
 *      number to a person passes one.
 *
 * A link that never recorded a baseline is `unrecorded`. It COUNTS, and it is
 * REPORTED, by name and by count. Treating a never-recorded fingerprint as
 * evidence of change would zero out every existing vault on the day the plugin
 * updates, for nothing the user did; treating it as evidence of no change would
 * exempt it forever, invisibly. See `unbaselined_valid_junctions`.
 *
 * LINEAGE
 *
 * A framework release that renames, splits, or merges its controls is a
 * MAPPING between two release ontologies, not a special case: the transition is
 * recorded as ordinary crosswalk assertions using the `superseded_by` predicate
 * (or its inverse `supersedes`). When an attestation points at a control that
 * is no longer in the index AND lineage edges name a replacement, the honest
 * diagnosis is `subject-superseded` with the candidates listed, not the bare
 * `subject-not-a-known-concept`. Same population, better answer, which is why
 * it sits directly above that reason in the ladder rather than beside it.
 *
 * Crosswalker never re-points an attestation itself, and never infers a
 * successor from name similarity or from anything else. Listing the candidates
 * a human asserted is the entire feature; choosing among them is a human act.
 *
 * Anything failing these is EXCLUDED and DIAGNOSABLE (see
 * `diagnoseExcludedJunctions`), never silently reinterpreted. A junction
 * pointing the wrong way, or carrying a near-miss predicate, is a data problem
 * for a human to fix — guessing at intent is how a coverage number stops
 * meaning anything.
 *
 * DIRECTION
 *
 * `subject` is the CONTROL; `object` is the evidence artifact. The junction
 * reads "control has_evidence document". This matters: the inverse reading
 * ("document implements control") was published in the GRC guide and produces
 * zero coverage rows against this query, because `subject_curie` then holds an
 * evidence document that matches no concept.
 */

import { EVIDENCE_REVIEW_DAYS } from './migrations';
import { closureFromConcept } from './queries';
import { asTier2Db, type Tier2Db, type Tier2DbLike } from './db';
import { parseEvidenceTarget, type EvidenceDocumentResolver } from './evidence-documents';
import type { JunctionObjectReader } from './evidence-junction-reader';

/** The one predicate that constitutes a claim of evidence coverage. */
export const CANONICAL_EVIDENCE_PREDICATE = 'has_evidence';

/** Coverage states a concept can be in. `partial` is deliberately NOT `covered`. */
export type CoverageState = 'covered' | 'partial' | 'uncovered';

/** One concept plus its valid-evidence tallies. */
export interface EvidenceCoverageRow {
	curie: string;
	title: string;
	vault_path: string;
	/** Junctions meeting every validity rule above. */
	valid_count: number;
	/** Of those, the ones asserting `coverage: full`. */
	full_count: number;
	/** Of those, the ones asserting `coverage: partial`. */
	partial_count: number;
	coverage_state: CoverageState;
	/**
	 * What the state would be if only approvals recorded against the control as
	 * it is now counted. Present only when that differs: the stated coverage then
	 * rests on approvals Crosswalker cannot check. The state itself never changes
	 * for this (2026-12-16 ruling: they count, visibly).
	 */
	checkable_state?: CoverageState;
	/** Only when every counting link (full or partial) is a web link. Never carry the full URL into a report. */
	web_only_links?: { vault_path: string; site: string | null }[];
}

/** Aggregate posture for one ontology. Every field is a count of concepts. */
export interface EvidenceCoverageSummary {
	ontology_id: string;
	total_concepts: number;
	covered: number;
	partial: number;
	uncovered: number;
	/** Excluded links for this ontology or for no known control. Never another framework's. */
	excluded_junctions: number;
	/**
	 * Valid links that carry no usable review baseline: no `reviewed_against`
	 * recorded, or a subject with no fingerprint to compare against.
	 *
	 * These COUNT toward the percentages above. This number says how much of
	 * those percentages rests on links whose subject may have changed since
	 * approval without Crosswalker being able to tell. Counted, never silently
	 * exempted.
	 */
	unbaselined_valid_junctions: number;
}

/** Why one junction did not count toward coverage. */
export type ExclusionReason =
	| 'predicate-not-canonical'
	| 'no-subject-identity'
	| 'subject-is-a-group'
	| 'subject-superseded'
	| 'control-removed'
	| 'control-withdrawn'
	| 'subject-not-a-known-concept'
	| 'no-review-decision'
	| 'not-approved'
	| 'coverage-not-asserted'
	| 'different-control-reviewed'
	| 'expired'
	| 'subject-changed'
	| 'stale'
	| 'evidence-missing'
	| 'evidence-unchecked';

/**
 * Why one COUNTED link has no comparable review baseline.
 *
 * All are the absence of a record, never evidence of anything:
 * `unrecorded` (the link never wrote one), `subject-absent` (the reviewed
 * subject is not in the index), `subject-unhashed` (the subject carries no
 * fingerprint because its producer did not compute one). Since a link approved
 * for another control no longer counts, `subject-absent` appears only on links
 * already excluded for another reason.
 */
export type BaselineGap = 'unrecorded' | 'subject-absent' | 'subject-unhashed';

/** Current comparison state for an attestation subject. */
export type SubjectBaseline = BaselineGap | 'changed' | 'match';

/** Highest-priority recipe-driven explanation for a changed subject. */
export type ReviewChangeKind = 'wording' | 'scope' | 'housekeeping';

/**
 * Which stored dates cannot answer "is this still in date". Empty when both can.
 *
 * The freshness view compares dates as text, which works only for dates written
 * year first. `31 Dec 2020` sorts after any year, so it never expires, and
 * `12/31/2099` sorts before, so it always has. The verdict is left alone here:
 * whether an unreadable date should stop a link counting is the owner's call.
 */
export function dateProblems(reviewDate: string, expiry: string, now = Date.now()): { review?: string; expiry?: string } {
	const out: { review?: string; expiry?: string } = {};
	if (expiry && !isReadableDate(expiry)) out.expiry = `expiry date “${expiry}”`;
	if (reviewDate && !isReadableDate(reviewDate)) out.review = `review date “${reviewDate}”`;
	// A day's grace: a reviewer east of here may already be in tomorrow.
	else if (reviewDate && Date.parse(reviewDate.slice(0, 10)) > now + 86_400_000) out.review = `review date “${reviewDate}”, which is in the future`;
	return out;
}

/** Year first, and a day that exists: 2027-02-31 never arrives. */
function isReadableDate(value: string): boolean {
	const day = /^(\d{4}-\d\d-\d\d)(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/.exec(value)?.[1];
	const time = day ? Date.parse(`${day}T00:00:00Z`) : NaN;
	return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day!);
}

/** The bad date that set the link aside, if that is what did. The other date may
 * be just as bad, but blaming it would hide a real expiry. */
export function excludingDateProblem(reason: ExclusionReason, reviewDate: string, expiry: string): string | undefined {
	const bad = dateProblems(reviewDate, expiry);
	return reason === 'expired' ? bad.expiry : reason === 'stale' ? bad.review : undefined;
}

const storedText = (value: unknown) => typeof value === 'string' ? value : '';

/** One counted link whose date cannot be used, so nobody knows if it is out of date. */
export interface UnusableDate { vault_path: string; subject_curie: string; problem: string }

export async function listCountedUnusableDates(
	dbLike: Tier2DbLike, ontologyId: string, documents?: EvidenceDocumentCheck, now?: number,
): Promise<UnusableDate[]> {
	const rows = await asTier2Db(dbLike).exec({
		sql: `SELECT j.vault_path, j.subject_curie, j.review_date, j.expires_at FROM junction_notes_with_freshness j
			WHERE ${VALID_JUNCTION_CONDITIONS} AND (j.review_date IS NOT NULL OR j.expires_at IS NOT NULL)
				AND EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie AND c.ontology_id = $ontology)
			ORDER BY j.vault_path`,
		bind: { $predicate: CANONICAL_EVIDENCE_PREDICATE, $set_aside: setAsideBinding(documents), $ontology: ontologyId },
		rowMode: 'array', returnValue: 'resultRows',
	});
	return rows.flatMap((r) => {
		const bad = dateProblems(storedText(r[2]), storedText(r[3]), now);
		const problem = [bad.expiry, bad.review].filter(Boolean).join(' and ');
		return problem ? [{ vault_path: String(r[0]), subject_curie: String(r[1]), problem }] : [];
	});
}

/** One valid link whose subject state at approval cannot be compared to now. */
export interface UnbaselinedJunction {
	vault_path: string;
	subject: string;
	subject_curie: string | null;
	baseline: BaselineGap;
}

/** One junction that exists but does not count, and the reason. */
export interface ExcludedJunction {
	/** The approval names another control, even when `reason` is something else. */
	different_control?: true;
	/** The control this link names left its source or was withdrawn, even when `reason` is something else. */
	control_outside_total?: true;
	/** Set when the date that set the link aside cannot be used, so “expired” may be untrue. */
	date_problem?: string;
	/** Frameworks holding the control this link names. Empty when none does. */
	frameworks?: string[];
	vault_path: string;
	subject: string;
	subject_curie: string | null;
	predicate: string;
	reason: ExclusionReason;
	/** Independent of the primary exclusion reason (for example expired + changed). */
	subject_baseline: SubjectBaseline;
	/** Null unless subject_baseline is changed. */
	change_kind: ReviewChangeKind | null;
	/**
	 * For the two `evidence-*` reasons only: the document the link names, as a
	 * vault path, so a reader can see what was expected.
	 */
	evidence_target?: string;
}

/** One link that passed every index rule but was set aside over its document. */
export interface SetAsideEvidenceLink {
	vault_path: string;
	reason: 'evidence-missing' | 'evidence-unchecked';
	/** The path or address the link names, or the raw value when it names nothing. */
	target: string;
}

/**
 * The result of asking the host whether each link's evidence document exists.
 * Produced once by `checkEvidenceDocuments` and passed to every query, so the
 * percentages and the exclusions table describe the same population.
 */
export interface EvidenceDocumentCheck {
	/** Otherwise qualifying links whose control is only in another framework. */
	readonly outsideFramework?: ReadonlyMap<string, number>;
	readonly setAside: ReadonlyMap<string, SetAsideEvidenceLink>;
	/** Web link note to hostname. A null site means the address could not be parsed, not that the link was excluded. */
	readonly webSites: ReadonlyMap<string, string | null>;
	/** Link notes for this framework naming a file, app or email address outside the vault. */
	readonly outsideVault?: readonly string[];
	/**
	 * Links whose document was looked up in the vault (web addresses and empty
	 * values are not). When every one of them came back `evidence-unchecked`,
	 * the check learned nothing, and a report built on it would show only gaps.
	 */
	readonly lookedUp: number;
	/** A fresher on-disk target, if a missing cached link was re-read. */
	readonly correctedObjects?: ReadonlyMap<string, string>;
}

/** JSON array of set-aside paths, bound as `$set_aside`. Empty when unchecked. */
function setAsideBinding(documents?: EvidenceDocumentCheck): string {
	return JSON.stringify(documents ? [...documents.setAside.keys()] : []);
}

/**
 * One concept a superseded subject was replaced by, as asserted by lineage
 * edges in the vault.
 *
 * `vault_path` is null when the successor is named by a lineage edge but is not
 * itself imported here. That row is still listed. Dropping it would report "no
 * successor known" when a successor IS asserted, which is the one wrong answer
 * this whole section exists to avoid.
 */
export interface SuccessorCandidate {
	curie: string;
	title: string | null;
	/** Null when the successor concept is not imported in this vault. */
	vault_path: string | null;
	/** Hops along the lineage chain. 1 is a direct replacement. */
	depth: number;
}

/**
 * One control that attestations still point at, which is no longer in the
 * index, and which lineage edges say was replaced.
 *
 * This is the structural-transition regime: the newer release was imported
 * under a new ontology id, so the old concepts orphaned and their attestations
 * dangle. The successor mapping set is what reconnects them, and this row is
 * how a human sees the candidates.
 */
export interface SupersededSubject {
	subject_curie: string;
	/** Attestations still pointing at the superseded control. */
	attestation_count: number;
	/** Their vault paths, ordered, so the reader can open them. */
	attestation_paths: string[];
	/** Candidates, nearest first. Never empty for a row that appears here. */
	successors: SuccessorCandidate[];
}

/**
 * The approval names a different control than the link does now. Someone edited
 * the link and nobody approved it again, so it must not count for either one.
 * A link with no recorded control is `unrecorded` and is not touched by this.
 */
const DIFFERENT_CONTROL_REVIEWED = `(j.reviewed_against_curie IS NOT NULL
	AND trim(j.reviewed_against_curie, char(9, 10, 13, 32)) IS NOT j.subject_curie)`;

/**
 * The validity predicate, as a SQL fragment applied to the aliased
 * `junction_notes_with_freshness` row `j`. Kept in one place so the coverage
 * query, the summary, and the exclusion diagnostics can never drift apart —
 * a report and its own explanation disagreeing is worse than either alone.
 *
 * `not-set` freshness (no review_date and no expires_at) is admitted. Refusing
 * it would zero out coverage for every team that has not yet adopted review
 * dates, which reports a data-entry gap as a compliance gap.
 *
 * `subject-changed` is NOT admitted: the control the reviewer read is not the
 * control in the vault, so the claim is no longer substantiated. That is a
 * different statement from "the link is broken" — it still resolves, and
 * re-approving it restores the count.
 *
 * A link whose `subject_baseline` is `unrecorded` sits inside `fresh` or
 * `not-set` and therefore still counts. That is the absence ruling, expressed
 * as the one line of SQL that is NOT here.
 *
 * `$set_aside` is a JSON array of link paths the evidence-document check set
 * aside (rule 7). Every query binding this fragment binds it, `[]` when no
 * check was run, so the document rule lives in this one place too.
 */
const VALID_JUNCTION_CONDITIONS = `
	j.predicate = $predicate
	AND j.status = 'approved'
	AND j.coverage IN ('full', 'partial')
	AND j.freshness NOT IN ('expired', 'stale', 'subject-changed')
	AND NOT (${DIFFERENT_CONTROL_REVIEWED})
	AND j.vault_path NOT IN (SELECT value FROM json_each($set_aside))
`;

/**
 * How deep a successor walk follows a lineage chain. Deliberately tighter than
 * the closure default of 10: a replacement chain more than five releases long
 * inside one vault is far more likely to be a data error than a real chain, and
 * a shorter cap keeps the candidate list honest.
 */
export const SUCCESSOR_WALK_MAX_DEPTH = 5;

const BASELINE_GAP = `j.subject_baseline IN ('unrecorded', 'subject-absent', 'subject-unhashed')`;

/**
 * Does the subject of this junction have an outbound successor edge? Written as
 * a correlated EXISTS over the aliased row `j`.
 *
 * Two spellings, because lineage can legitimately be recorded from either end:
 * a stored `A superseded_by B` row, or a stored `B supersedes A` row. Those are
 * the same assertion, and the effective-edge traversal in `queries.ts` already
 * materialises the inverse of every stored row, so
 * `closureFromConcept(A, 'superseded_by')` reaches B in both cases. This
 * predicate has to match that, or the diagnosis and the successor list would
 * disagree: a vault that records lineage only from the newer end would be told
 * "no successor known" while the walk was quietly able to find one.
 *
 * `predicate_modifier = ''` is load-bearing. A `NOT superseded_by` row asserts
 * the OPPOSITE, that the object does not replace the subject, and walking it
 * would manufacture a successor out of an explicit denial. The effective-edge
 * traversal applies the same filter for the same reason.
 */
const SUCCESSOR_EDGE_EXISTS = `
	SELECT 1 FROM mappings m
	WHERE m.predicate_modifier = ''
	  AND (
	    (m.predicate_id = 'superseded_by' AND m.subject_id = j.subject_curie)
	    OR (m.predicate_id = 'supersedes' AND m.object_id = j.subject_curie)
	  )
`;

/** Row shape returned by the grouped coverage query, before state derivation. */
type RawCoverageRow = [string, string, string, number, number, number, string | null, number, number];

/** Derive the reported state. `full` evidence outranks `partial`; absence is absence. */
function deriveState(fullCount: number, validCount: number): CoverageState {
	if (fullCount > 0) return 'covered';
	if (validCount > 0) return 'partial';
	return 'uncovered';
}

/**
 * Every concept in `ontologyId` with its valid-evidence tallies, including the
 * concepts with none. The LEFT JOIN is the whole point: an INNER JOIN can only
 * ever describe controls that already have evidence, which is the opposite of
 * the question being asked.
 */
export async function evidenceCoverageByConcept(
	dbLike: Tier2DbLike,
	ontologyId: string,
	documents?: EvidenceDocumentCheck,
	control?: string,
): Promise<EvidenceCoverageRow[]> {
	const db = asTier2Db(dbLike);
	const rows = await db.exec({
		sql: `
			SELECT
				c.curie,
				c.title,
				c.vault_path,
				COUNT(j.vault_path) AS valid_count,
				COALESCE(SUM(CASE WHEN j.coverage = 'full' THEN 1 ELSE 0 END), 0) AS full_count,
				COALESCE(SUM(CASE WHEN j.coverage = 'partial' THEN 1 ELSE 0 END), 0) AS partial_count,
				${documents?.webSites.size ? 'json_group_array(j.vault_path ORDER BY j.vault_path)' : 'NULL'} AS valid_paths,
				-- This framework's own text. The freshness view compares one arbitrary
				-- framework when two share a control ID.
				COALESCE(SUM(j.reviewed_against_cid = c.review_cid), 0) AS checkable_count,
				COALESCE(SUM(j.reviewed_against_cid = c.review_cid AND j.coverage = 'full'), 0) AS checkable_full
			FROM framework_entries c
			LEFT JOIN junction_notes_with_freshness j
				ON j.subject_curie = c.curie
				AND ${VALID_JUNCTION_CONDITIONS}
			WHERE c.ontology_id = $ontology_id
				AND ($control IS NULL OR c.curie = $control)
			GROUP BY c.curie, c.title, c.vault_path
			ORDER BY c.curie
		`,
		bind: { $ontology_id: ontologyId, $control: control ?? null, $predicate: CANONICAL_EVIDENCE_PREDICATE, $set_aside: setAsideBinding(documents) },
		rowMode: 'array',
		returnValue: 'resultRows',
	}) as RawCoverageRow[];

	return rows.map((r) => {
		const row: EvidenceCoverageRow = {
			curie: String(r[0]),
			title: String(r[1]),
			vault_path: String(r[2]),
			valid_count: Number(r[3]),
			full_count: Number(r[4]),
			partial_count: Number(r[5]),
			coverage_state: deriveState(Number(r[4]), Number(r[3])),
		};
		const checkable = deriveState(Number(r[8]), Number(r[7]));
		if (checkable !== row.coverage_state) row.checkable_state = checkable;
		// Use the exact links counted here: one can expire during the document
		// check. A partial vault link rules out web-only coverage even alongside
		// a full web link. The site can be unknown even when a web link counts.
		if (row.valid_count > 0 && r[6] && documents) {
			const paths = JSON.parse(r[6]) as string[];
			if (paths.every(path => documents.webSites.has(path))) {
				row.web_only_links = paths.map(path => ({ vault_path: path, site: documents.webSites.get(path) ?? null }));
			}
		}
		return row;
	});
}

/**
 * Concepts with zero valid evidence — the trustworthy replacement for the
 * withdrawn `length(evidence) == 0` Base and for backlink counting.
 */
export async function conceptsWithoutValidEvidence(
	dbLike: Tier2DbLike,
	ontologyId: string,
	documents?: EvidenceDocumentCheck,
): Promise<EvidenceCoverageRow[]> {
	return (await evidenceCoverageByConcept(dbLike, ontologyId, documents)).filter((row) => row.valid_count === 0);
}

/** One control outside the total, with every evidence link that names it, whatever its review status. */
export interface ControlOutsideTotal {
	/** Its source no longer has it, or has it and marks it as withdrawn. Never both: gone wins. */
	why: 'removed' | 'withdrawn';
	curie: string;
	title: string;
	vault_path: string;
	links: { vault_path: string; object: string }[];
}

/** The controls a coverage total leaves out because their source no longer has them or their publisher withdrew them. */
export async function listControlsOutsideTotal(dbLike: Tier2DbLike, ontologyId: string): Promise<ControlOutsideTotal[]> {
	const rows = await asTier2Db(dbLike).exec({
		sql: `SELECT c.curie, c.title, c.vault_path, j.vault_path, j.object, CASE WHEN c.is_removed = 1 THEN 'removed' ELSE 'withdrawn' END
			FROM concepts c LEFT JOIN junction_notes j ON j.subject_curie = c.curie AND j.predicate = $predicate
			WHERE c.ontology_id = $ontology AND (c.is_removed = 1 OR c.is_withdrawn = 1) AND c.is_group = 0
			ORDER BY c.curie, j.vault_path`,
		bind: { $ontology: ontologyId, $predicate: CANONICAL_EVIDENCE_PREDICATE },
		rowMode: 'array', returnValue: 'resultRows',
	});
	const controls = new Map<string, ControlOutsideTotal>();
	for (const [curie, title, path, link, object, why] of rows.map((row) => row.map(storedText))) {
		const control = controls.get(curie) ?? { why: why as ControlOutsideTotal['why'], curie, title, vault_path: path, links: [] };
		controls.set(curie, control);
		if (link) control.links.push({ vault_path: link, object });
	}
	return [...controls.values()];
}

/** Whose report an excluded link belongs in. A link naming no known control
 * could be meant for any framework, so every report shows it, set apart. */
export function linkPlace(link: ExcludedJunction, ontologyId: string): 'here' | 'elsewhere' | 'unmatched' {
	if (!link.frameworks || link.frameworks.includes(ontologyId)) return 'here';
	return link.frameworks.length ? 'elsewhere' : 'unmatched';
}

/**
 * Aggregate posture for one ontology. Counts concepts, not junctions, except
 * `excluded_junctions`, which counts junctions deliberately: it is the number
 * that tells a reader how much data was set aside before the percentages above
 * it were computed.
 */
export async function evidenceCoverageSummary(
	dbLike: Tier2DbLike,
	ontologyId: string,
	documents?: EvidenceDocumentCheck,
): Promise<EvidenceCoverageSummary> {
	const db = asTier2Db(dbLike);
	const rows = await evidenceCoverageByConcept(db, ontologyId, documents);
	let covered = 0;
	let partial = 0;
	let uncovered = 0;
	for (const row of rows) {
		if (row.coverage_state === 'covered') covered += 1;
		else if (row.coverage_state === 'partial') partial += 1;
		else uncovered += 1;
	}
	return {
		ontology_id: ontologyId,
		total_concepts: rows.length,
		covered,
		partial,
		uncovered,
		excluded_junctions: (await diagnoseExcludedJunctions(db, documents)).filter((link) => linkPlace(link, ontologyId) !== 'elsewhere').length,
		unbaselined_valid_junctions: (await listUnbaselinedValidJunctions(db, documents, ontologyId)).length,
	};
}

/**
 * Valid links whose subject state at approval cannot be compared to the
 * subject state now.
 *
 * Both ways that happens are the ABSENCE OF A RECORD rather than evidence of
 * anything: the link never recorded a baseline (`unrecorded`), or its subject
 * carries no fingerprint because the producer did not compute one
 * (`subject-unhashed`). Both count toward coverage and are surfaced here, so a reader can see
 * how much of the number is unverifiable rather than being told it is fine.
 *
 * Built on the same `VALID_JUNCTION_CONDITIONS` token as every other query in
 * this file, so the count can never describe a different population than the
 * percentages it sits beside.
 */
export async function listUnbaselinedValidJunctions(
	dbLike: Tier2DbLike,
	documents?: EvidenceDocumentCheck,
	ontologyId?: string,
): Promise<UnbaselinedJunction[]> {
	const db = asTier2Db(dbLike);
	const rows = await db.exec({
		sql: `
			SELECT j.vault_path, j.subject, j.subject_curie, j.subject_baseline
			FROM junction_notes_with_freshness j
			WHERE ${VALID_JUNCTION_CONDITIONS}
				AND j.subject_curie IS NOT NULL
				AND j.subject_curie <> ''
				AND EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie
					AND ($ontology IS NULL OR c.ontology_id = $ontology))
				AND ${BASELINE_GAP}
			ORDER BY j.vault_path
		`,
		bind: { $predicate: CANONICAL_EVIDENCE_PREDICATE, $set_aside: setAsideBinding(documents), $ontology: ontologyId ?? null },
		rowMode: 'array',
		returnValue: 'resultRows',
	});

	return rows.map((r) => ({
		vault_path: String(r[0]),
		subject: String(r[1]),
		subject_curie: r[2] === null || r[2] === undefined || r[2] === '' ? null : String(r[2]),
		baseline: String(r[3]) as UnbaselinedJunction['baseline'],
	}));
}

/**
 * Every junction that exists but does not count, with the reason.
 *
 * This is the counterpart that makes a strict rule usable. Without it, a team
 * whose junctions all point the wrong way sees "0 controls covered" and has no
 * way to discover that their data is one direction-flip away from correct.
 *
 * Reasons are evaluated in a fixed priority order so each junction gets exactly
 * one, and so the most actionable problem wins: a junction with a wrong
 * predicate AND no identity is reported as the predicate problem, because
 * fixing the predicate is what the author actually intended to write.
 *
 * `subject-changed` sits ABOVE the `stale` catch-all deliberately. Below it, a
 * content-invalidated link would be reported as "not reviewed recently enough"
 * — a confidently stated wrong reason, which is worse than no reason at all.
 * A link that is both expired and content-changed reports `expired`, because
 * that is the branch the freshness view already picked; the second fact is not
 * lost, it is carried separately on `subject_baseline`.
 *
 * The `evidence-*` reasons come last: a link reaches them only by passing
 * every index rule, so they never hide a more actionable problem. Above the
 * `stale` catch-all for the same reason `subject-changed` is: a link set aside
 * over its document must not be told it was not reviewed recently enough.
 */
export async function diagnoseExcludedJunctions(
	dbLike: Tier2DbLike,
	documents?: EvidenceDocumentCheck,
	control?: string,
): Promise<ExcludedJunction[]> {
	const db = asTier2Db(dbLike);
	const rows = await db.exec({
		sql: `
			SELECT
				j.vault_path,
				j.subject,
				j.subject_curie,
				j.predicate,
				j.subject_baseline,
				j.change_kind,
				CASE
					WHEN j.predicate <> $predicate THEN 'predicate-not-canonical'
					WHEN j.subject_curie IS NULL OR j.subject_curie = '' THEN 'no-subject-identity'
					WHEN NOT EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
						AND EXISTS (SELECT 1 FROM concepts c WHERE c.curie = j.subject_curie AND c.is_group = 1)
						THEN 'subject-is-a-group'
					WHEN NOT EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
						AND EXISTS (${SUCCESSOR_EDGE_EXISTS})
						THEN 'subject-superseded'
					WHEN NOT EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
						AND EXISTS (SELECT 1 FROM concepts c WHERE c.curie = j.subject_curie AND c.is_removed = 1)
						THEN 'control-removed'
					WHEN NOT EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
						AND EXISTS (SELECT 1 FROM concepts c WHERE c.curie = j.subject_curie)
						THEN 'control-withdrawn'
					WHEN NOT EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
						THEN 'subject-not-a-known-concept'
					WHEN j.status IS NULL OR trim(j.status, char(9, 10, 13, 32)) = '' THEN 'no-review-decision'
					WHEN j.status <> 'approved' THEN 'not-approved'
					WHEN j.coverage IS NULL OR j.coverage NOT IN ('full', 'partial')
						THEN 'coverage-not-asserted'
					WHEN ${DIFFERENT_CONTROL_REVIEWED} THEN 'different-control-reviewed'
					WHEN j.freshness = 'expired' THEN 'expired'
					WHEN j.freshness = 'subject-changed' THEN 'subject-changed'
					WHEN j.vault_path IN (SELECT value FROM json_each($set_aside))
						THEN 'evidence-set-aside'
					ELSE 'stale'
				END AS reason,
				${DIFFERENT_CONTROL_REVIEWED} AS different_control,
				(SELECT json_group_array(c.ontology_id) FROM concepts c WHERE c.curie = j.subject_curie) AS frameworks,
				j.review_date,
				j.expires_at,
				(SELECT MIN(c.is_removed OR c.is_withdrawn) FROM concepts c WHERE c.curie = j.subject_curie) AS control_outside_total
			FROM junction_notes_with_freshness j
			-- NOT NULL is still NULL. Include unknown eligibility as well as false.
			WHERE (
				${VALID_JUNCTION_CONDITIONS}
				AND j.subject_curie IS NOT NULL
				AND j.subject_curie <> ''
				AND EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
			) IS NOT TRUE
				AND ($control IS NULL OR j.subject_curie = $control)
			ORDER BY j.vault_path
		`,
		bind: { $predicate: CANONICAL_EVIDENCE_PREDICATE, $control: control ?? null, $set_aside: setAsideBinding(documents) },
		rowMode: 'array',
		returnValue: 'resultRows',
	});

	return rows.map((r) => {
		const row: ExcludedJunction = {
			vault_path: String(r[0]),
			subject: String(r[1]),
			subject_curie: r[2] === null || r[2] === undefined || r[2] === '' ? null : String(r[2]),
			predicate: String(r[3]),
			subject_baseline: String(r[4]) as SubjectBaseline,
			change_kind: r[5] === null || r[5] === undefined ? null : String(r[5]) as ReviewChangeKind,
			reason: String(r[6]) as ExclusionReason,
		};
		if (r[7]) row.different_control = true;
		if (r[11]) row.control_outside_total = true;
		row.frameworks = JSON.parse(String(r[8])) as string[];
		const problem = excludingDateProblem(row.reason, storedText(r[9]), storedText(r[10]));
		if (problem) row.date_problem = problem;
		// The SQL can say only that the document check set this link aside; the
		// check itself holds which way and what was expected.
		if (String(r[6]) === 'evidence-set-aside') {
			const aside = documents?.setAside.get(row.vault_path);
			row.reason = aside?.reason ?? 'evidence-unchecked';
			if (aside) row.evidence_target = aside.target;
		}
		return row;
	});
}

/**
 * Ask the host whether each link's evidence document exists (rule 7).
 *
 * Only links that pass every index rule are checked: a link already excluded
 * for another reason keeps that reason, and one reason per link is the
 * contract of the exclusions table. Each answer that is not `present` sets the
 * link aside:
 *
 *   - `missing`: the host looked and the document is not there.
 *   - `unknown`: the host could not tell (still loading, a lookup failed, or
 *     no way to resolve names). NOT counted, because counting would state
 *     coverage nobody confirmed, and NOT reported as missing, because nobody
 *     confirmed that either.
 *   - a web address: not checked and not set aside; it counts as it always
 *     has (see `webAddressEvidence`).
 *
 * `readObject`, when given, re-reads a would-be `missing` link's note from
 * disk; a different value there is judged instead, and an unreadable note
 * makes the answer `unknown`.
 *
 * Run this BEFORE the other queries, against the same index, and pass the
 * result to each of them.
 */
export async function checkEvidenceDocuments(
	dbLike: Tier2DbLike,
	resolve: EvidenceDocumentResolver,
	readObject?: JunctionObjectReader,
	ontologyId?: string,
	control?: string,
): Promise<EvidenceDocumentCheck> {
	const db = asTier2Db(dbLike);
	const rows = await db.exec({
		sql: `
			SELECT j.vault_path, j.object,
				CASE WHEN $ontology IS NOT NULL AND NOT EXISTS (
					SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie AND c.ontology_id = $ontology
				) THEN (SELECT json_group_array(c.ontology_id) FROM framework_entries c WHERE c.curie = j.subject_curie)
				END AS outside_frameworks
			FROM junction_notes_with_freshness j
			WHERE ${VALID_JUNCTION_CONDITIONS}
				AND ($control IS NULL OR j.subject_curie = $control)
				AND j.subject_curie IS NOT NULL
				AND j.subject_curie <> ''
				AND EXISTS (SELECT 1 FROM framework_entries c WHERE c.curie = j.subject_curie)
			ORDER BY j.vault_path
		`,
		bind: { $predicate: CANONICAL_EVIDENCE_PREDICATE, $control: control ?? null, $set_aside: '[]', $ontology: ontologyId ?? null },
		rowMode: 'array',
		returnValue: 'resultRows',
	});

	const setAside = new Map<string, SetAsideEvidenceLink>();
	const webSites = new Map<string, string | null>();
	const outsideVault: string[] = [];
	const correctedObjects = new Map<string, string>();
	const outsideFramework = new Map<string, number>();
	let lookedUp = 0;
	for (const r of rows) {
		const vaultPath = String(r[0]);
		const object = typeof r[1] === 'string' ? r[1] : '';
		let verdict = await judgeEvidenceObject(object, vaultPath, resolve);
		if (verdict.lookedUp) lookedUp += 1;

		// Cache lag is not absence. The index copy of `object` can trail the note
		// (a rename that rewrote the link, not yet re-indexed), so a `missing`
		// answer is confirmed against the note on disk before it is believed.
		// Asked only for would-be `missing` links, so the cost stays small.
		if (verdict.entry?.reason === 'evidence-missing' && readObject) {
			let onDisk: string | null;
			try {
				onDisk = await readObject(vaultPath);
			} catch {
				onDisk = null;
			}
			if (onDisk === null) {
				verdict = { lookedUp: true, entry: { ...verdict.entry, reason: 'evidence-unchecked' } };
			} else if (onDisk !== object) {
				correctedObjects.set(vaultPath, onDisk);
				verdict = await judgeEvidenceObject(onDisk, vaultPath, resolve);
			}
		}
		if (verdict.entry) {
			setAside.set(vaultPath, { vault_path: vaultPath, ...verdict.entry });
		} else {
			if (typeof r[2] === 'string') {
				for (const id of JSON.parse(r[2]) as string[]) outsideFramework.set(id, (outsideFramework.get(id) ?? 0) + 1);
			}
			if (verdict.webSite !== undefined) webSites.set(vaultPath, verdict.webSite);
			else if (!verdict.lookedUp && typeof r[2] !== 'string') outsideVault.push(vaultPath);
		}
	}
	return { setAside, lookedUp, webSites, outsideVault, outsideFramework, correctedObjects };
}

export function allDocumentChecksFailed(documents: EvidenceDocumentCheck): boolean {
	const unconfirmed = [...documents.setAside.values()].filter(l => l.reason === 'evidence-unchecked').length;
	return documents.lookedUp > 0 && unconfirmed >= documents.lookedUp;
}

/** The freshness view compares stored text strictly against whole UTC seconds.
 * A literal Z matches that second; a fractional suffix sorts before Z. Only
 * schedule a wake-up here. SQLite still decides the verdict on every read. */
function nextBoundary(timestamp: string, days: number, now: number): number | null {
	if (!timestamp) return null;
	const second = `${timestamp.slice(0, 19)}Z`;
	const change = Date.parse(second) + days * 86_400_000 + (timestamp < second ? 0 : 1000);
	return change > now ? change : null;
}

/** Link details for one control. The report owns eligibility and exclusion
 * priority; the detail query only adds the fields recorded on each link. */
export async function evidenceForControl(
	dbLike: Tier2DbLike, control: string, resolve: EvidenceDocumentResolver, readObject?: JunctionObjectReader,
) {
	const db = asTier2Db(dbLike);
	const concepts = await db.exec({
		sql: 'SELECT ontology_id FROM framework_entries WHERE curie = $control', bind: { $control: control },
		rowMode: 'array', returnValue: 'resultRows',
	});
	if (!concepts.length) return null;
	const ontology = String(concepts[0][0]);
	const documents = await checkEvidenceDocuments(db, resolve, readObject, ontology, control);
	const now = Date.now();
	const [summary] = await evidenceCoverageByConcept(db, ontology, documents, control);
	const excluded = await diagnoseExcludedJunctions(db, documents, control);
	const reasons = new Map(excluded.map(link => [link.vault_path, link]));
	const rows = await db.exec({
		sql: `SELECT vault_path, object, coverage, status, reviewer, review_date, expires_at,
			CASE WHEN ${BASELINE_GAP} THEN j.subject_baseline END
			FROM junction_notes_with_freshness j WHERE subject_curie = $control ORDER BY vault_path`,
		bind: { $control: control }, rowMode: 'array', returnValue: 'resultRows',
	});
	let nextCheck = Infinity;
	const links = rows.map(row => {
		const [path, object, coverage, status, reviewer, reviewDate, expiry] = row.map(value => typeof value === 'string' ? value : '');
		for (const boundary of [nextBoundary(expiry, 0, now), nextBoundary(reviewDate, EVIDENCE_REVIEW_DAYS, now)]) {
			if (boundary !== null) nextCheck = Math.min(nextCheck, boundary);
		}
		const exclusion = reasons.get(path);
		return { path, object: documents.correctedObjects?.get(path) ?? object, coverage, status, reviewer, reviewDate, expiry,
			reason: exclusion?.reason ?? null, expected: exclusion?.evidence_target,
			baseline: row[7] as BaselineGap | null, outsideVault: documents.outsideVault?.includes(path) ?? false };
	}).sort((a, b) => Number(!!a.reason) - Number(!!b.reason));
	// A projection or clock boundary between reads must not produce a contradictory answer.
	if (!summary || links.length !== summary.valid_count + excluded.length) throw new Error('Coverage changed during refresh');
	const unbaselined = links.filter(link => !link.reason && link.baseline).length;
	return { summary, links, unbaselined, nextCheck: Number.isFinite(nextCheck) ? nextCheck : null };
}

/** One link's evidence value, judged. `entry` is null when it counts. */
interface EvidenceVerdict {
	lookedUp: boolean;
	entry: Omit<SetAsideEvidenceLink, 'vault_path'> | null;
	webSite?: string | null;
}

/** External locations such as obsidian://, file:// and mailto: still count without a lookup, but are not web links. */
function webAddressEvidence(location: string): EvidenceVerdict {
	const verdict: EvidenceVerdict = { lookedUp: false, entry: null };
	if (!/^https?:\/\//i.test(location)) return verdict;
	// Reports may be shared separately from the vault. Keep login details,
	// private paths and tokens in the link note, even if parsing fails.
	try {
		verdict.webSite = new URL(location).hostname || null;
	} catch {
		verdict.webSite = null;
	}
	return verdict;
}

async function judgeEvidenceObject(
	object: string,
	vaultPath: string,
	resolve: EvidenceDocumentResolver,
): Promise<EvidenceVerdict> {
	const target = parseEvidenceTarget(object);
	if (target.kind === 'external') return webAddressEvidence(target.location);
	if (target.kind === 'empty') return { lookedUp: false, entry: { reason: 'evidence-missing', target: object.trim() } };
	let state: Awaited<ReturnType<EvidenceDocumentResolver>>;
	try {
		state = await resolve(target.linkpath, vaultPath);
	} catch {
		state = 'unknown';
	}
	if (state === 'present') return { lookedUp: true, entry: null };
	return {
		lookedUp: true,
		entry: { reason: state === 'missing' ? 'evidence-missing' : 'evidence-unchecked', target: target.linkpath },
	};
}

/**
 * Superseded controls that attestations still point at, each with the successor
 * candidates the vault asserts.
 *
 * Derived FROM the exclusion diagnosis rather than from a parallel query, so
 * the count in this table and the rows in "links that did not count" can never
 * describe different populations. That is the same discipline as
 * `VALID_JUNCTION_CONDITIONS`: one definition, many readers.
 *
 * The walk is memoised per distinct subject CURIE. Ten attestations against one
 * withdrawn control are one closure call, not ten.
 *
 * @param excluded already-diagnosed rows, when the caller has them. Omitted, the
 *   diagnosis is run here.
 */
export async function listSupersededSubjects(
	dbLike: Tier2DbLike,
	excluded?: ExcludedJunction[],
): Promise<SupersededSubject[]> {
	const db = asTier2Db(dbLike);
	const rows = (excluded ?? await diagnoseExcludedJunctions(db)).filter(
		(row) => row.reason === 'subject-superseded' && row.subject_curie !== null,
	);
	if (rows.length === 0) return [];

	const grouped = new Map<string, string[]>();
	for (const row of rows) {
		const curie = row.subject_curie as string;
		const paths = grouped.get(curie);
		if (paths) paths.push(row.vault_path);
		else grouped.set(curie, [row.vault_path]);
	}

	const out: SupersededSubject[] = [];
	for (const [subjectCurie, paths] of [...grouped.entries()].sort((a, b) =>
		a[0].localeCompare(b[0]),
	)) {
		// Forward-only by construction: the effective-edge traversal stores the
		// inverse of each row under the inverse predicate, so filtering on
		// `superseded_by` walks old -> new and never new -> old.
		const reached = await closureFromConcept(
			db,
			subjectCurie,
			'superseded_by',
			SUCCESSOR_WALK_MAX_DEPTH,
		);
		const looked: SupersededSubject['successors'] = [];
		for (const entry of reached) {
			looked.push({
				curie: entry.target_curie,
				depth: entry.shortest_depth,
				...(await lookupConcept(db, entry.target_curie)),
			});
		}
		const successors = looked
			.sort((a, b) => a.depth - b.depth || a.curie.localeCompare(b.curie));

		out.push({
			subject_curie: subjectCurie,
			attestation_count: paths.length,
			attestation_paths: [...paths].sort((a, b) => a.localeCompare(b)),
			successors,
		});
	}
	return out;
}

/**
 * Title and path for one CURIE, or nulls when it is not imported here.
 *
 * Nulls mean "not in this vault", never "does not exist": the lineage edge that
 * named it is an assertion in its own right and is reported either way.
 */
async function lookupConcept(db: Tier2Db, curie: string): Promise<{ title: string | null; vault_path: string | null }> {
	const rows = await db.exec({
		sql: `
			SELECT title, vault_path
			FROM concepts
			WHERE curie = $curie
			ORDER BY ontology_id
			LIMIT 1
		`,
		bind: { $curie: curie },
		rowMode: 'array',
		returnValue: 'resultRows',
	});

	if (rows.length === 0) return { title: null, vault_path: null };
	const title = rows[0][0];
	const path = rows[0][1];
	return {
		title: title === null || title === undefined ? null : String(title),
		vault_path: path === null || path === undefined ? null : String(path),
	};
}
