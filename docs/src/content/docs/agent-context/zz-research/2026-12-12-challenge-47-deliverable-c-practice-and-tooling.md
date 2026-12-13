---
title: "Ch 47 deliverable C: Evidence beyond vault files, practice and tooling"
description: "How executable checks, cloud services, audit platforms and small teams collect, refresh, lose and review evidence. Includes published results, a live public example and the limits of exchange."
tags: [research, deliverable, ch-47, evidence, grc, continuous-assurance, interoperability]
date: 2026-12-12
sidebar:
  label: "Ch 47c: Practice and tooling"
  order: -20261212.3
---

## Executive summary

**A failed safeguard can vanish from a report without anyone fixing it.** In a public demonstration, one control failed with 13 of 34 subjects failing. Eight seconds later, a report using fewer checking tools said **not assessed**. Neither of the two expected checks was represented. The second report could explain the gap because it knew what should have run, independently of the results it received. This was a deliberate comparison, not a production outage. [1–3]

Three different questions follow: **Did the check run? What did it find? Did a reviewer accept that information for this control and period?** AWS distinguishes a failed attempt from a negative result. Drata describes a similar distinction. Vanta separately describes a test result, evidence ready for audit and an auditor's approval. These are different decisions even when presented on one screen. [23–25, 43–45, 50–52]

**Continuous** can mean a check on a change, a scheduled scan, a test of previously synchronized data or a stream of exported results. There can be delays or gaps at each step. A screenshot, saved report or signed statement can preserve what was recorded earlier without saying anything new about the system today. [9–11, 23–25, 30–33, 46–49, 55–58]

**Decisions this evidence informs, without deciding them:**

1. **What does the coverage total promise today?** Counting the reviewed relationship preserves earlier totals but can include a replaced page. Counting only recently confirmed evidence reduces that exposure but loses credit for inaccessible material, including offline work. A reviewer can be right about Monday while Wednesday's contents remain unknown. The studies do not establish an acceptable age or an auditor's preferred interpretation. [31, 45, 47, 59–61]
2. **What does silence mean over time?** Keeping the last observation answers a historical question. Treating a missed obligation to check as a gap answers a current one, but requires knowing the expected scope and schedule. Some checks run only on change. An unchanged result may be legitimate; absence alone does not distinguish that from lost access. [1–3, 23–25, 29, 57]
3. **What counts as portable proof?** A saved file travels offline but may contain sensitive details and cannot update itself. A link leaves custody with its source but may stop resolving or show a different scope to an auditor. A structured export can carry more context, but the examples do not transfer a human's approval automatically. [31, 45–49, 52–54, 58–61]

## How to read the evidence

This is a study of [control checks, not tracking changes in law](/concepts/compliance-control-vs-obligation/). A **control** is a safeguard or requirement. **Compliance as code** expresses a check as an executable rule. An **observation** is what a person or system recorded about a defined subject at a time. A **finding** interprets what was observed. **Freshness** asks whether it is recent enough for a particular use. **Withdrawal** below means what actually disappears or stops applying: a live row, a scheduled run, a report selection, an exception or a judgment. It does not imply that every copy was erased. [1–3, 13, 27–31, 45–49]

Source labels apply to the claims they introduce: **primary documentation** includes published interfaces, source code, example data and test fixtures; **observed practice** distinguishes a record directly inspected from a named team's account or a project demonstration; **vendor claim** means commercial behavior described by its supplier, not independently tested; **inference** is my reading of the cited evidence. Cloud service documentation is primary for its own interface, not independent evidence of performance. Quoted fields are excerpts, sometimes with whitespace condensed. Separate excerpts are not joined into a fictitious record. Dates and precise locations are in the numbered sources.

## 1. Executable checks: what one result actually says

### Open Policy Agent and Conftest

**Primary documentation.** Open Policy Agent (OPA) evaluates a question against supplied data and policy. Its decision log example includes `"path": "http/example/authz/allow"`, `"result": "true"` and `"timestamp": "2018-01-01T00:00:00.000000Z"`, plus a decision identifier and policy bundle revision. That string is as printed; the result type is not limited to strings or yes/no. A successful HTTP response for an undefined decision can have **no** `result` field. [9, 10]

Decisions occur on requests. An optional uploader sends compressed JSON batches periodically. A non-success response causes the last batch to be requeued; configured buffer limits can drop older events. Masking can remove sensitive input. Neither a quiet stream nor a successful upload proves that all expected requests occurred. The last sentence is an **inference** from the delivery behavior. [9–11]

**Primary documentation.** Conftest applies OPA's Rego rules to structured files when invoked. One JSON result for `examples/kubernetes/service.yaml` shows `"successes": 4` and warning `"msg": "Found service hello-kubernetes but services are not allowed"`. Its SARIF example reports `"executionSuccessful": true` and `"exitCodeDescription": "Policy warnings found"`. A warning need not stop a build; `--fail-on-warn` changes that. Exceptions are rules too. JSON, JUnit-style test output and SARIF are available. None of these examples records a person's decision to accept the result for a particular audit. [12]

**Observed practice, reported.** LY Corporation describes OPA warnings in configuration validation. The GRC Engineering Club lab below shows where Conftest results go for review, not proof that LY uses that lab. A fresh run produces another decision or file; the cited interfaces specify no retroactive withdrawal of earlier exported decisions or expiry when runs stop. [12, 55–57, 62]

### Kyverno policy reports

**Primary documentation and fixture.** A Kubernetes cluster runs applications as resources. Kyverno evaluates them at admission and can rescan existing resources periodically at a configurable interval. A saved `wgpolicyk8s.io/v1alpha2` report lists `policy: allowed-base-images`, `name: argocd-application-controller-0`, `result: fail` and `rule: allowed-base-images`. The older fixture groups results; it is not evidence that current releases group them identically. [13, 14]

A violation is `fail`; inability to evaluate is `error`; a matching exception can produce `skip`. Persisted result types are configurable. A denied creation can leave no resource to report on; events and metrics are other sources. Deleting a resource removes its live report. A reviewer can inspect JSON with the Kubernetes client or maintain an exception, but the report is not a historical list of reviews. **Inference:** loss of the reader's access or a stopped reporting controller is not a new evaluation result. [13–15]

**Observed practice, reported.** Razorpay describes using enterprise Kyverno for pre-deployment policy checks. The separate OSCAL Compass run below publishes the actual assessment output. Neither establishes adoption of one universal reporting profile. [1–4, 62]

### Chef InSpec and OpenSCAP

