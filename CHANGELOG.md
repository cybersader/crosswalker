# Changelog

All notable changes to Crosswalker will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — v0.1 implementation in progress (2026-05-04 → present)

The 0.1 design phase concluded 2026-05-04 and implementation began the same day. As of 2026-07-21, milestones v0.1.1 through v0.1.5 are ✅ shipped; v0.1.6 has delivered its Bases/query, SSSOM, primitives, ingestion, and shape-workbench phases; v0.1.7 is active with the exporter first slice and canonical ImportRecipe fidelity foundation delivered.



### Fixed: mapping set record notes keep edits made during a refresh (2026-12-29)

If you or a sync edit a mapping set's release record note while a refresh is running, Crosswalker now reads the note again to combine your text and custom properties with the updated release record instead of writing over them. If the note changes again, is moved or deleted, or its properties cannot be read, Crosswalker keeps your version untouched and reports the note so you can import again once it is ready.
