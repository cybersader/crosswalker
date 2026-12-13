---
title: "Ch 47 deliverable D: Evidence held elsewhere, models and report behavior"
description: "What a coverage report can say about an approved web link, who should check it and how three record designs handle replacement, loss of access, offline use and expiry."
tags: [research, deliverable, evidence, grc, continuous-assurance, interoperability, ch-47, deliverable-d]
date: 2026-12-12
sidebar:
  label: "Ch 47d: Models and report behavior"
  order: -20261212.4
---

# Evidence held elsewhere: what can the report count?

## Executive summary

**Today, stop counting a web address alone. Keep the approval visible.** For a control whose only evidence is an approved SharePoint link, say: **“No valid evidence counted. The link is approved, but there is no recorded check of the external document. Ask the reviewer to confirm the version. Fully covered: 0 of 1.”** This is a proposed policy change. [The current report counts 1 of 1 without looking][web]. The lower number would describe a change in reporting, not a newly failed control.

Monday's reviewer saw one version. Tuesday's replacement can have the same address. On Wednesday, two offline readers with identical files must get the same answer whether or not the page actually changed. **Report what was observed, when and for how long the reviewer accepts it.** Never say the page is unchanged now. Checking that a local note points to the page proves even less about the page.

| Where to keep the check | Cost to start | Cost to keep current | What readers gain or lose |
|---|---|---|---|
| Inside each control's link | Lowest for one person | High with sharing | One file to read, but a missed update leaves one control counting a withdrawn document. |
| **One separate note per check** | Moderate: teach readers to match notes | One write per check, more files | Several controls can use one observation without sharing approval. Old readers need an upgrade. |
| Reference an outside assessment | Low to cite, high to interpret | Depends on each format and access | Preserves the original assessment. A reference alone cannot support an offline count. |

The main risk of separate notes is an incomplete local history: a missing Tuesday failure could leave Monday looking good. Short deadlines limit that exposure; they cannot prove every update arrived. If checks are rarely shared or repeated, the simpler single-file design may be enough.

**Decisions for the owner**

1. **Web links now:** exclude unchecked external links with a visible explanation, rather than preserve totals that imply the document was found. Do this independently of the other decisions.
2. **Who checks:** let a person or an outside tool record results. Keep credentials and scheduling outside Crosswalker. This works with the plugin closed but leaves delivery failures with the person or tool responsible.
3. **What to store:** pilot separate, dated check notes and keep approval on each link. Accept more files in exchange for one shared check and independent decisions. Keep private addresses out of shared copies.
4. **When to count:** allow a dated, matching check offline only within an explicit time limit, not indefinitely or only while online. Suspend credit on a later inconclusive attempt; require fresh human approval after a known change, removal or failed test. This can temporarily undercount during an outage.

## What the current contracts actually say

This answers questions 3, 4, 6 and 7 of the [12 December 2026 brief][brief]. Repository observations below refer to [Crosswalker revision 02e732a6][tree]. The proposed rules, examples, costs and report wording are design analysis, not implemented behavior, field observations or vendor promises. Times and identifiers are synthetic. External specifications are cited where used; uncertain assumptions appear at the end.

