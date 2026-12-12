---
name: docs-testing
description: Run Playwright E2E tests against the Crosswalker Starlight docs site. Use when building docs, changing themes/plugins, or verifying deployments.
---

# Docs testing

Use Playwright for the rendered documentation site, not plugin behavior. Project-wide gates and resource rules live in root `CLAUDE.md` and `.claude/CLAUDE.md`; site authoring is covered by `docs-site`.

## Commands

Run these from `docs/` (source: `docs/package.json`).

| Command | What it does |
|---|---|
| `bun run build` | Build production output into `docs/dist/` |
| `bun run test:local` | Run all Playwright specs against a preview of existing `dist/` |
| `bun run test:deploy` | Run only `tests/deployment.spec.ts` |
| `bun run test:e2e` | Run Playwright headed |
| `bun run test:e2e:ui` | Open Playwright UI mode |
| `bun run test:unit` | Run the Node `tests/*.unit.mjs` helper/generator tests, not browser tests |

**`test:local` does not build.** Build once after source changes, then test that same output. All browser commands use the local preview unless `TEST_URL` is set. To check the deployed site from `docs/`, run:

```bash
TEST_URL=https://crosswalker.io bun run test:deploy
```

With `TEST_URL`, Playwright does not start a local server. A deployment check proves only the assertions in the selected suite, not the full site's behavior.

## Prerequisites

Install dependencies in `docs/` with `bun install` if needed, install Chromium with `bun x playwright install chromium`, then run `bun run build`. Prefer root `bun run serve` for orchestrated local workflows; its test option also expects existing production output.

## Test inventory

Read the files rather than maintaining test counts here:

| File under `docs/tests/` | Coverage |
|---|---|
| `smoke.spec.ts` | Homepage, Nova nav, sidebar collapse defaults, search button, content pages and generated Changelog |
| `deployment.spec.ts` | HTTP success, console errors, failed assets and metadata; not an accessibility audit |
| `website-migration.spec.ts` | Canonical metadata/assets, legacy aliases, suffix preservation, navigation, search and generated routes |
| `ux-fixes.spec.ts` | Content/sidebar widths, footer, title badges and page regressions |
| `hero-screenshot.spec.ts` | Hero screenshot capture |
| `*.unit.mjs` | URL helpers, Changelog generation and link-checker behavior via `test:unit` |

## Configuration

Source of truth: `docs/playwright.config.ts` and `docs/site-urls.mjs`.

- Canonical origin: `https://crosswalker.io`, base `/`. Use root routes without a project prefix; legacy prefixes belong only in compatibility tests.
- Default test origin: `http://localhost:14325`. Playwright starts `bun run preview --port 14325`, never reuses an existing server, and serves existing `dist/`.
- Dev and ordinary preview default to **14321** (`docs/astro.config.mjs`), separate from the test server.
- Chromium is the configured browser. Workers are capped at **2 locally and 1 in CI**; do not raise these caps.
- Screenshots are captured on failure; traces are captured on first retry.

## Add a test

```typescript
import { test, expect } from '@playwright/test';

test('my new page loads', async ({ page }) => {
  await page.goto('/my-section/my-page/');
  await expect(page.locator('h1')).toContainText('My page');
});
```

Keep URL helper tests in `*.unit.mjs`; put rendered-browser assertions in `*.spec.ts`. Use explicit light and dark theme coverage when verifying custom visuals.

## Screenshots and completion evidence

Failure artifacts default to `docs/test-results/`. For an explicit screenshot in a test running from `docs/`, use `await page.screenshot({ path: 'test-results/my-screenshot.png' });`, then read the actual PNG to inspect it. Report which command, build output and assertions ran; skipped or failing suites are not passing evidence.

## Troubleshooting

| Issue | Next action |
|---|---|
| Routes 404 or show stale content | Build current sources; preview does not rebuild |
| Chromium missing | Run `bun x playwright install chromium` in `docs/` |
| Tailwind classes absent | Check `@source` directives in `docs/src/styles/global.css` |
| Address already in use | Identify the owning process; do not kill another project's server |
| Old-origin redirect or TLS question | Check the deployed origin separately; local alias tests cannot prove remote configuration |
