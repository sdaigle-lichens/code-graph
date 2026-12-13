# Use just commands

A hook denies the tools `just` wraps. Run `just` from the repo root; `just --list` has the rest.

- Checks: `build`, `bundle`, `typecheck`, `test`, `test-changed`, `check`, `verify`, `format` (then `just regraph`). They print a summary, or the last 80 lines and a log path on failure: read the log, don't rerun the raw tool (`FULL_OUTPUT=1` streams all).
- Graph: `eval`, `eval-as-is`, `regraph`, `status`, `reindex`. `pnpm --filter <pkg> ...` (one test file) stays allowed.
- Never run: `install`, `fresh` (installs need `!`), `link`, `unlink`, `lsp-link` (global installs), `format-file` (the lint hook's), pilot recipes `bootstrap`, `extract`, `apply`, `drift`, `refresh`, `concept`, `search`, `impact`, `eval-pilot` (the pilot isn't on this machine).
- No recipe fits? Ask before running the raw tool.