- **Claim.** A [junction note](/concepts/terminology/#evidence-link) is one Markdown file for one judgment. Read it as *control has evidence document*. The [rollout decision, 21 August 2026, §4.3](/agent-context/zz-log/2026-08-21-org-rollout-readiness-synthesis/) requires both ends to resolve. Earlier [April design sketches, “The proposed 13-field junction note schema”](/agent-context/zz-log/2026-04-10-evidence-link-edge-model-synthesis/) are not the current field contract. Use [relationship semantics, “What travels with the claim”](/concepts/relationship-semantics/) and [Tier 1 schema 1.10.0][junction]. A [crosswalk](/concepts/terminology/#crosswalk) between frameworks never transfers approval.
- **Count.** [The SQL query][counts] starts with all indexed concepts in the chosen framework. It joins `subject_curie` to `curie`, requires exactly `has_evidence`, `approved` and `full` or `partial`, and excludes disqualified links. One qualifying full wins; partial links never add up to full. No qualifying link leaves the control in the denominator. [The freshness view][fresh] checks past `expires_at`, review older than 180 days and changed comparable control fingerprints, in that order. Missing dates or a missing comparison alone do not disqualify. [The summary and link diagnostics][diag] count different things: controls in the selection versus links across the index.
- **Two different ends.** [Re-attestation, 27 August 2026, §§3 and 5](/agent-context/zz-log/2026-08-27-release-change-is-reattestation-synthesis/) puts the before-state on the claim. The actual [approval helper][approval] pairs the **control's** identifier with `review_cid`, not the earlier sketch's `cid`. It does not identify the document. [The projector][project] stores `object_curie` but [the document query][web] reads `object`, not `object_curie`. A document identifier by itself changes no count today.
- **Document check.** [The parser and resolver][parse] treat a bare or Markdown-linked web address as external; the scheme test is broader than HTTP(S). `[[...]]` is parsed as a vault target first, even with URL-like text inside. [The link builder][builder] emits a vault wikilink, not a native web-link workflow. The examples use direct producer-written addresses. [The check][web] queries only otherwise eligible links, re-reads would-be missing targets when possible, excludes missing and unknown vault files separately, and returns no exclusion for external targets. It does not inspect file content. This code supersedes the broader warning in [Evidence coverage and review, “What this does not tell you”](/concepts/evidence-coverage-and-review/).
- **Stub versus address.** The [Challenge 45 pilot, 19 August 2026, §6][stub] proposed a stub (a small local pointer), with `access_status: verified` meaning a reviewer could open the remote item **then**. A present stub satisfies today's vault lookup even if the remote item has disappeared. Neither its presence nor that free-standing field compares versions. An approved local statement may itself be the evidence; if the claim really concerns the remote page, declare that explicitly. Do not inspect prose for URLs, assume every stub is independent evidence, or encourage users to create empty files to restore a score.

## Minimum facts, not a copy of the evidence

**Proposal.** Separate source (what to look for), observation (what one check found) and review (why that observation supports this control). A [CURIE](/concepts/terminology/#curie) is a compact identifier such as `ev:Q7`. A locator is where to look, not an identifier. A fingerprint is a repeatable calculation over specified content, not a judgment about it. “Required” below means needed for this proposed external count or, for an unsuccessful attempt, to explain that attempt. Incomplete records remain readable. It does not change what [today's schema][junction] requires.

| Owner and question | Required | May be unknown or private | Derive rather than store twice |
|---|---|---|---|
| Source custodian: which item? | Stable, scoped source key (`object_curie` on the link), kind, and a way for an authorized checker to retrieve it. Keep the source system and the binding from key to item in the custodian's records. | Public locator, provider-native ID, actual query, tenant name. A local key alone cannot prove remote continuity. No reliable binding means no “same item” claim. | Display name and clickable location when allowed. Never derive identity from title, URL, path or a hash of a guessable address. |
| Checker: what attempt? | Unique attempt ID, source key, checker or accountable role, method and version, intended scope, attempt time, outcome and safe reason for failure. Identify the check being repeated, not merely the server. | Result time, item, version and contents when access failed. The tool writing the note need not be the checker. | Last attempt for that source, check and scope, including unsuccessful attempts. |
| Checker: what was observed? | On success: observation time, actual target and scope, applicable period or point in time, result and comparison basis. State whether the item was found, identity established, version compared or a criterion evaluated. Record the criterion and its version for a content verdict. | Byte fingerprint if a trustworthy immutable revision exists, revision if exact content can be compared, source expiry if none supplied. Neither comparison basis known means presence only. A failed test can have a fully known target. | Last retrieval, last completed evaluation and last **passing** check separately. A successful retrieval with a failing result advances the first, not the last. Never use the note modification date. |
| Reviewer: what does it support? | Link identity, control, evidence identity, scope, extent, approval, accountable reviewer, approval time, exact accepted observation and evidence version, and a finite acceptance window. For recurring checks give a maximum observation age or next due time. | Control baseline if unavailable, optional notes and confidence. A reviewer may be a permitted role. A missing human decision cannot be inferred from good data. | Eligibility at report time, remaining time, version mismatch, overdue check and coverage total. A control baseline gap stays visible independently. |
| Producer: where did the record come from? | Existing `_crosswalker.spec_version`, `source_ref`, `produced_at` for each managed note. | `producer`, real `execution_id`, `import_set` if applicable. Never fabricate them to fill gaps. | Delivery lag when both observation and production times exist. It is not proof of timeliness or receipt by every reader. |

The provenance block (record of how the note arrived) follows [schema §§64–207][provenance] and [Emit valid notes, “Field notes”](/development/emit-tier-1/). `source_ref.source_hash` describes an import input, not necessarily the evidence; `produced_at` is not when an external test ran. `reviewed_against` stays on the control side. The proposed source facts can ride on each observation; no separate source registry in the vault is necessary.

### Apply the minimum to each kind

These are **synthetic acceptance cases**, not assertions about products. All inherit the table above. Each review is on 7 December 2026 after the observation, in UTC. The example deadlines express a reviewer's tolerance, not a universal standard. A different period, target or question needs a separate review. An observation can support only what it measured.

| Kind and source | Observation the producer must supply | What the human approves and what ends it | What may be missing without inventing it |
|---|---|---|---|
| Web policy, document custodian | At 09:00 read item Q7, revision 17, production scope, with the amendment clause present. | At 09:15 accept that clause for the production policy control. Recheck within 24 hours. Revision 18 needs review even at the same URL. | URL, raw text and digest if revision 17 reliably identifies the reviewed representation. |
| Change ticket, change desk | At 10:00 inspect ticket T4 revision 6, approval event and deployment D2 in the release window. | At 10:10 accept the authorization for D2 through 31 December. Reopening, reversal or a different deployment defeats that claim. | Comments and personal details. A ticket number without the decision and deployment cannot establish authorization. |
| Live configuration or query, system operator | At 11:00 evaluate query Q2 version 3 over inventory I8, including the actual population and exceptions. | At 11:05 accept the scoped snapshot for one hour. A changed inventory or incomplete query invalidates the comparison. | Raw rows and credentials. Unknown population cannot support a claim about all accounts. |
| Test result, test runner | At 12:00 report run R9, rule version 4, target build B3, completed scope and pass or fail. | At 12:05 accept B3 until 13:00. Deploying B4 invalidates reliance on B3 even if the R9 file is byte-identical. | Log body. Unknown build means no claim about the deployed build. |
| Log extract, log custodian | At 13:00 identify stream L2, filter version, window 11:00–12:00, completeness, extract revision and result. | At 13:05 accept only that interval through the review deadline. Late events or a missing partition reopen it. | Raw events. Zero matching events is not a pass without completeness. |
| Attestation, issuing system | At 14:00 record issuer, statement ID and revision, subject, assertion, period and what verification was actually done. | At 14:05 accept the assertion for that subject, no later than issuer expiry or withdrawal. | Signature if the claim does not require one. Unknown issuer authority cannot support an issuer-specific claim. |
| Continuous signal, monitoring operator | At 15:00 supply stream S2, rule and population versions, expected intervals, covered interval and any gaps or failures. | At 15:05 accept the measured interval only. If the 16:00 result is due and missing, say “Update overdue”, not “Still passing”. | Raw samples if the summary identifies completeness and exceptions. A later green point cannot fill a missing hour. |

Changing the tested system matters only if that dependency is recorded and the change reaches the vault. Otherwise say “Last tested on B3”, not “Production still passes”. This is the evidence-side counterpart of the [undetected dependency case in the re-attestation decision, §8](/agent-context/zz-log/2026-08-27-release-change-is-reattestation-synthesis/). Start with exact snapshots. Do not silently extend a human decision to future test runs, changing windows or changed targets. Automated acceptance of a series under a reviewed rule would be a separate policy decision.

### Four outcomes that must not collapse into one

| Reader sees | Required evidence for saying it | Consequence and recovery |
|---|---|---|
| Never checked here | No attempt recorded in the available history. A referenced but absent record is instead “Check record unavailable”. | No credit. Record or obtain a check. Do not claim nobody ever checked elsewhere. |
| Could not check | A dated attempt ended without a reliable answer: denied, unavailable, incomplete or ambiguous. | Suspend credit. Show last success separately; restore access or complete the check. Opening a report offline is **not** an attempt. |
| Not found | An authorized lookup with complete visibility established absence for the correct item and scope, or the custodian confirmed removal. | No credit. Confirm restoration or replace the evidence and review again. Do not infer permanence from one response. |
| Checked and failed | An identified test actually ran on the intended item and scope and its criterion failed. | No credit. Show the failed criterion, investigate, retest and review. This is a result, not a transport error or necessarily failure of the entire control. |

A changed revision is **different**, not necessarily bad. A found page with unknown revision is **not comparable**, not a pass. Expiry and silence after a deadline are derived from time, not fabricated attempts. A denial can be disguised as absence: [IETF RFC 9110, June 2022, §§15.5.4–5](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.4) permits a server to conceal a forbidden resource with 404. These examples do not assert any specific SharePoint behavior.

### What can leave the private system?

Use a random, non-descriptive alias such as `ev:Q7` in `object_curie` and, if needed, `object: "urn:example:evidence:Q7"` as a non-secret reference. This is illustrative, not a resolver protocol. Use the same alias in observation provenance. An authorized person resolves it privately. No shared credentials, signed download links, private hostnames, raw error responses, query text or copies by default. A hash can reveal equality or permit guesses. Omit it when sensitive; use a safe revision token or decline a comparison. If even the association, role, date, scope or verdict is restricted, omit the record from the shared vault and mark the report's scope incomplete, or keep the report private. An alias is not access control.

Redact **before writing**: [the builder][mint] can incorporate source paths into names and IDs, [the report][render] can echo targets and link paths, and [SQLite][sql] stores notes and review fields. Check history, sync, diagnostics and exports too. [Run history and audit packages, “Create a package” and “What this does not prove”](/features/run-history-and-packages/) explains why a selected folder can include attachments and why a signature proves neither truth nor trusted time. Do not repurpose a [run receipt or package inventory, Gate 3 §§2–3, 10 December 2026](/agent-context/zz-log/2026-12-10-v0-1-8-audit-trail-gate-3-ratification/) as an observation or approval.

## Who checks is independent of where the result lives

These are operating choices, not existing connectors. A collector is a tool that gathers observations. “Offline” assumes a local copy of the relevant files; mobile means a design can use plain files, not that mobile execution was tested. [Producing vaults outside Obsidian, §§1–3](/concepts/producing-vaults-outside-obsidian/) establishes the independent-producer boundary; the [roadmap, “Formats / Acquire” and “Community”](/reference/roadmap/) leaves remote acquisition and further mobile work open.

| Arrangement | Initiation, access, writing and failure owner | Offline, mobile, plugin closed | Portability, privacy, maintenance and repeated checks |
|---|---|---|---|
| Record assertions only | Reviewer asks a custodian, who checks with their own access. Reviewer transcribes the attributed result and follows up if absent. | Read and write plain text anywhere. No new remote knowledge offline; nothing depends on the plugin running. | Lowest code cost. Any writer can conform. Easy to minimize disclosure, easy to omit failures or copy stale values. Repeat work by hand unless sharing one check. |
| Outside collectors emit notes | Operator starts or schedules a tool outside the plugin, controls access and owns failed jobs and delivery. Tool writes results, including failures, never approvals. | Collector can run independently; a phone or offline desktop reads the last delivered files. No guarantee that a disconnected vault has them. | Portable if independent writers validate the same fields. Credentials stay outside; sanitize exports. Operator maintains provider integration. One retrieval per identical check and scope, not per control. |
| Plugin connectors | User requests a check while open. Connector uses individually authorized access, writes observations and reports failure. User restores access; maintainers own provider errors. | No new checks while closed or disconnected. Mobile authentication and host support need separate proof. | Saved facts can be portable; live-only answers cannot. Most maintenance for a small team. Access handling, provider changes and repeated requests per device. Batch by scope, never by URL alone. |
| **Hybrid: outside access, local interpretation** | Person or collector checks and writes once. Reviewer accepts a particular result per control. Crosswalker validates files, compares and reports gaps on demand. Operator owns delivery, reviewer owns judgment, plugin owns diagnostics. | A solo user can write both notes manually. A collector can continue while closed. All readers can inspect dated files offline without a service. | Same contract for hand and tool, no privileged writer. Moderate validation and conflict handling. Share the observation across controls, never the approval. No plugin polling, credentials or provider SDKs. |

For example, one identical check used by 30 controls needs one retrieval and 30 separate decisions. At 24 attempts per day, copying every result onto every link takes up to 720 link updates; a shared history needs 24 new records. This is arithmetic for a hypothetical workload, not a benchmark. Checks with different access boundaries, populations, rules or periods are not identical. A failed writer may be unable to write even its failure: an overdue deadline is the fallback, not proof of why delivery stopped.

## Three record designs

### Shared contract and example

All examples are complete YAML frontmatter for **alternative** vaults, not instructions to install all three. They use 7 December 2026 (Monday). Assume one indexed control `demo:AC-2`, an approved production policy at revision `r17` and a matching control baseline where shown. `policy-clause-v1` means the checker reads the identified revision and verifies that the production account review clause is present. This test is narrower than deciding the policy fully supports AC-2. The reviewer makes that decision separately.

| Existing field or block used below | Writer, meaning and intentional omissions |
|---|---|
| `kind`, `curie` | Producer selects `junction-note` and mints the link ID once. Preserve on update; never recompute from the address. |
| `subject`, `subject_curie`, `predicate` | Producer records clickable control, its stable ID and `has_evidence`. Identity, not displayed text, joins the report. |
| `object`, `object_curie` | Custodian supplies the permitted locator and stable evidence key. These identify the evidence, **not** the check or assessment. Preserve the ID across a verified move, not a replacement. |
| `status`, `coverage`, `scope`, `reviewer`, `review_date`, `expires_at` | Human decision, extent, applicability, accountable role, approval instant and link deadline. Required here by proposed policy for a count, not newly required of all existing junctions. `notes`, `confidence` and `tags` are unnecessary for this example. |
| `reviewed_against` | Existing optional control baseline. Example 1 shows the pair with a synthetic fingerprint. Omitted in 2 and 3 to exhibit the existing baseline warning; no invented hashes or `review_groups`. |
| `_crosswalker` | Each writer records the unchanged contract URI, origin and production time. These direct producers need no recipe, ownership stamp or execution receipt. |

**Compatibility trap.** [The junction definition][junction] has `additionalProperties: true`. None of the new **top-level junction** keys below is rejected by today's schema, even with malformed contents. In contrast, new keys *inside* `_crosswalker` or `reviewed_against` would fail. [The projector][project] does not index those new keys. An old reader could validate the junction and still count an unchecked URL. An optional strict definition for a formerly free key can itself reject previously valid data. Use a separately versioned, opt-in validation profile (extra rules for participating records) and collision checks, not a claim that every optional addition is automatically compatible. See [Schema evolution, “Rules for changing a contract”](/development/schema-evolution/).

**Proposed common review fields.** `reviewed_observation` names exactly what the human saw; `reviewed_revision` pins the evidence version independently of the control; `check_max_age_hours` limits how old a confirming observation may be. Store the accepted source, scope and criterion with that observation. Compare them with the current link and later checks. If the source cannot provide a reliable revision, use the same explicit comparison basis on both sides, for example a SHA-256 digest of exact exported bytes with the export method identified. Never compare unrelated encodings, infer identity from equal bytes, or call a changed representation a failed content test. A check with no usable comparison basis can inform a reviewer but cannot renew credit.

### Model 1: keep attempts inside the junction

```yaml
---
kind: junction-note
curie: link:Q7-AC2
subject: "[[Controls/AC-2]]"
subject_curie: demo:AC-2
predicate: has_evidence
object: "https://example.org/policies/accounts"
object_curie: ev:Q7
status: approved
coverage: full
scope: production
reviewer: policy-review
review_date: "2026-12-07T09:15:00Z"
expires_at: "2026-12-31T00:00:00Z"
reviewed_against:
  curie: demo:AC-2
  review_cid: sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
reviewed_observation: obs:Q7-01
reviewed_revision: r17
check_max_age_hours: 24
evidence_checks:
  - observation_id: obs:Q7-01
    source: ev:Q7
    evidence_kind: document
    scope: production
    method: policy-clause-v1
    checker: document-custodian
    attempted_at: "2026-12-07T08:59:00Z"
    observed_at: "2026-12-07T09:00:00Z"
    revision: r17
    result: passed
_crosswalker:
  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"
  source_ref: {file: review-register.csv}
  produced_at: "2026-12-07T09:16:00Z"
---
```

**Delta.** Only the three common review keys and `evidence_checks` are new junction properties. Every property inside that new list is new in this location. `observation_id` distinguishes retries; `source` prevents an edit to `object_curie` from moving old checks; `evidence_kind`, `scope` and `method` say what was checked; `checker` says by whom; `attempted_at` and `observed_at` separate effort from knowledge; `revision` and `result` say which version and what happened. The custodian appends attempts. For denial, set `result: unavailable`, add `reason: access-denied` and omit unknown revision and observation time. For other kinds add only applicable `target_revision`, `period_start`, `period_end`, `complete`, `valid_until` or `fingerprint` as defined by the minimum table. These are proposed fields, not existing enums. No duplicate last-success field.

**Lifetime.** A single-file reader has both the judgment and retained history. An index rebuild can expand the list; no history belongs only in SQLite. Updating a snapshot in place instead loses the last success on denial and can erase a failure. Appending avoids that loss but creates a growing nested list, not flat [Bases](/concepts/metadata-ecosystem/) rows ([April design, “Flat YAML”](/agent-context/zz-log/2026-04-10-evidence-link-edge-model-synthesis/)). Every collector must merge with human edits on every affected note. Refuse changed files and conflicting duplicates rather than overwrite. An old reader ignores the list and can still report full after a recorded failure.

### Model 2: one sibling observation per attempt

Keep the junction. The human writes the review keys. The checker writes a separate Markdown note, referenced by ID, not a new `object` replacing the policy.

```yaml
---
kind: junction-note
curie: link:Q7-AC2
subject: "[[Controls/AC-2]]"
subject_curie: demo:AC-2
predicate: has_evidence
object: "https://example.org/policies/accounts"
object_curie: ev:Q7
status: approved
coverage: full
scope: production
reviewer: policy-review
review_date: "2026-12-07T09:15:00Z"
expires_at: "2026-12-31T00:00:00Z"
reviewed_observation: obs:Q7-01
reviewed_revision: r17
check_max_age_hours: 24
_crosswalker:
  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"
  source_ref: {file: review-register.csv}
  produced_at: "2026-12-07T09:16:00Z"
---
```

```yaml
---
kind: evidence-observation
observation_id: obs:Q7-01
source: ev:Q7
evidence_kind: document
scope: production
method: policy-clause-v1
checker: document-custodian
attempted_at: "2026-12-07T08:59:00Z"
observed_at: "2026-12-07T09:00:00Z"
revision: r17
result: passed
_crosswalker:
  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"
  source_ref: {curie: ev:Q7}
  produced_at: "2026-12-07T09:01:00Z"
---
```

**Delta.** Only the three common review keys are new on the junction. The sibling reuses `_crosswalker` unchanged, introduces `kind: evidence-observation` and promotes the exact attempt fields from model 1 to top-level properties. The source key joins all checks; the approval points to one check, **not** whichever happened to be latest. There is no control, coverage, reviewer, approval or duplicate address on the sibling. Its `scope` is what was measured, not what was approved. Another control may set a shorter time limit on its own junction.

**Real contract cost.** The sibling is valid YAML but **not valid Tier 1 today**. It deliberately uses `observation_id`, not `curie`. [Unknown kinds fall through to the concept branch][dispatch], which requires `curie`; [the old projector][kind] would try to [insert a concept and error][concept]. Simply adding `curie` would make an old index treat observations as concepts, corrupting framework lists or totals. Reserve a new dispatch case for the previously invalid combination (new kind, `observation_id`, no `curie`), excluding it from concept fallback. Preserve previously valid concept-shaped lookalikes and diagnose collisions. Only keep the shown `$id` if compatibility is proved; otherwise version the URI. Ship readers, validators, discovery exclusions and rebuild support **before** enabling writers. Do not mix old report writers with new records.

**Lifetime.** Append one note per attempt, with no edits to the junction. Replay of an identical ID and payload is a no-op; divergent payloads for one ID are a conflict. A correction gets a new ID and identifies the superseded attempt; do not silently discard a negative result. Preserve the approved record and intervening material outcomes. Rebuild a separate observation index from the files, not a history in the database. A missing approved record, an ambiguous match or conflicting history suspends credit. No sequence of local files proves that an unseen latest file was delivered.

### Model 3: point to an external assessment result

This alternative assumes an organization already keeps assessments. The link cites an exact observation in an exact edition, not a changing “latest” URL. The policy is still the evidence object.

```yaml
---
kind: junction-note
curie: link:Q7-AC2
subject: "[[Controls/AC-2]]"
subject_curie: demo:AC-2
predicate: has_evidence
object: "https://example.org/policies/accounts"
object_curie: ev:Q7
status: approved
coverage: full
scope: production
reviewer: policy-review
review_date: "2026-12-07T09:15:00Z"
expires_at: "2026-12-31T00:00:00Z"
reviewed_observation: "2b3080de-7d13-407a-a0ec-e91c8e466801"
reviewed_revision: r17
check_max_age_hours: 24
assessment_ref:
  format: oscal-assessment-results-1.1.3
  locator: "urn:example:assessment:A7"
  document_uuid: "95482ed4-dab8-4b71-8042-66d930d61e75"
  result_uuid: "47cb0228-5cdc-4c52-8047-85bdca41dcbc"
  digest: sha256-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
_crosswalker:
  spec_version: "https://crosswalker.dev/spec/tier1.schema.json"
  source_ref: {file: review-register.csv}
  produced_at: "2026-12-07T09:16:00Z"
---
```

**Delta.** The three common review keys plus `assessment_ref` are new junction properties. The reviewer records the selected observation's UUID (unique identifier) rather than a local CURIE. Within the new reference, `format` selects a reader; `locator` identifies the permitted retrieval route; `document_uuid`, `result_uuid` and `reviewed_observation` select the document, result and observation; `digest` pins the exact assessment bytes, **not** the web page. The synthetic digest illustrates syntax, not an actual assessment. The external assessor owns collection times, checker, scope, method, result and history. No local copy of those fields is implied.

**Specification versus interpretation.** In [NIST OSCAL Assessment Results 1.1.3, released JSON Schema][oscal], definitions `oscal-ar-oscal-ar:assessment-results` and `oscal-ar-oscal-ar:result` require their own `uuid`. A result need not have `observations`. Under `results[].observations[]`, `oscal-ar-oscal-assessment-common:observation` requires `uuid`, `description`, `methods` and `collected`; `origins`, `subjects`, `expires` and `relevant-evidence` are optional. An entry in `relevant-evidence` requires `description`, not `href`. Thus a conforming observation alone need not identify Q7, r17, a checker or a passing criterion. A documented source-specific mapping or human confirmation is needed; never parse “pass” out of prose. This is not the [April System Security Plan export sketch](/agent-context/zz-log/2026-04-10-evidence-link-edge-model-synthesis/#oscal-round-trip-viability) or today's [Mapping Collection export](/reference/roadmap/).

**Lifetime.** The citation survives edits and index rebuilds, not the unavailable result. A pure pointer always gets zero in the offline report. If permitted, retain the selected assessment export as a local input, verify the pin and extract the required facts at rebuild. For this variant require the reviewer to select the edition explicitly and the provider to supply a complete through-date and any subsequent withdrawals; no polling. A newer assessment does not replace the reviewed reference. A supplied adverse update must block the old claim, not disappear because it has a new UUID. Keeping a durable local series of such updates needs an additional selection and history mechanism, effectively model 2 if reduced to observations. Older readers ignore the citation. This is useful as an **input** to model 2, not a prerequisite for manual evidence.

## Comparison and recommendation

These are relative engineering estimates. Commitments follow [the six project commitments][commitments] and [the reporting decision, 21 August 2026, §§2–4](/agent-context/zz-log/2026-08-21-evidence-closeout/). The [artifact tests](/concepts/artifact-roles-and-authority/#what-is-not-a-root-artifact) ask whether a new noun has independent identity, lifecycle, authority and consumers, and whether an existing role already accounts for it.

| Test | 1. Inside junction | 2. Sibling observation | 3. Assessment reference |
|---|---|---|---|
| Cost now | Low for hand entry, moderate for validated list edits and reporting | Moderate: new member rule, dispatch, indexing, joins, conflict checks and writer rollout | Low for citation alone, high for useful counts: format validation, matching, retention and adverse updates |
| Maintenance | High when collectors and reviewers edit the same files | Moderate: retention, delivery gaps, duplicate IDs and file volume | High per format, version and provider convention |
| What the shape rules out without migration | One authoritative shared event and independent retention | Guaranteed receipt, authenticated history or unlimited high-rate raw samples | Reproducible offline inspection of a remote-only target; arbitrary sources without a suitable result |
| What can wait | Shared extraction until reuse appears | Source catalog, compact storage, recurring-rule approval and format adapters | Additional formats, live lookup and full round trip |
| 1. Schema governs independent producers | Extra validation profile needed | Publish member contract and review profile first | Native schema plus local binding and eligibility rules required |
| 2. Closed layout grammar | Same note | Another ordinary note, no new layout mechanism | Reference is data, not a retrieval instruction in the layout |
| 3. TypeScript plugin | Local parser and comparison | Local reader and matching, no collector runtime | Keep conversion external or support a bounded local reader |
| 4. Rebuildable SQLite index | Expand attempts on rebuild | Index observations separately, then select one outcome per link | Rebuild citations only unless input is retained |
| 5. Portable recipes | No executable query in recipe | Independent writers emit records; no engine-specific recipe | Keep provider mapping outside portable recipes |
| 6. Bases for existing notes | Link visible, nested history poor | Links and checks separately listable; SQL computes gaps | Link visible, assessment internals not native rows |
| Independent identity? | Attempt ID local to a list | Yes, each observation can be cited independently | External result has identity, local pointer does not add one |
| Independent lifecycle? | No, tied to link edits and deletion | Yes, collected and retained independently of approval | External publisher's lifecycle, pointer follows review |
| Independent authority? | Checker asserts a fact within the link, not a new decision | Yes for what the checker reported, never for coverage or objective truth | External assessor owns results; local citation only identifies them |
| Independent consumers? | Mainly the link's reviewer and report | Yes, several reviewers, reports and exporters can reuse a check | External consumers may exist; local reference serves the junction |
| New root artifact? | No, embedded facts | No. The tests justify a separately addressable **member assertion** of a [Knowledge Set](/concepts/artifact-roles-and-authority/#knowledge-set-what-is-asserted), not a new family | No, retain the external format and a reference, not a new Crosswalker envelope |

**Recommend model 2 with hybrid ownership.** Separate writes are the decisive advantage: a tool can report denial once without editing 30 human judgments. A solo reviewer can still write two plain files. Start with a small set of versioned documents and a clearly scoped check; do not turn individual telemetry samples into vault notes. For frequent signals keep source data outside and record bounded summaries that preserve gaps, failures and interval coverage. No hosted service, new recipe mechanism, scanner, trusted clock, federation or [deferred companion plugin](/reference/roadmap/) is needed.

**Main risk and reversal test.** Missing, reordered or edited files can hide contrary information. Require an explicit deadline, show the last observed and last attempted times, and show “History incomplete” for known holes. Where the provider has sequence numbers or a through-date, retain them and refuse a known gap. If completeness is required and cannot be established, do not count. Plain files cannot prove non-deletion or distinguish two identical local copies with different unseen histories. If a pilot with two independent writers, delayed delivery and a discarded index cannot reproduce the same explanations from the same files, do not enable counts. Prefer model 1 if real usage is one-off, unshared and mostly manual with no concurrent writer. Prefer model 3 if existing assessments consistently supply version, scope, negative updates and deadlines, and readers can retain or reliably receive them but are prohibited from writing separate summaries. If neither is possible, keep reference-only reporting.

### Proposed reporting rule for every model

1. Preserve the [existing claim filters][counts] and [exclusion priorities][diag]. For an external claim additionally require a real, dated decision and the exact approved observation. A newer check cannot supply an old review. Reject future, malformed or contradictory times; compare instants in UTC at one report time. Keep the current missing-control-baseline warning. Never use an evidence check to repair a changed control.
2. Resolve the accepted observation by unique identity and match source, measured scope, method and reviewed version. Compare later outcomes for that same check, including denials and known withdrawals, not just the most recent green row. A source-level removal applies across its checks. Different audiences or unrelated tests cannot clear or veto one another by URL. An edited binding, changed scope or changed criterion needs review. An unrelated human prose edit does not. Preserve `status` as the historical decision even when credit is suspended.
3. Order by recorded effective check time, not sync order. Use the source's order where available and reject contradictory ties. A later denial suspends credit until a comparable successful check. A known change, confirmed removal, withdrawal or failed criterion since approval requires a new human decision even after a later pass. Never fall back to an older pass merely because a newer failure aged out. Flag missing or conflicting records rather than guessing. This assumes trusted local writers, not tamper resistance.
4. Use the earliest applicable limit: the link deadline, current review-age rule, source validity end, end of the permitted observation age or next required delivery. The proposed observation window is half-open: at 09:00 Tuesday a 24-hour observation from 09:00 Monday is due. A matching recheck can refresh only the observation clock, never the review clock. Require known scope and completeness for interval claims. Missing a scheduled check means overdue, not failed. Do not start a check during report generation.
5. Reduce to **one** eligibility decision per junction before counting controls. Feed the same result to totals, exclusions and baseline warnings. Preserve one primary reason plus independent dated details. Keep the report a disposable snapshot with generation time, index status, policy version and relevant check times. A saved report is not the place to correct a claim. [Current report rendering][render] and [report command][command] are the integration points.

## What a reader would see for the SharePoint link

One control, one otherwise qualifying approved `full` link, no other evidence. Totals below mean **fully covered controls out of one**; partial is always zero. A zero leaves one control under **No valid evidence**. This is not a compliance grade. The words after the count are proposed reader-facing explanations and actions.

### Before new records exist, for all three designs

| Event | Current code, assuming the approval stays in place | Immediate policy proposed here |
|---|---|---|
| Monday, reviewer approves the web link | Fully covered, 1/1. No external check is displayed. | **No valid evidence, 0/1.** Approved link, no recorded check of the external document. Ask the reviewer to confirm the version. |
| Tuesday, replacement at the same address | Fully covered, 1/1. Replacement is invisible. | **No valid evidence, 0/1.** No version check is available. Review the document at its source. |
| Wednesday, offline | Fully covered, 1/1. No request is made. | **No valid evidence, 0/1.** External document not checked here. Obtain confirmation when connected. |
| Denial, removal or failed content test known only outside the vault, each separately | Fully covered, 1/1 in each case. There is no such input to the query. | **No valid evidence, 0/1** in each case. No check recorded. Ask the custodian; do not claim to know which event occurred. |
| Link judgment has expired | No valid evidence, 0/1, expired. | **No valid evidence, 0/1.** Approval expired. Review the document and renew the decision if appropriate. |

A person can reconcile the gap manually today or, where permitted, link and separately review an actual local copy. Changing a note to “approved” again or recording a check in free text would not qualify a bare URL under the immediate policy. No new field is required to exclude it.

### With the proposed models

Monday's observation is at 09:00, approval at 09:15, replacement Tuesday at 08:00, offline report Wednesday at 10:00. The 24-hour check limit is illustrative. The replacement is unknowable until recorded. The offline branches distinguish what arrived. Denial, removal, failed content and expired judgment are **independent alternatives**, not consequences inferred from one another.

| Event | Model 1: attempts on the link | Model 2: shared check note |
|---|---|---|
| Monday, approval plus matching check | **Fully covered, 1/1.** Link records revision 17 checked Monday 09:00. Recheck by Tuesday 09:00. | **Fully covered, 1/1.** Approved against check Q7-01, revision 17, Monday 09:00. Recheck by Tuesday 09:00. |
| Tuesday 08:05, replacement not yet observed | **Fully covered, 1/1.** Last checked Monday 09:00, not checked live. Confirm before the deadline. | **Fully covered, 1/1.** Last recorded check Monday 09:00. Obtain the next check by Tuesday 09:00. |
| Tuesday 08:15, revision 18 observed and delivered | **No valid evidence, 0/1.** This link records revision 18, not the approved 17. Review the replacement. | **No valid evidence, 0/1.** Shared check found revision 18. Review it for this control. |
| Wednesday offline, replacement recorded locally | **No valid evidence, 0/1.** Revision changed Tuesday. Reopen the policy before approving again. | **No valid evidence, 0/1.** Last check found a replacement. Review revision 18 when available. |
| Wednesday offline, only Monday arrived | **No valid evidence, 0/1.** Check overdue since Tuesday 09:00. Obtain a fresh check for this link. | **No valid evidence, 0/1.** No update received by Tuesday 09:00. Ask the checker for the missing result. |
| Access denied before deadline | **No valid evidence, 0/1.** Access denied. Last success Monday 09:00. Restore access and retry. | **No valid evidence, 0/1.** Custodian could not check. Ask for another check; removal is not confirmed. |
| Removal confirmed | **No valid evidence, 0/1.** The custodian confirmed removal. Replace the evidence and review again. | **No valid evidence, 0/1.** The shared item was removed. Choose and review a replacement. |
| Content check ran and failed | **No valid evidence, 0/1.** The required account review clause was not found. Investigate and review again. | **No valid evidence, 0/1.** The clause check failed. Obtain a corrected policy, retest and review. |
| Judgment expired despite a fresh check | **No valid evidence, 0/1.** Approval expired. Ask the reviewer to renew it. | **No valid evidence, 0/1.** The check is current but this approval expired. Review this link again. |

**Model 3 differs on availability.** The second column below is the reference-only design; the last shows what changes if an authorized, pinned assessment and applicable updates are actually supplied locally. These are alternatives, not two totals to combine.

| Event | Model 3: citation only | Model 3: qualifying assessment available |
|---|---|---|
| Monday, approval | **No valid evidence, 0/1.** Assessment cited but unavailable. Supply the selected result. | **Fully covered, 1/1.** Assessment confirms revision 17 Monday 09:00. Obtain the next result by Tuesday 09:00. |
| Tuesday, replacement unseen | **No valid evidence, 0/1.** No assessment available. Obtain the result. | **Fully covered, 1/1** before the deadline. Last assessed Monday 09:00. Check for an update. |
| Tuesday, replacement reported | **No valid evidence, 0/1.** Citation alone cannot compare versions. Supply the updated assessment. | **No valid evidence, 0/1.** Assessment reports revision 18. Review the replacement. |
| Wednesday offline | **No valid evidence, 0/1.** Referenced result unavailable. Obtain an authorized copy. | **No valid evidence, 0/1.** If Tuesday arrived: “Revision changed. Review the replacement.” If not: “Monday's assessment is overdue. Obtain a newer result.” |
| Access denied | **No valid evidence, 0/1.** No check available. Ask the assessor for the result. | **No valid evidence, 0/1.** Assessor reports access denied. Restore access and repeat the check. |
| Confirmed removal | **No valid evidence, 0/1.** No result available. Request confirmation. | **No valid evidence, 0/1.** Assessor confirms removal. Review replacement evidence. |
| Failed criterion | **No valid evidence, 0/1.** No result available. Request the test outcome. | **No valid evidence, 0/1.** Assessment reports a failed clause check. Investigate, retest and review. |
| Expired judgment | **No valid evidence, 0/1.** Approval expired. Obtain the result and review again. | **No valid evidence, 0/1.** Approval expired. Review again even if the assessment is recent. |

**Offline counterexample.** Disconnect Monday at 10:00, before any adverse update. With a qualifying local observation in any model: **“Fully covered, 1/1. Based on revision 17 checked Monday 09:00. Not checked live. Recheck by Tuesday 09:00.”** The same applies Wednesday if an independently reviewed replacement and timely check have arrived. A disconnected reader cannot assert that no newer check exists.

## Upgrade impact and safe sequence

1. **Report policy first, no note rewrite.** Add a distinct external-unchecked reason, safe target label and next action at [the existing external decision][web]. Apply it to unverified external schemes, not just HTTP(S), and distinguish unsupported addresses from missing vault files. Do not reuse the vault-loading warning. [The command][command] compares `evidence-unchecked` counts with **vault** lookups; adding external rows to that count could suppress a mixed report even when a local file was confirmed. Preserve refusal when every attempted vault lookup is genuinely unconfirmed. A web-only report has zero vault lookups and should be written with an explicit gap. Keep failures to refresh the index separate from missing observations.
2. **Explain the change at the top of the regenerated report.** Example: “1 control previously counted only an unchecked web link. The approval is still saved. The report now requires a recorded external check.” Compute this by comparing both policies on the **same** selected controls, not by subtracting excluded links or claiming to know yesterday's total. A second valid full link keeps full coverage; a remaining partial changes full to partial. Label vault-wide diagnostics separately. Keep existing snapshot dates visible. Never reveal the URL in an exclusion message.
3. **Inventory with consent.** Leave ordinary vault-file checks alone. Offer review of known stubs, direct addresses, wrapped URLs and private locators. A legacy stub pointing elsewhere is not automatically recognizable, so totals may still include it until classified. For a declared external claim, apply the external rule even if a local pointer exists. Preserve existing link IDs and ownership, never infer an external ID or a past version from an address, and never turn an old approval into a new observation. Follow [Import ownership and refresh, “Choose which notes to update”](/concepts/import-ownership-and-refresh/) and [the editor's preservation boundary][edit].
4. **Readers before writers.** Publish explicit validation and failure examples, update projectors, index version, migrations, report and editor together, and provide equivalent command-line behavior or a [tracked gap](/reference/ui-cli-parity/). Guard edits to identity, scope, extent and dates: require explicit review for material changes, preserve unrelated properties and prose, and block unsupported rewrites. Manual alteration of authoritative files can still rewrite history. Maintain prior-format reading for at least one minor release and writing until there is a transition path. Ask before destructive changes. These are [policy requirements, not automatically enforced guarantees](/development/schema-evolution/). Old reports may overcount; an old projector seeing model 2 may refuse to refresh. Use one upgraded report writer during transition.
5. **Prove the boundary before promotion.** Proposed acceptance cases: independently hand-written and tool-written records give identical counts after clearing SQLite; duplicate replay is harmless; conflicts, delayed failures, missing pins and overdue checks do not revive credit; mixed local and external cases preserve the all-unknown guard; a stub is not treated as a remote check; a control change invalidates an otherwise good document; two controls sharing a check keep separate approvals. Test an older reader explicitly. These are proposed tests, not results.

## Assumptions the other investigations could overturn

- **A, kinds and checks:** A provider revision may not cover what the reviewer saw, especially linked or dynamically generated content. If no comparable representation exists, restrict the claim to a dated human observation, not continued sameness. A single maximum age may be insufficient for interval evidence; require completeness and separate deadlines where needed.
- **B, standards:** The narrow OSCAL field check above establishes optionality, not interoperability. A standard profile that reliably binds source identity, measured version, scope, adverse updates and a retained result could make the assessment-first alternative cheaper. No claim here that such a profile does or does not exist.
- **C, practice:** Sharing, delivery order, availability of negative results and permission to retain summaries are assumptions, not observed prevalence. If tools emit only successes, absence must age out, not reassure. If customers cannot retain even an opaque relationship, no shared-vault design here can produce that coverage legitimately.

## Related

- [Artifact roles and authority](/concepts/artifact-roles-and-authority/), [machine contracts and carrier rules][contracts] and [the schema walkthrough](/agent-context/v0-1-schema-spec/)
- [Why plain files matter](/concepts/what-makes-crosswalker-unique/), [system architecture](/concepts/system-architecture/) and [evidence coverage and review](/concepts/evidence-coverage-and-review/)

[brief]: https://github.com/cybersader/Crosswalker/blob/3ddb33ace7bde9091399f1a9c42c6a1bfd1fa2ea/docs/src/content/docs/agent-context/zz-challenges/47-evidence-beyond-vault-files.mdx
[tree]: https://github.com/cybersader/Crosswalker/tree/02e732a6af4cb9568625a2836a6aac546bba8c8f
[commitments]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/.claude/CLAUDE.md#v01-architectural-commitments-settled-2026-05-04
[contracts]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/spec/README.md#contract-and-artifact-boundaries
[junction]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/spec/tier1.schema.json#L241-L309
[provenance]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/spec/tier1.schema.json#L64-L207
[dispatch]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/spec/tier1.schema.json#L433-L471
[stub]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/docs/src/content/docs/agent-context/zz-research/2026-08-19-challenge-45-org-rollout-readiness.md#L232-L256
[web]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/evidence-coverage.ts#L556-L660
[counts]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/evidence-coverage.ts#L280-L376
[diag]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/evidence-coverage.ts#L396-L554
[parse]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/evidence-documents.ts#L52-L149
[sql]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/schema.sql#L109-L145
[fresh]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/schema.sql#L178-L231
[kind]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/projector.ts#L336-L390
[concept]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/projector.ts#L691-L696
[project]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/tier2/projector.ts#L732-L799
[mint]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-link.ts#L225-L277
[approval]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-link.ts#L338-L374
[builder]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-link.ts#L385-L424
[edit]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-link-modal.ts#L169-L200
[render]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-report.ts#L70-L204
[command]: https://github.com/cybersader/Crosswalker/blob/02e732a6af4cb9568625a2836a6aac546bba8c8f/src/views/evidence-report-command.ts#L127-L168
[oscal]: https://github.com/usnistgov/OSCAL/releases/download/v1.1.3/oscal_assessment-results_schema.json