**Primary documentation.** InSpec runs a profile (a group of tests) against a target. A reporter fixture contains `"status":"passed"` and `"code_desc":"gem package rubocop should be installed"`. A run can write JSON and a human-readable report. Enhanced outcomes distinguish failure, not reviewed, not applicable and error. A waiver requires justification, may expire, and can prevent execution or allow a failure without failing the overall run. It is not evidence the underlying condition passed. [16–18]

**Conflicting documentation.** The InSpec 7.3 `--distinct-exit` description and the same page's exit-code table reverse the meanings of 100 and 101. I did not run a version-specific test. A summary exit number alone is weak evidence here. [18]

**Primary documentation and paired fixtures.** OpenSCAP checks a selected configuration profile, producing XML results, an Asset Reporting Format (ARF) package or HTML. Its manual distinguishes `error` from `notchecked` and `fail`. In Trestle's OpenSCAP input, the rule ending `prefer_64bit_os` has `<result>notselected</result>` and the next rule, `disable_prelink`, has `<result>pass</result>`. Both are dated `2021-06-08T02:35:55+00:00`. They are not two passing checks. [5–7, 19]

**Inference for both command-line runs.** A person can inspect a saved report. The examples do not schedule the next run, mark an old file stale on loss of access, or retract it after a profile change. A new invocation tests the then-selected scope. A missing new report is different from a reported check error. The source material supports a waiver in InSpec and inspection of OpenSCAP output, not a portable auditor sign-off in either example. [5–7, 16–19]

### Cloud Custodian and Prowler

**Primary documentation and code.** Cloud Custodian filters cloud resources. In the normal pull path it writes the matching list to `resources.json` before acting, even when the list is empty. An example includes `"InstanceId": "i-014296505597bf519"` and `"Name": "running"`. That row indicates a match, not necessarily a violation or successful correction. A failed role assumption can stop execution; a policy error can be logged while other policies continue. Resource records and logs can go to cloud storage, with text or CSV reports for review. Runs can be invoked, scheduled or triggered by events. [20, 21]

**Inference.** A successful empty list differs from no file, and a later absence might mean a fixed resource, a deleted resource or a changed filter. Neither file signs off the remediation. No automatic withdrawal of archived matches is specified in those paths. [20, 21]

**Primary documentation.** Prowler's JSON example in Open Cybersecurity Schema Framework (OCSF) format simultaneously says `"status": "New"` and `"status_code": "FAIL"`. One concerns the finding's lifecycle, the other the check. Its CSV mutelist example preserves the original result while marking suppression; the JSON representation uses the suppression status. Unauthorized actions can appear in error logs; the documented default log threshold is critical. A findings file need not explain missing coverage. That last statement is an **inference**. [22]

**Vendor claim.** The command-line scan is distinct from scheduled offerings. Prowler documents daily scans for Local Server and configurable recurrence for Cloud and Private Cloud, with `None` for no schedule. Muting is not a passing retest. Stopping recurrence does not itself supply a failure record or a person's approval in the cited exports. [22]

### Steampipe and Powerpipe

**Primary documentation and fixture.** Steampipe exposes service data as database tables. Powerpipe runs queries over them; the AWS example runs a benchmark (a group of controls). Each control row carries a resource, status and reason. A test fixture prints `ALARM: Resource does not satisfy condition` for resource `1`. The interface distinguishes `alarm` from calculation `error`, explicit `skip` and `info` for nonautomated work. Exports include CSV, JSON, HTML and a snapshot file. [8]

**Inference.** A reader can follow manual instructions or review an alarm, but a query row is not that person's decision. The cited command runs when invoked. A failed database connection need not produce one error row per expected resource. Nothing in the sample refreshes or withdraws an exported snapshot when credentials expire. [8]

## 2. Cloud services: the assessment is another step

### AWS Config to AWS Audit Manager

**Primary documentation.** In the AWS Config command example, `"ConfigRuleName": "InstanceTypesAreT2micro"` evaluated `"ResourceId": "i-1a2b3c4d"` with `"ComplianceType": "NON_COMPLIANT"`. The same record has three times: ordering `1450314635.065`, invocation `1450314642.948`, recording `1450314645.261`. A different operation exposes `LastFailedInvocationTime`, `LastFailedEvaluationTime`, `LastSuccessfulEvaluationTime` and error details. AWS excludes custom Lambda rules from that status interface. Deleting rule results and starting a fresh evaluation are separate operations. [23–25]

Config can evaluate on changes, periodically or both. Audit Manager maps in-scope evidence to controls. It follows Config triggers for those checks, collects CloudTrail activity continually and calls configuration APIs daily, weekly or monthly. Its evidence details show collection time, identifier, mapping, attributes and resources. `Not applicable` can mean the check service is not enabled **or** that the source is not a compliance check. The public `GetEvidence` response is a type template, not another populated sample of the Config record above. [23, 26, 27]

A delegate can review evidence, comment and change control status. A report can exclude selected evidence; search results can be exported to CSV. An inactive assessment stops collecting but retains prior evidence for review. Separately, after disabling and re-enabling the service, existing assessments can remain available without resuming collection until edited and saved. A reader denied access to `GetEvidence` has a retrieval error, not a new Config judgment. AWS says Audit Manager is closed to new customers. [27–29]

### Azure Policy and Microsoft Defender for Cloud

**Primary documentation.** A Policy Insights response has `"timestamp": "2019-10-09T17:48:05Z"` and `"complianceState": "NonCompliant"`. Evaluation follows assignment and resource events, on-demand triggers and a standard 24-hour cycle. That is not a completion deadline. `Error` covers evaluation problems. `Not registered` in the portal can mean missing permission to read the data, not just an unregistered provider. [30]

For a manual check, a separate Azure attestation (a recorded assertion) example says `"complianceState": "Compliant"`, `"assessmentDate": "2022-11-14T00:00:00Z"` and `"expiresOn": "2023-07-14T00:00:00Z"`. Evidence entries have `sourceUri`. On expiry the state should revert to the policy default, which is `Unknown` unless configured otherwise. The attestation can be deleted. **Inference:** this is a dated judgment with pointers; the example does not establish that the linked bytes are still identical. [31]

Defender's regulatory assessment example reports `"failedResources": 4, "passedResources": 7, "skippedResources": 0, "state": "Failed"`. Another row has ten skipped and `"state": "Skipped"`. These are aggregates, not ten missing documents. Reviewers can drill down, attest manual assessments and link material. PDF/CSV downloads, continuous export and weekly snapshots are distinct. I found no basis for applying the Azure Policy clock to every Defender check. [32, 33]

