# Crosswalker Roadmap

[Documentation roadmap](https://crosswalker.io/reference/roadmap/)

Crosswalker helps you import frameworks into Obsidian, map them to one another and to evidence, and query the results. **The next release is not ready yet.** If the milestone hub and this page disagree, the hub wins. `0.1.6` is the latest published prerelease. `0.1.8` is the unpublished tester candidate and replaces the `0.1.7` draft. A milestone number describes work, not necessarily a published version.

**Status last verified:** 2026-12-24 for the release row against `package.json`, `manifest.json` and `versions.json`. 2026-12-23 for the query row against its milestone page. Other rows: 2026-12-13 — verified against the [milestone hub](https://crosswalker.io/reference/roadmap/milestones/), `manifest.json`, git tags, `src/`, `cli/`, `spec/`, tests, [Unreleased](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#unreleased--v01-implementation-in-progress-2026-05-04--present) and merged changes through PR #184.

## Where we are

The foundations through [v0.1.5](https://crosswalker.io/reference/roadmap/milestones/v0-1-5-tier-2-sidecar/) and the [v0.1.8](https://crosswalker.io/reference/roadmap/milestones/v0-1-8-audit-trail/) audit milestone have recorded sign-offs. The [hub](https://crosswalker.io/reference/roadmap/milestones/) gives dates and limits. For what changed since the last tag, see [Unreleased](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#unreleased--v01-implementation-in-progress-2026-05-04--present).

| Active milestone | What remains before closure |
|---|---|
| [v0.1.6](https://crosswalker.io/reference/roadmap/milestones/v0-1-6-bases-query-layer/) Queries | Decide whether imports must insert [Bases views](https://crosswalker.io/features/saved-queries/) automatically. Complete the remaining manual checks. |
| [v0.1.7](https://crosswalker.io/reference/roadmap/milestones/v0-1-7-exporters/) Portability | Check the typed table in desktop Excel. Assess large-vault responsiveness. Decide where exports go and confirm replay and interchange limits. |
| [v0.1-RC](https://crosswalker.io/reference/roadmap/milestones/v0-1-rc-bundle-and-ship/) Release | Owner decision: one control changed or one file rewritten when the source fingerprint changes? Close interface and public wording gaps, check a clean install and mobile use, verify the `0.1.8` draft downloads, then decide whether to publish it. Store submission is optional and on hold. |

**Next:** finish those checks before declaring v0.1 complete. The [size target](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#changed-smaller-release-download-2026-12-11) was met again on 2026-12-14. The Quality gate checks the licence notices and compressed install size after the production build. Preserve user data and reject false completion before pursuing [ingestion optimizations](https://crosswalker.io/agent-context/zz-log/2026-09-05-ingestion-safety-and-staged-performance/).

## Deterministic avenues: command line and live demo

The goal is the same result from Obsidian or a script. See [producing vaults outside Obsidian](https://crosswalker.io/concepts/producing-vaults-outside-obsidian/), the [outside-the-plugin decision](https://crosswalker.io/agent-context/zz-log/2026-10-29-outside-the-plugin-invariant/) and the [UI and command line parity register](https://crosswalker.io/reference/ui-cli-parity/).

- [x] 2026-10-28: [Initial command line](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#added-command-line-for-import-validate-and-export-2026-10-27).
- [x] 2026-11-18: [Build the demo vault from a stack file](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#added-build-a-vault-from-a-stack-file-2026-11-18).
- [x] 2026-12-10: [Open, save and preview a stack file and download supported builds](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#added-preview-a-stack-build-and-download-a-separate-vault-2026-12-10).
- [ ] Add `import`, `derived-mappings` and `report` to isolated builds in Obsidian (`src/import/stack/stack-browser-build.ts`).
- [ ] Make a live demo available to the public using only redistributable material. A private test is not public access.

## Run inside OpenClast (browser-hosted Obsidian)

Run the unmodified plugin. Report host gaps to the host rather than adding plugin-specific workarounds. See [compatibility evidence](https://crosswalker.io/agent-context/zz-log/2026-10-03-tier2-worker-persistence-synthesis/#4-what-the-openclast-collaboration-established) and the [worker decision](https://crosswalker.io/agent-context/zz-log/2026-10-03-tier2-worker-persistence-synthesis/#3-narrowing-the-ch-23-commitment).

- [x] 2026-12-10: [Recover the search index after a worker crash](https://github.com/cybersader/crosswalker/blob/main/CHANGELOG.md#fixed-the-search-index-can-recover-during-a-session-2026-12-10).
- [x] 2026-12-11: Check the unpacked build against the 10 MiB host limit ([build measurement](https://github.com/cybersader/crosswalker/pull/144), [packaging decision](https://crosswalker.io/agent-context/zz-log/2026-10-03-tier2-worker-persistence-synthesis/)). Recheck each candidate.
- [ ] Confirm a host rerun before updating the worker compatibility entry. A desktop run is not a browser-host sign-off.

## Other open decisions

- [ ] Revisit deferred vector search. The 2026-11-06 [packaging checkpoint](https://crosswalker.io/agent-context/zz-log/2026-05-06-wasm-a-pivot-synthesis/) is overdue.
- [ ] Decide how query helpers should filter by mapping review status (`src/tier2/schema.sql`, `src/tier2/queries.ts`) and whether to expose a coverage-gap query alongside the [report](https://crosswalker.io/concepts/evidence-coverage-and-review/).
- [ ] Evaluate the [evidence pilot](https://crosswalker.io/agent-context/zz-log/2026-12-13-evidence-beyond-vault-files-synthesis/). Reusing a check across controls is an aim, not approval of every linked control. Storage, coverage rules and exchange remain open.

<span id="formats--import-anything-transform-it-properly"></span>

## Formats / Acquire: "Import anything, transform it properly" (v0.2)

Keep acquisition separate from transformation so a download cannot silently replace the source a recipe expects.

- [ ] **JSONL parser**: not supported yet
- [ ] **Source fetch automation**: needs a per-framework rights model (fetching a restricted workbook for a user differs from pointing at it) and a pinning story so automation never silently replaces the source a recipe or replay expects
- [ ] **Remote acquisition**, kept separate from recipe transformation and layout policy
- [ ] **Verified source cache and offline replay**: pin source bytes and offer optional retention under the [Run again decision](https://crosswalker.io/agent-context/zz-log/2026-10-02-recipe-run-again-synthesis/).
- [ ] **Tag and wikilink layout levels and `graph_edges`** (`spec/recipe.schema.json`, `src/render/mechanisms/`).
- [ ] **[Transform system](https://crosswalker.io/features/generation-engine/#column-roles) breadth** ([research](https://crosswalker.io/agent-context/zz-log/2026-04-03-transform-engine-research/))

### Recipe authoring with AI assistance

Keep the full [recipe](https://crosswalker.io/concepts/terminology/) intact on a round trip with an assistant. Preview and require consent before sending anything ([fidelity decision](https://crosswalker.io/agent-context/zz-log/2026-07-21-portable-import-recipe-fidelity-synthesis/)).

- [ ] **Paste-JSON entry** beside the existing file import
- [ ] **Context-pack command**: copy [`spec/recipe.schema.json`](https://crosswalker.io/agent-context/v0-1-schema-spec/), the recipe and the source's column headers in one action
- [ ] **Validate-on-paste**: name the offending field and the action at paste time

## Crosswalks: remaining items

Prioritize gaps in the [parity register](https://crosswalker.io/reference/ui-cli-parity/) rather than duplicating existing mapping imports.

- [ ] **Command-line mapping workflows**: import typed tables with their release files and close the remaining review, conversion and batch gaps (`tools/parity/capabilities.ts`, [decision](https://crosswalker.io/agent-context/zz-log/2026-10-27-cli-and-live-demo-near-term/)).
- [ ] **Community-contributed recipes** beyond the bundled framework stacks

## Pass-2 link minimizer (v0.3)

- [ ] Pass 2 of `render()` downgrades unambiguous full-path wikilinks to basenames when `linkStyle: shortest` (schema-reserved; [Ch 22 synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-04-target-structure-synthesis/))

## Optional external Python producer (v0.5)

- [ ] Design an opt-in desktop producer over a JSON-lines protocol. Do not assume a `producer` field in `spec/recipe.schema.json` ([Ch 23 synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-04-bundle-engine-language-synthesis/)).

<span id="performance--v10-companion-plugins"></span>

## Performance: v1.0+ companion plugins

Researched 2026-05-02 and reframed by the [v0.1 stack pivot](https://crosswalker.io/agent-context/zz-log/2026-05-02-v0-1-initial-stack-pivot/) as opt-in companion plugins for users who outgrow the Tier 2 default.

- [ ] **Incremental projection**: skip unchanged notes during the startup refresh and decide when to invalidate affected queries ([index questions](https://crosswalker.io/reference/roadmap/milestones/v0-1-5-tier-2-sidecar/#open-questions)).
- [ ] **"Crosswalker Power Query"**: DuckDB-WASM + Oxigraph + Nemo, for vaults that outgrow the default index ([Ch 18 triggers](https://crosswalker.io/agent-context/zz-research/2026-05-02-challenge-18-tier-2-lite-rule-subset/#3-migration-trigger-spec), [Ch 14](https://crosswalker.io/agent-context/zz-research/2026-05-02-challenge-14-missed-engines/))
- [ ] **Comunica federation** (conditional on an honest assessment; [third-wave §7.2](https://crosswalker.io/agent-context/zz-log/2026-05-02-direction-third-wave-architectural-shifts/#72-confirmed-defaults--user-sign-off-received-2026-05-02))
- [ ] **Compliance-export mode**: T2/T3 audit profiles ([Ch 15 §E](https://crosswalker.io/agent-context/zz-research/2026-05-02-challenge-15-non-git-audit-trail/)), building on v0.1.8
- [ ] **Migration trigger UX** and a "this will be heavy" confirm gate for large views
- [ ] **PQC dual-sign** (Ed25519 → ML-DSA-44) from 2027

## Deployment: v2.0+ Tier 3 server guide

A deployment guide, not plugin code ([Ch 16](https://crosswalker.io/agent-context/zz-research/2026-05-02-challenge-16-tier-3-reconsideration/)): Postgres + JSONB + recursive CTE by default; Fuseki or oxigraph-server for SPARQL; layered Fuseki + DuckDB; TerminusDB as an opt-in mirror; Apache AGE as a Postgres fallback. Because files are canonical, moving engines means re-running the projector.

## Evolution: "The meta-system"

Plan [ontology evolution](https://crosswalker.io/concepts/ontology-evolution/) around [reviewing a changed requirement again](https://crosswalker.io/agent-context/zz-log/2026-08-27-release-change-is-reattestation-synthesis/), not automatically inheriting approval. See the [original research](https://crosswalker.io/agent-context/zz-log/2026-04-03-deep-research-synthesis/#research-1-ontology-lifecycle-management--does-anything-solve-this).

- [ ] **Version-transition loop**: pin old and new versions, detect change, review mappings, apply, validate, record for replay and audit
- [ ] **Generalized Knowledge Set governance** beyond the v0.1 mapping set envelope (kept deferred by the 2026-10-03 [slice 2](https://crosswalker.io/agent-context/zz-log/2026-10-03-mapping-set-typed-table-and-recipe-synthesis/) decision)
- [ ] **[Ontology diff primitives](https://crosswalker.io/agent-context/zz-log/2026-04-09-atomic-operations-research/)** and a migration strategy engine on top of them
- [ ] **[Entity-aligned migration UX](https://crosswalker.io/agent-context/zz-log/2026-04-09-user-first-ontology-maintenance/)**, [version registry](https://crosswalker.io/agent-context/zz-log/2026-04-09-primitives-depth-and-pluggable-layers/#thread-1-detection-is-pluggable-not-primitive), [per-framework decisioning](https://crosswalker.io/agent-context/zz-log/2026-04-09-primitives-depth-and-pluggable-layers/#thread-4-decisioning-as-per-framework-taxonomy-taxonomy-over-taxonomies), [progressive classification](https://crosswalker.io/agent-context/zz-log/2026-04-03-vision-alignment-decisions/#1-meta-layer-ux-progressive-classification)
- [ ] **Stale [crosswalk](https://crosswalker.io/agent-context/framework-crosswalks/) detection** when a newer framework version exists

<span id="community--share-and-scale"></span>

## Community: "Share and scale"

- [ ] **Community recipe registry** and **package lifecycle** (verify Package Manifest hashes, signatures and licenses on install, building on v0.1.8)
- [ ] **Expanded [OSCAL](https://crosswalker.io/concepts/framework-standards/) support**, beyond v0.1.7 Mapping Collection export
- [ ] **Compliance dashboards and auditor reports** using [Bases](https://crosswalker.io/concepts/metadata-ecosystem/)
- [ ] **[Custom](https://crosswalker.io/agent-context/zz-log/2026-04-09-primitives-depth-and-pluggable-layers/#thread-5-custom-transfer-logic) and AI-assisted transforms**
- [ ] **Extended graph support** (DAGs, [hypergraphs](https://crosswalker.io/agent-context/zz-log/2026-04-09-primitives-depth-and-pluggable-layers/#thread-2-beyond-hierarchical-taxonomies))
- [ ] **Mobile Obsidian preview (exploratory, raised 2026-09-23)**: desktop is primary; mobile is a Capacitor app, so desktop emulation approximates layout only. Supports the mobile-portability constraint behind the [TypeScript engine commitment](https://crosswalker.io/agent-context/zz-log/2026-05-04-bundle-engine-language-synthesis/)
- [ ] **Community plugin submission** (currently on hold / optional for now, not a v0.1-RC launch blocker) and **spec publication** of the StewardshipProfile taxonomy and diff engine

Long-horizon watch register for substrates not adopted: [embedded-vs-server-substrates](https://crosswalker.io/concepts/embedded-vs-server-substrates/#long-horizon-watch-register).

---

## Recent decisions

- [Evidence beyond vault files: pilot and open decisions](https://crosswalker.io/agent-context/zz-log/2026-12-13-evidence-beyond-vault-files-synthesis/) (2026-12-13)
- [v0.1.8 audit trail Gate 3 ratification](https://crosswalker.io/agent-context/zz-log/2026-12-10-v0-1-8-audit-trail-gate-3-ratification/) (2026-12-10)
- [UI and command line parity becomes an enforced rule](https://crosswalker.io/agent-context/zz-log/2026-10-30-ui-cli-parity-rule/) (2026-10-30)
- [Shared publisher namespaces: qualify actual collisions](https://crosswalker.io/agent-context/zz-log/2026-10-30-shared-prefix-identity-synthesis/) (2026-10-30)
- [Vaults built outside the plugin: no extra tool, one invariant](https://crosswalker.io/agent-context/zz-log/2026-10-29-outside-the-plugin-invariant/) (2026-10-29)
- [The demo carries the full MITRE F3 catalog](https://crosswalker.io/agent-context/zz-log/2026-10-29-f3-real-data-in-demo/) (2026-10-29)
- [MITRE F3 added as a recognized source](https://crosswalker.io/agent-context/zz-log/2026-10-27-mitre-f3-added/) (2026-10-27)
- [Command line and live demo move to the near term](https://crosswalker.io/agent-context/zz-log/2026-10-27-cli-and-live-demo-near-term/) (2026-10-27)
- [Tier 2 worker persistence](https://crosswalker.io/agent-context/zz-log/2026-10-03-tier2-worker-persistence-synthesis/) (2026-10-03)
- [Mapping set release record, slice 2](https://crosswalker.io/agent-context/zz-log/2026-10-03-mapping-set-typed-table-and-recipe-synthesis/) (2026-10-03)
- [Mapping set release record](https://crosswalker.io/agent-context/zz-log/2026-10-03-mapping-set-release-record-synthesis/) (2026-10-03)
- [Recipe Run again](https://crosswalker.io/agent-context/zz-log/2026-10-02-recipe-run-again-synthesis/) (2026-10-02)
- [Recipe library Gate 2](https://crosswalker.io/agent-context/zz-log/2026-10-02-recipe-library-gate-2-ratification/) (2026-10-02)
- [Mapping storage dual form](https://crosswalker.io/agent-context/zz-log/2026-09-30-mapping-storage-dual-form-synthesis/) (2026-09-30)

---

## Archive

<span id="foundation--get-the-architecture-right"></span>

- [Foundation and the v0.1 design phase](https://crosswalker.io/reference/roadmap/v0-1-design-phase/) (archived 2026-10-03)
- [Original MVP](https://crosswalker.io/reference/roadmap/v0-1-mvp/) (complete 2026-04-02)

## Related

- [Milestones and acceptance evidence](https://crosswalker.io/reference/roadmap/milestones/), [artifact roles](https://crosswalker.io/concepts/artifact-roles-and-authority/) and [ontology lifecycle](https://crosswalker.io/concepts/ontology-lifecycle/)
- [Save and replay register](https://crosswalker.io/agent-context/zz-log/2026-07-25-save-and-exact-replay-decision-register/), [Gate 1](https://crosswalker.io/agent-context/zz-log/2026-09-06-save-and-exact-replay-gate-1-ratification/), [primitives register](https://crosswalker.io/agent-context/zz-log/2026-07-25-primitives-reconciliation-decision-register/) and [body projection](https://crosswalker.io/agent-context/zz-log/2026-09-23-body-projection-sections-inside-the-note/)
- [Decision log](https://crosswalker.io/agent-context/zz-log/), [research deliverables](https://crosswalker.io/agent-context/zz-research/) and [research challenges](https://crosswalker.io/agent-context/zz-challenges/)
