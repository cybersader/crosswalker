---
name: testing-patterns
description: Choose and write Crosswalker Jest unit, CLI, golden, real-Obsidian WebdriverIO, first-run and docs Playwright tests. Use when testing plugin behavior, taking UI screenshots, or troubleshooting the test harness.
user_invocable: true
---

# Crosswalker testing patterns

Choose the surface that can prove the behavior. Root `CLAUDE.md` owns the required gates; `.claude/CLAUDE.md` owns resource discipline. **Never run heavy commands concurrently.** Run one build, test wave or lint at a time, including across workers; do not raise the configured worker caps.

## Current test surfaces

Commands run at repository root unless stated otherwise (source: `package.json`).

| Surface | Command | Evidence and source |
|---|---|---|
| Jest unit/integration | `bun run test` | Logic under `tests/**/*.test.ts`, including parsers, validation, render determinism and preservation. `jest.config.js` caps `maxWorkers` at **2** |
| CLI | `bun run test -- --testPathPattern tests/cli/` | Jest tests in `tests/cli/`; temporary vaults and captured command output via `tests/cli/helpers.ts`, not a separate Obsidian automation CLI |
| Golden contracts | `bun run test:golden` | Consumer contracts, invariants and byte-drift tests; see `tests/golden-drift.test.ts` and `tools/golden/` |
| Real Obsidian | `bun run e2e:xvfb -- --spec tests/e2e/<feature>.spec.ts` | WebdriverIO with `wdio-obsidian-service`, production plugin installed into an isolated copy of `tests/e2e/seed-vault/` (`wdio.conf.mts`) |
| Empty-vault first run | `bun run e2e:first-run:xvfb` | `first-run.spec.ts` and `first-run-stack.spec.ts` use `tests/e2e/first-run-vault/` with no notes or Crosswalker `data.json` (`wdio.first-run.conf.mts`) |
| CI smoke lane | `.github/workflows/plugin-e2e.yml` | Relevant plugin changes run `smoke-ci.spec.ts` and `tier2-vfs-probe.spec.ts` in real Obsidian under Xvfb; not the full suite |
| Docs | From `docs/`: `bun run test:local` | Playwright against an existing production build. Use `docs-testing` for setup, suites, ports and screenshots |

The normal E2E config **excludes the first-run specs**. Running a seeded suite cannot prove the new-user experience. Keep first-run assertions on the dedicated empty fixture.

A green smoke lane proves only its runtime boundaries. Check `tests/e2e/QUARANTINE.md` for known wider-suite failures; quarantined is not passing. Manual workflow dispatch accepts an existing `tests/e2e/<name>.spec.ts` and uploads screenshots. Follow the owner's hosted-runner cost policy before dispatching CI yourself.

## Unit, CLI and golden test patterns

- Mirror the source module with a focused `tests/<module>.test.ts`, or use the existing feature subdirectory. Test pure functions before driving UI.
- Current examples: `tests/validation.test.ts`, `tests/render.test.ts`, `tests/generate-notes-user-preserve.test.ts` and `tests/cli/reimport-user-fields.test.ts`. These behaviors are implemented, not planned milestones.
- CLI tests call the project's `runCli` with captured I/O and temporary vaults. Reuse `tests/cli/helpers.ts`; assert output and persisted files, not merely exit status.
- `bun run golden:regen` intentionally changes committed goldens. Use it only for an intended behavior change, then review the resulting diff; do not regenerate just to hide a failure.

## Real-Obsidian harness

Every milestone ships at least one real-Obsidian E2E spec (`tests/e2e/<feature>.spec.ts`); a milestone is not done until it passes.

Read `wdio.conf.mts` before changing setup:

- Spec discovery is `tests/e2e/**/*.spec.ts`, apart from its explicit first-run exclusions.
- `maxInstances: 1` keeps one Obsidian instance at a time.
- The immutable seed is copied into a temporary sandbox; do not assert the full random sandbox name or use the development `test-vault/` as the fixture.
- `plugins: ['.']` installs the root production distribution, including CSS.
- `onPrepare` kills only matching orphaned test processes, then builds the plugin with one retry for the known esbuild deadlock signature. It no longer wipes generated files from the development vault.
- `beforeSuite` disables `settingsPopoutWindow` in the sandbox so Settings remains visible to the driver. Do not move this into `before`: the service installs `executeObsidian` in its own concurrent `before` hook.
- Downloads are cached in `.obsidian-cache/`; failure screenshots go to `test-results/failure-<timestamp>.png`.

Use existing specs as patterns: `smoke.spec.ts`, `import-flow.spec.ts`, `re-import.spec.ts`, `crosswalks.spec.ts` and `visual-settings.spec.ts`.

