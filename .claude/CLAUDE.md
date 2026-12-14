# Claude Agent Instructions — Crosswalker

## Project context

You are working on **Crosswalker** — an Obsidian plugin for importing structured ontologies (frameworks, taxonomies, hierarchical or graph-shaped concept sets) into Obsidian as canonical Markdown with frontmatter, folders, headings, tags, and typed wikilinks. Compliance frameworks (NIST, MITRE, CIS, ISO) are the primary launch use case; the architecture is general-domain.

**GitHub**: https://github.com/cybersader/Crosswalker

## v0.1 architectural commitments (settled 2026-05-04)

The 2026-05-04 design phase concluded with five fresh-agent research challenges (Ch 20–24) resolved. **These are settled commitments**; reference the linked synthesis logs for rationale before proposing changes.

| # | Commitment | Source |
|---|---|---|
| 1 | **Schema-as-primitive** — Tier 1 schema is the load-bearing contract; engine + ETL are convenience. Anyone (plugin, external Python, agent, MCP server) emitting valid Tier 1 is a first-class producer | [ETL pillar](https://crosswalker.io/concepts/etl-and-import/) |
| 2 | **Closed 5-mechanism recipe grammar** — `folder \| file \| heading \| tag \| wikilink` × ordered layout × also_emit × graph_edges. `render(Recipe, ConceptIdentity) → Address` as single coupling point | [Ch 22 synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-04-target-structure-synthesis/) |
| 3 | **TypeScript in-plugin engine for v0.1** — Path C (optional Python producer) reserved for v0.5+. Mobile-Obsidian portability + small-OSS contributor pool are the irreversible constraints | [Ch 23 synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-04-bundle-engine-language-synthesis/) |
| 4 | **Tier 2 substrate stays on `@sqlite.org/sqlite-wasm` + `sqlite-vec`** — libSQL/Turso Cloud/Limbo all rejected. Five explicit migration triggers locked | [Ch 24 synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-04-tier-2-substrate-synthesis/) |
| 5 | **Runtime-agnostic recipe schema** — JSON Schema + AJV + JSONata; engine implementation is swappable; vector layer (`sqlite-vec`) decoupled from substrate. The single most important modularity commitment | [Ch 23 synthesis §4](https://crosswalker.io/agent-context/zz-log/2026-05-04-bundle-engine-language-synthesis/#4-the-most-important-commitment-runtime-agnostic-recipe-schema) |
| 6 | **Output query layer = Bases** (Dataview removed) | Project memory: `project_query_layer_bases_not_dataview.md` |

**Machine-readable contracts**: [`spec/tier1.schema.json`](https://github.com/cybersader/crosswalker/blob/main/spec/tier1.schema.json) + [`spec/recipe.schema.json`](https://github.com/cybersader/crosswalker/blob/main/spec/recipe.schema.json).

## `.claude/` folder structure

```
.claude/
├── CLAUDE.md              # This file — main agent instructions (committed)
├── skills/                # Reusable agent capabilities (committed)
│   ├── docs-site/         # Astro/Starlight site authoring patterns
│   ├── docs-testing/      # Playwright docs E2E testing
│   ├── edit-history/      # Parse obsidian-edit-history .edtz files
│   ├── json-canvas/       # Obsidian JSON Canvas spec
│   ├── obsidian-bases/    # Obsidian Bases query authoring
│   ├── obsidian-markdown/ # Obsidian-flavor Markdown patterns
│   ├── session-log/       # Generic dated-doc creator (workspace-shared)
│   ├── synthesis-log/     # Crosswalker zz-log discipline — architectural decisions
│   ├── delivery-log/      # Per-milestone delivery-log discipline — what shipped + integration diagram
│   ├── wikilink-crawl/    # Pre-design 2-hop crawl of linked docs (READ skill; pairs with WRITE skills)
│   ├── testing-patterns/  # Test pattern library
│   └── ux-principles/     # Owner's product/UX principles as one checklist; passing it authorizes building UX
├── agents/                # Project-specific subagent definitions (committed)
│   ├── pre-commit-reviewer.md  # Audits staged diff for alignment-with-conventions; flags CHANGELOG drift / missing logs / personal data / etc.
│   └── milestone-starter.md    # Pre-work context briefing — crawls milestone page + dependencies + cited Ch NN sections; produces 1-page briefing before code starts
├── settings.local.json    # Optional user-specific Claude Code settings (GITIGNORED)
└── plans/                 # Optional plan-mode files (GITIGNORED)
```

**Commit policy**:
- ✅ `CLAUDE.md`, `agents/` and `skills/` are committed — active agent context
- ❌ `settings.local.json` is gitignored — user-specific paths/permissions
- ❌ `plans/` is gitignored — ephemeral plan-mode state

The `.claude/` folder is intentionally lean: just active agent instructions plus reusable skills. **Project knowledge lives in the docs site at `docs/src/content/docs/`** (published to https://crosswalker.io/), not here. Earlier numbered docs (`00-INDEX` through `45-FRAMEWORK-MAINTENANCE-LANDSCAPE`) were superseded by the docs site and removed in the 2026-05-04 cleanup.

## Knowledge base — recommended reading order

The canonical project KB is the docs site. For an agent new to the project:

| Topic | Page |
|---|---|
| **Read first — system architecture overview** (3 tiers, 6 layers, component-to-tier matrix) | [concepts/system-architecture](https://crosswalker.io/concepts/system-architecture/) |
| The core problem | [concepts/problem](https://crosswalker.io/concepts/problem/) |
| What makes Crosswalker unique | [concepts/what-makes-crosswalker-unique](https://crosswalker.io/concepts/what-makes-crosswalker-unique/) |
| Vault hierarchy primitives | [concepts/hierarchy-primitives](https://crosswalker.io/concepts/hierarchy-primitives/) |
| ETL and import (the schema-as-primitive pillar) | [concepts/etl-and-import](https://crosswalker.io/concepts/etl-and-import/) |
| Embedded vs server substrates | [concepts/embedded-vs-server-substrates](https://crosswalker.io/concepts/embedded-vs-server-substrates/) |
| Terminology | [concepts/terminology](https://crosswalker.io/concepts/terminology/) |
| Tradeoffs | [agent-context/tradeoffs](https://crosswalker.io/agent-context/tradeoffs/) |
| Vision | [agent-context/vision](https://crosswalker.io/agent-context/vision/) |
| v0.1 schema spec (the build target) | [agent-context/v0-1-schema-spec](https://crosswalker.io/agent-context/v0-1-schema-spec/) |
| Roadmap | [reference/roadmap](https://crosswalker.io/reference/roadmap/) (mirrored at `ROADMAP.md` repo root) |
| **v0.1 implementation milestones** | [reference/roadmap/milestones](https://crosswalker.io/reference/roadmap/milestones/) — current active work |
| Decision log | [agent-context/zz-log](https://crosswalker.io/agent-context/zz-log/) |
| Research deliverables | [agent-context/zz-research](https://crosswalker.io/agent-context/zz-research/) |
| Open research challenges | [agent-context/zz-challenges](https://crosswalker.io/agent-context/zz-challenges/) |
| Agent-tooling progressive-disclosure space | [agent-context/agent-tooling](https://crosswalker.io/agent-context/agent-tooling/) |

## Milestone status

Use only the [milestone hub](../docs/src/content/docs/reference/roadmap/milestones/index.mdx) for status and [CHANGELOG.md](../CHANGELOG.md) `[Unreleased]` for delivery details.
Never copy milestone status into this file.

**Date-anchored revisit checkpoints:**
- **2026-11-06** — sqlite-vec packaging revisit is overdue. No follow-up decision was logged as of 2026-12-12 (see [WASM-A pivot synthesis](https://crosswalker.io/agent-context/zz-log/2026-05-06-wasm-a-pivot-synthesis/) + [Ch 24 §5 Q4](https://crosswalker.io/agent-context/zz-log/2026-05-04-tier-2-substrate-synthesis/#5-migration-triggers--when-to-revisit))

## Operational rules (load-bearing for agents)

| Rule | Source / why |
|---|---|
| **Solve the heart of the problem for the long term, with urgency** — name the root cause at the shape level and build the durable fix, not a notice-only or instance-level patch. Crystallize the outcome the same session (spec, decision log, memory, or CI gate). Stop deliberating once a design passes the existing principles; ship it in additive slices and keep momentum between them | Owner direction 2026-10-27; memories `feedback_crystallize_with_urgency.md`, `feedback_solve_the_essence.md`, `feedback_shift_left_additive_evolution.md` |
| **Brevity + Ctrl+F-able format** — terse tables/bullets over prose; long artifacts OK but summarize briefly in chat | Memory: `feedback_brevity_and_format.md` |
| **Funnel reporting after substantial work** — open at the altitude of someone who has not seen the project in months, then narrow: 30-second summary (standalone) -> plain-language explanation with a concrete example -> why it matters for real org use -> what changed -> the decision they own with trade-offs -> wider state. Write the funnel as a KB page; keep the chat message short and point at it | Memory: `feedback_funnel_reporting.md`; worked example: [2026-08-20 closure-cache fix](https://crosswalker.io/agent-context/zz-log/2026-08-20-closure-cache-fix-and-what-it-means/) |
| **Formal term + plain gloss** — every defined term carries a plain-language gloss on first use (`Projection (the mapping from notes into the query database)`); prefer names that are formal *and* self-describing (`layout mechanism`, `query verb`) over bare ones (`primitive`). Two audiences are served by grouping within one page, never by splitting into competing glossaries | Memory: `feedback_formal_plus_intuitive_terminology.md`; [2026-08-19 primitives review](https://crosswalker.io/agent-context/zz-log/2026-08-19-primitives-vocabulary-adversarial-review/) |
| **Link everything** — every term/concept/decision in KB pages should link to its definition; every log/concept page has a `## Related` section | Memory: `feedback_link_everything.md` |
| **Log all decisions** — significant decisions get dated `zz-log/` entries; capture user's perspective and intent | Memory: `feedback_log_decisions.md` |
| **General-ontology vocabulary in docs/KB; compliance-first in user-facing surfaces** — internal vocabulary uses ontology/concept; README + settings stay GRC-first | Memories: `feedback_general_ontology_positioning.md`, `feedback_readme_user_facing_surfaces.md` |
| **Never surface internal architecture vocabulary in README** — STRM/SSSOM/Tier 2/sqlite-wasm/Polars+DuckDB/runtime-agnostic-recipe-schema alienates evaluators. Plain language only in user-facing surfaces | Memory: `feedback_readme_user_facing_surfaces.md` |
| **Every user action lands with a UI and a `cw` verb, or a tracked gap** | [UI and CLI parity](https://crosswalker.io/reference/ui-cli-parity/) — `tools/parity/capabilities.ts`; `bun run check:parity` enforces inventory and generated-table freshness |
| **Bases not Dataview** — v0.1 query layer commitment; do NOT reference Dataview in user-facing surfaces or new code | Memory: `project_query_layer_bases_not_dataview.md` |
| **Portable recipes patch the canonical original** — `RecipeDocument` is the preservation boundary; never rebuild a canonical ImportRecipe from the smaller workbench model. Unsupported lossy edits block. | Memory: `project_portable_recipe_fidelity.md`; [2026-07-21 synthesis](https://crosswalker.io/agent-context/zz-log/2026-07-21-portable-import-recipe-fidelity-synthesis/) |
| **Prevent artifact-noun proliferation** — authority follows ontological role, not storage, format, lifecycle phase, or UI model. Start with Schema Contract / Knowledge Set / Recipe; keep Execution Record and Package Manifest separate; Tier 1 is a canonical managed representation, not a root artifact. Add a new noun only for independent identity, lifecycle, authority, and consumers; Blueprint/lifecycle-manifest remains rejected without new semantics | [Concept](https://crosswalker.io/concepts/artifact-roles-and-authority/), [2026-07-21 synthesis](https://crosswalker.io/agent-context/zz-log/2026-07-21-artifact-roles-and-authority-synthesis/), Memory: `project_artifact_roles_and_authority.md` |
| **Freshness discipline on living pages** — pages describing *current* behavior carry `Status last verified: YYYY-MM-DD`; a session that changes `src/` behavior or `spec/` must update the affected living pages or log why not; counts/enums in docs cite their source file | § Documentation update reminders — freshness discipline (below); `pre-commit-reviewer` checks 12–16 |
| **Branch hygiene** — name backups `backup/<topic>-<YYYY-MM-DD>` and delete after PR merge; remove subagent worktrees at task close after preserving work; run `bun run hygiene:branches` at session end; `--apply` is merged+clean only, anything beyond needs owner approval | Root `CLAUDE.md` § Branch hygiene; `scripts/branch-hygiene.mjs` |
| **Pattern A test-vault structure** — repo root has src/ + docs/ + spec/ + test-vault/ as siblings; build outputs into `test-vault/.obsidian/plugins/crosswalker/` | Confirmed 2026-05-04 |
| **Plugin ships only `main.js + manifest.json + styles.css`** — `tools/`, `spec/`, KB don't bloat releases | Confirmed 2026-05-04 |
| **Manual testing entry point** — `tests/manual/TEST_HANDS_ON_TOUR.md` is the master surface-coverage checklist (supersedes per-phase TEST_*.md guides for full passes) | Added 2026-06-12 |
| **Build UX that passes the principles; don't ask for direction** — load the `ux-principles` skill before any user-facing change. A design that passes its checklist is authorized: build, screenshot both themes, verify. Escalate only on a genuine principle conflict, an irreversible user-facing change, or a merge/release, and then as a decision card. Asking the owner to bless a direction the principles settle means the skill is missing something: add it there | Owner direction 2026-10-02; `.claude/skills/ux-principles/SKILL.md` |
| **Screenshot Obsidian UI yourself — it IS automatable here** — real Obsidian runs via wdio + X11 (`bun run e2e:xvfb -- --spec tests/e2e/visual-*.spec.ts` on a private Xvfb display → PNGs in `test-screenshots/`, readable by agents; or the Plugin E2E workflow's manual `spec` input on a GitHub-hosted runner, which uploads the screenshots). Visual-verify rendering with a screenshot before claiming "can't render headlessly" or asking the user to eyeball. Never conclude Obsidian can't be screenshotted. | Memory: `reference_obsidian_screenshots_via_wdio.md`; `testing-patterns` skill |

## Model tiering & delegation (how to spend the main session)

Three-tier scheme, refined 2026-08-19 per user direction. The table names model families only; exact models and versions follow the owner's global instructions and live model roster, which win where they differ. The owner selects the session model explicitly (`/model`); each tier does the work of its altitude and pushes the rest down. **Spend every session at the highest level of abstraction its task allows.**

| Tier | Model family | Session role | Work |
|---|---|---|---|
| **Architect** | Fable | Occasional, owner-driven sessions | The hard ontological/data-model problems; sprint layout (dated `.workspace/` sprint plans); specs + schema deltas; design decisions (→ `zz-log/`); owner review-queue sittings; ratifying merges. Does NOT do ground engineering — if it catches itself editing `src/`, it should be writing a spec instead |
| **Orchestrator** | Opus | The default implementation session | Executes the current sprint plan from `.workspace/`; decomposes specs into delegable tasks; reviews delegated diffs; runs gates; commits |
| **Workers** (subagents) | Sol for bounded, spec-exact implementation, tests and sweeps; Sonnet for exploration and evidence gathering; Opus for review and tasks that need judgment | Spawned by the orchestrator | Implementation against a written spec, test authoring, themed commit batches, corpus/code surveys and sweeps. Reserve higher-cost workers for tasks needing judgment, such as design-adjacent integration and KB writing. |

**The loop:** architect writes the sprint plan + specs (dated `.workspace/` docs: exact semantics, worked examples, acceptance cases) → orchestrator session delegates to workers, who implement exactly to spec, **no commits** → orchestrator reviews the diff, runs the gates, commits. (Exception: pure git-chunking tasks may commit on a side branch; nothing is ever pushed by a subagent.)

**Where the current sprint plan lives:** the newest `.workspace/*-sprint-plan.md` (local, gitignored). An orchestrator session starting cold should read it before anything else; if none exists or it's exhausted, that's a signal to ask the owner for an architect session.

Rules:
- Always set an explicit `model` on Agent calls — never inherit the session model into fully-specified mechanical work.
- Sol rides a weekly-metered proxy lane (see global CLAUDE.md delegation budget rules) — small sequential batches (3–5 workers), never wide fan-outs on that lane.
- Hand subagents the repo commit rules (no AI attribution, no personal data) and current machine notes (`CLAUDE.local.md` at the repo root).
- If any session catches itself doing >~15 min of work below its tier, delegate it (or, for the architect, spec it for the next orchestrator session).
- Worked example of the loop: 2026-07-05 variadic folder expansion (`.workspace/2026-07-05-variadic-split-and-folder-note-design.md` → Sonnet implementation → architect review + commit).

## Resource discipline

Tools that size themselves to the machine assume they are alone. On a shared
workstation or a small CI runner that assumption causes lockups and timeouts that
look like regressions.

**Caps already in place — do not raise them, do not override them per-invocation:**

| Cap | Where | Why |
|---|---|---|
| Jest `maxWorkers: 2` | `jest.config.js` | Default is ~1 worker/core; three verification agents running the suite at once spawned ~21 workers on 8 cores |
| Playwright `workers: 2` | `docs/playwright.config.ts` | Default saturated the single-threaded `astro preview`, making every spec fail on `page.goto` timeout — which reads like a site regression, not a load problem |
| Astro image service `noop` | `docs/astro.config.mjs` | `sharp` was loaded for a site with one 12 KB logo. Peak build memory 3 GB -> 1.35 GB (measured) |

**Rules for any session or agent:**

1. **Never run heavy commands concurrently.** One build, test wave, or lint at a time.
   A workflow's parallel verify agents each invoking the full suite is the classic way
   to violate this — prefer having them assert against one shared run where possible.
2. **NEVER wrap a retry in `git stash` / `stash pop`.** It risks the working tree for
   no benefit.
3. **Measure, then cap — and record the number.** Every cap above cites a real
   before/after figure. An unmeasured "seems better" is how these regress.
4. **Prefer the cheap gate.** `check:mdx` catches MDX errors far cheaper than a full
   site build, and CI builds the site authoritatively on every push.

**When adding any new tool invoked from an agent workflow, give it an explicit
resource ceiling rather than accepting its default.**

Machine-specific rules (resource guards, wrappers, display setup, local tool paths)
live in `CLAUDE.local.md` at the repo root. It is untracked; this file stays free of
private machine details.

## Roadmap conventions

Follow the [root roadmap conventions](../CLAUDE.md#roadmap-conventions).

## Documentation update reminders — freshness discipline

Path-keyed reminders ("when you touch X, also update Y") live in the root [`CLAUDE.md` § Documentation update reminders](../CLAUDE.md). This subsection covers the **other** failure mode: pages nobody touches, that keep getting read, and go stale silently. Added 2026-07-27 after a KB audit found five contradictory primitive counts across live pages, a quick-start documenting a removed UI, Dataview recommended on the GRC page months after commitment 6, a glossary teaching a retired query vocabulary, and a schema-spec page promising fields the machine schema never shipped.

### Living pages carry a freshness marker

A **living page** describes *current* behavior (vs a `zz-log/` entry, which describes a dated decision and is immutable). Every living page carries one line directly under its intro:

`**Status last verified:** YYYY-MM-DD — verified against <source of truth>`

| Living page | Source of truth it must be verified against |
|---|---|
| `getting-started/quick-start.mdx` | The shipped UI — a wdio screenshot or e2e run, not memory |
| `getting-started/*.mdx` (GRC teams, install, features) | Shipped UI + the 6 architectural commitments above |
| `reference/roadmap/milestones/index.mdx` + `v0-1-N-*.mdx` | `CHANGELOG.md` `[Unreleased]` + actual `src/` state |
| `agent-context/v0-1-schema-spec.mdx` | `spec/tier1.schema.json` + `spec/recipe.schema.json` (field-by-field) |
| `reference/ui-cli-parity.mdx` | `tools/parity/capabilities.ts`, command registrations and CLI dispatch |
| `development/knowledge-ops.mdx` | `.github/workflows/static-checks.yml` + check scripts |
| `development/release-inventory.mdx` | Production files and esbuild metafile, lockfile and installed licences, embedded data, publisher terms and `.github/workflows/release.yml` |
| `concepts/terminology.mdx` | Current code vocabulary; retired terms move to a "Retired" table, they are not silently kept |
| `concepts/system-model.mdx`, `concepts/system-architecture.mdx` | `src/` module layout + the commitments table |

### Rules

| Rule | Detail |
|---|---|
| **Behavior change ⇒ touch the living pages** | Any session that materially changes `src/` behavior, UI flow, or `spec/*.schema.json` MUST update the affected living pages **or** state in the commit body / `zz-log/` entry why not. "Docs later" is the failure mode; an explicit deferral note is acceptable, silence is not |
| **Marker bump is not free** | Only bump `Status last verified` after actually re-checking against the source of truth. Bumping without checking is worse than a stale date |
| **Counts and enums cite their source** | Never write a bare count ("the 5 primitives", "8 query verbs") or an inline enum in docs. Write it as `5 primitives (source: spec/recipe.schema.json § mechanisms)` so drift is greppable and a reviewer can diff it. Un-sourced counts are how five contradictory primitive counts coexisted |
| **Retired commitments get a purge sweep, not an edit** | When a commitment is replaced (Dataview → Bases, a removed UI flow), grep the whole `docs/` tree + `README.md` in the same session. Fixing only the page you happened to open is what left Dataview on the GRC page for months |
| **Stale > 30 days on a living page is a review flag** | The `pre-commit-reviewer` agent's checks 12–16 operationalize this section. It flags, it does not block |

**Where new pages go**: if a page describes current behavior, it is living — add the marker and a row above. If it describes a dated decision, it belongs in `zz-log/` and must NOT carry a freshness marker (logs are historical record; see § Research artifact lifecycle).

## Cross-linking convention

Follow the [root cross-linking convention](../CLAUDE.md#cross-linking-convention).

## Research artifact lifecycle

Follow the root guidance on [challenges](../CLAUDE.md#research-challenges-agent-contextzz-challenges), [workspace drafts](../CLAUDE.md#local-workspace-workspace) and [deliverables](../CLAUDE.md#research-deliverables-agent-contextzz-research).

## Build / test commands

See `docs/src/content/docs/development/setup.mdx` for the full `bun run` reference table. Most-used during development:

| Command | What it does |
|---|---|
| `bun run serve` | Interactive menu — docs dev, plugin watch, parallel both, tunnel sharing, tests |
| `bun run dev` | Plugin watch build → `test-vault/.obsidian/plugins/crosswalker/` |
| `bun run fixtures` | Regenerate Tier 1 markdown test fixtures |
| `bun run build` | Plugin production build (type-check + bundle) to the repo root, also copied into `test-vault/.obsidian/plugins/crosswalker/` |
| `bun run lint` | ESLint (community-plugin rules — required for submission) |
| `cd docs && bun run build` | Docs site build (must pass before deploy) |

## Spec evolution

`spec/tier1.schema.json` and `spec/recipe.schema.json` are JSON Schema 2020-12. URIs (`https://crosswalker.dev/spec/...`) are stable; breaking changes bump major version in URI. [`src/validation/validator.ts`](../src/validation/validator.ts) validates both with AJV. When schemas change, regenerate fixtures (`bun run fixtures`) and update [`v0-1-schema-spec`](https://crosswalker.io/agent-context/v0-1-schema-spec/) doc page.

## When you get stuck

- Check the docs site KB first
- Search the decision log (`zz-log/`) — most architectural questions are already answered
- For research-heavy questions, check `zz-research/` deliverables
- For Obsidian API questions, check the [Obsidian Plugin API](https://docs.obsidian.md/) directly
- For Crosswalker-specific conventions, check this file's "Operational rules" + "Roadmap conventions" sections

---

**Last Updated**: 2026-12-12
**Agent Role**: Architect & Delegation Orchestrator (specs, decisions, reviews; implementation delegated to subagents)
