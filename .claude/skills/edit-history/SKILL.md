---
name: edit-history
description: Inspect Obsidian edit-history .edtz archives by listing timestamps, summarizing entry metadata, finding archives, or extracting a raw entry. Use when investigating a note's recorded edit history; this script does not reconstruct or restore versions.
user_invocable: true
---

# Edit history

Inspect archives from [obsidian-edit-history](https://github.com/antoniotejada/obsidian-edit-history) using `.claude/skills/edit-history/edit-history.sh`.

## Supported operations

| Operation | Script behavior |
|---|---|
| `list <file.edtz>` | List entry timestamps, snapshot/diff type and byte size |
| `summary <file.edtz> <n>` | Report entry counts, first/last edit timestamps and recent entry metadata |
| `extract <file.edtz> <entry-name>` | Print one raw ZIP entry to stdout, without applying it |
| `find <directory>` | Find `.edtz` archives and report their entry counts |

From the repository root:

```bash
.claude/skills/edit-history/edit-history.sh list <file.md.edtz>
.claude/skills/edit-history/edit-history.sh summary <file.md.edtz> 5
.claude/skills/edit-history/edit-history.sh extract <file.md.edtz> <entry-name>
.claude/skills/edit-history/edit-history.sh find <vault-path>
```

The archives contain timestamp-named snapshots and diff entries. The script decodes timestamps and classifies entries with a trailing dollar sign as snapshots. `extract` uses `unzip -p` to return the selected entry unchanged.

**It does not apply diffs sequentially, reconstruct historical versions, compare reconstructed versions or restore a note.** Treat extracted diff data as raw evidence, not a recovered file. Reconstructing or restoring content requires separate tooling and validation; never overwrite the current note based on this script's output alone.

Report which archive and operation were inspected, and distinguish entry metadata from extracted content. See project privacy rules before copying archive content into any record.
