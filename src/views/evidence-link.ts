/**
 * evidence-link.ts — build one evidence-link junction note.
 *
 * Pure: takes the chosen control and evidence plus the reviewer's answers, and
 * returns a path and Markdown. No vault access, so the contract below is
 * unit-testable.
 *
 * WHY THIS EXISTS AS A COMMAND
 *
 * Before this, an evidence link could only be created by bulk import or by
 * hand-writing frontmatter, and the published example had `subject` and
 * `object` inverted. Hand-authoring against a wrong example produces links that
 * look right and count for nothing. Encoding the contract in a command makes
 * the correct shape the default path rather than something a user has to know:
 *
 *   - `subject` is always the CONTROL, `object` always the EVIDENCE
 *   - `predicate` is always `has_evidence` and is never asked about
 *   - `subject_curie` is copied from the control note, so the link survives a
 *     rename of that note
 *
 * A user cannot get the direction wrong here, because the modal asks for "the
 * control" and "the evidence" rather than for a subject and an object.
 */

import { CANONICAL_EVIDENCE_PREDICATE } from '../tier2/evidence-coverage';
import { buildProvenance } from '../generation/provenance';
import { sha256Hex } from '../generation/hash';
import type { ImportSetReference } from '../generation/import-set';
import type { ReviewGroupCids } from '../generation/hash';
import { normalizeFolderSetting } from '../settings/folder-settings';
import type { EvidenceDocumentState } from '../tier2/evidence-documents';

/** Callout titles for an evidence document that was not there at writing time. */
export const EVIDENCE_NOT_FOUND_TITLE = 'Evidence document not found';
export const EVIDENCE_NOT_CONFIRMED_TITLE = 'Evidence document not confirmed';
/** Callout title for the always-true coverage and review note on every evidence link. */
export const EVIDENCE_LINK_GUIDANCE_TITLE = 'How coverage is checked';

/** How much of the control this evidence covers. */
export type EvidenceCoverage = 'full' | 'partial' | 'none';

/** Review state. Only `approved` links count toward coverage. */
export type EvidenceStatus = 'proposed' | 'in_review' | 'approved';

export interface EvidenceLinkInput {
	/** Vault path of the control note. */
	controlPath: string;
	/** The control's stable identifier, read from its frontmatter. */
	controlCurie: string | null;
	/**
	 * The control's review-normalized content fingerprint
	 * (`_crosswalker.review_cid`), read from its frontmatter at approval time.
	 *
	 * Null when the control carries none — a producer that did not compute one,
	 * or a hand-written control note. Null is NOT a claim that the control is
	 * unchanged; the link is written without a baseline and reported as such.
	 */
	controlReviewCid?: string | null;
	/** Optional recipe-driven explanation hashes from the control provenance. */
	controlReviewGroups?: ReviewGroupCids | null;
	/** Vault path of the evidence document. */
	evidencePath: string;
	/**
	 * Whether that document was found when the link was written, by the same
	 * rules the coverage report uses. Omitted means not asked, and the note says
	 * nothing about it.
	 */
	evidenceDocument?: EvidenceDocumentState;
	coverage: EvidenceCoverage;
	status: EvidenceStatus;
	/** Optional free text describing what part of the control is covered. */
	scope?: string;
	reviewer?: string;
	/** ISO date (YYYY-MM-DD) recorded as the review date. */
	reviewDate?: string;
	/** Expiry date readable by `src/tier2/evidence-dates.ts` (for example YYYY-MM-DD). */
	expiresAt?: string;
	/** Folder that holds junction notes. */
	folder: string;
	/** Optional: the vault file the evidence came from, for provenance. */
	sourceFile?: string;
	/** Optional: the import set this link belongs to, when created inside one. */
	importSet?: ImportSetReference;
	/**
	 * AM-30 (2026-08-31). The identity this junction ALREADY carries, read off the
	 * note being updated.
	 *
	 * A junction's curie is minted once, at creation, and after that it is a
	 * recorded fact about the note - not something to recompute. Recomputing it is
	 * what made a moved evidence file mint a second junction for the same real
	 * pair: the inputs changed, so the "same" identity came out different, and
	 * every coverage tally counted the pair twice. When this is supplied the
	 * builder writes it back unchanged; only a genuinely new link mints.
	 */
	curie?: string;
	/** Plugin version stamped into provenance; defaults when a caller omits it. */
	pluginVersion?: string;
}

export interface EvidenceLinkNote {
	path: string;
	markdown: string;
}