### Google Cloud Assured Workloads

**Primary documentation.** Monitoring is enabled when a protected folder is created or a framework is applied. The violation API gives this actual **example description**, not a full captured response: `OrgPolicy gcp.resourceLocations has non compliant value.` A violation has a resource name, event start, update and resolution times, state, audit-log link and acknowledgment information. A list query can select violations active during an interval and returns paginated JSON. This is a list of exceptions to expected behavior, not a roster of every passed check. [34–36]

A reviewer can resolve the underlying issue or acknowledge it with a mandatory business reason. Acknowledgment is irreversible for that violation, not a fix; additional changes outside its scope can trigger another unresolved condition. Reading requires separate permissions. Google notes about six hours for violations to appear after framework deployment, not a recurring six-hour check guarantee. I found no documented heartbeat in the displayed violation fields to distinguish no violations from a stopped upstream detector. [34–37]

## 3. Open evidence pipelines and attestations

### OSCAL Compass: information that survives conversion

**Observed practice, project demonstration.** The November 10, 2026 walkthrough used Kubernetes 1.34.0 and Kyverno 1.19.2. A person reviewed generated policy before deployment. The reference collector combined three policy engines into an Open Security Controls Assessment Language (OSCAL) assessment and a separate control summary. One observation has `"title": "kyverno-dsl-container-runs-unprivileged"` and a property `"name": "evaluated-on"` with `"value": "2026-11-10T04:05:52+00:00"`. The run did not keep a separate raw evidence dump. [1, 4]

The summary records below come from `components[0].controls[0]` in two **different** files, not a changing verdict inferred from screenshots. [2, 3]

| Generated on 2026-11-10, UTC | Inputs | Code authentication (`si-7.15`) | Published explanation |
|---|---|---|---|
| 04:16:13 | Three engines | `not-satisfied` | `13 of 34 subject(s) failing, 2 of 2 expected check(s) reported` [2] |
| 04:16:21 | Only the built-in admission-policy engine | `not-assessed` | `no evidence from any of the 2 check(s) this control expects` [3] |

The expected checks come from the component definition, not merely the received results. The narrower run is **not** proof of revoked credentials or an eight-second monitoring cycle. The `c2p-posture/v1` summary is a project interface, not the OSCAL assessment itself. Reviewing generated policy does not mean a person later approved every observation. [1–4]

**Primary documentation and fixture.** Trestle separately demonstrates conversion to **partial** assessment results. In the paired OpenSCAP files, `notselected` survives as a project-namespaced property, not as a pass. The output retains a 2021 result start but the observation's `collected` is `2023-11-30T23:00:03+00:00`. The fixture does not explain the difference. **Inference:** taking the newest date as the test time would misstate this example by years. Neither conversion schedules a new source check or withdraws a prior exported report. [5–7]

### Comply: the ticket is the collection mechanism

**Primary documentation.** The example procedure has `id: "workstation"`, `name: "Collect Workstation Details"`, `cron: "0 0 0 15 4 *"` and asks for an annual inventory including disk encryption status. Its checklist says `Validate responses are received from each`. Comply can schedule tickets, synchronize ticket status to a local cache and build a website from Markdown; tracker integrations include Jira, GitHub and GitLab. This is a published procedure, not a completed customer ticket. [38]

**Inference.** A person collects replies and checks completeness. An open item can expose overdue work, but a scheduler that never created the item leaves no such reminder. A stopped sync can leave an old cache. The cited example does not show a portable export of attachments plus sign-off, or automatic retraction of last year's answer. [38]

### OpenSSF Scorecard: a measurement and a signed release are different outputs

**Observed practice, direct public read.** The Open Source Security Foundation (OpenSSF) project's own public score response on `2026-12-12T01:41:29Z` identifies repository commit `315fcf486ec33d15721263037cf7d5394251e386`, tool version `v5.7.0` and `"name":"Dependency-Update-Tool","score":10,"reason":"update tool detected"`. This is a check on that repository, not an attestation that its software is safe. The endpoint changes over time. [39]

**Primary documentation and code.** The repository's workflow runs on pushes to `main` and a Saturday schedule, publishes results and writes SARIF. The project's separate weekly bulk scan omits some checks, including the very check above, for API cost reasons. Inconclusive and runtime-error constructors both use score `-1`; the number alone cannot distinguish them. Publishing via the action requires identity-token permission. A scheduled job may be delayed or dropped by the host. [40, 41, 57]

**Observed practice, direct public read.** The release workflow separately generates build provenance (a statement about how a file was produced) and runs a verifier against the repository and tag. I downloaded the public `v5.7.0` bundle in memory and decoded `dsseEnvelope.payload` as base64 JSON. The first subject is `scorecard_5.7.0_darwin_amd64.tar.gz`, with SHA-256 fingerprint `d996794804b497d8bb267b8e7c6d5d91416437218cfbae97ecf85c7030c103dc`. Its `predicateType` is `https://slsa.dev/provenance/v0.2`. I did **not** verify its signature or recompute the binary digest. This is actual published content, not an assertion that the signature passed. [42]

**Inference.** A new release needs its own matching evidence. A score for a newer commit neither refreshes nor withdraws the earlier release statement. The cited jobs do not attach an auditor's judgment, and removal from a download location cannot recall existing copies. [39–42, 58]

### CNCF in-toto: Witness and Archivista

**Primary documentation and observed fixture.** In the Cloud Native Computing Foundation (CNCF) in-toto ecosystem, Witness records build steps. Archivista stores related statements and lets clients query and export them, including for disconnected transfer. Decoding the `payload` of its public build fixture shows `"cmd":["go","build","-o=testapp","."],"exitcode":0` in a `command-run/v0.1` entry. Even the file named `fail.attestation.json` contains that same zero exit code. I did not establish the cause of that fixture's name; it is not evidence of a failed build command. [58]

**Observed practice, reported.** A CNCF case study describes Autodesk using Witness in build pipelines and Archivista for storage and policy checks. It does not establish universal performance, auditor acceptance of a particular record, or what happens in an outage. **Inference:** observation is tied to a build step, not a wall-clock refresh. Missing statements can interrupt verification. A retrieved statement still concerns the earlier build. Neither a missed build nor access loss supplies a new statement withdrawing a previous one. [58, 62]

## 4. GRC engineering: what practitioners publish

**Primary practitioner writing.** The governance, risk and compliance (GRC) engineering manifesto favors `GRC-as-Code over tool-specific constructs` and `In-depth continuous assurance over shallow periodic monitoring`. It criticizes screenshot rituals. A follow-up essay argues that automating collection is only one part of testing whether controls work. These are positions, not adoption data. [55]

