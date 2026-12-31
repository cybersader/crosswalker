# Saved query views made by older releases

Each JSON file holds real `_crosswalker/queries/<slug>/{index.md,view.base}` files written by the named release's own `applyQueryToNote` and `recipe-templates.ts` code, using a fixed clock, fixed random sequence and invented parameters.

| Fixture | Releases with identical templates |
| --- | --- |
| `0.1.6.json` | `0.1.0` through `0.1.6` |
| `0.1.9.json` | `0.1.7` through `0.1.9` |
| `0.1.10.json` | `0.1.10` |
| `0.1.11.json` | `0.1.11` |

## Regenerating

Run the script inside a detached temporary worktree of each tag and remove the worktree afterwards:

```bash
work=$(mktemp -d)
for tag in 0.1.6 0.1.9 0.1.10 0.1.11; do
  git worktree add --detach "$work/$tag" "$tag"
  mkdir -p "$work/$tag/cli" "$work/$tag/tools/lib" "$work/$tag/tests/__mocks__"
  cp cli/fs-app.ts cli/preload.ts "$work/$tag/cli/"
  cp tools/lib/cli-output.ts "$work/$tag/tools/lib/"
  cp tests/__mocks__/obsidian.ts "$work/$tag/tests/__mocks__/"
  ln -s "$PWD/node_modules" "$work/$tag/node_modules"
  (cd "$work/$tag" && bun --preload ./cli/preload.ts "$PWD/tests/fixtures/older-query-views/make-fixtures.ts" "$tag" "$PWD/tests/fixtures/older-query-views")
  git worktree remove --force "$work/$tag"
done
rm -rf "$work"
```
