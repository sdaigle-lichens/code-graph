set shell := ["bash", "-cu"]

# Default: list recipes
default:
    @just --list

# ─── Dev ─────────────────────────────────────────────────────────────────────

# Install deps
install:
    pnpm install

# Run every package's dev task (turbo); `app` runs the desktop app alone
dev:
    pnpm dev

# Fix vulnerabilities from `pnpm audit`; `just audit --interactive` picks the updates
audit *args:
    pnpm audit --fix=update {{args}}

# Build every workspace package (turbo orders them by dependsOn)
build: (_quiet "build" "pnpm build")

# Regenerate the committed plugin bundle (plugin/scripts/code-graph.cjs); `build` runs it too
bundle: (_quiet "bundle" "pnpm bundle")

# Type-check without emit, across the workspace
typecheck: (_quiet "typecheck" "pnpm typecheck")

# Run unit tests (node:test via tsx for the CLI, vitest for the app)
test: (_quiet "test" "pnpm test")

# Only the code-graph test files related to what changed against main (full suite when it cannot tell);
# for iterating, not the gate. `just test-changed --list` shows the selection without running it.
test-changed *args:
    pnpm --filter code-graph test:changed {{args}}

# check + typecheck + test, the pre-push gate
verify: (_quiet "verify" "pnpm verify")

# Prettier over the enforced set (scope lives in .prettierignore)
check: (_quiet "check" "pnpm check")

# Format the whole workspace; marks graph enrichment stale, so run `just regraph` after
format: (_quiet "format" "pnpm format")

# Format one file in place (used by the Claude auto-lint-format hook)
format-file file:
    @node_modules/.bin/prettier --write --log-level warn --ignore-unknown --ignore-path .prettierignore {{quote(file)}}

# Wipe build output
clean:
    rm -rf packages/*/dist apps/*/out .turbo

# Full cycle: clean, install, build, link
fresh: clean install build link

# ---- Global Setup -----------------------------------------------------------

# pnpm 10 removed `link --global`; `add -g` is the replacement, and it resolves a relative path
# against the GLOBAL dir, not the cwd — hence the absolute path. Needs pnpm's global bin dir
# (`pnpm bin -g`) on PATH, i.e. PNPM_HOME set up.

# Put the code-graph binary on PATH for local dev
link:
    pnpm add -g "$(pwd)/packages/code-graph"

# Unlink global binary
unlink:
    pnpm remove -g code-graph

# Run a command quietly: only a summary on success, the tail of the output and the log path on failure.
# Not a shebang recipe: just writes those to a runtime dir that Claude Code's sandbox mounts read-only.
[private]
[no-exit-message]
_quiet label cmd:
    @if [ -n "${FULL_OUTPUT:-}" ]; then {{cmd}}; exit $?; fi; \
    log="$(mktemp "${TMPDIR:-/tmp}/just-{{label}}.XXXXXX")"; \
    if { {{cmd}}; } >"$log" 2>&1; then \
        echo "ok: {{label}} passed ($(wc -l <"$log" | tr -d ' ') lines of output hidden). Last lines:"; \
        tail -n 3 "$log"; \
        rm -f "$log"; \
    else \
        status=$?; \
        echo "FAILED: {{label}} (exit $status). Last 80 lines of output:"; \
        tail -n 80 "$log"; \
        echo "Full log: $log"; \
        exit "$status"; \
    fi

# ─── Graph store ────────────────────────────────────────────────────────────

# Show store / schema / row-count status
status:
    code-graph status

# Rebuild the full-text search index
reindex:
    code-graph reindex

# ─── Pilot (lichens-ordonnancement-ui) ───────────────────────────────────────

pilot_dir := env_var_or_default("PILOT_DIR", "/Users/samueldaigle/Documents/gits/lichens-ordonnancement-ui")
concept   := env_var_or_default("CONCEPT", "workorder-store")

# Bootstrap DB + collections + view in pilot project
bootstrap:
    cd {{pilot_dir}} && code-graph bootstrap

# Extract AST for concept (default: workorder-store)
extract:
    cd {{pilot_dir}} && code-graph extract {{concept}}