**Primary teaching example.** The GRC Engineering Club's lab runs on a proposed code change or manual dispatch. It checks the proposed infrastructure plan with Conftest and a second scanner, attempts to upload the plan and results even after earlier failures, and comments on the change. Its configuration names the bundle `grc-evidence-${{ github.run_id }}` and sets `retention-days: 90`. Those are lines from the workflow, **not** an observed successful upload. The comment directs reviewers to the run. [56]

**Inference from the workflow.** The wrapper maps any nonzero Conftest status to `conftest: FAIL`. That label alone cannot distinguish a rule violation from inability to run the tool. An always-attempted upload cannot manufacture a missing input file. A proposed plan is not a post-deployment observation. Retention is not a validity period. GitHub separately warns that scheduled workflows can be dropped under load or disabled in inactive public repositories. That warning applies to schedules, not the lab's change trigger. [12, 56, 57]

## 5. Commercial continuous controls monitoring

These are **vendor claims**, including the vendors' own sample responses. They document offered behavior, not independently observed customer operation, prevalence or comparative effectiveness.

### Drata

The monitoring API sample names `A Version Control System is being Used` with `"checkResultStatus": "PASSED"`, `"checkStatus": "ENABLED"` and `"lastPassedAt": "2025-07-01T16:45:55.246Z"`. It also fills `failedSince` with the same timestamp. This is example data, not a coherent failure history from a customer. [50]

A separate worked case, Test 86, retrieves users from an identity service to check multi-factor authentication (MFA). A user lacking MFA can produce a finding. Drata describes `Failed` as enough data to determine the condition was unmet, `Error` as not enough data to decide, including expired credentials or revoked permissions. Enabled tests run daily or on demand. Disabling a test stops checks; an item exclusion skips that item on future runs and requires a visible business rationale. Inspecting history and rerunning after correction are different from granting an exclusion. [51, 52]

Files have a separate renewal date and `Needs renewal` state. Monitoring details can be exported as CSV. For custom tests, the vendor describes PDF evidence including logic, resources and exclusions, and raw JSON in a text file. Admins and internal auditors can download a requirement's evidence as a ZIP archive. Those role descriptions do not establish default external-auditor rights. I did not find a guaranteed state change after a scheduled run that never starts. [51–54]

### Vanta

The list API example includes `"id": "aws-account-access-removed-on-termination"`, `"lastTestRunDate": "2024-06-18T20:17:38.463Z"` and `"status": "OK"`. The schema example also includes text describing failure; that text is not the outcome. A **separate** entity example has `"entityStatus": "FAILING"`. They are not demonstrated to be the same execution. [43]

Rules evaluate synchronized records. Vanta describes hourly automated tests, yet also says `Data is only as fresh as your last successful sync.` Request history displays retrieval times and response status. An uploaded document approaching renewal can still pass; only expired files give a different result. I found no single maximum age for every integration or guarantee that a missed sync immediately turns every dependent test red. [44, 46, 47, 49]

Audit evidence can be ready, auditor-approved, flagged or not applicable. Deactivating a test can mark evidence not applicable. In Vanta's example, an April 6 failure can appear in a retrospective audit created May 1, but the test can be absent from the evidence view if it became inapplicable by May 1 through scope change or integration removal. This describes **visibility**, not proven deletion from storage. [45, 48]

Workpaper PDF and CSV are available. Large workpapers can omit raw data. The auditor view excludes raw API requests and responses; the scope shown also depends on the test experience. A reviewer can flag evidence and a customer can resubmit with a comment. The audit view, the operator's troubleshooting view and a downloaded copy are not interchangeable. [45–49]

## Comparison by workflow

“Sample” means public example or test data, not a production user. “Reported” identifies a named case, not an independent audit. “External” means no human approval was shown **in that output**, not that no one reviews it. Missing automatic expiry is a limit of the cited path, not a finding about every deployment.

| Producer | Record and export | Refresh | Failure, gap or withdrawal | Human review | Evidence of use |
|---|---|---|---|---|---|
| OPA | Decision, JSON batches | Request, then upload | Undefined result, retry, possible drops | External | LY reported validation, not its logs [9–11, 62] |
| Conftest | File finding, JSON/JUnit/SARIF | Invocation or build | Warning differs from failure; no next-run marker | Rule exception or change review | Sample and teaching lab [12, 56] |
| Kyverno | Live policy report, Kubernetes JSON | Admission and periodic rescan | `error`, `skip`, `fail`; row removed with resource | Policy exception, inspection | Fixture, cluster demo, Razorpay reported [1, 13–15, 62] |
| InSpec | Test results, JSON/HTML | Profile execution | Enhanced error versus failure; waiver may mask overall failure | Justified waiver | Fixture [16–18] |
| OpenSCAP | Rule result, XML/ARF/HTML | Scan | Error, untested or failed; historical file remains | Report inspection | Paired translation fixtures [5–7, 19] |
| Cloud Custodian | Matches, JSON/logs/CSV | Pull, event or schedule | Empty list differs from role or policy error | Inspect records and logs | Code and fixture [20, 21] |
| Prowler | Finding, CSV/OCSF JSON | Invocation or service schedule | Check failure, logging error, mute, no schedule | Suppression, external review | Documentation sample [22] |
| Steampipe and Powerpipe | Resource row, CSV/JSON/HTML/snapshot | Query run | `alarm`, `error`, `skip`, `info` | Manual instructions, external judgment | Published benchmark and test fixture [8] |
| AWS Config and Audit Manager | Resource evaluation, evidence API, CSV/report | Trigger or source schedule | Invocation/evaluation clocks; inactive assessment retains history | Delegation, comments, report selection | Provider samples, no tenant inspected [23–29] |
| Azure Policy and Defender | State and aggregate APIs, PDF/CSV/stream | Events, daily policy cycle; separate exports | Error, unreadable, skipped, expiring manual assertion | Attestation with optional links | Provider samples [30–33] |
| Google Assured Workloads | Violation JSON, audit-log link | Managed monitoring; interval unconfirmed | Exception, resolved, unresolved; access separate | Acknowledgment with reason | API example text only [34–37] |
| Trestle and Compliance to Policy | Partial conversion or assessment JSON plus separate summary | Conversion or collector run | Unselected rule or missing expected check | Policy review before deployment | Fixtures and captured cluster runs [1–7] |
| Comply | Markdown procedure, tracker ticket, website | Scheduled ticket and sync | Missing ticket or stale cache possible | Checklist and attachments | Procedure template [38] |
| OpenSSF Scorecard | Score JSON/SARIF; separate release bundle | Push, schedule, release | `-1` inconclusive or error; missing job | External review, automated release verification | Live response and release inspected [39–42] |
| Witness and Archivista | Build-step statement, query/export | Per build | Missing statement differs from recorded exit code | Policy verification, external review | Fixture and reported Autodesk deployment [58, 62] |
| GRC engineering lab | Plan plus check files and comment | Change or dispatch | Attempts upload on failure; finite retention | Change review | Instructional only [55–57] |
| Drata | Test and history, CSV/PDF/JSON/ZIP | Daily or requested | Failed versus error; exclusion, disabled or renewal due | Exclusion reason, audit access | Vendor only [50–54] |
| Vanta | Test and entity, API/PDF/CSV | Hourly tests on synced data | Scope can hide prior failure; renewal separate | Auditor flags or approves | Vendor only [43–49] |
| Small teams | Files, lists, links, shared folders | Owner calendar or request | Missing sample, inaccessible location, stale copy | Owner and auditor inspect | Named firsthand accounts [59–61] |

