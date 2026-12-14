# Plugin E2E quarantine

Quarantined means **unverified or failing**, never passing. These specs are excluded from the CI smoke journey and must remain visible in full-suite reporting until their removal condition is observed. A skipped or gated declaration is not verification.

**Evidence cutoff:** 2026-12-13. The release scenario has active quarantined assertions.

**Release rule:** any row marked **Yes** must be removed from quarantine before release. Rows marked **No** still count as quarantined and must be reported separately from passing tests.

| Spec | Verdict | Evidence | Date added | Exact removal condition | Blocks release | Review by |
|---|---|---|---|---|:---:|---|
| `../cli/release-scenario.test.ts` | Failing | `cw export` wrote both files but no receipts. | 2026-12-13 | SSSOM and OSCAL exports each produce a verifiable terminal receipt. | Yes | Before RC sign-off |
| `release-scenario.spec.ts` and `../cli/release-scenario.test.ts` | Failing | A one-cell refresh changed 20 managed notes. Outside the edited control only the whole-file source hash changed. | 2026-12-13 | Demonstrate one changed managed note or explicitly reconcile this criterion with the documented file-wide provenance rule. | Yes | Before RC sign-off |
| `release-scenario.spec.ts` and `../cli/release-scenario.test.ts` | Failing | First mapping import calls the new release record `updated`; its package role is `documentation`. | 2026-12-13 | The fresh receipt says `created` and the manifest says `mapping-set`. | Yes | Before RC sign-off |
| `release-scenario.spec.ts` | Failing | Inspecting intact, changed and missing payloads reports verdicts but adds no `package_verified` event to the vault trail. | 2026-12-13 | Correlate the real inspection with a durable verification event, or explicitly narrow the event requirement. | Yes | Before RC sign-off |

Run the release scenario with `CW_RELEASE_STRICT=1` to include these assertions. There is no separate Jest quarantine ledger. The default runs still exercise the full transaction, including the actual export files and package verifier.

## Verified green and therefore not quarantined

- `table-pivot.spec.ts` (default suite) and `tools/scale/desktop.spec.ts` (opt-in) passed in Obsidian 1.15.1 on 2026-12-13. The observer recorded no false conversion warning when switching from a populated Base to a table matrix, including at 10,000 mappings. The notes check also rejects stale cells from a different query on the same set.
- The CI journey itself: `smoke-ci.spec.ts`, 4/4 on 2026-08-27.
- Source contracts observed individually green before consolidation: `smoke.spec.ts`, `import-flow.spec.ts`, `full-import-flow.spec.ts`, `sidecar-phase-1-smoke.spec.ts`, `sidecar-phase-2-projection.spec.ts`, and `sidecar-phase-3-queries.spec.ts` on 2026-08-27.
- Seed-vault dependency chain: `crosswalks.spec.ts`, `streaming.spec.ts`, `sssom-import.spec.ts`, and `realistic-frameworks.spec.ts` ([2026-08-26 validation](../../.workspace/2026-08-24-e2e-validation-run.md#per-spec-results)); the Phase 3 residual was repaired and independently passed on 2026-08-27.
- The remaining non-gated specs passed in the 2026-08-27 clean-seed full default run, including `sidecar-phase-4-integration.spec.ts`, `visual-control-lens.spec.ts`, and `visual-recipe-picker.spec.ts` ([full-run evidence](../../.workspace/2026-08-27-ch46-verification.md#no-regression-in-recipes-that-declare-neither-where-nor-joins)).
- `managed-regions-destructive.spec.ts`, `replace-preservation.spec.ts`, `re-import.spec.ts`, and `visual-nist-recipe.spec.ts` passed against the managed-body implementation ([managed-regions scenario table](../../.workspace/2026-08-27-managed-regions-verification.md#scenario-table)).
- `ch46-unfiltered-source.spec.ts` and `ch46-unfiltered-cprt.spec.ts` passed with `CW_CH46=1` ([Ch 46 verification](../../.workspace/2026-08-27-ch46-verification.md#verdict-on-the-central-claim)).
- The five small-slice recipe visual specs passed before the later managed-body edits; only the changed `visual-cri-recipe.spec.ts` returned to quarantine ([visual verification](../../.workspace/2026-08-26-wave2-visual-verification.md#per-framework-results)).
- `full-nist-csf-2-import.spec.ts`: 2/2 passed on 2026-10-02, run singly with `CW_SCALE=1` via `bun run e2e:xvfb` against the current plugin build. No spec change was needed.
- `full-mitre-attack-import.spec.ts`: 2/2 passed on 2026-10-02, run singly with `CW_SCALE=1` via `bun run e2e:xvfb` against the current plugin build. No spec change was needed.
- `full-cri-profile-import.spec.ts`: 1/1 passed on 2026-10-02, including the `missingRegion` assertion, run singly with `CW_SCALE=1` against the local restricted source. The first run failed on test rot: the crosswalk-edge result gained `summary` and `upToDate` fields with the mapping-storage work, so the exact-shape `toEqual` now matches the stable fields (`created`, `upToDate: 0`, one minted set, no orphans).
- `visual-workbench.spec.ts`: 3/3 passed on 2026-10-02, run singly via `bun run e2e:xvfb` with fresh captures. Recognition is settled as product behavior: the recognized-source declaration passes and its capture shows the built-in recipe card. No spec change was needed.
- `visual-workspace-flow.spec.ts`: 1/1 passed on 2026-10-02, run singly via `bun run e2e:xvfb`. The spec now captures generation provenance before relying on the home list: at least one generated note carries a `_crosswalker` block with a minted import set and producer, and the generated framework appears on the home screen after generation.
- `full-nist-800-53-import.spec.ts`: 3/3 passed on 2026-10-02, run singly with `CW_SCALE=1`. The related-links proof no longer walks the live reading view, whose long-document tail is lazily rendered. It renders the note's related section with Obsidian's `MarkdownRenderer` into a detached element and checks every link against metadata-cache resolution (zero unresolved).
- `visual-settings.spec.ts`: 1/1 passed on 2026-12-10, run singly via `bun run e2e:xvfb`. Updated the hub card assertion from 11 to 12 to include `Import recipes` after `Saved configurations`, matching the shipped settings launchpad.
- `visual-graph.spec.ts`: 1/1 passed on 2026-12-10 via `bun run e2e:xvfb` on the clean seed with fresh graph and hub-note captures. No spec change was needed.
- `visual-layout-widths.spec.ts`: 1/1 passed on 2026-12-10 via `bun run e2e:xvfb` on the clean seed across all 11 declared pane widths with zero horizontal overflow. No spec change was needed.
- `visual-wizard-formats.spec.ts`: 12/12 passed on 2026-12-10 via `bun run e2e:xvfb` on the clean seed (scoped to `.crosswalker-wizard-modal` with modal and draft reset per declaration). No spec change was needed.
- `visual-cri-recipe.spec.ts`: Cleared from active quarantine on 2026-12-10; requires the local restricted source workbook when run outside CI (no restricted source text or local file paths in public artifacts).
