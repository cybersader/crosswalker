# Mapping sets made by older releases

Each JSON file is a small vault written by the named release's own code, with a fixed clock and fixed random bytes. `source` is the mapping file that was imported and `files` holds every file in the vault afterwards. All names, ids and labels are invented.

| Fixture | What it is |
| --- | --- |
| `0.1.3-notes` to `0.1.6-notes` | A new set of notes: one mapping with both ends in the vault, one without a confidence, one without labels. `0.1.5` imported a file that declares no mapping set id. |
| `0.1.6-table` | The same mappings as one table. Tables arrived in 0.1.6. |
| `0.1.3-ends-in-to-notes`, `0.1.6-ends-in-to-notes`, `0.1.6-ends-in-to-table` | The source framework is named `acme-to`, so the recipe ID reads `sssom-acme-to-to-beta`. Replace `acme` with `acme-to` in `source` to refresh them. |
| `0.1.6-notes-to-table`, `0.1.6-table-to-notes` | Sets 0.1.6 converted. |
| `0.1.6-interrupted-to-table`, `0.1.6-interrupted-to-notes` | Conversions 0.1.6 could not finish because a file could not be moved to the trash. |
| `0.1.2-refreshed-by-0.1.6` | Made by 0.1.2, then refreshed by 0.1.6. This is a supported set. |
| `0.1.0-notes`, `0.1.2-notes`, `0.1.0-refreshed-by-0.1.6` | Sets that must still be refused. |

## Making them again

Run the script in a worktree of the release. Only the stand-in for Obsidian comes from the current checkout. Everything under `src/` is the release's own.

```bash
work=$(mktemp -d)
git worktree add --detach "$work/0.1.6" 0.1.6
mkdir -p "$work/0.1.6/cli" "$work/0.1.6/tools/lib" "$work/out"
cp cli/fs-app.ts cli/preload.ts tests/fixtures/older-mapping-sets/make-fixtures.ts "$work/0.1.6/cli/"
cp tools/lib/cli-output.ts "$work/0.1.6/tools/lib/"
cp tests/__mocks__/obsidian.ts "$work/0.1.6/tests/__mocks__/"
(cd "$work/0.1.6" && bun install --frozen-lockfile && bun --preload ./cli/preload.ts cli/make-fixtures.ts 0.1.6 "$work/out")
git worktree remove --force "$work/0.1.6"
```

Pass an older fixture as a third argument to make the `-refreshed-by-` files.
