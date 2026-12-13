---
title: "Ch 47 deliverable B: Standards and formats for evidence beyond vault files"
description: "One automated administrator MFA check traced through assessment reports, events, control catalogs, attestations and signatures. What survives exchange, which judgments do not travel and where the standards stop."
tags: [research, deliverable, evidence, continuous-assurance, interoperability, oscal, ocsf, attestation, ch-47, deliverable-b]
date: 2026-12-12
sidebar:
  label: "Ch 47b: Standards and formats"
  order: -20261212.2
---

## Executive summary

**Yes, there are standards for exchanging control evidence and assessment results. No, none examined defines the whole journey from a live system to an approved, still-current link in a personal vault.** The gap is not a shortage of ways to write down a pass. It is agreement about what was tested, what that test proves, who may rely on it and what invalidates it.

Imagine a program reports that all 12 administrator accounts in system X require multi-factor authentication (MFA, more than one factor to sign in). The program saves its answer at noon. A new administrator is exempted at 12:05. Even a perfectly signed, unaltered answer can now be the wrong answer to “Are all administrators protected?” Conversely, a new copy of the report at the old address need not be the copy anyone reviewed. These are different failures. [1–5, 17–20, 24–25]

- **For an assessment:** NIST's OSCAL records the plan, what was observed, by which tool, the supporting material, collection time, optional expiry, a separate conclusion about an objective, and follow-up on risks. The observation need not contain a verdict. The system security plan describes implementation instead. [2–6]
- **For a claim about evidence:** CycloneDX 1.7 explicitly separates evidence, counter-evidence, claims, requirements, assessor, conformance and confidence. Gemara can bind raw evidence or a fingerprinted source to an individual automated assessment. These are much closer precedents than a generic signed message. [7–10]
- **For an event:** OCSF can say both “new, not yet reviewed” and “passed” in the same record. A missing event says neither. A signature can protect the message; it cannot establish that the program saw every administrator. [11, 17–20]

### Decisions this evidence informs, not decisions made here

| Owner decision | Options and consequences | Uncertainty |
|---|---|---|
| What should an existing approved web link count for today? | Counting the review preserves historical totals but says nothing about the current destination. Requiring a subsequent check excludes older links even where the document never changed. Separating reviewed links from currently confirmed evidence gives two different answers to explain. | None of these standards resolves the local reporting policy. The existing report does not fetch the page. [1, 24] |
| What do two parties need to exchange? | A check result is enough to report what ran. A claim with evidence lets someone reconsider the justification. A complete assessment adds scope, objectives and follow-up, but needs the referenced records as well. | A nominally compatible recipient may read only a subset; no round-trip implementation was tested. [2–11] |
| What can a person offline rely on? | A retained result supports a dated statement. Retained bytes and independently trusted verification material can also support integrity checks. Establishing current remote state requires newer information; an expiry only limits use of an old answer. | Neither checking frequency nor how quickly conditions change follows from the format. [4–5, 18–20, 24–25] |

## One observation, held constant

**Synthetic case, not a measured deployment.** At `T = 2026-12-12T12:00:00Z` the automated query `Q7` version 3 evaluates effective sign-in policy for the entire administrator population of X. It observes 12 of 12 enforced, zero exemptions, and reports `pass` for the narrow local objective `admin-mfa`. Assume role membership and policy were read consistently and include all access routes. This is not a login challenge, proof of enrollment in a particular factor, a continuous history or a review. A query returning zero rows because access was lost would not meet these assumptions.

The following is the **exact** synthetic evidence `E7` (UTF-8, no terminating newline), available at `https://example.org/runs/7.json`. Its SHA-256 digest (a content fingerprint), abbreviated `H` below, is `310e70d8d57aaa8c5a1b9be6d381ca98a40c6fe105e8362fae6e2ac5b676f0e1`.

```json
{"system":"X","admins":12,"exempt":0,"enforced":12,"at":"2026-12-12T12:00:00Z"}
```

For comparison only, suppose the planner expects hourly checks and the issuer stops relying on this observation at 13:00 UTC. Those are **additional assertions**, not deductions from a pass. No human approval, failed control, open risk or signature is assumed. Examples are field-level extracts, not validated documents. Short labels such as `H`, `X`, `T`, `O7` and `F7` stand for expanded values where indicated. Missing wrappers, definitions and credentials are not implied to be optional. Quoted phrases below are specification text unless identified as implementation documentation. Bracketed numbers identify the linked, versioned sources at the end.

### What the existing report can exchange

