# Installation

## Prerequisites

- nodejs 24 LTS
- pnpm

## Installation

1. git clone `<repo>`
2. `cd code-graph`
3. install with `pnpm install` (a Turborepo/pnpm workspace — install from the root)
4. build with `pnpm build` (turbo builds every package in dependency order)
5. Put the CLI on PATH with `just link` (`pnpm add -g "$(pwd)/packages/code-graph"`). The workspace
   root is private and has no `bin`, so linking the root installs nothing. Requires `PNPM_HOME` /
   `pnpm bin -g` to be on PATH. Note `pnpm link --global` was removed in pnpm 10.
   On macOS the global bin dir is `~/Library/pnpm/bin`. If `just link` fails with
   `ERR_PNPM_GLOBAL_BIN_DIR_NOT_IN_PATH`, run `pnpm setup` (or add
   `export PNPM_HOME="$HOME/Library/pnpm"` and `export PATH="$PNPM_HOME/bin:$PATH"` to `~/.zshrc`),
   then open a new shell. If `pnpm` then fails with `.../global/v11/.../node_modules/pnpm/pnpm: No
   such file or directory`, a broken self-installed `pnpm` in that bin dir is shadowing Homebrew's:
   check `which -a pnpm`, remove `~/Library/pnpm/bin/pnpm` and `pnpx`, run `hash -r`, and update
   pnpm with `brew upgrade pnpm` rather than `pnpm self-update`.
6. Verify `code-graph --version`
7. Start a Claude Code session with the plugin loaded: `claude --plugin-dir /path/to/code-graph/plugin`

Inside that session, `/graph` (typed by you; Claude never starts it) and the concept-skill skills (`add-concept`, `create-concept-skills`, `update-concept-skills`, `update-single-concept-skill`, `scribe`, the design skills and the `code-graph-install|update|uninstall` trio) are available.

### Enable it per project

To switch the plugin on for one project rather than passing `--plugin-dir` each time, run the
`code-graph-install` skill in that project. It first asks **local or shared** (see "Local install" below;
shared is the default and what this section describes otherwise). It adds `"code-graph@code-graph": true` to
`.claude/settings.json` `enabledPlugins` (`.claude/settings.local.json` in a local install; every other key untouched) and, when a legacy
`.claude/concept-skills.json` from maestro's concept-skills plugin exists, migrates it into the `skills` block of
`scribe.config.json` with its **version unchanged** (`last_update` and `agents` too). Re-runnable.
`code-graph-update` re-checks that setup after a plugin update; `code-graph-uninstall` removes the
`enabledPlugins` entry and leaves every SKILL.md, `scribe.config.json` and the graph store in place.
Then run `create-concept-skills` (new project) or `update-concept-skills` (existing list). The plugin carries its own CLI bundle (`plugin/scripts/code-graph.cjs`), so its `code-graph skills *` commands work without the global binary; its graph commands load `ts-morph` (which carries its own TypeScript compiler) from a plugin-owned deps directory first (`$CLAUDE_PLUGIN_DATA/deps/<key>` and `~/.cache/code-graph/deps/<key>`, where `<key>` names the pinned deps, e.g. `ts-morph@28.0.0`, so plugin updates reuse the install; after upgrading from 0.3.7 or earlier run `deps install` once more, and the old `deps/0.3.*` folders can be deleted), then fall back to the consumer project's own install. Populate the plugin directory once with `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" deps install` (an explicit npm download; `/code-graph-install` offers it). Without either location a graph command fails with a message naming that command. In a Claude Code Bash sandbox (`SANDBOX_RUNTIME=1`) `~/.cache` is usually unreadable, so a dir installed from your own shell can look missing. `deps status` tells the cases apart: if the cache root (or its parent) can be listed and the deps dir is not in it, it says missing (run `deps install`); if the cache root cannot be seen at all it says "not visible from this sandboxed session: it may be absent or hidden" and gives both fixes (`deps install` in your own shell, or add `~/.cache/code-graph`, absolute path, to `sandbox.filesystem.allowRead`); a dir that exists but cannot be read (EACCES/EPERM on stat or listing; the macOS sandbox allows stat on a denied `~/.cache` but not a listing) says `not loadable` and names the absolute path(s) to add to `sandbox.filesystem.allowRead`, without suggesting `deps install`. `/code-graph-install` offers that `allowRead` change when the sandbox is enabled, and both it and `/code-graph-update` check deps readability before anything runs `extract`. Graph commands other than `skills *`, `deps *`, `extract` and `catalog` need `node:sqlite` (Node >=22.5, not started with `--no-experimental-sqlite`); without it they exit 8 with one line naming that requirement. `/code-graph-install` also adds the store files (`scribe-output/graph.db*`) to `.gitignore`, and `extract` adds `/*.ast.json` to `scribe-output/.gitignore`, so `.ast.json` is a local cache and only `.enriched.json` stays committable (a local install writes `.git/info/exclude` instead; no `.gitignore` is touched). A fresh clone or worktree has no `.ast.json`: run `extract` then `apply` per concept before the graph commands answer (see `docs/usage.md`, "Sharing a graph"). `/code-graph-uninstall` names each of those artefacts (the `.gitignore` line, the `allowRead` entry, the `deps` cache, the gap files under `.claude/channels/scribe/`) and offers to remove each one, default no; it keeps the SKILL.md files, `scribe.config.json` `concepts`, `scribe-output/` and `tsconfig.code-graph.json`. The `code-graph-retrieval` skill also ships with the plugin, but it is user-run: it sets `disable-model-invocation`, so Claude never loads it on its own, and the plugin registers no SessionStart hook and adds no context line to your sessions. Run it with `/code-graph:code-graph-retrieval` or use `/graph` when you want a graph lookup.