## The small-organization baseline

**Observed practice, self-reported.** Mailbutler describes using SharePoint for its information security documentation, spreadsheets for risk and assets and an independent professional for yearly audits. TalkJS describes one person collecting material from work already happening in Slack rather than moving the whole team into a compliance product. These accounts establish actual use of ordinary tools, not that either team kept a particular evidence spreadsheet. [59]

Tallyfy describes a repository and shared Google Drive folders arranged for auditors. Its write-up about answering a sample request describes a file called `8634.pdf` while examining change `8642`. The mismatch required checking the contents before relying on the name. The auditor requested screenshots. This is a first-person account of a **partly automated** workflow, not a claim that the team worked entirely by hand. [60]

**Published practitioner guidance, not a survey.** SOC2Prep gives the filename `2026-09-01_population_leavers.csv`, a tracker with control, artifact, cadence, owner and path, and calendar reminders. A population is the complete list from which an auditor chooses examples. One convincing screenshot is not that list. [61]

**Inference, one person offline.** On Monday a person saves a dated export, records the shared-drive link and marks the review in a spreadsheet. On Tuesday the shared file is replaced. On Wednesday offline, the person can open Monday's copy and read the recorded judgment. They cannot tell whether the remote link now opens, whether its contents match or whether a new check failed. With only a shortcut or a local note pointing to it, they cannot even reread Monday's evidence. A later correction in the shared folder does not recall earlier emailed copies. This example needs no server running locally and is not a claim about actual changes at the named companies. [31, 59–61]

## Where exchange works and where it stops

**Inference bounded to the cited interfaces.** “Standard” means a published exchange format applicable to this handoff, not automatic lossless transfer. “Convention” means shared practice or a community interface. “Product-specific” includes open project interfaces. “No applicable standard here” means the identified formats do not define the named operation at this boundary. “Nothing found” means the search did not establish a common contract, not proof of nonexistence.

| Handoff | Classification | What crosses and what does not |
|---|---|---|
| Service or identity directory to collector | Product-specific | Provider requests, permissions and sync status. A successful request need not include every intended account. [25, 30, 35, 44, 51] |
| Request or file to policy decision | Product-specific, shared rule language | OPA and Conftest share Rego, not a single result contract. HTTP success does not define the answer. [9–12] |
| Scanner to code-review system | Standard with consumer limits | Conftest emits SARIF 2.1.0. GitHub consumes a subset with size and display limits. A finding can travel; auditor acceptance is not an outcome of upload. [12, 63] |
| Host scan to converter | Standard input, project-specific mapping | OpenSCAP XML/ARF carries rule outcomes. Trestle's partial result uses its own property namespace; the source rule's selection status matters. [5–7, 19] |
| Cluster check to report reader | Community interface | PolicyReport is shared across producers and readers; the retired working group points to OpenReports. Version, persistence filters and resource deletion matter. Not a history guarantee. [13–15] |
| Cloud finding to another tool | Standardized event format plus implementation conventions | Prowler exports OCSF JSON. Its check outcome and lifecycle status are separate. Export does not specify the next scan or a reviewer's acceptance. [22] |
| Checks to assessment | Published OSCAL model plus project-specific adapters | Results can travel. The demonstration uses a separate component definition and custom summary for expected versus observed checks. A results-only transfer cannot reproduce that denominator from missing rows. [1–7, 64] |
| Build to verifier | Shared in-toto statement and signing conventions, producer-specific content | Scorecard's release and Witness carry different claims. A verifier needs a matching subject and policy. Passing a signature check does not evaluate a current business control. [42, 58, 65] |
| File or issue to reviewer | Convention | Filename, spreadsheet path, URL, issue checklist, screenshots and exports. No common interpretation of “done” was established. [38, 59–61] |
| Review or waiver to audit package | Product-specific | Azure's expiring attestation, Google's permanent acknowledgment, Drata's exclusion and Vanta's auditor approval have different objects and effects. No applicable rule in the cited result formats translates one into another. [17, 31, 35–37, 45, 52, 63–65] |
| Scheduler or connector to downstream reader | Nothing found across this sample | Config exposes run-health clocks; GitHub can drop a schedule; Vanta distinguishes sync from test. I found no shared obligation to emit a dated “expected but never ran” event across these interfaces. [25, 44–47, 57] |
| Live record withdrawal to already delivered copy | No applicable standard in the examined export paths | Removing a cluster row, excluding evidence from a report or changing audit scope operates on the source view. The cited static file formats and download mechanisms do not implement recall of copies held offline. This is narrower than saying revocation mechanisms do not exist. [13, 27–29, 45–49, 58, 63–65] |

## Claim ledger

1. **Observed practice, published run:** an observed failure became a gap when expected checks were omitted, without demonstrated remediation. [1–3, steps 8–10 and first control]
2. **Primary documentation:** a successful transport can carry no decision at all. [10, Data API, undefined document]
3. **Primary documentation:** rule invocation failure, evaluation failure and resource noncompliance have distinct representations. [24, 25, `ComplianceType` and status fields]
4. **Primary documentation:** retaining a historical assessment does not imply ongoing collection. [28, 29, inactive assessment and re-registration]
5. **Primary documentation:** an attestation can expire independently of its evidence URLs. [31, `expiresOn`, `assessmentDate`, `evidence`]
6. **Observed practice, public data:** the project score and signed release name different subjects and commits. [39, 42, `repo.commit` versus release configuration source]
7. **Vendor claim:** failed evaluation criteria and an inability to obtain data have different test states. [51, Failed and Error]
8. **Vendor claim:** an earlier failure can be invisible in an audit view after scope loss. [48, May 1 example]
9. **Observed practice, self-report:** teams can collect from existing collaboration tools and supply selected material to an auditor. [59, 60]
10. **Inference:** without an independent statement of expected scope, receiving no negative rows is insufficient to distinguish an all-clear from missing observations. [1–3, 13, 20, 25, 57]

