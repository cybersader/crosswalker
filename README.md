<p align="center">
  <img src="docs/public/logo.png" alt="Crosswalker" width="200" />
</p>

<h1 align="center">Crosswalker</h1>

<p align="center">
  <strong>Your frameworks, connected and usable in Obsidian.</strong>
</p>

<p align="center">
  <a href="https://github.com/cybersader/crosswalker/blob/main/LICENSE"><img src="https://img.shields.io/github/license/cybersader/Crosswalker?style=flat-square" alt="License" /></a>
  <a href="https://crosswalker.io/"><img src="https://img.shields.io/badge/docs-live-00d4aa?style=flat-square" alt="Docs" /></a>
  <a href="https://github.com/cybersader/crosswalker/releases"><img src="https://img.shields.io/github/v/release/cybersader/crosswalker?style=flat-square&include_prereleases&label=version" alt="Version" /></a>
  <a href="https://obsidian.md"><img src="https://img.shields.io/badge/Obsidian-plugin-7c3aed?style=flat-square" alt="Obsidian" /></a>
</p>

Import whole frameworks as plain Markdown notes. Open the Obsidian graph to explore their hierarchies as connected clusters, with crosswalk mappings linking controls across frameworks.

**The connections are not just for looks.** Browse which controls map to each other, link your evidence, query with Obsidian Bases and a persistent SQLite index, and keep a create-once record of each recorded import and replay, and verify release packages by their file inventory and optional signature. Save your import setup, refresh it when the source changes, and run the same engine from Obsidian or the `cw` command line.

Built for compliance and GRC teams working with NIST CSF 2.0, SP 800-53, MITRE ATT&CK, MITRE F3, D3FEND, CIS and other frameworks. Built-in linked recipes handle recognized publisher exports; guided import handles CSV, Excel, JSON, nested records and sparse-depth outlines, including licensed material you are entitled to use.