### Local install (nothing committed)

`/code-graph-install` asks first: **local** (nothing of code-graph is committed) or **shared** (the default:
the config, the concept skills and the settings entry are committed with the project). With no answer
given, it is shared. The answer is recorded before anything is written, in one place every later run reads:
`code-graph skills install-mode` prints the recorded mode and `code-graph skills install-mode local|shared`
records it. The record lives in the git common directory (`.git/code-graph-install.json`), so recording it
touches no tracked file. A local install needs a git repository.

A local install differs from a shared one in four ways:

- **Settings.** The plugin is enabled in `.claude/settings.local.json`, which Claude Code keeps out of git.
- **Ignore lines.** The store, `scribe.config.json`, every concept skill directory (SKILL.md and its
  sub-files), `scribe-output/*.ast.json`, `scribe-output/*.enriched.json` and the runner's state files are
  listed in one delimited block of `.git/info/exclude`, marked `# >>> code-graph (local install)`. Run
  `code-graph skills local-exclude` to add the missing lines (`--show` lists them, `--remove` removes only that
  block). No `.gitignore` is written or edited.
- **Unattended update.** The hook-started update run never commits (as if `CODE_GRAPH_AUTO_COMMIT=0`) and
  never appends to a tracked `.gitignore`. Its state-file lines go to `.git/info/exclude`, and its report and
  the hook message say the project is local and that is why nothing was committed.
- **Freshness.** `code-graph skills status` keeps working with untracked SKILL.md files. The commit window
  over the code globs is unaffected. What needs a SKILL.md's own git history (the blind-stamp check, and
  stamping without a session) cannot be told: the row carries `skillUntracked` and a note says so, instead of a
  stale or fresh verdict. The ignored `.ast.json` files are never reported as left uncommitted.

**Limit: worktrees and teammates.** Nothing of a local install is committed, so a new git worktree (including
a Maestro task worktree) and a teammate's clone will not see `scribe.config.json`, the concept skills or the
graph. The install report says so. Re-running `/code-graph-install` with the other answer records that mode
and moves no files; switching an existing project between the modes is not migrated.

`/code-graph-update` reports the mode and keeps the exclude lines current. `/code-graph-uninstall` offers,
default no, to remove the `.git/info/exclude` block (then records `shared`) and the `settings.local.json`
entry the install added, one consent per item.

## Use the graph on demand (optional)

Graph retrieval is on demand: the plugin does not steer sessions to it. Measurements (see
`docs/evals.md`, "Decision: retrieval is user-run") found no gain on edit tasks and no cost cut on Opus
read-only questions, but a real gain on Haiku read-only questions. Run `/graph <query>` or the
`code-graph-retrieval` skill when you want it. If you want a project to default to the graph anyway,
add this block to the **consumer project's** `CLAUDE.md` (the project being read — not this repo):

```md
## Code intelligence protocol

This project has a code-graph (`scribe.config.json` at root). Before grep/glob-ing to
understand how something works or what a change impacts, query the graph first:

- "how does X work" → `code-graph search "X"` (or `/graph X`)
- "what calls / breaks if I change Y" → `code-graph query impact Y`
- a file:line or symbol → `code-graph query vertex <loc>`

Use the `@filepath:line` pointers it returns as your `Read` targets. Fall back to raw
Grep/Glob only for literal text matches or when the graph exits 6 (no results). The graph
reflects the last `code-graph apply`, so verify against the file if a pointer looks stale.
```

This rule is the consumer's own opt-in; nothing in the plugin adds it.

## Install Zed editor LSP (optional)

### Prerequisites

- [Rust](https://rust-lang.org/tools/install/)
- Setup rust to use `wasm32-wasip1` for building the LSP with: `rustup target add wasm32-wasip1`
- Zed editor

### Install in Zed

From code-graph root, start by building the LSP and Zed extension:

```sh
just lsp-build    # TypeScript → packages/lsp/dist/server.js
just lsp-link     # `code-graph-lsp` symlink on PATH via pnpm
just zed-build    # Rust → editor/zed-code-graph/target/wasm32-wasip1/release/zed_code_graph.wasm
```

Zed → `Cmd-Shift-X` (Extensions) → **Install Dev Extension** → pick `editor/zed-code-graph/`.

### Verify

1. Make sure the project has a graph store (`code-graph bootstrap`; `apply` also creates it).
2. Open any TS/TSX file in a project that has been bootstrapped and extracted. Expect:
   - Code-lens above each vertex: `↓ N · ↑ M · ⇄ K`
   - Hover at function body → markdown card (purpose, tags, cross-concept refs, callers/callees)