## What I could not establish

- **Scope of search:** public English-language product manuals, application programming interface (API) examples, repositories, release data, practitioner writing and named case studies accessed December 12, 2026. Searches covered the named tools and terms for evidence exports, permission loss, stale checks, exceptions, result status, audit access, schedules and manual collection. The exchange analysis follows the actual producer and consumer examples above, not every version of every standard, private integration, contract, auditor portal or industry profile.
- **No tenant testing.** I did not connect cloud accounts, induce outages, run production scanners or inspect private customer evidence. There is no populated Audit Manager or Google violation payload from a customer here. The Config example, Google example text, product templates and signed public artifacts have different evidentiary weight.
- **No general service guarantee.** I could not establish an upper bound on every sync or detection delay, a universal timeout that marks old passes stale, or whether every product retains recoverable history after loss of access. An authorization failure for the reader does not establish that collection stopped for the service.
- **No prevalence estimate.** Project fixtures show implementation, not adoption. Operator stories and foundation case studies are selective, and commercial manuals cannot show effectiveness or market share. The small-team accounts do not measure how many organizations lack platform staff. No universal reviewer acceptance of screenshots, raw logs or signatures was established.
- **No design conclusion.** The observations concern [evidence review](/concepts/evidence-coverage-and-review/) and [independent producers](/concepts/producing-vaults-outside-obsidian/), not which tool, storage model or coverage rule to choose.

## Sources

Access date for **every link** below: **2026-12-12**. Section names, operations and file locations identify the passages used. Repository links with commit identifiers pin the examples; service help pages and the live Scorecard API can change.