**Observed implementation [1].** In [Crosswalker's evidence workflow](/concepts/evidence-coverage-and-review/), a [junction note](/concepts/terminology/#evidence-link) records a particular control's `has_evidence` relationship to a document. `scope`, `coverage`, `status`, `reviewer`, `review_date` and `expires_at` describe the link. `reviewed_against.review_cid` fingerprints the **control**, not `E7`. The schema forbids manufacturing a human baseline. The index projects named fields, not arbitrary additions. Neither `pass` nor `satisfied` supplies `status: approved`. A [mapping](/concepts/relationship-semantics/) does not transfer that judgment.

**Observed implementation [1].** An otherwise qualifying web address counts without a web request. For a local file the report tests presence, not contents; absence and inability to confirm are distinct exclusions, and if all attempted local checks are unconfirmed the command keeps the previous report. Finding a local stub proves only that the stub exists. This qualifies the broader warning on the living page about not verifying documents. The [earlier export target](/agent-context/zz-log/2026-04-10-evidence-link-edge-model-synthesis/#oscal-round-trip-viability) was a system implementation narrative. The actual [OSCAL exporter](/reference/registry/oscal/) emits a **1.2.3 Mapping Collection** from crosswalk edges and catalog bindings. Its hashes are catalog hashes. It exports none of the assessment records below.

## OSCAL 1.2.3: NIST's assessment chain

The US National Institute of Standards and Technology (NIST) publishes the Open Security Controls Assessment Language (OSCAL). This comparison pins the released 1.2.3 model definitions, not an unversioned tutorial. An **assembly** is a structured group of fields. The names below use the JSON representation; the source models specify collection names with `group-as`. A UUID is a unique identifier used to join records. [2–6]

### System Security Plan (SSP): what the system claims to implement

`system-security-plan.control-implementation.implemented-requirements[].by-components[]` also has a statement-level counterpart. NIST's `by-component` “Defines how the referenced component implements a set of controls.” The `component-uuid` locates the component; the entry has its own `uuid`, `description` and optional `implementation-status`. [2, `by-component`]

```json
{"control-id":"access","by-components":[{"uuid":"11111111-1111-4111-8111-111111111111","component-uuid":"22222222-2222-4222-8222-222222222222","description":"X requires MFA for administrators."}]}
```

**Loss:** that sentence is a plausible implementation assertion, not a faithful conversion of a noon query. There is no check, result time or independent conclusion in that sentence. Going the other way, a test does not supply the system owner's design narrative. [2, 4–5]

### Assessment Plan (AP): what is supposed to happen

`assessment-plan.import-ssp.href` is required, as are `metadata`, `uuid` and `reviewed-controls`. The latter “Identifies the controls being assessed and their control objectives.” `assessment-subjects` selects what to inspect. `local-definitions.activities` can describe procedures. A `task` “Represents a scheduled event or milestone”; `timing.at-frequency` has a positive `period` and `unit`. `assessment-assets` identifies resources **used to assess**, not the population assessed. Its `assessment-platforms[].uses-components[].component-uuid` can identify a tool in `components[]`. [3, 5, `reviewed-controls`, `task`, `assessment-assets`]

```json
{
  "import-ssp":{"href":"ssp.json"},
  "reviewed-controls":{"control-selections":[{"include-controls":[{"control-id":"access"}]}],"control-objective-selections":[{"include-objectives":[{"objective-id":"admin-mfa"}]}]},
  "assessment-subjects":[{"type":"component","include-subjects":[{"subject-uuid":"22222222-2222-4222-8222-222222222222","type":"component"}]}],
  "assessment-assets":{
    "components":[{"uuid":"33333333-3333-4333-8333-333333333333","type":"software","title":"Q7 v3","description":"Effective policy query","status":{"state":"operational"}}],
    "assessment-platforms":[{"uuid":"44444444-4444-4444-8444-444444444444","uses-components":[{"component-uuid":"33333333-3333-4333-8333-333333333333"}]}]
  },
  "tasks":[{"uuid":"55555555-5555-4555-8555-555555555555","type":"action","title":"Check every administrator in X with Q7 v3","timing":{"at-frequency":{"period":1,"unit":"hours"}}}]
}
```

Assume the imported system and its catalog resolve X, `access` and `admin-mfa`. **Loss:** the plan contains no pass. Even a fully specified schedule neither executes the query nor reports a missed run. [3, 5]

### Assessment Results (AR): what happened and what was concluded

`assessment-results` requires `import-ap.href` and at least one `results[]` entry, not just a detached observation. A result requires `uuid`, `title`, `description`, `start` and `reviewed-controls`. `start` is the “start of the evidence collection reflected in these results”; `end` is optional. Planned and actually reviewed scope can differ. `assessment-log.entries[]` can record event start/end, `logged-by` and `related-tasks`; `local-definitions.assessment-assets` can describe the actual tools. `attestations` are “A set of textual statements, typically written by the assessor.” That field is not signature verification. [4, `result`, `import-ap`; 5, `reviewed-controls`]

| Within `results[]` | Definition and consequence |
|---|---|
| `observations[].uuid`, `description`, `methods[]` | Required. `method` “Identifies how the observation was made.” `TEST` means “A manual or automated test was performed.” It does **not** identify automation by itself. `types[]` can qualify an observation as `control-objective`. [5, `observation`] |
| `origins[].actors[]`, `related-tasks[]` within each origin | An `origin-actor` is “The actor that produces an observation, a finding, or a risk.” `type: tool` means “A reference to a tool component defined with the assessment assets.” Use its `actor-uuid`; `assessment-platform` and `party` identify other kinds of source. `role-id` can qualify a party. A finding may have different origins. [5, `origin`, `origin-actor`] |
| `subjects[].type`, `subject-uuid` | “Identifies who was interviewed, or what was tested or inspected.” Here it is X's component, **not** the control and not the tool. The population boundary still needs a description or more specific subjects. [5, `subject-reference`, `observation`] |
| `relevant-evidence[]` | “Links this observation to relevant evidence.” Each entry requires `description`; `href` is optional, “A resolvable URL reference to relevant evidence.” An absolute or relative URL or `#uuid` pointing to a back-matter resource is possible. No fetch receipt follows from the link. [5, `relevant-evidence`] |
| `collected`, `expires` | Required `collected`: “Date/time stamp identifying when the finding information was collected.” Optional `expires`: “Date/time identifying when the finding information is out-of-date and no longer valid.” Both include a time zone. Despite “finding” in the text, the fields are on the observation, not the review. [5, `observation`] |
| `findings[].target`, `related-observations[]` | `finding-target` “Captures an assessor's conclusions regarding the degree to which an objective is satisfied.” `type` selects `objective-id` or `statement-id`; `target-id` identifies it. `status.state: satisfied` means “The objective has been completely satisfied.” `not-satisfied` includes partial satisfaction. `reason` can distinguish `pass`, `fail` or `other`. An optional `implementation-statement-uuid` connects to the SSP. [5, `finding`, `finding-target`] |

Here is the result extract. The `observations` part follows directly from the run. The `findings` part illustrates a **second assertion only if** an assessor determines that Q7 is sufficient for this exact objective. Without that determination, omit the finding. It is never an implied human approval of a document. [4–5]

```json
{
  "import-ap":{"href":"plan.json"},
  "results":[{
    "start":"2026-12-12T12:00:00Z",
    "reviewed-controls":{"control-selections":[{"include-controls":[{"control-id":"access"}]}]},
    "observations":[{
      "uuid":"66666666-6666-4666-8666-666666666666",
      "description":"Q7 v3 reports pass: all 12 administrators in X require MFA, no exemptions.",
      "methods":["TEST"],"types":["control-objective"],
      "origins":[{"actors":[{"type":"tool","actor-uuid":"33333333-3333-4333-8333-333333333333"}],"related-tasks":[{"task-uuid":"55555555-5555-4555-8555-555555555555"}]}],
      "subjects":[{"type":"component","subject-uuid":"22222222-2222-4222-8222-222222222222"}],
      "relevant-evidence":[{"href":"#77777777-7777-4777-8777-777777777777","description":"Effective policy counts at noon"}],
      "collected":"2026-12-12T12:00:00Z","expires":"2026-12-12T13:00:00Z"
    }],
    "findings":[{
      "uuid":"88888888-8888-4888-8888-888888888888","title":"Administrator MFA",
      "description":"Q7 covers this objective at collection time.",
      "target":{"type":"objective-id","target-id":"admin-mfa","status":{"state":"satisfied","reason":"pass"}},
      "related-observations":[{"observation-uuid":"66666666-6666-4666-8666-666666666666"}]
    }]
  }],
  "back-matter":{"resources":[{"uuid":"77777777-7777-4777-8777-777777777777","rlinks":[{"href":"https://example.org/runs/7.json","hashes":[{"algorithm":"SHA-256","value":"310e70d8d57aaa8c5a1b9be6d381ca98a40c6fe105e8362fae6e2ac5b676f0e1"}]}]}]}
}
```

The optional `resource.rlinks[].hashes[]` identifies particular **bytes**: NIST calls `rlink` “A URL-based pointer to an external resource with an optional hash for verification and change detection.” `resource.base64` can instead carry bytes. The latter changes what gets disclosed. **Loss:** stripping the resource to the URL loses the comparison value; keeping only the hash loses the bytes needed to re-read it. Neither proves correctness of Q7, authority of the report author, or that the next run occurred. [5, `resource`; 24–25]

### Plan of Action and Milestones (POA&M): what remains to be fixed

NIST describes a plan identifying “initial and residual risks, deviations, and disposition.” Unlike AR there is no required `import-ap` or import of AR. `import-ssp` and `system-id` are individually optional; NIST's model remarks call for one or both. `observations`, `findings` and `risks` can be included directly. At least one `poam-items[]` entry is required. Its `related-findings[].finding-uuid`, `related-observations[].observation-uuid` and `related-risks[].risk-uuid` connect the records. [6, `plan-of-action-and-milestones`, `poam-item`]

**Worked result: no new POA&M document or item from this pass alone.** If, independently, an existing exception was being retested, a possible *item extract* is `{"title":"Retest administrator exemption","description":"Consider the noon test during review of the existing risk.","related-observations":[{"observation-uuid":"66666666-6666-4666-8666-666666666666"}],"related-risks":[{"risk-uuid":"99999999-9999-4999-8999-999999999999"}]}` with corresponding records in the plan. A `risk` has its own `statement`, `status`, optional `deadline` (“The date/time by which the risk must be resolved.”), `remediations[]` with `lifecycle` such as `planned` or `completed`, tasks and `risk-log.entries[]`. `closed` means “The risk has been resolved.” A passing retest is not the closing decision. **Loss:** a POA&M-only feed can omit every routine passing check. [5, `risk`, `risk-status`, `response`; 6]

## CycloneDX Attestations (CDXA): a claim can have evidence on both sides

**Ecma International ECMA-424, second edition, December 2025, CycloneDX 1.7.** The declaration model is distinct from `component.evidence` used to identify software. In `declarations.claims[]`, `target` references the subject and `predicate` is “The specific statement or assertion about the target.” `evidence` and `counterEvidence` refer to separate evidence entries by `bom-ref` (an identifier within the bill of materials). In `evidence[]`, `data` is “The output or analysis that supports claims.” `created` and `expires` refer to creation and end of validity of that evidence. `author` and `reviewer` are contacts, not a review-status enumeration. [7–8, `declarations`]

```json
{"declarations":{
  "targets":{"services":[{"bom-ref":"X","name":"System X"}]},
  "evidence":[{"bom-ref":"E7","description":"Q7 v3 checked 12 administrators, zero exemptions.","created":"2026-12-12T12:00:00Z","expires":"2026-12-12T13:00:00Z","data":[{"name":"Counts","contents":{"url":"https://example.org/runs/7.json"}}]}],
  "claims":[{"bom-ref":"C7","target":"X","predicate":"At noon, all administrators require MFA.","evidence":["E7"]}]
}}
```

An additional assessor assertion could be `attestations[].map[] = {"requirement":"admin-mfa","claims":["C7"],"conformance":{"score":1,"rationale":"All in scope checked"}}` if the referenced requirement and assessor are supplied and the judgment actually made. `confidence.score` is a different dimension; neither is automatically the query's pass. A conflicting report can be referenced without deleting `E7`. **Loss:** this example encodes the query outcome in the predicate and description, not as a normalized execution verdict; `created` is only equal to observation time by assumption. The URL alone does not pin bytes. No implicit succession rule says which conflicting report wins. [8, `claims`, `evidence`, `attestations.map`]

## Gemara and FINOS Common Cloud Controls: requirement versus evaluation

**Gemara** (GRC Engineering Model for Automated Risk Assessment), OpenSSF community, v1.6.0. The published CUE schemas (machine-checkable data constraints) mark `EvaluationLog` stable and `AuditLog` experimental. `#AssessmentLog` “contains the results of executing a single assessment procedure for a control requirement.” Its `evidence` “records the raw data cited to support this assessment's opinion.” Each `#Evidence` has `id`, `type`, `collected-at`; the strict rule requires `source` if `payload` is absent. `source.reference-id` points to a metadata reference, `coordinate` locates data within it and `digest` is “a cryptographic hash of the observed content at collection time”. [9, `evaluationlog.cue`, `auditlog.cue`, `mapping_inline.cue`]

```yaml
target: {id: X, name: System X, type: Software}
result: Passed
evaluations:
  - name: Administrator MFA
    control: {reference-id: local, entry-id: access}
    result: Passed
    message: Administrator objective passed
    assessment-logs:
      - requirement: {reference-id: local, entry-id: admin-mfa}
        description: Q7 v3 evaluates effective MFA policy
        applicability: [administrators]
        steps: [Enumerate administrators, Check for exemptions]
        start: '2026-12-12T12:00:00Z'
        end: '2026-12-12T12:00:00Z'
        result: Passed
        message: 12 of 12 enforced
        evidence:
          - id: E7
            type: QueryResult
            collected-at: '2026-12-12T12:00:00Z'
            source:
              reference-id: runs
              coordinate: 7.json
              digest: sha256:310e70d8d57aaa8c5a1b9be6d381ca98a40c6fe105e8362fae6e2ac5b676f0e1
```

Assume a single-requirement, single-control log; the omitted `metadata` identifies the author and binds `local` and `runs`. `QueryResult` is a local label in an open string type. The schema distinguishes `Not Run`, `Passed`, `Failed`, `Needs Review`, `Not Applicable` and `Unknown`; `start` is required for executed assessments under the strict rule. **Loss:** a bare `Passed` loses scope and collection time. The cited evidence type has no dedicated expiry field; `end` is not expiry. An author is not necessarily the tool operator or a reviewer. [9, `#Result`, `#_AssessmentLogStrict`, `#Metadata`, `#Evidence`]

**FINOS Common Cloud Controls (CCC)** is an incubating catalog project, not a check-result message. In the pinned identity catalog, `CCC.IAM.CN13.AR01` says “When a human identity exists, an MFA enforcement policy MUST apply to it.” `AR02` requires certain privileged accounts to have “a phishing-resistant MFA method enrolled.” The inspected catalog metadata's `version` is empty, so the source revision matters. [10, `controls.yaml`, `metadata.yaml`]

```yaml
id: CCC.IAM.CN13.AR01
text: When a human identity exists, an MFA enforcement policy MUST apply to it.
```

**Worked result: no result record in this catalog entry.** Q7 does not cover every human and does not check phishing resistance or enrollment. Even if the requirement IDs are carried intact, replacing `admin-mfa` with either of these IDs and reporting a pass changes the claim. [9–10]

## OCSF 1.10.0: normalized event, not assessment file

The Linux Foundation's Open Cybersecurity Schema Framework (OCSF), release tag `1.10`, defines a **Compliance Finding** event (class `2003`). The class requires `compliance`, recommends `resources` and allows `evidences`, which “Describes various evidence artifacts associated with the compliance finding.” The inherited `finding_info.uid` identifies the finding. `compliance.status_id: 1` means “The compliance check passed for all the evaluated resources.” `2` means missing information prevented a result; `3` means at least one failed. The root `status_id: 1` instead says “The Finding is new and yet to be reviewed.” [11, `compliance_finding`, `finding`, `compliance`, `finding_info`]

```json
{
  "category_uid":2,"class_uid":2003,"activity_id":1,"type_uid":200301,"severity_id":1,
  "metadata":{"version":"1.10.0","product":{"name":"Q7","version":"3","vendor_name":"Example"}},
  "time":1797076800000,"status_id":1,
  "finding_info":{"uid":"F7","title":"X administrator MFA: 12 of 12 enforced","created_time":1797076800000},
  "resources":[{"uid":"X","name":"System X"}],
  "compliance":{"control":"admin-mfa","status_id":1,"checks":[{"uid":"Q7","version":"3","name":"Administrator MFA","status_id":1}]},
  "evidences":[{"uid":"E7","url":{"url_string":"https://example.org/runs/7.json"}}]
}
```

Creation and measurement coincide **only in this illustration**. Finding `time` records creation, update or closure, “not when the underlying activity occurred.” The schema uses milliseconds since the Unix epoch. `compliance.assessments[]` can also express individual configurations and `meets_criteria`; `checks[]` identifies checks. **Loss:** a resource ID and pass do not enumerate the accounts or establish completeness. This event alone supplies neither an observation expiry nor the assessor's objective rationale. An update or close event is not universally a replacement or revocation of a reviewed document. [11, `finding.time`, `dictionary`, `assessment`, `check`, `evidences`]

## OSCAL Compass Compliance to Policy: an adapter contract

**Observed implementation**, not a separate NIST language. OSCAL Compass entered the Cloud Native Computing Foundation (CNCF) Sandbox in 2024. In the pinned Compliance to Policy (C2P) Python model, `ObservationByCheck` “Describes an individual observation based on each Check_Id defined in Component Definition.” Each subject can carry `resource_id`, `result`, `reason`, `evaluated_on`; the last defaults to `collected`. The implementation's `ResultEnum` distinguishes `pass`, `failure`, `error` and `warning`. [12, `pvp_result.py`]

```json
{"observations_by_check":[{"check_id":"Q7","methods":["AUTOMATED"],"collected":"2026-12-12T12:00:00Z","subjects":[{"title":"X administrators","type":"component","resource_id":"X","result":"pass","reason":"12 of 12 enforced"}],"relevant_evidences":[{"description":"Counts","href":"https://example.org/runs/7.json"}]}]}
```

`AUTOMATED` occurs in the project's public test fixture; it is not the definition of OSCAL `TEST`. A separate published C2P output declares OSCAL 1.1.3 and contains observations without findings in its first result. **Loss:** without the component definition, `Q7` does not identify the control. Collapsing the subject result into a finding would invent a conclusion; defaulting the evaluation date erases whether it was independently recorded. These are repository examples, not a claim about production adoption or a tested conversion between the fixtures. [12, fixtures; 5]

## SCAP 1.3: interoperable benchmark results and their supporting checks

NIST's final Security Content Automation Protocol (SCAP) 1.3 binds specific versions of several XML formats. The following is a **conditional translation**: only if an equivalent benchmark rule and check definition actually exist. An arbitrary cloud API query is not an Open Vulnerability and Assessment Language (OVAL) definition. [13–15]

- **XCCDF 1.2**, the Extensible Configuration Checklist Description Format: `TestResult` names a `target`; `rule-result/@idref` refers to a `Rule` and `@time` is when that instance finished. `pass` means “The target system or system component satisfied all the conditions of the `<xccdf:Rule>`.” `error` and `notchecked` are different outcomes. SCAP additionally requires `start-time`, `end-time` and a `test-system` product identifier in Common Platform Enumeration (CPE) form. [13, §4.5; 14, `testResultType`, `ruleResultType`, `resultEnumType`]
- **OVAL 5.11.2**, the version pinned by this SCAP release: the OVAL Project's `oval_results.results.system.definitions.definition` has `definition_id`, `version` and `result`. `true` means the evaluated characteristics “match the information represented in the system characteristic document.” A true **violation** definition would reverse the interpretation. [15, `DefinitionType`, `ResultEnumeration`]
- **Asset Reporting Format (ARF) 1.1**: “Each component result SHALL be captured as a separate `<arf:report>` element”. `isAbout` ties reports to the same asset. The XCCDF check reference links to the result report, not just the benchmark definition. [13, §4.4, tables 19 and 21, §4.5; 15, NIST IR 7694]

```xml
<rc:relationship type="arf-rel:isAbout" subject="checklist7"><rc:ref>X</rc:ref></rc:relationship>
<rc:relationship type="arf-rel:isAbout" subject="oval7"><rc:ref>X</rc:ref></rc:relationship>
<arf:report id="checklist7"><arf:content>
  <xccdf:TestResult start-time="2026-12-12T12:00:00Z" end-time="2026-12-12T12:00:00Z" test-system="cpe:/a:example:q7:3">
    <xccdf:target>X</xccdf:target>
    <xccdf:rule-result idref="xccdf_org.example_rule_admin-mfa" time="2026-12-12T12:00:00Z">
      <xccdf:result>pass</xccdf:result>
      <xccdf:check system="http://oval.mitre.org/XMLSchema/oval-definitions-5">
        <xccdf:check-content-ref href="#oval7" name="oval:org.example:def:7"/>
      </xccdf:check>
    </xccdf:rule-result>
  </xccdf:TestResult>
</arf:content></arf:report>
<arf:report id="oval7"><arf:content><oval-res:oval_results>
  <oval-res:results><oval-res:system><oval-res:definitions>
    <oval-res:definition definition_id="oval:org.example:def:7" version="3" result="true"/>
  </oval-res:definitions></oval-res:system></oval-res:results>
</oval-res:oval_results></arf:content></arf:report>
```

These are sibling excerpts from different containers, omitting namespaces, asset, benchmark, rule attributes and supporting system facts. **Loss:** ARF provides relationships and packaging, not the semantics of the rule. Without rule, check, evaluated facts and asset identity the recipient cannot reconstruct the denominator or verify equivalence to Q7. None of those check outcomes is a document review. [13–15]

## SARIF 2.1.0: an analysis result can explicitly pass

The OASIS Standard Static Analysis Results Interchange Format (SARIF) describes analysis tool outputs. Apply it to **analysis of a retained configuration snapshot**, not to imply that a source analyzer queried X. `result.kind: pass` says the rule “was evaluated, and no problem was found.” `open` means insufficient information, `review` calls for a person, and `invocations[].executionSuccessful` concerns execution of the tool. [16, §§3.14, 3.20.7–8, 3.20.14, 3.27.5–10]

```json
{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"Q7","version":"3"}},"invocations":[{"executionSuccessful":true,"endTimeUtc":"2026-12-12T12:00:00Z"}],"results":[{"ruleId":"admin-mfa","kind":"pass","level":"none","message":{"text":"X: MFA enforced for 12 of 12 administrators"},"properties":{"evidenceUri":"https://example.org/runs/7.json"}}]}]}
```

**Loss:** `evidenceUri` is a local property, not an interoperable assertion about evidence. Run end need not be observation time. An empty issue list does not identify which rules ran or establish this explicit pass. The actual input snapshot, unlike the counts alone, would be needed to repeat the analysis. [16, `invocation`, `result`, property bags]

## in-toto: what immutable thing does a statement concern?

The CNCF graduated in-toto project publishes the Attestation Framework; release v1.2.0 contains **Statement v1**. The `subject` is a “Set of software artifacts that the attestation applies to.” Each element “MUST have `digest` set.” Subjects are assumed immutable and matched by digest. The URI `predicateType` determines how to interpret the statement body (`predicate`). Neither a URL nor a mutable running tenant alone is a substitute for that subject. [17, `statement.md`, `subject`]

**Conditional example:** only if the output `E7` is treated as an immutable software-pipeline artifact and a test actually evaluates that artifact. This changes the question to “Do these saved counts meet the rule?” The vetted **Test Result 0.1.0** predicate's `result` “Indicates the result of the test run.” `configuration` is required. [17, `test-result.md`, Schema and Fields]

```json
{
  "_type":"https://in-toto.io/Statement/v1",
  "subject":[{"name":"7.json","digest":{"sha256":"310e70d8d57aaa8c5a1b9be6d381ca98a40c6fe105e8362fae6e2ac5b676f0e1"}}],
  "predicateType":"https://in-toto.io/attestation/test-result/v0.1",
  "predicate":{"result":"PASSED","configuration":[{"uri":"https://example.org/checks/Q7/v3"}],"passedTests":["admin-mfa"],"url":"https://example.org/runs/7"}
}
```

Another vetted predicate, **Simple Verification Result v0.1**, could instead say `{"verifier":{"id":"https://example.org/checks/Q7/v3"},"timeCreated":"2026-12-12T12:00:00Z","properties":["local:admin-mfa"]}` about the same digest if verified then. Its properties are **passing properties**. The predicate registry also lists Software Supply Chain Attribute Integrity (SCAI 0.3) for attributes of software and its supply chain, not a general control-review vocabulary. **Loss:** the test name needs agreement; Test Result has no dedicated time for the original live query. A custom predicate could preserve more data, but the common envelope would not define that meaning. A Statement alone is not a signature. [17, predicates index, `svr.md`, `scai.md`]

## SLSA 1.2: production history versus verification of an artifact

Supply-chain Levels for Software Artifacts (SLSA) is an OpenSSF project. The approved **Build Provenance** and **Verification Summary Attestation (VSA)** specifications use different in-toto predicate types. No honest SLSA level can be inferred from MFA being on. [18–19]

**Build Provenance v1**, only if a build actually generated `E7` as output: `buildDefinition` is “The input to the build.” `runDetails.builder.id` identifies the build platform. `metadata.startedOn` and `finishedOn` time the build, not the state it examined. A report can also be a `byproducts[]` entry if it is incidental to building some other subject. [18, Schema, `BuildDefinition`, `RunDetails`, `BuildMetadata`]

```json
{"subject":[{"name":"7.json","digest":{"sha256":"H"}}],"predicateType":"https://slsa.dev/provenance/v1","predicate":{"buildDefinition":{"buildType":"https://example.org/report-build/v1","externalParameters":{"check":"Q7","system":"X"},"internalParameters":{},"resolvedDependencies":[]},"runDetails":{"builder":{"id":"https://example.org/builder"},"metadata":{"finishedOn":"2026-12-12T12:00:00Z"}}}}
```

**VSA v1**, only if a verifier separately evaluated the artifact against an identified policy. `verificationResult` records whether “the artifact passed or failed the policy verification.” `timeVerified` is optional; `verifiedLevels` is required. The specification's delegated-verification example permits a pre-agreed unevaluated build level. [19, Fields and Verification]

```json
{"subject":[{"name":"7.json","digest":{"sha256":"H"}}],"predicateType":"https://slsa.dev/verification_summary/v1","predicate":{"verifier":{"id":"https://example.org/verifier"},"timeVerified":"2026-12-12T12:01:00Z","resourceUri":"https://example.org/runs/7.json","policy":{"uri":"https://example.org/report-policy/v3"},"verificationResult":"PASSED","verifiedLevels":["SLSA_BUILD_LEVEL_UNEVALUATED"]}}
```

**Loss:** provenance can trace the job without conveying `pass`. A VSA can communicate a decision without the original 12 accounts, query or evidence. The verifier, policy, build and later verification time above are hypothetical extra events. Without them the original observation produces **neither** record. [18–19]

## Sigstore: verifying signed material, not the measurement

The Sigstore project and its technical steering committee maintain signing and verification formats. This examination uses the **v0.3 bundle** wire format, documentation 0.3.2 and pinned protobuf definition. For one file the bundle can hold `messageSignature`; for an in-toto statement it can hold a Dead Simple Signing Envelope (`dsseEnvelope`, a typed signed payload). The protobuf says “DSSE envelopes in a bundle MUST have exactly one signature.” These alternatives are not two mandatory layers. [20, `Bundle`, `VerificationMaterial`]

```json
{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json","verificationMaterial":{"certificate":{"rawBytes":"<base64 leaf certificate>"},"tlogEntries":["<transparency log entry with proof>"]},"dsseEnvelope":{"payloadType":"application/vnd.in-toto+json","payload":"<base64 of the in-toto Statement above>","signatures":[{"sig":"<base64 signature>"}]}}
```

**Schematic, not a real signature.** For the public keyless service, the v0.3 protobuf requires the single leaf `certificate` form, although a documentation example shows `x509CertificateChain`. The verifier needs independently trusted roots, expected certificate identity and identity issuer, valid signature and the appropriate log or timestamp material to establish certificate-time validity. For the statement path the recipient must also check that the artifact matches the subject digest and understand the predicate. An offline reader needs retained verification material and the external trust inputs; the illustrated placeholders verify nothing. **Loss:** there is no independent MFA field here. Signing protects the payload, not the live endpoint it cites. Log or signing time is not collection time. [17, 20; compare the separate [package checks](/features/run-history-and-packages/#what-this-does-not-prove)]

## W3C Verifiable Credentials 2.0: an issuer's claim

The World Wide Web Consortium (W3C) Recommendation of 15 May 2025 defines `issuer`, `credentialSubject`, optional validity bounds, `credentialStatus` and `evidence`. An evidence object requires `type`; `id` is optional. `validUntil` is when “the credential ceases to be valid”, not when the system changed. The model says explicitly: “Verification of a credential does not imply evaluation of the truth of claims encoded in the credential.” [21, Terminology, Credential Subject, Issuer, Validity Period, Status, Evidence]

```json
{"@context":["https://www.w3.org/ns/credentials/v2","https://example.org/contexts/assessment-v1"],"type":["VerifiableCredential","ControlCheckCredential"],"issuer":"https://example.org/assessor","credentialSubject":{"id":"urn:example:system:X","check":"Q7-v3","scope":"all administrators","observedAt":"2026-12-12T12:00:00Z","outcome":"pass"},"evidence":[{"id":"https://example.org/runs/7.json","type":"PolicyQueryOutput"}],"validUntil":"2026-12-12T13:00:00Z"}
```

**Loss:** an unsecured credential body, not a verifiable presentation. The second context and application vocabulary are illustrative, not W3C terms. Issuance, proof and an issuer-chosen validity period are additional acts. A status check could address suspension or revocation of this credential, not whether MFA still works. No current status can be inferred from an unavailable status service. [21]

## IETF remote attestation: a bounded comparison

The Internet Engineering Task Force's Remote ATtestation procedureS (RATS) architecture, informational RFC 9334, defines Evidence as “A set of Claims generated by an Attester to be appraised by a Verifier.” Standards-track RFC 9711, the Entity Attestation Token (EAT), defines `measres` for comparing software measurements with reference values, **not** the overall verifier verdict. It distinguishes success, failure, not run and absent. [22–23]

```json
{"measres":[["Q7-v3",[["admin-mfa","success"]]]]}
```

**Conditional only:** this JSON claim makes sense if a measurement system actually defines that comparison on an attested entity. The token profile and other claims would need to bind X and establish freshness. No such attester is assumed here. A generic administrator-directory query does not become remote attestation by renaming it. The fragment loses T, population, supporting material and review, and requires an agreed meaning for `admin-mfa`. [23, §§4.2.17, 4.3.2 and Appendix A.1.6]

## Cross-format comparison

**Inference from the cited fields.** “Not native” means the reviewed fields do not assign the needed meaning. It does not mean the format cannot carry an extension or opaque attachment.

| Exchange | What survives with the shown fields | What is lost or would be an added judgment |
|---|---|---|
| SSP / AP [2–3] | Declared implementation / intended scope and cadence | Whether Q7 ran or passed |
| OSCAL AR / POA&M [4–6] | Observed scope, tool, evidence, time, optional expiry; separate objective and risk references | A pass alone supplies neither a finding nor a risk disposition; resource dependencies must travel |
| CDXA [7–8] | Target, claim, evidence and contrary evidence, creation, expiry, optional assessor scores | Executable rule semantics, authority to approve, implicit precedence |
| Gemara / CCC [9–10] | Procedure, per-requirement result, dated evidence and digest / catalog requirement | Evidence expiry in the shown Gemara fields / any execution in CCC |
| OCSF / C2P [11–12] | Event lifecycle and compliance result / each evaluated subject and check | Unobserved population, proof of expected next run, reviewer sufficiency |
| SCAP / SARIF [13–16] | Rule-specific result and execution context | Equivalence between rules and a live control; ongoing currency |
| in-toto / SLSA [17–19] | Artifact binding, typed test or verification claim, production history where available | The mutable target as such, and any inference from build quality to MFA |
| Sigstore [20] | Cryptographic protection and verification material | Meaning, completeness and accuracy of the signed claim |
| W3C VC / EAT [21–23] | Issuer and typed claim / specific measurement comparison | A shared MFA vocabulary, or blanket reliance by a reviewer |

## Where each handoff is standardized

A **standard** below is a published interoperable specification within its declared scope; project schemas are labeled separately from formal standards. A **convention** is a shared pattern, not an assertion of market share. **Implementation-specific** identifies the interface actually inspected, not a claim that competitors have no alternatives. **Nothing found** is a bounded search result. [1–25]

| Handoff | Classification | What a recipient can and cannot infer |
|---|---|---|
| Address → selected web representation | **Standard:** HTTP semantics and digest fields [24–25] | An entity tag (`ETag`) is an opaque validator, not necessarily a digest. Strong and weak comparisons differ. `Content-Digest` covers message content; `Repr-Digest` covers representation data. Neither is automatically a stable document ID. A 404 may conceal existence. |
| Actual tenant → complete set of effective administrator policies | **Implementation-specific input; nothing universal found** [10–15, 23] | A benchmark or catalog can identify what to check. No examined schema defines a portable authenticated query for all services, role inheritance, exclusions and pagination. |
| Executable check → subject result | **Standard within a benchmark:** SCAP. **Open project schemas:** Gemara and OCSF. **Implementation-specific:** C2P `observations_by_check` [9, 11–15] | A rule/check ID and result recur as a convention. `warning` can mean missing information in OCSF but noncompliance reported without scoring in C2P. Translating by spelling can reverse meaning. |
| Result → supporting bytes or pointer | **Published models:** OSCAL, CDXA, Gemara; **convention:** URI plus optional digest [5, 8–9, 25] | The same general pattern uses different reference scopes and digest encodings. A recipient needs the exact bytes, algorithm and the trusted record containing the expected digest. |
| Observation → assessment conclusion → follow-up | **Published model:** OSCAL AP, AR, POA&M. **Formal standard for claim-to-requirement assessment:** CDXA [2–8] | Relationships are expressible. The sufficiency of this particular test and the authority to close a risk are not computed by those fields. |
| Saved report → signed claim → verification | **Open specifications:** in-toto, SLSA, Sigstore. **Formal standard for credentials:** W3C VC [17–21] | Verification can bind material and a signer under a trust policy. A verifier still needs a reason to trust that issuer for X and this objective. |
| Due time → detection of a missing run → withdrawal of reliance | **Partial standards; nothing end to end found** [3–5, 9, 11, 21, 23] | Scheduled task, expiration, explicit nonexecution, event closure and credential status are representable. An absent message is not any of them. A missed deadline requires an expectation, a clock and knowledge of feed completeness. |
| External finding → approved vault link → count on another framework | **No applicable rule in the reviewed contracts** [1–11] | None defines `reviewed_against.review_cid`, local `full`/`partial` credit or permission to transfer approval. The local contract explicitly separates the control review and rejects transfer. This is stronger than simply not finding a connector. |

### Offline counterexample

Monday a reviewer reads the page; Tuesday the bytes change at the same URL; Wednesday a person opens plain files offline. With only an address, that person can report the recorded review, not which bytes were read. With a retained Monday digest and copy, they can compare **that copy** to the recorded digest. With the digest but no copy, they cannot even perform that comparison offline. With fresh access and a Tuesday mismatch, they can establish a byte difference, not whether the new text still supports the control. A denial is not a confirmed deletion. Conversely `E7` can match `H` forever while a new exemption invalidates its use as a current assessment. These are inferences about information available, not recommendations about totals. [1, 5, 8–9, 20, 24–25]

## Claim register

| Label | Claim | Strongest source and location |
|---|---|---|
| Specification text | `TEST` alone does not say whether a machine acted. | [5] `observation.method` and `origin-actor.type` |
| Specification text | Collection and optional expiry are observation fields, not a review clock. | [5] `observation.collected`, `expires` |
| Specification text | The result may omit findings; a finding has a target determination. | [4] `result` cardinalities; [5] `finding-target.status` |
| Specification text | Evidence can have both a reviewer and expiry; claims can cite contrary evidence. | [8] `declarations.evidence`, `claims.counterEvidence` |
| Specification text | Raw supporting data can be inline or referenced and pinned independently of an assessment outcome. | [9] `#_EvidenceStrict`, `#EvidenceMapping`, `#AssessmentLog` |
| Specification text | A finding can be new and the compliance check passing simultaneously. | [11] `finding.status_id` and `compliance.status_id` |
| Observed practice | A public result example includes observations without findings. | [12] C2P `out/assessment-results.json`, `results[0]` |
| Observed practice | Web evidence bypasses the local existence test. | [1] `webAddressEvidence`, `checkEvidenceDocuments` |
| Inference | A clean issue list cannot stand in for a positive, scoped pass. | [14] `notchecked`; [16] §3.27.9 |
| Inference | Verifying saved bytes is independent of whether X has changed. | [17] `subject`; [20] `Bundle`; [21] Terminology |
| Inference | A policy applying to administrators does not demonstrate an all-human requirement or phishing-resistant enrollment. | [10] `CCC.IAM.CN13.AR01` and `AR02` |

## Search limits and unresolved questions

The search on 2026-12-12 covered public English-language primary models and schemas named in the brief, open control-evaluation formats adjacent to OSCAL, benchmark and static-analysis results, catalog examples, artifact and credential formats, HTTP validators and IETF remote attestation. Discovery terms included “automated assessment compliance OSCAL findings Gemara”, “CDXA claims evidence counter evidence” and “SCAP 1.3 XCCDF 1.2 ARF 1.1 result”. I followed field definitions and sample files rather than counting search hits. Version pins state what was read, not a claim that every revision is the latest or mutually compatible.

- **Conflicting evidence:** the Sigstore documentation example and protobuf differ on the v0.3 public keyless certificate container [20]. The project page's broad document warning and the newer file-presence branch have different precision [1]. Neither conflict was resolved by testing software.
- **Not established:** real adoption rates, interoperability across implementations, validity of complete generated documents, preservation of extensions, independent trust in an issuer, or how a particular deployment handles permission loss. No commercial products, private APIs, paid standards, hosted systems or live accounts were surveyed. Illustrations are not conformance tests.
- **Boundary of absence:** a catalog entry is not a run, a schedule is not delivery, and a signature is not truth under the inspected definitions. The broader failure to find a universal collection protocol or missed-run withdrawal policy is **not** proof that no industry profile, jurisdictional rule or private agreement exists. No exhaustive search of every profile, extension registry or jurisdiction was performed.

## Sources

All sources accessed **2026-12-12**. Dates or revisions below identify the material read. Source file names in the project entry are relative to the repository; external links point to the originating organizations.

1. Crosswalker revision `02e732a6`, [evidence coverage](/concepts/evidence-coverage-and-review/), [relationship semantics](/concepts/relationship-semantics/), [OSCAL registry](/reference/registry/oscal/), [April SSP proposal](/agent-context/zz-log/2026-04-10-evidence-link-edge-model-synthesis/), [package limitations](/features/run-history-and-packages/#what-this-does-not-prove). `spec/tier1.schema.json` SchemaVer 1.10.0, `$defs.junction_note_frontmatter`; `src/tier2/projector.ts` junction insert; `src/tier2/schema.sql` junction freshness; `src/tier2/evidence-coverage.ts` lines 579–660; `src/views/evidence-report-command.ts` lines 141–157; `src/export/oscal-mapping-collection.ts` lines 48–95.
2. NIST OSCAL 1.2.3, [SSP model](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_ssp_metaschema.xml), `implemented-requirement`, `by-component`.
3. NIST OSCAL 1.2.3, [Assessment Plan model](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_assessment-plan_metaschema.xml), `assessment-plan`.
4. NIST OSCAL 1.2.3, [Assessment Results model](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_assessment-results_metaschema.xml), `assessment-results`, `import-ap`, `result`, `assessment-log`; [JSON reference](https://pages.nist.gov/OSCAL-Reference/models/v1.2.3/assessment-results/json-reference/).
5. NIST OSCAL 1.2.3, [shared assessment model](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_assessment-common_metaschema.xml), assemblies named above; [metadata and back matter](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_metadata_metaschema.xml), `resource`, `rlink`, `hash`, `base64`.
6. NIST OSCAL 1.2.3, [Plan of Action and Milestones model](https://github.com/usnistgov/OSCAL/blob/v1.2.3/src/metaschema/oscal_poam_metaschema.xml), root and `poam-item`.
7. Ecma International, [ECMA-424](https://www.ecma-international.org/publications-and-standards/standards/ecma-424/), second edition, December 2025.
8. CycloneDX 1.7, [JSON Schema](https://github.com/CycloneDX/specification/blob/1.7/schema/bom-1.7.schema.json), `properties.declarations`; [attestation overview](https://cyclonedx.org/capabilities/attestations/).
9. Gemara [v1.6.0](https://github.com/gemaraproj/gemara/releases/tag/v1.6.0), 2026-09-30, [EvaluationLog](https://github.com/gemaraproj/gemara/blob/v1.6.0/evaluationlog.cue), [AuditLog and Evidence](https://github.com/gemaraproj/gemara/blob/v1.6.0/auditlog.cue), [source mappings](https://github.com/gemaraproj/gemara/blob/v1.6.0/mapping_inline.cue), [metadata](https://github.com/gemaraproj/gemara/blob/v1.6.0/metadata.cue), [entities](https://github.com/gemaraproj/gemara/blob/v1.6.0/entities.cue), [project](https://gemara.openssf.org/).
10. FINOS [Common Cloud Controls](https://github.com/finos/common-cloud-controls/tree/22a612a26b953365da12db53c0c311fdd6693a54), revision `22a612a2`, [IAM controls](https://github.com/finos/common-cloud-controls/blob/22a612a26b953365da12db53c0c311fdd6693a54/catalogs/identity/iam/controls.yaml), `CCC.IAM.CN13`; [catalog metadata](https://github.com/finos/common-cloud-controls/blob/22a612a26b953365da12db53c0c311fdd6693a54/catalogs/identity/iam/metadata.yaml).
11. [OCSF project](https://ocsf.io/), [release 1.10](https://github.com/ocsf/ocsf-schema/releases/tag/1.10), 2026-11-20, [event](https://github.com/ocsf/ocsf-schema/blob/1.10/events/findings/compliance_finding.json), [parent finding](https://github.com/ocsf/ocsf-schema/blob/1.10/events/findings/finding.json), [compliance](https://github.com/ocsf/ocsf-schema/blob/1.10/objects/compliance.json), [objects](https://github.com/ocsf/ocsf-schema/tree/1.10/objects) `assessment.json`, `check.json`, `evidences.json`, `finding_info.json`, `metadata.json`, [dictionary](https://github.com/ocsf/ocsf-schema/blob/1.10/dictionary.json).
12. [CNCF OSCAL Compass](https://www.cncf.io/projects/oscal-compass/), Sandbox admission 2024-06-21. C2P revision `1f874820`, [Python result types](https://github.com/oscal-compass/compliance-to-policy/blob/1f874820a6c3bd5b35d8c38bcf611460e8be7819/c2p/framework/models/pvp_result.py), [test fixture](https://github.com/oscal-compass/compliance-to-policy/blob/1f874820a6c3bd5b35d8c38bcf611460e8be7819/plugins_public/tests/data/auditree/pvp_result.json), [AR output](https://github.com/oscal-compass/compliance-to-policy/blob/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/out/assessment-results.json).
13. NIST [SCAP 1.3 final release](https://csrc.nist.gov/projects/security-content-automation-protocol/scap-releases/scap-1-3), [SP 800-126 Rev. 3](https://doi.org/10.6028/NIST.SP.800-126r3), §§4.4–4.5, component reports and XCCDF results.
14. NIST [XCCDF 1.2 schema](https://csrc.nist.gov/schema/xccdf/1.2/xccdf_1.2.xsd), `TestResult`, `rule-result`, `resultEnumType`; [publication and schema index](https://csrc.nist.gov/projects/security-content-automation-protocol/specifications/xccdf).
15. [OVAL Project 5.11.2 Results schema](https://github.com/OVALProject/Language/blob/5.11.2/schemas/oval-results-schema.xsd), `DefinitionType`, `ResultEnumeration`; NIST [IR 7694, Asset Reporting Format 1.1](https://csrc.nist.gov/pubs/ir/7694/final), 2011.
16. OASIS [SARIF 2.1.0 Standard](https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/sarif-v2.1.0-os.html), §§3.14, 3.20 and 3.27.
17. [in-toto project](https://www.in-toto.io/), Attestation Framework release v1.2.0, [Statement v1](https://github.com/in-toto/attestation/blob/v1.2.0/spec/v1/statement.md), [vetted predicates](https://github.com/in-toto/attestation/tree/v1.2.0/spec/predicates), [Test Result](https://github.com/in-toto/attestation/blob/v1.2.0/spec/predicates/test-result.md), [Simple Verification Result](https://github.com/in-toto/attestation/blob/v1.2.0/spec/predicates/svr.md), [SCAI](https://github.com/in-toto/attestation/blob/v1.2.0/spec/predicates/scai.md).
18. [OpenSSF SLSA](https://slsa.dev/), v1.2 [Build Provenance](https://slsa.dev/spec/v1.2/build-provenance), predicate v1, Schema and Fields.
19. SLSA v1.2 [Verification Summary](https://slsa.dev/spec/v1.2/verification_summary), predicate v1, Fields and Verification.
20. Sigstore [project stewardship](https://github.com/sigstore/community/blob/main/PROJECT-TIERS.md), [bundle documentation 0.3.2](https://docs.sigstore.dev/about/bundle/), 2025-01-14, [protobuf revision `4977ba3e`](https://github.com/sigstore/protobuf-specs/blob/4977ba3e87bbb19f308f51136ec415877f811e33/protos/sigstore_bundle.proto), `VerificationMaterial`, `Bundle`; [Cosign verification](https://docs.sigstore.dev/cosign/verifying/verify/), keyless verification, accessed 2026-12-12.
21. W3C [Verifiable Credentials Data Model 2.0](https://www.w3.org/TR/2025/REC-vc-data-model-2.0-20250515/), Recommendation, 2025-05-15, Terminology and data model sections cited above.
22. IETF [RFC 9334](https://www.rfc-editor.org/rfc/rfc9334.html), RATS Architecture, §4, terminology and conceptual messages.
23. IETF [RFC 9711](https://www.rfc-editor.org/rfc/rfc9711.html#section-4.2.17), Entity Attestation Token, §4.2.17 and Appendix A.1.6.
24. IETF [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html), HTTP Semantics, §§8.8, 13.1, 15.5.4–5.
25. IETF [RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html), Digest Fields, §§2–3.
