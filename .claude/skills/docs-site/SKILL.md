---
name: docs-site
description: Build, configure, and add content to the Crosswalker Astro Starlight documentation site. Use when working with docs/, adding pages, changing theme/plugins, or troubleshooting the docs build.
---

# Docs site

Use this skill for site authoring and configuration. Project-wide publishing, cross-linking, freshness and pre-commit rules live in root `CLAUDE.md` and `.claude/CLAUDE.md`; follow those rather than treating this skill as a second policy source. For browser tests, use `docs-testing`.

## Commands and URLs

Prefer the root `bun run serve` orchestrator for local workflows; see root `CLAUDE.md` for its menu. Direct commands below run from `docs/` (source: `docs/package.json`).

| Command | What it does |
|---|---|
| `bun run dev` | Start hot-reload dev server |
| `bun run build` | Build production output into `docs/dist/` |
| `bun run preview` | Serve existing production output, without rebuilding |
| `bun run test:local` | Run Playwright against existing production output, without rebuilding |

Canonical origin is `https://crosswalker.io`, with base `/` (source: `docs/site-urls.mjs`, imported by `docs/astro.config.mjs`). Author root routes such as `/concepts/terminology/`; old project prefixes belong only in compatibility tests. Dev and ordinary preview default to port **14321** (`docs/astro.config.mjs`); Playwright owns a separate preview on **14325** (`docs/playwright.config.ts`).

## Configuration map

| Source | Owns |
|---|---|
| `docs/package.json` | Framework versions, dependencies and scripts |
| `docs/astro.config.mjs` | Active integrations, sidebar, Nova navigation, Markdown pipeline |
| `docs/src/content.config.ts` | Content collection and schema |
| `docs/src/styles/global.css` | Tailwind and component source scanning |
| `docs/src/styles/brand.css` | Theme tokens and custom styles |
| `docs/site-urls.mjs`, `docs/website-compat.mjs` | Canonical URLs and legacy aliases |
| `docs/changelog-posts.mjs` | Generated Changelog posts |
| `.github/workflows/deploy-docs.yml` | Deployment triggers and build steps |

The configured site uses Astro, Starlight, Nova and Tailwind. Active Starlight plugins include site graph, blog, announcements, image zoom, heading badges and tags. Read the config before adding or changing a plugin: a dependency in `package.json` is not proof it is enabled. Mermaid packages remain in the dependency list but are **not configured**.

## Add a page

1. Choose a section under `docs/src/content/docs/` and create `<slug>.mdx` (or `.md` where the project convention calls for it).
2. Start with frontmatter:

```yaml
---
title: My page title
description: Brief description for search and sidebar.
---
```

3. Check the relevant sidebar `autogenerate` entry in `docs/astro.config.mjs`.
4. Apply the documentation rules in root `CLAUDE.md` and `.claude/CLAUDE.md`, including related links and freshness markers where applicable.
5. Run the required cheap gates first. When production-render verification is needed, build once and test that same `docs/dist/` using `docs-testing`.

## Changelog and ordinary blog content

**Edit root `CHANGELOG.md`, never hand-write a changelog post.** End each `### Added:` / `Changed:` / `Fixed:` (and similar) entry heading with its date, for example `(2026-12-12)`, as required by root `CLAUDE.md`. An undated typed heading fails the generator.

`docs/astro.config.mjs` runs `docs/changelog-posts.mjs` on dev start and build. It generates gitignored posts under `docs/src/content/docs/blog/changelog/` from dated Unreleased entries and release sections. Do not edit its output.

The configured `starlight-blog` prefix is `blog`, and its title is Changelog. The tracked `blog/v0.1-release.mdx` is a historical hand-written post, not a template for new changelog entries. If the task specifically calls for an ordinary editorial post rather than a release/change record, a file under `blog/<slug>.mdx` can use the blog plugin with `title`, `description` and `date` frontmatter. Keep it outside the generated `blog/changelog/` directory; do not duplicate CHANGELOG delivery detail.

## Markdown extensions

The remark pipeline in `docs/astro.config.mjs` supports Obsidian callouts and wikilinks:

```markdown
> [!note] Title
> Callout content

[[other-page]]
```

Prefer explicit site links for KB cross-references. Heading badges are provided by `starlight-heading-badges`, for example `## My feature :badge[New]`.

## Supported diagrams

Use inline HTML/CSS or SVG in MDX, **not Mermaid fences**. The removal rationale is recorded beside the imports in `docs/astro.config.mjs`: browser-dependent diagram builds broke development and CI.

- Use `class=`, not React's `className=`.
- Wrap the illustration's outer element with `class="not-content"`. Otherwise Starlight's prose spacing rules distort nested flex/grid layouts. `scripts/check-not-content.mjs` enforces the wrapper pattern.
- Use theme tokens with fallbacks, such as `var(--sl-color-text, #242424)`, `var(--sl-color-bg, #f6f4ef)` and `var(--sl-color-hairline, #ded9cf)`, rather than hardcoded dark-only colours.
- Inspect the result in **both light and dark themes** before calling rendering verified.
- For a working wrapper/layout example, read `docs/src/content/docs/concepts/etl-and-import.mdx`; for the gate inventory, read `docs/src/content/docs/development/knowledge-ops.mdx`.

## Theme and deployment troubleshooting

| Issue | Next check |
|---|---|
| Tailwind classes absent | `@source` directives in `docs/src/styles/global.css` must cover the component directories |
| Diagram renders as code | Replace Mermaid with the supported inline pattern above; do not re-enable a retired plugin |
| Local route 404 | Confirm the canonical URL configuration above and rebuild stale `docs/dist/` |
| Build rejects Node version | Use the version pinned in `.nvmrc` |
| Astro cannot find a built Nova component script | Preserve the `@astrojs/vite-plugin-astro` override in `docs/package.json` until an upgrade has passed production build and search verification |

## URL compatibility verification

`docs/site-urls.mjs` centralizes website URLs. `docs/website-compat.mjs` produces legacy HTML/client aliases and asset copies; those aliases are not HTTP redirects. Use `docs/tests/website-migration.spec.ts` for local compatibility evidence and `docs/tests/site-urls.unit.mjs` for URL helper tests. Old-origin redirects and TLS still need connected deployment checks; a local build does not prove them.