1. OSCAL Compass, [KubeCon NA 2026 walkthrough](https://github.com/oscal-compass/compliance-to-policy/blob/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/WALKTHROUGH.md), steps 8–10 and “What is committed here”; [capture context](https://github.com/oscal-compass/compliance-to-policy/blob/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/README.md).
2. OSCAL Compass, [three-engine posture JSON](https://raw.githubusercontent.com/oscal-compass/compliance-to-policy/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/out/posture.json), `generatedAt`, first component, first control.
3. OSCAL Compass, [one-engine posture JSON](https://raw.githubusercontent.com/oscal-compass/compliance-to-policy/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/out-vap/posture.json), same locations and check remarks.
4. OSCAL Compass, [assessment results](https://raw.githubusercontent.com/oscal-compass/compliance-to-policy/1f874820a6c3bd5b35d8c38bcf611460e8be7819/docs/end-to-end/out/assessment-results.json), first observation and properties.
5. Compliance Trestle, [demonstrations](https://oscal-compass.dev/compliance-trestle/latest/demos/), “Convert a xccdf result into a partial assessment-results”.
6. Trestle, [OpenSCAP ARF test input](https://raw.githubusercontent.com/oscal-compass/compliance-trestle/6ceb423f1a16b0e8cf172d87a82b34d17ddbc7c8/tests/data/tasks/xccdf/input-oscap-arf-results/results_arf.xml), both `rule-result` elements.
7. Trestle, [matching test output](https://raw.githubusercontent.com/oscal-compass/compliance-trestle/6ceb423f1a16b0e8cf172d87a82b34d17ddbc7c8/tests/data/tasks/xccdf/output-oscap-arf-results/results_arf.oscal.json), `results[0]`, `observations`, `props`, `collected`.
8. Turbot, [Steampipe overview](https://steampipe.io/docs), [AWS compliance benchmark instructions](https://github.com/turbot/steampipe-mod-aws-compliance/blob/c652ac6e183e31be662b9b0b4dbc2b29f21e2e4a/README.md), Powerpipe [control statuses](https://powerpipe.io/docs/powerpipe-hcl/control), [benchmark export](https://powerpipe.io/docs/reference/cli/benchmark) and [all-alarm fixture](https://raw.githubusercontent.com/turbot/powerpipe/90e8f2017f0634ecffff016a87ffafde84f05633/tests/acceptance/test_data/templates/expected_all_alarm.txt).
9. OPA, [Decision Logs](https://www.openpolicyagent.org/docs/management-decision-logs), upload example, field table, retry and masking.
10. OPA, [REST API](https://www.openpolicyagent.org/docs/rest-api), Data API, response for an undefined document.
11. OPA, [Configuration](https://www.openpolicyagent.org/docs/configuration), `decision_logs.reporting`, event and size buffer limits.
12. Conftest, [policy language](https://www.conftest.dev/), [Output](https://www.conftest.dev/output/), JSON and SARIF examples, [Options](https://www.conftest.dev/options/), `--fail-on-warn`, and [Exceptions](https://www.conftest.dev/exceptions/).
13. Kyverno, [Policy Reports](https://kyverno.io/docs/guides/reports/), Admission and Background Results, Report Result Logic, Background Scans and persisted results.
14. OSCAL Compass, [Kyverno report fixture](https://raw.githubusercontent.com/oscal-compass/compliance-to-policy/1f874820a6c3bd5b35d8c38bcf611460e8be7819/go/pkg/testdata/kyverno/policy-reports/policyreports.wgpolicyk8s.io.yaml), first item and result, 2023-10-18.
15. Kubernetes working group, [archived Policy Report API](https://github.com/kubernetes-retired/wg-policy-prototypes/tree/master/policy-report), Concepts and migration notice; [OpenReports](https://openreports.io/), About.
16. Chef InSpec, [reporter input fixture](https://raw.githubusercontent.com/inspec/inspec/4440c0f4f77d681cd633ad5f79f370dbac48f544/test/fixtures/reporters/run_data.json), `controls`; [7.3 reporters](https://docs.chef.io/inspec/7.3/configure/reporters/), output options and enhanced outcomes.
17. Chef InSpec 7.3, [Waivers](https://docs.chef.io/inspec/7.3/configure/waivers/), `run`, `justification`, `expiration_date`.
18. Chef InSpec 7.3, [CLI reference](https://docs.chef.io/inspec/7.3/reference/cli/), `inspec exec`, `--distinct-exit` and Exit codes.
19. OpenSCAP, [1.3 manual](https://static.open-scap.org/openscap-1.3/oscap_user_manual.html), evaluation, ARF information and rule result meanings; [OpenSCAP Base](https://www.open-scap.org/tools/openscap-base/), supported checks.
20. Cloud Custodian, [policy execution](https://github.com/cloud-custodian/cloud-custodian/blob/ffb0e830826b16970334ee6c5dfbf3391295e50f/c7n/policy.py), `PullMode`, [command failures](https://github.com/cloud-custodian/cloud-custodian/blob/ffb0e830826b16970334ee6c5dfbf3391295e50f/c7n/commands.py), `errored_policies`, and [running-instance fixture](https://raw.githubusercontent.com/cloud-custodian/cloud-custodian/ffb0e830826b16970334ee6c5dfbf3391295e50f/tests/data/output/ec2-running-instances/resources.json).
21. Cloud Custodian, [AWS monitoring](https://cloudcustodian.io/docs/aws/usage.html), S3 Logs & Records and Reports; [Lambda support](https://cloudcustodian.io/docs/aws/lambda.html), events and periodic execution.
22. Prowler, [CLI reporting](https://docs.prowler.com/user-guide/cli/tutorials/reporting.md), CSV and JSON-OCSF example; [mutelisting](https://docs.prowler.com/user-guide/cli/tutorials/mutelist.md), output changes; [logging](https://docs.prowler.com/user-guide/cli/tutorials/logging.md), levels; [scan scheduling](https://docs.prowler.com/user-guide/tutorials/prowler-scan-scheduling.md), service distinctions.
23. AWS Config, [rule components](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config_components.html), trigger types.
24. AWS CLI, [get-compliance-details-by-config-rule](https://docs.aws.amazon.com/cli/latest/reference/configservice/get-compliance-details-by-config-rule.html), first example evaluation.
25. AWS Config, [ConfigRuleEvaluationStatus](https://docs.aws.amazon.com/config/latest/APIReference/API_ConfigRuleEvaluationStatus.html), timestamps and limitations; [DeleteEvaluationResults](https://docs.aws.amazon.com/config/latest/APIReference/API_DeleteEvaluationResults.html).
26. AWS Audit Manager, [How evidence is collected](https://docs.aws.amazon.com/audit-manager/latest/userguide/how-evidence-is-collected.html), resource assessment and evidence collection frequency.
27. AWS Audit Manager, [Reviewing evidence](https://docs.aws.amazon.com/audit-manager/latest/userguide/review-evidence.html), Summary and Attributes; [GetEvidence](https://docs.aws.amazon.com/audit-manager/latest/APIReference/API_GetEvidence.html), response syntax and errors; [Evidence](https://docs.aws.amazon.com/audit-manager/latest/APIReference/API_Evidence.html), `complianceCheck`.
28. AWS Audit Manager, [overview](https://docs.aws.amazon.com/audit-manager/latest/userguide/what-is.html), availability, exports and delegation; [removing evidence from a report](https://docs.aws.amazon.com/audit-manager/latest/userguide/generate-assessment-report-remove-evidence.html); [inactive assessments](https://docs.aws.amazon.com/audit-manager/latest/userguide/change-assessment-status-to-inactive.html).
29. AWS Audit Manager, [assessment and evidence collection issues](https://docs.aws.amazon.com/audit-manager/latest/userguide/evidence-collection-issues.html), disabled security controls and pre-existing assessments after re-registration.
30. Microsoft Azure Policy, [evaluation triggers](https://learn.microsoft.com/en-us/azure/governance/policy/how-to/get-compliance-data), [compliance states](https://learn.microsoft.com/en-us/azure/governance/policy/concepts/compliance-states), and [Policy States, subscription query](https://learn.microsoft.com/en-us/rest/api/policyinsights/policy-states/list-query-results-for-subscription?view=rest-policyinsights-2019-10-01), response example, API 2019-10-01.
31. Microsoft Azure Policy, [attestation structure](https://learn.microsoft.com/en-us/azure/governance/policy/concepts/attestation-structure), example, properties and lifecycle; [manual effect](https://learn.microsoft.com/en-us/azure/governance/policy/concepts/effect-manual), `defaultState`.
32. Microsoft Defender for Cloud, [regulatory assessment list](https://learn.microsoft.com/en-us/rest/api/defenderforcloud/regulatory-compliance-assessments/list?view=rest-defenderforcloud-2019-01-01-preview), sample response, API 2019-01-01-preview.
33. Microsoft Defender for Cloud, [regulatory compliance dashboard](https://learn.microsoft.com/en-us/azure/defender-for-cloud/regulatory-compliance-dashboard), Your Actions, reports and continuous export.
34. Google Cloud Assured Workloads, [monitor folders](https://docs.cloud.google.com/assured-workloads/docs/monitor-folder), status, permissions and exceptions; [monitor frameworks](https://docs.cloud.google.com/assured-workloads/docs/monitor-frameworks), enablement.
35. Google Cloud Assured Workloads v1, [Violation](https://docs.cloud.google.com/assured-workloads/docs/reference/rest/v1/organizations.locations.workloads.violations), description, State and timestamps; [list](https://docs.cloud.google.com/assured-workloads/docs/reference/rest/v1/organizations.locations.workloads.violations/list), interval and pagination.
36. Google Cloud Assured Workloads v1, [acknowledge](https://docs.cloud.google.com/assured-workloads/docs/reference/rest/v1/organizations.locations.workloads.violations/acknowledge), permanence and `comment`.
37. Google Cloud Assured Workloads, [manage frameworks](https://docs.cloud.google.com/assured-workloads/docs/manage-frameworks), delay after deployment.
38. StrongDM Comply, [commands and ticketing integrations](https://github.com/strongdm/comply/blob/aab484948d71417e35a079c0395bcf42e16a8dd9/README.md) and [workstation procedure](https://github.com/strongdm/comply/blob/aab484948d71417e35a079c0395bcf42e16a8dd9/example/procedures/workstation.md).
39. OpenSSF Scorecard, [live public project result](https://api.scorecard.dev/projects/github.com/ossf/scorecard), `date`, `repo`, `scorecard` and `checks`, read 2026-12-12 for commit `315fcf486ec33d15721263037cf7d5394251e386`.
40. OpenSSF Scorecard, [analysis workflow](https://github.com/ossf/scorecard/blob/315fcf486ec33d15721263037cf7d5394251e386/.github/workflows/scorecard-analysis.yml), trigger and publication; [README](https://github.com/ossf/scorecard/blob/315fcf486ec33d15721263037cf7d5394251e386/README.md), Public Data and REST API.
41. OpenSSF Scorecard, [check result constructors](https://github.com/ossf/scorecard/blob/315fcf486ec33d15721263037cf7d5394251e386/checker/check_result.go), `InconclusiveResultScore`, `CreateRuntimeErrorResult`; [action requirements](https://github.com/ossf/scorecard-action/blob/df56f2da613afd0cc697279be0dc6885df9bce34/README.md), publishing results.
42. OpenSSF Scorecard, [release workflow](https://github.com/ossf/scorecard/blob/315fcf486ec33d15721263037cf7d5394251e386/.github/workflows/goreleaser.yaml), provenance and verification jobs; [v5.7.0 published bundle](https://github.com/ossf/scorecard/releases/download/v5.7.0/multiple.intoto.jsonl), decoded first subject and `predicate.invocation.configSource`.
43. Vanta developer hub, [list tests](https://developer.vanta.com/api-reference/tests/list-tests) and [get test entities](https://developer.vanta.com/api-reference/tests/get-test-entities-by-test-id), first response examples.
44. Vanta, [test concepts](https://developer.vanta.com/docs/concepts/tests.md), rule evaluation and rollup; [troubleshooting](https://help.vanta.com/en/articles/15461420-vanta-mcp-troubleshooting-and-faq), stale data and last successful sync.
45. Vanta, [Audit Evidence](https://help.vanta.com/en/articles/11345427-audit-evidence), Evidence Status and resubmission, 2026-02-25.
46. Vanta, [exporting data](https://help.vanta.com/en/articles/14998654-exporting-your-data-from-vanta), Automated test evidence, cadence and workpaper limitations.
47. Vanta, [automated test evidence](https://help.vanta.com/en/articles/11345529-automated-test-evidence), API Requests and Exports; [auditor visibility](https://help.vanta.com/en/articles/11345526-auditor-visibility-into-test-data), Example Scenarios.
48. Vanta, [automated test history](https://help.vanta.com/en/articles/11345515-automated-test-history), integration removal and observation-window example, 2025-10-16.
49. Vanta, [managing documents](https://help.vanta.com/en/articles/11345479-managing-documents), compliance status table and renewal.
50. Drata, [Monitoring Tests API v2](https://developers.drata.com/openapi/reference/v2/tag/Monitoring-Tests/), workspace list, first successful response sample.
51. Drata, [monitoring overview](https://help.drata.com/en/articles/13391811-monitoring-overview), actions and results; [Failed and Error](https://help.drata.com/en/articles/13392089-filter-and-search-tests-in-monitoring-new-experience); [Test 86](https://help.drata.com/en/articles/4776841-test-86-mfa-on-identity-provider), scope and findings.
52. Drata, [individual test details](https://help.drata.com/en/articles/13392374-view-and-manage-test-details-new-experience), history, findings and exclusions.
53. Drata, [evidence overview](https://help.drata.com/en/articles/13404035-evidence-overview), renewal states; [custom test downloads](https://help.drata.com/en/articles/13414137-download-audit-evidence-for-a-custom-test-new-experience), PDF and raw JSON.
54. Drata, [evidence from the Audits page](https://help.drata.com/en/articles/13893605-view-and-open-evidence-from-the-audits-page-new-experience), required roles and Download all.
55. [GRC Engineering Manifesto](https://grc.engineering/), practices and values; [Your GRC Program Serves the Audit. The Best GRC Engineering Programs Don't](https://grcengineer.com/p/your-grc-program-serves-the-audit-the-best-grc-engineering-programs-don-t/), collection versus control testing.
56. GRC Engineering Club, [Lab 4.3: Building a GRC Evidence Pipeline](https://github.com/GRCEngClub/cgep-labs/blob/main/guides/04_03_grc_evidence_pipeline.md), workflow, upload and two-change demonstration.
57. GitHub Actions, [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), `schedule` note on delays, dropped jobs and inactivity.
58. In-toto, [Witness](https://github.com/in-toto/witness/blob/1eaafd56616bdf6c136e80ab92a9a0944e6c0ced/README.md), capabilities; [Archivista](https://github.com/in-toto/archivista/blob/e7211a0d5f3d6e29f120d2bde1ce8e43c5861164/README.md), query and export; [build](https://raw.githubusercontent.com/in-toto/archivista/e7211a0d5f3d6e29f120d2bde1ce8e43c5861164/test/build.attestation.json) and [fail](https://raw.githubusercontent.com/in-toto/archivista/e7211a0d5f3d6e29f120d2bde1ce8e43c5861164/test/fail.attestation.json) fixtures, decoded `command-run` entries.
59. Mailbutler, [ISO 27001 certification agency experience](https://www.mailbutler.io/blog/inside-mailbutler/iso-27001-certification-agency/), “What we did instead”; TalkJS, [in-house certification account](https://talkjs.com/resources/how-we-got-iso-27001-certified-without-consultants-or-expensive-grc-tools/), collection from Slack.
60. Tallyfy operator, [repository and shared-drive organization](https://amitkoth.com/replace-soc2-compliance-platform-ai-google-drive/) and [sample-request write-up](https://amitkoth.com/watch-real-soc2-audit-sample-request-16-minutes/), mismatched file and auditor request. Written accounts, not independent inspection of the files.
61. SOC2Prep, [Collecting SOC 2 evidence without a platform](https://soc2prep.ca/soc-2-evidence-without-a-platform), folder layout, naming, calendar and tracker.
62. CNCF case studies: [LY Corporation](https://www.cncf.io/case-studies/ly-corporation/), configuration validation; [Razorpay](https://www.cncf.io/case-studies/razorpay/), policy as code; [Autodesk](https://www.cncf.io/case-studies/autodesk/), Witness and Archivista.
63. OASIS, [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/sarif-v2.1.0-os.html), scope, 2020-03-27; GitHub, [SARIF support](https://docs.github.com/en/code-security/reference/code-scanning/sarif-files/sarif-support), supported subset and limits.
64. NIST, [OSCAL assessment results model](https://pages.nist.gov/OSCAL/learn/concepts/layer/assessment/assessment-results/), Purpose.
65. Sigstore, [verifying in-toto attestations](https://docs.sigstore.dev/cosign/verifying/attestation/), verification, custom policy and missing-attestation caveat; GitHub, [artifact attestations](https://docs.github.com/en/actions/concepts/security/artifact-attestations), generation and verification.