```typescript
import { browser } from '@wdio/globals';
import { expect } from 'expect';

// Runs inside the real Obsidian renderer with its app instance.
const name = await browser.executeObsidian(({ app }) => app.vault.getName());
expect(name).toBeTruthy();
await browser.executeObsidianCommand('crosswalker:import-structured-data');
await expect(browser.$('.modal-container')).toExist();
```

For a new feature, assert both the user-visible outcome and resulting vault state. Do not treat opening a modal as proof that generation or persistence worked.

For a change to how imports read, name or link notes, also import a few realistic lists with the last released version, then refresh them with the new code. Compare file names, ids, links and text the user wrote. Fresh imports alone do not show what happens to an existing vault.

## Visual verification

**Obsidian UI is screenshottable.** Inspect the image yourself before asking the owner to judge rendering. Use the private Xvfb display, not the owner's desktop display; it works even when monitors are off and keeps test windows off their screen.

```bash
bun run e2e:xvfb -- --spec tests/e2e/visual-control-lens.spec.ts
```

Visual specs write PNGs to `test-screenshots/`; read the actual image. For UI changes, capture and inspect both light and dark themes as required by `ux-principles`.

Copy `tests/e2e/visual-control-lens.spec.ts` or `visual-config-browser.spec.ts` for capture setup:

```typescript
import { browser } from '@wdio/globals';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

mkdirSync('test-screenshots', { recursive: true });
await browser.executeObsidianCommand('crosswalker:browse-saved-configs');
await browser.$('.modal-container').waitForDisplayed();
// Also wait for the specific modal content before capturing it.
await browser.saveScreenshot(path.resolve('test-screenshots', 'example.png'));
```

Gotchas:

- Do not call `browser.setWindowSize()` / `maximizeWindow()`: this Electron/CDP combination rejects `window/rect`. Capture at the default window size.
- For Markdown embeds such as `![[x.base]]`, put the leaf into preview mode before capture.
- A data-only calculation can prove counts, not appearance. It never substitutes for a screenshot when the question is whether a view renders correctly.
- Screenshot timeouts on an owner display are not evidence that Obsidian cannot be automated. Use `e2e:xvfb`, which unsets `WAYLAND_DISPLAY` and owns a private display.

## Audit acceptance: receipts and messages, not Git execution

Use `tests/e2e/visual-audit-trail.spec.ts` for live execution receipt creation, Run History, opt-in settings, package creation and intact versus tampered package inspection. `tests/cli/audit-cli.test.ts` covers the CLI routes, including `cw runs commit-message`; `tests/audit/` covers audit contracts and logic.

Crosswalker formats a **deterministic Git commit message** from a validated Execution Record. It does **not** run Git or create a commit. Do not assert that generation changes repository history. This boundary is implemented in `src/audit/attestation/git-summary.ts` and recorded in `docs/src/content/docs/reference/roadmap/milestones/v0-1-8-audit-trail.mdx` under the resolved Git-library question. Signing is opt-in; unsigned integrity checks are not authenticated evidence.

## Run discipline and troubleshooting

Run foreground commands when possible. If a test command is backgrounded, keep ownership until its completion notification and report its actual result; in T3, use the native background-wait mechanism. Never fire-and-forget or create polling sleep loops.

| Symptom | Next action |
|---|---|
| Sandbox name differs | Assert stable state or a prefix derived from the configured seed; never hardcode `test-vault` |
| Display error or renderer screenshot timeout | Use `bun run e2e:xvfb` |
| First-run specs missing from the run | Use the dedicated first-run script/config; the normal config excludes them deliberately |
| Plugin changes absent | Rerun after edits so `onPrepare` installs the current build |
| Esbuild deadlock after the built-in retry | Inspect matching orphaned processes and concurrent runs; do not stash changes to retry |
| First run appears to hang | The harness is downloading Obsidian; builds are cached in the gitignored `.obsidian-cache/` afterwards |
| `app.plugins.plugins` TypeScript error | Internal Obsidian API missing from `@types/obsidian`; use a `// @ts-expect-error` comment |
| Generated-note backlog in `test-vault/Frameworks/` | `bun run e2e:clean` reports by default. Always dry-run first; `--force` deletes and is a deliberate, human-reviewed step. It protects the curated corpus (`_licensed/`, `NIST-mini/`, `PROVENANCE.md`) |
| Concurrent WDIO/build processes | Coordinate one run at a time before diagnosing a hang; do not kill a live sibling run |

Report the command, selected specs, passed/failed/skipped state, and screenshots inspected. A planned test, an uninspected screenshot or a green narrow smoke run is not evidence that the whole feature passed.

## Related

- `docs-testing`: documentation browser tests
- `ux-principles`: user-facing design and theme verification
- `synthesis-log`: architectural decisions uncovered during testing
- [wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service)
- [WebdriverIO](https://webdriver.io/)