# Apply enriched.json to DB (upserts vertices + edges)
apply:
    cd {{pilot_dir}} && code-graph apply {{concept}}

# Show drift between AST and DB
drift:
    cd {{pilot_dir}} && code-graph drift {{concept}}

# Re-extract + apply in one go
refresh: extract apply

# Query concept subgraph
concept:
    cd {{pilot_dir}} && code-graph query concept {{concept}}

# Run full search query (override with `just search QUERY="…"`)
QUERY := "sync sends stale ops"
search:
    cd {{pilot_dir}} && code-graph search "{{QUERY}}"

# Impact query — set SYM and DIR
SYM := "src/store/workorder.store.ts:setWorkorderIndex"
DIR := "in"
impact:
    cd {{pilot_dir}} && code-graph query impact "{{SYM}}" --direction={{DIR}}

# ─── Eval ────────────────────────────────────────────────────────────────────

# Rebuild packages/code-graph/dist with tsc when any src/ file is newer than its output (no-op
# otherwise). Calls tsc directly, not `pnpm build`, so it also runs inside Claude Code's sandbox.
dist-fresh:
    @node packages/code-graph/scripts/ensure-dist.mjs

# Run Layer-A eval harness against this repo's own graph (the refactor gate); measures an un-enriched
# copy of the store, so the verdict does not depend on local *.enriched.json files
eval: dist-fresh store-fresh
    node packages/code-graph/dist/cli.js --root {{justfile_directory()}} eval --tasks eval/tasks.code-graph.json

# Same gate against the local store untouched (informational: the verdict moves with which concepts are enriched)
eval-as-is: dist-fresh store-fresh
    node packages/code-graph/dist/cli.js --root {{justfile_directory()}} eval --tasks eval/tasks.code-graph.json --store as-is

# Bring the graph store up to the code: extract + apply only the concepts the store lacks (a fresh worktree has
# no scribe-output/graph.db) or holds behind the code (source hashes differ from the .ast.json, or the store
# lags it). A current concept is never rebuilt, so its enriched file is not touched. A rebuild that needs a
# rename decision, or any failed build, exits 3 naming `just regraph` / `code-graph apply <concept>`.
store-fresh: dist-fresh
    @node packages/code-graph/scripts/ensure-store.mjs

# Re-extract + re-apply this repo's own concepts, then re-run the gate. Without a terminal, an `apply` that needs a
# rename decision fails (exit 1, naming `code-graph apply <concept>`) and stops the recipe: no concept is left unapplied silently
regraph: dist-fresh
    node packages/code-graph/dist/cli.js extract code-graph-search
    node packages/code-graph/dist/cli.js apply code-graph-search
    node packages/code-graph/dist/cli.js extract scribe-pipeline
    node packages/code-graph/dist/cli.js apply scribe-pipeline
    node packages/code-graph/dist/cli.js extract concept-skills-layer
    node packages/code-graph/dist/cli.js apply concept-skills-layer
    node packages/code-graph/dist/cli.js extract plugin-skills
    node packages/code-graph/dist/cli.js apply plugin-skills
    just eval

# Run Layer-A eval harness from the pilot dir instead
eval-pilot:
    cd {{pilot_dir}} && code-graph eval

# ─── Desktop app ─────────────────────────────────────────────────────────────

# Run the Electron app in dev (electron-vite, HMR on the renderer)
app:
    pnpm --filter code-graph-desktop dev

# Build the app to apps/desktop/out, then run that build over file://
app-build:
    pnpm --filter code-graph-desktop build

app-start: app-build
    pnpm --filter code-graph-desktop start

# ─── Editor integration ──────────────────────────────────────────────────────

# Build the LSP server (TypeScript → packages/lsp/dist)
lsp-build:
    pnpm --filter code-graph-lsp build

# Install the LSP binary on PATH (symlinks via pnpm)
lsp-link: lsp-build
    cd packages/lsp && pnpm link --global

# Build the Zed extension (Rust → wasm)
zed-build:
    cd editor/zed-code-graph && cargo build --target wasm32-wasip1 --release