/** Filename-safe form of a vault path's basename. */
function basename(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	return name.endsWith('.md') ? name.slice(0, -3) : name;
}

/** Strip characters that are illegal in a filename on any supported platform. */
function fileSafe(value: string): string {
	return value.replace(/[\\/:*?"<>|#^[\]]/g, '-').trim();
}

/**
 * Curie-safe form of a name. Stricter than `fileSafe`: the Tier 1 CURIE grammar
 * allows only `[A-Za-z0-9._\-()/]` in a local part, so spaces (common in
 * evidence document names) must collapse rather than pass through.
 */
function curieSafe(value: string): string {
	return value.replace(/[^A-Za-z0-9._\-()]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Emit a nested plain object as indented YAML lines. Deliberately minimal: the
 * provenance block is machine-built from known-safe values, so this handles
 * objects, arrays of scalars, strings, numbers and booleans, and nothing else.
 */
function yamlBlock(value: Record<string, unknown>, depth: number): string[] {
	const pad = '  '.repeat(depth);
	const out: string[] = [];
	for (const [key, v] of Object.entries(value)) {
		if (v === undefined || v === null) continue;
		if (Array.isArray(v)) {
			out.push(`${pad}${key}:`);
			for (const item of v) out.push(`${pad}  - ${yamlString(String(item))}`);
		} else if (typeof v === 'object') {
			out.push(`${pad}${key}:`);
			out.push(...yamlBlock(v as Record<string, unknown>, depth + 1));
		} else if (typeof v === 'string') {
			out.push(`${pad}${key}: ${yamlString(v)}`);
		} else {
			out.push(`${pad}${key}: ${String(v)}`);
		}
	}
	return out;
}

/** Quote a YAML scalar, escaping quotes, backslashes, line breaks, and control chars. */
function yamlString(value: string): string {
	return JSON.stringify(value).replace(
		/[\u007f-\u009f\u2028\u2029]/g,
		(ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
}

/**
 * AM-22 (2026-08-31). WHICH PAIR THIS IS, as one canonical string.
 *
 * The subject side is the control's own recorded `curie` - a FACT the control
 * carries - and never its file name. Until this amendment both the path and the
 * curie of a junction were functions of `basename()`, which is identity derived
 * from address: the exact rule this whole arc exists to forbid, sitting inside
 * the door built to enforce it.
 *
 * Failure mode prevented (the case release isolation exists to support): two
 * releases of one framework coexist as two import sets, so
 * `Frameworks/NIST-r4/AC-2.md` and `Frameworks/NIST-r5/AC-2.md` are different
 * controls with one basename. Linking the same evidence to r5 produced r4's
 * identity, passed the "is this the same link" door, and REPLACED r4's link in
 * full - its approval, reviewer, review date, `reviewed_against` baseline and
 * the reviewer's own prose - while the notice said the link had been updated.
 * Undetectable afterwards, because the identifier never changed, so there was no
 * duplicate for anything to report.
 *
 * The evidence side stays PATH-based, deliberately and permanently: evidence is
 * a user's own document, not a Crosswalker artifact, so it carries no curie and
 * its vault path is the only identity it has. That is a considered exception,
 * not an oversight - the rule is "never infer an identity from an address for a
 * thing that HAS one".
 *
 * The two halves are field-tagged and NUL-separated so no two different pairs
 * can produce one key by shifting the boundary between them.
 */
function evidenceLinkPairKey(
	controlCurie: string | null | undefined,
	controlPath: string,
	evidencePath: string,
): string {
	const curie = typeof controlCurie === 'string' ? controlCurie.trim() : '';
	// A control with no curie was never imported by Crosswalker, so its path is
	// the only identity IT has either. Tagged distinctly so a path can never be
	// mistaken for a curie.
	const subject = curie ? `curie ${curie}` : `path ${controlPath}`;
	return `evidence-link/v2 ${subject} evidence ${evidencePath}`;
}

/**
 * A short, stable, injective-by-construction tag for one pair.
 *
 * Closes the second head of the same defect: `fileSafe` and `curieSafe` collapse
 * DIFFERENT character sets, so `AC 2.md` and `AC-2.md` produced two files with
 * one curie. Two notes holding one identity is a permanent `Ambiguous identity`
 * collision that fails EVERY later import in the vault, from a window a user
 * cannot connect to imports at all. The hash is taken over the exact pair key,
 * before any sanitiser touches it, so no sanitiser can merge two pairs again.
 */
function evidenceLinkPairHash(
	controlCurie: string | null | undefined,
	controlPath: string,
	evidencePath: string,
): string {
	return sha256Hex(evidenceLinkPairKey(controlCurie, controlPath, evidencePath)).slice(0, 10);
}

/**
 * Deterministic path for one control/evidence pair, so linking the same pair
 * twice updates one note rather than producing a near-duplicate that would be
 * counted twice in any tally of links.
 *
 * The human-readable half stays basename-shaped, because a person opening the
 * junction folder has to be able to tell what these notes are. The pair hash is
 * appended so the ADDRESS is injective too: without it, two controls sharing a
 * basename want one file, and the second link is a refusal the user can do
 * nothing about. The address is still not an identity - `evidenceLinkCurie` is -
 * this only stops two identities from wanting one address.
 */
export function evidenceLinkPath(
	folder: string,
	controlCurie: string | null | undefined,
	controlPath: string,
	evidencePath: string,
): string {
	const name = fileSafe(`${basename(controlPath)}--has_evidence--${basename(evidencePath)}`);
	// AM-57 (2026-09-04). The folder is a settings value a person typed, and this
	// is where it becomes a vault path. Failure mode prevented: a trailing
	// separator composed `Evidence/Junctions//X.md`, and the occupant check the
	// caller makes before creating the note is a direct key lookup in the file
	// map, so it answered null on a path the map does not hold and the address
	// refusal that stops a junction landing on somebody else's note could not
	// fire. Normalized here as well as at the accessor because this function is
	// the composition itself and takes a folder from any caller.
	return joinInFolder(folder, `${name}-${evidenceLinkPairHash(controlCurie, controlPath, evidencePath)}.md`);
}

/**
 * MINT a stable identity for one control/evidence pair. Called ONCE, when the
 * caller has established that no junction for this pair exists yet.
 *
 * Required: projection REJECTS a junction note with no `curie`, so a link
 * without one is written to the vault, looks correct, and never reaches any
 * report.
 *
 * AM-22. Derived from the control's own curie plus the evidence's vault path,
 * ended with the pair hash. The readable head is a courtesy; the hash is what
 * makes the identity injective, so no sanitiser and no two frameworks sharing a
 * file name can make two different links answer to one name.
 *
 * AM-30 (2026-08-31). THIS IS A MINT, NEVER A LOOKUP KEY. A path may seed a mint;
 * it may never be needed again after it. The evidence half is a vault path, and
 * a user moving that file changes what this function returns - so using it to ask
 * "does a junction for this pair exist" answered NO for a junction that plainly
 * did, and a second note was written for the same real pair, double-counted by
 * every coverage tally. That question is now answered by reading the junctions
 * themselves (`namesThisPair` in the modal); this function is consulted only when
 * that answer is "none", and the result is then recorded on the note forever.
 */
export function evidenceLinkCurie(
	controlCurie: string | null | undefined,
	controlPath: string,
	evidencePath: string,
): string {
	const curie = typeof controlCurie === 'string' ? controlCurie.trim() : '';
	const subject = curieSafe(curie || controlPath);
	// The `.md` is noise in a readable label; the HASH is taken over the exact
	// path above, so nothing about the identity depends on this trimming.
	const evidence = curieSafe(evidencePath.replace(/\.md$/i, ''));
	const hash = evidenceLinkPairHash(controlCurie, controlPath, evidencePath);
	return `cwk:${subject}--has_evidence--${evidence}-${hash}`;
}

/**
 * AM-22. The identity links written BEFORE this amendment carry.
 *
 * An existing vault's junction notes are stamped with the basename-derived
 * curie, and a scheme change that cannot recognise the old form does not fix
 * anything: it manufactures a second link for every pair a user re-links, which
 * is double-counted by every coverage tally.
 *
 * AM-30 (2026-08-31). It is no longer a LOOKUP KEY. Recomputing any of these
 * forms to search by is the defect; the update path now asks the junction notes
 * which pair they record, which recognises every era including the oldest links
 * that carry no provenance block at all. Kept as the record of what pre-AM-22
 * vaults carry - frozen, emitting exactly what the pre-AM-22 builder emitted.
 */
export function legacyEvidenceLinkCurie(controlPath: string, evidencePath: string): string {
	const local = curieSafe(`${basename(controlPath)}--has_evidence--${basename(evidencePath)}`);
	return `cwk:${local}`;
}

/**
 * AM-22. Where links written before this amendment SIT.
 *
 * AM-30 (2026-08-31). No longer consulted. It existed because the identity index
 * admits only notes carrying a `_crosswalker` block, and the very oldest links
 * carry none, so one known former address was probed to find them. The pair
 * lookup replaced it and covers those notes directly, by what they record rather
 * than by where they sit. Frozen alongside `legacyEvidenceLinkCurie` as a record
 * of where pre-AM-22 links were written.
 */
export function legacyEvidenceLinkPath(folder: string, controlPath: string, evidencePath: string): string {
	const name = fileSafe(`${basename(controlPath)}--has_evidence--${basename(evidencePath)}`);
	// AM-57. The same composition, so the frozen legacy address is computed the
	// same way the current one is and a probe cannot miss on a spelling.
	return joinInFolder(folder, `${name}.md`);
}

/**
 * S11 (2026-09-04). One file name inside one configured folder, where "the vault
 * root" is a folder a person can legitimately choose.
 *
 * Failure mode prevented: `${folder}/${name}` with an empty folder composes
 * `/X.md`, and a leading separator is a key the vault's file map does not hold.
 * The occupant check answers null on it, so the address refusal that stops a
 * junction landing on somebody else's note cannot fire - the exact defect AM-57
 * closed for the trailing-separator spelling, reached from the other end now that
 * an empty folder means the root instead of meaning "use the default".
 *
 * S15 (2026-09-04). Exported, and it is THE composition for a configured folder
 * plus a file name - not one of two. `evidenceReportPath` carried its own
 * spelling (`${folder}/${name}` through the host's `normalizePath`) for the same
 * settings field this one composes; two composition rules for one setting agree
 * only until one of them is touched, and the failure they produce is a note
 * written at a path the occupant check cannot look up.
 */
export function joinInFolder(folder: string, fileName: string): string {
	const normalized = normalizeFolderSetting(folder);
	return normalized === '' ? fileName : `${normalized}/${fileName}`;
}

/**
 * The `reviewed_against` block for one approval, or null when there is nothing
 * honest to record.
 *
 * ONE helper, used by every stamping path (the link modal, any future
 * approve/re-approve command, and bulk import), so no path can quietly skip it
 * and no path can invent its own rule about half-records.
 *
 * A record carrying only one of the two sub-fields is a HALF-FACT, and
 * half-facts are how "not recorded" becomes "not true": a fingerprint with no
 * curie cannot say which subject it was taken from after a rename, and a curie
 * with no fingerprint cannot be compared to anything. Both or neither.
 *
 * Absence is a named, reported state (`unrecorded`), never an assertion that
 * the subject changed and never a silent exemption from checking. See the Ch 43
 * re-attestation contract §2, and `project_cache_lag_is_not_absence` — three
 * bugs in one week from reading "not recorded" as "not true".
 */
export interface ReviewedAgainst {
	curie: string;
	review_cid: string;
	/** Optional for legacy producers; all three or none. */
	review_groups?: ReviewGroupCids;
}

export function reviewedAgainstFor(
	subjectCurie: string | null | undefined,
	subjectReviewCid: string | null | undefined,
	subjectReviewGroups?: ReviewGroupCids | null,
): ReviewedAgainst | null {
	if (!subjectCurie || !subjectReviewCid) return null;
	return {
		curie: subjectCurie,
		review_cid: subjectReviewCid,
		...(subjectReviewGroups ? { review_groups: { ...subjectReviewGroups } } : {}),
	};
}

/**
 * Build the junction note.
 *
 * `subject_curie` is omitted rather than guessed when the control note has no
 * identifier. A fabricated identifier would match nothing and be reported as an
 * unresolvable link, which is a confusing way to say "this note was never
 * imported by Crosswalker" — the honest omission produces the clearer
 * `no-subject-identity` diagnosis instead.
 */
export function buildEvidenceLink(input: EvidenceLinkInput): EvidenceLinkNote {
	const control = basename(input.controlPath);
	const evidence = basename(input.evidencePath);
	const reviewedAgainst = reviewedAgainstFor(
		input.controlCurie,
		input.controlReviewCid,
		input.controlReviewGroups,
	);

	const lines: string[] = ['---'];
	// AM-30. The recorded identity wins. A mint happens only when the caller
	// established that no junction for this pair exists yet.
	lines.push(`curie: ${input.curie ?? evidenceLinkCurie(input.controlCurie, input.controlPath, input.evidencePath)}`);
	lines.push('kind: junction-note');
	lines.push(`title: ${yamlString(`${control} has evidence: ${evidence}`)}`);
	lines.push(`subject: ${yamlString(`[[${input.controlPath}|${control}]]`)}`);
	if (input.controlCurie) lines.push(`subject_curie: ${yamlString(input.controlCurie)}`);
	lines.push(`predicate: ${CANONICAL_EVIDENCE_PREDICATE}`);
	lines.push(`object: ${yamlString(`[[${input.evidencePath}|${evidence}]]`)}`);
	lines.push(`coverage: ${input.coverage}`);
	lines.push(`status: ${input.status}`);
	if (input.scope) lines.push(`scope: ${yamlString(input.scope)}`);
	if (input.reviewer) lines.push(`reviewer: ${yamlString(input.reviewer)}`);
	if (input.reviewDate) lines.push(`review_date: ${input.reviewDate}`);
	if (input.expiresAt) {
		lines.push(`expires_at: ${/^\d{4}-\d\d-\d\d$/.test(input.expiresAt) ? input.expiresAt : yamlString(input.expiresAt)}`);
	}
	// The review baseline: WHAT the approver read, so a later upstream edit to
	// the control can invalidate this claim instead of silently outliving it.
	// Only an approval records one; a proposed link has not been reviewed, so
	// there is nothing to record until the approving path stamps it.
	if (input.status === 'approved' && reviewedAgainst) {
		lines.push('reviewed_against:');
		lines.push(`  curie: ${yamlString(reviewedAgainst.curie)}`);
		lines.push(`  review_cid: ${reviewedAgainst.review_cid}`);
		if (reviewedAgainst.review_groups) {
			lines.push('  review_groups:');
			lines.push(`    wording: ${reviewedAgainst.review_groups.wording}`);
			lines.push(`    scope: ${reviewedAgainst.review_groups.scope}`);
			lines.push(`    housekeeping: ${reviewedAgainst.review_groups.housekeeping}`);
		}
	}
	lines.push('tags: [evidence/junction]');

	// A junction note WITHOUT `_crosswalker` is invisible to the whole product:
	// spec/tier1.schema.json requires the block on a junction note, and
	// src/tier2/projector.ts skips any note lacking it as "not produced by
	// Crosswalker". Until 2026-08-28 this builder emitted none, so every link
	// created through the modal was silently absent from coverage reports --
	// present in the vault, counted by nothing.
	//
	// It went unnoticed because the round-trip test that was written to prove the
	// loop closes injected `fm._crosswalker` by hand before projecting, so it
	// exercised a note shape the product never produces. A test that repairs its
	// own input cannot detect a missing output.
	const provenance = buildProvenance(
		{ sourceFile: input.sourceFile, importSet: input.importSet },
		input.pluginVersion ?? '0.0.0',
	);
	lines.push('_crosswalker:');
	for (const line of yamlBlock(provenance, 1)) lines.push(line);

	lines.push('---');
	lines.push('');
	lines.push(`# ${control} has evidence: ${evidence}`);
	lines.push('');
	lines.push(`Control: [[${input.controlPath}|${control}]]`);
	lines.push(`Evidence: [[${input.evidencePath}|${evidence}]]`);
	lines.push('');

	// Never stamp a static "Counted" or "Not yet counted" verdict into the note:
	// expiry, requirement changes, removed controls, missing documents and manual
	// edits all make a written verdict contradict the coverage report. State only
	// what stays true, point to the live views, and name the command that approves
	// while recording the reviewed control version.
	lines.push(
		`> [!note] ${EVIDENCE_LINK_GUIDANCE_TITLE}\n`
		+ '> This note records the link between the control and the evidence, not whether the link counts today. '
		+ 'To check live coverage, open the **Evidence for a control** view or run **Crosswalker: Evidence: create coverage report**.\n'
		+ '>\n'
		+ '> To review, approve, or update this link from here, open the note\'s menu or run **Crosswalker: Evidence: link evidence to a control**. '
		+ 'Approving through that command records the version of the control you reviewed, so Crosswalker can warn you if the control changes later.',
	);

	// The report does not count a link whose document is not in the vault. Say
	// so here, where the reader would otherwise be told the link counts.
	if (input.evidenceDocument === 'missing' || input.evidenceDocument === 'unknown') {
		if (lines[lines.length - 1] !== '') lines.push('');
		const missing = input.evidenceDocument === 'missing';
		lines.push(
			`> [!warning] ${missing ? EVIDENCE_NOT_FOUND_TITLE : EVIDENCE_NOT_CONFIRMED_TITLE}\n`
			+ (missing
				? `> No file was found at \`${input.evidencePath}\` when this link was saved. `
				: `> Crosswalker could not confirm a file at \`${input.evidencePath}\` when this link was saved. `)
			+ 'The coverage report will not count this link until that document is in the vault. '
			+ 'Add the document, or point this link at where it is now.',
		);
	}

	// Say what this note can and cannot do about upstream change, at the moment
	// the reader is looking at it. An approved link with no baseline still
	// counts; what it cannot do is notice that the control text moved under it.
	if (input.status === 'approved' && !reviewedAgainst) {
		// "Still counts" is true only when nothing else stops it counting: a
		// link to an absent document was just told it will not count.
		const absent = input.evidenceDocument === 'missing' || input.evidenceDocument === 'unknown';
		lines.push('');
		lines.push(
			'> [!warning] No review baseline\n'
			+ '> This control has no content fingerprint, so Crosswalker cannot tell you later if it changes. '
			+ (absent ? '' : 'This link still counts toward coverage. ')
			+ 'Re-import the control with a current version of Crosswalker, '
			+ 'then re-approve this link to record a baseline.',
		);
	}
	lines.push('');
	lines.push('## Notes');
	lines.push('');

	return {
		path: evidenceLinkPath(input.folder, input.controlCurie, input.controlPath, input.evidencePath),
		markdown: lines.join('\n'),
	};
}

/**
 * The unedited body written by versions before 0.1.12 (with static Counted /
 * Not yet counted boxes). Used only so saving an unedited older link through
 * the evidence window can replace the stale box with the current always-true
 * note, while still leaving any hand-edited body untouched.
 */
export function legacyEvidenceLinkBody(input: EvidenceLinkInput): string {
	const control = basename(input.controlPath);
	const evidence = basename(input.evidencePath);
	const reviewedAgainst = reviewedAgainstFor(
		input.controlCurie,
		input.controlReviewCid,
		input.controlReviewGroups,
	);
	const lines: string[] = [
		`# ${control} has evidence: ${evidence}`,
		'',
		`Control: [[${input.controlPath}|${control}]]`,
		`Evidence: [[${input.evidencePath}|${evidence}]]`,
		'',
	];
	if (input.status !== 'approved') {
		lines.push(
			`> [!warning] Not yet counted\n`
			+ `> This link is \`${input.status}\`. Only approved links count toward coverage. `
			+ `Change \`status\` to \`approved\` once it has been reviewed.`,
		);
	} else if (input.coverage === 'none') {
		lines.push(
			'> [!warning] Not counted\n'
			+ '> This link records that the evidence does NOT cover the control, so it does not count toward coverage.',
		);
	} else if (input.evidenceDocument !== 'missing' && input.evidenceDocument !== 'unknown') {
		lines.push(
			`> [!note] Counted\n`
			+ `> This link counts as \`${input.coverage}\` coverage of the control.`,
		);
	}
	if (input.evidenceDocument === 'missing' || input.evidenceDocument === 'unknown') {
		if (lines[lines.length - 1] !== '') lines.push('');
		const missing = input.evidenceDocument === 'missing';
		lines.push(
			`> [!warning] ${missing ? EVIDENCE_NOT_FOUND_TITLE : EVIDENCE_NOT_CONFIRMED_TITLE}\n`
			+ (missing
				? `> No file was found at \`${input.evidencePath}\` when this link was saved. `
				: `> Crosswalker could not confirm a file at \`${input.evidencePath}\` when this link was saved. `)
			+ 'The coverage report will not count this link until that document is in the vault. '
			+ 'Add the document, or point this link at where it is now.',
		);
	}
	if (input.status === 'approved' && !reviewedAgainst) {
		const absent = input.evidenceDocument === 'missing' || input.evidenceDocument === 'unknown';
		lines.push('');
		lines.push(
			'> [!warning] No review baseline\n'
			+ '> This control has no content fingerprint, so Crosswalker cannot tell you later if it changes. '
			+ (absent ? '' : 'This link still counts toward coverage. ')
			+ 'Re-import the control with a current version of Crosswalker, '
			+ 'then re-approve this link to record a baseline.',
		);
	}
	lines.push('');
	lines.push('## Notes');
	lines.push('');
	return lines.join('\n');
}
