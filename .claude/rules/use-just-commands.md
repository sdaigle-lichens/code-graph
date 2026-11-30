# Use just commands

Always run the `just` recipes below, never the tools they wrap: a hook denies the direct call. Run `just` from the repository root; run `just --list` to see them all.

| Recipe                                                 | Use it to                                         | Instead of                       |
| ------------------------------------------------------ | ------------------------------------------------- | -------------------------------- |
| `just install`                                         | Install dependencies (needs `!`, see guardrails)  | `pnpm install`                   |
| `just dev`                                             | Run every package's dev task                      | `pnpm dev`                       |
| `just audit [args]`                                    | Fix vulnerabilities (`--interactive` to pick)     | `pnpm audit`                     |
| `just build`                                           | Build every package (also bundles)                | `pnpm build`                     |
| `just bundle`                                          | Regenerate the committed plugin bundle            | `pnpm bundle`                    |
| `just typecheck`                                       | Type-check the workspace                          | `pnpm typecheck`                 |
| `just test`                                            | Run all unit tests                                | `pnpm test`                      |
| `just test-changed [args]`                             | Run only the tests related to changes (iterating) |                                  |
| `just verify`                                          | check + typecheck + test, the pre-push gate       | `pnpm verify`                    |
| `just check`                                           | Version and plugin checks, Prettier check         | `pnpm check`, `prettier --check` |
| `just format-file <file>`                              | Format one file                                   | `prettier --write <file>`        |
| `just format`                                          | Format the workspace (then `just regraph`)        | `pnpm format`                    |
| `just eval`, `just eval-as-is`, `just regraph`         | Retrieval gate and graph rebuild                  |                                  |
| `just app`, `just app-build`, `just app-start`         | Desktop app                                       |                                  |
| `just lsp-build`, `just lsp-link`, `just zed-build`    | Editor integration                                | `cargo build`                    |
| `just clean`, `just fresh`, `just link`, `just unlink` | Wipe output, full cycle, global binary            |                                  |
| `just status`, `just reindex`                          | Graph store status and search index               |                                  |

- Extra arguments go after the recipe, only for recipes that take them.
- `build`, `bundle`, `typecheck`, `test`, `verify`, `check` and `format` print a short summary on success and only the last 80 lines plus a log path on failure. Read the log (with `Read`, `offset`/`limit`) for more; don't rerun the raw tool. `FULL_OUTPUT=1 just <recipe>` streams everything, use it only if the log isn't enough.
- `pnpm --filter <pkg> ...` (e.g. one test file) stays allowed.
- No recipe fits? Say so and ask before running the raw tool; don't work around the hook.