[Documentation](https://crosswalker.io/), [Quick start](#quick-start), [Framework downloads](https://crosswalker.io/reference/framework-data-sources/)

> **Prerelease.** This README describes the current `main` branch, including work newer than the latest downloadable GitHub prerelease (`0.1.6`). See [Status](#status) before choosing a build. Try it in a test vault first.

## What you can do

| Goal | What Crosswalker provides |
|---|---|
| **Bring frameworks together** | Import CSV, Excel, JSON, nested records and sparse-depth outlines individually, or use **Set up a framework stack** to bring in several frameworks and their mappings in one guided run. Linked recommended defaults for NIST CSF 2.0, SP 800-53, ATT&CK, MITRE F3 and D3FEND build connected graphs with parent links, children lists and shared hub notes. |
| **Explore connections and gaps** | Color the graph by framework, use **Explore framework connections** to inspect recorded mappings between selected frameworks, and run the **Unmapped framework entries** report to find controls with no crosswalk to another installed framework. |
| **Query fast with Bases and SQLite** | Create saved Obsidian Bases views and cross-framework pivot tables backed by a persistent SQLite Worker search index with automatic mid-session crash recovery. Link evidence to controls and generate an evidence coverage report that flags controls without valid evidence. |
| **Choose your note and mapping layout** | Preview folders, notes, headings, tags, properties and links before writing. Store mappings as individual notes or one compact reviewable table, review rows individually or in bulk, and convert between the two storage forms. |
| **Reuse, replay and build portable stacks** | Save an import as a portable recipe (without your source data), choose **Run again** for exact replay with source-drift checks, refresh an existing import while preserving your own properties and text, and open, preview or download isolated vaults from portable `.stack.json` build files. |
| **Export to standard formats** | Keep editable Markdown files, export framework data as recipe-aware CSV, and export crosswalks as [tables with a relationship type for each mapping](https://crosswalker.io/reference/registry/strm/) (TSV), opt-in [standard crosswalk mapping files](https://crosswalker.io/reference/registry/sssom/) (TSV), or NIST OSCAL 1.2.3 Mapping Collection JSON. |
| **Audit every run and verify packages** | Write a create-once receipt for each recorded import, replay, export and stack build. Desktop and command-line exports both leave receipts under `_crosswalker/executions/`. Browse receipts in **Browse run history** (with opt-in Git commit message summaries), create packages whose file inventory a reviewer can check for changes, optionally sign them (opt-in, per-operation keys, never stored), and export a draft US Federal Rule of Evidence 902(13) certification for a qualified person to complete. [Run history and audit packages](https://crosswalker.io/features/run-history-and-packages/) |

**Graph or fewer files?** Choose mapping **Notes** for native graph connections, backlinks and Bases views. Choose **Table** for fewer files and a searchable review grid; its individual mappings do not appear in those native views. Crosswalker reads existing mappings, not proof that two controls are equivalent or that your organization is compliant.

## Quick start

### Install

Requires **Obsidian 1.10.0 or newer**. Enable the built-in **Bases** plugin for query views. Desktop is verified (including real Obsidian 1.15.1 end-to-end tests); mobile use is not yet verified.

1. Download `main.js`, `manifest.json` and `styles.css` from a [GitHub release](https://github.com/cybersader/crosswalker/releases) (latest published prerelease tag: `0.1.6`), or build current `main` from source.
2. Put them in your vault's `.obsidian/plugins/crosswalker/` folder.
3. Reload Obsidian and enable **Crosswalker** under **Settings > Community plugins**.

Crosswalker is not in the Obsidian Community Plugins directory (store submission is on hold / optional for now). See the [installation guide](https://crosswalker.io/getting-started/installation/) for BRAT and manual installation, or [development setup](https://crosswalker.io/development/setup/) to build current `main`.

### Start with a connected stack

1. Open the command palette and run **Crosswalker: Set up a framework stack**.
2. Pick the frameworks you need. Keep the **Standard** profile for every available framework level as notes and one note per mapping.
3. Follow the publisher download checklist, then add the files. The wizard shows which mappings connect your selections; you supply any required licensed files.
4. Review the destinations and file counts, then import. Frameworks are created before their mappings.
5. Run **Crosswalker: Configure framework graph**, follow its preview and apply instructions, then open Graph view. Use **Crosswalker: Explore framework connections** to inspect recorded links, **Crosswalker: Unmapped framework entries** to spot gaps, and **Crosswalker: Browse run history** to inspect execution receipts.

**Only importing one file?** Run **Crosswalker: Start here: import structured data**, pick your CSV, Excel or JSON file, and accept a recognized configuration or map the columns yourself. Preview the output before generating. Choose **Save as recipe** to reuse your setup.

[Full walkthrough](https://crosswalker.io/getting-started/quick-start/), [Publisher files and supported formats](https://crosswalker.io/reference/framework-data-sources/)

## How it works

1. **Source files + a recipe.** Your framework export supplies the content; the recipe says how it becomes notes, properties and links.
2. **A connected vault.** Framework notes retain their source identity. Mapping notes connect controls across frameworks; evidence links connect your documents to controls.
3. **Views, repeatable updates and verification.** Explore the graph, query with Bases and the persistent SQLite search index, review coverage, rerun an import against the same set of notes, or inspect run receipts and verify signed release packages.

Your notes remain ordinary files you can read, edit, back up and version with Git. You decide when to refresh and which import to update; Crosswalker does not silently replace an existing framework with a newly selected source.

## CLI and agents

The `cw` command-line tool runs against a vault folder **without opening Obsidian**, using the plugin's import, export, stack-build and audit code. It supports imports, refreshes, exact replay with the kept recipe revision, validation, exports (CSV, tables with relationship types, standard crosswalk mapping files and OSCAL 1.2.3), graph configuration and connections, framework summaries and unmapped reports, portable `.stack.json` vault builds (`cw stack build --receipt-out`), run history (`cw runs`) and package creation, verification, signing and FRE 902(13) drafts (`cw package`).

From a clone of this repository, install dependencies with `bun install`. Example commands, with your own vault, source and recipe paths:

```sh
bun run cw -- recipes
bun run cw -- import --vault ./my-vault --source ./controls.csv --recipe ./recipe.json
bun run cw -- validate --vault ./my-vault
bun run cw -- runs list --vault ./my-vault
bun run cw -- package verify ./release-package.zip
bun run cw -- help
```

Scripts and agents can work with explicit files, recipes and execution receipts; CI can check generated notes and packages using exit codes. No agent service is required. **Not every UI action has a CLI equivalent yet**: guided stack installation into an existing vault, saved-query creation and recipe-library management still use the plugin, while full `import`, `derived-mappings` and `report` stack builds remain CLI-only (`cw stack build`). See the [UI and CLI coverage table](https://crosswalker.io/reference/ui-cli-parity/) for supported commands and tracked gaps.

## Status

**Status last verified: 2026-12-11**, against the code and [CHANGELOG](CHANGELOG.md). The latest published GitHub prerelease tag is still **0.1.6**; current `main` includes everything built through 2026-12-11, including linked recommended framework defaults, NIST OSCAL 1.2.3 exports, validated exports of standard crosswalk mapping files, persistent SQLite worker crash recovery, portable `.stack.json` browser builds, and the full `v0.1.8` audit trail, package verification and CLI parity (`cw runs`, `cw package`, `cw stack build --receipt-out`). A `0.1.6` release download does not include work merged after `0.1.6`.

Active work is now in `v0.1-RC` (desktop verification is green; bundle-size optimization and remaining manual/mobile release checks are in progress; Obsidian Community Plugins store submission is on hold / optional for now). Broader framework-version migration and a community sharing registry are **planned**, not current promises. See the [roadmap](https://crosswalker.io/reference/roadmap/) for direction and [CHANGELOG](CHANGELOG.md) for delivered changes.

## Documentation and contributing

- [Documentation](https://crosswalker.io/): walkthroughs, framework source guides and reference material.
- [Contributing](CONTRIBUTING.md) and [development guide](https://crosswalker.io/development/contributing/): fixes, tests, documentation and recipes are welcome.
- [Built-in recipes](recipes/import/) and [community recipes repository](https://github.com/cybersader/crosswalker-recipes): inspect existing setups or propose another source.
- Related projects: [SEACOW](https://github.com/cybersader/seacowr-knowledge-platform-meta-framework) for vault organization and [folder-tag-sync](https://github.com/cybersader/obsidian-folder-tag-sync) for keeping folders and tags aligned.

## License

Crosswalker is [MIT licensed](LICENSE). Frameworks and mapping files retain their publishers' licenses; a supported import does not grant redistribution rights.
