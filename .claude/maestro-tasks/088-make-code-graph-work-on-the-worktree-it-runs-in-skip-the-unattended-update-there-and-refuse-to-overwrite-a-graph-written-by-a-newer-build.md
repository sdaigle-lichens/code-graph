# Make code-graph work on the worktree it runs in, skip the unattended update there, and refuse to overwrite a graph written by a newer build

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Two snags from the maestro repo's containerized-workers Docker trial, both about a worker's code-graph touching the wrong checkout or with the wrong build. Code change in the CLI, with tests, docs, a version bump and a regenerated plugin bundle.

1. Start directory. Today a code-graph command picks its start directory as --root, then $CLAUDE_PROJECT_DIR (when a scribe.config.json is at or above it), then the current directory. A worker's $CLAUDE_PROJECT_DIR is the main checkout, so a scribe agent running code-graph inside the worker's linked git worktree read and wrote the main checkout's graph and skills. New rule: when the current directory is inside a linked worktree that is a different checkout of the same repository than $CLAUDE_PROJECT_DIR, the current directory wins. --root still wins over everything; $CLAUDE_PROJECT_DIR is still used when the current directory is in the same checkout, or not in a repository at all. One rule shared by the graph commands and the skills commands, as today.

2. Unattended update in a worktree. The Stop/SubagentStop hook's unattended update run (refresh-skills --hook) starts no run when the session works in a linked worktree: the worker's own scribe step owns that branch's concept skills, and main catches up after the merge (087 already holds main back for concepts a worktree branch changes). It prints nothing and writes nothing, in the worktree or in the main checkout. The hook takes its working directory from Claude Code's stdin payload cwd (assumed, unverified: confirm the CLI's start-directory hook does not override it before the hook reads it). Behavior on the main checkout is unchanged.

3. Extractor downgrade guard. An older code-graph build (in maestro, likely a worker image's stale plugin copy) replaced graphs written by 0.3.51/0.3.54 with code-graph@0.3.44 output. extract refuses to rewrite a concept's .ast.json whose meta.extractor_version is newer than the running code-graph: the file is left untouched and the message (including messages in source code) names both versions and the fix (update the plugin, or the plugin copy a worker image carries). A new exit code is documented in docs/usage.md. Same or older recorded version: unchanged behavior, including the byte-stability rule that keeps meta whole when content is unchanged.

Update the scribe-pipeline and concept-skills-layer concept skills for the new rules.

## Acceptance criteria

- [ ] Run from a linked worktree of the repository $CLAUDE_PROJECT_DIR points at, extract, apply, skills stamp/status and search read and write that worktree's scribe.config.json, scribe-output and SKILL.md files; the main checkout is byte-identical before and after
- [ ] --root still wins over everything; $CLAUDE_PROJECT_DIR is still used when the current directory is in the same checkout as it, or outside any git repository
- [ ] refresh-skills --hook from a session working in a linked worktree starts no run, prints nothing and writes nothing in the worktree or the main checkout; on the main checkout the hook behaves as before, 087's hold-back included
- [ ] extract refuses to rewrite an .ast.json whose meta.extractor_version is newer than the running code-graph, leaves it untouched, names both versions and the fix, and exits with a code documented in docs/usage.md; a same or older recorded version behaves as today
- [ ] Tests use a real git worktree and real older/newer .ast.json files; the full code-graph suite, just check, just typecheck and just eval (7/7) pass
- [ ] Version 0.3.56 in packages/code-graph/package.json, plugin/.claude-plugin/plugin.json and .claude-plugin/marketplace.json, plugin bundle regenerated; scribe-pipeline and concept-skills-layer skills updated

## Touched surfaces

- packages/code-graph/src/skills/state.ts (chooseStartDir)
- packages/code-graph/src/config.ts (resolveStartDir)
- packages/code-graph/src/scribe/skill-refresh.ts, update-run.ts (hook skip in a linked worktree)
- packages/code-graph/src/scribe/ast-output.ts, scribe/exit-codes.ts, cli.ts
- docs/usage.md
- .claude/skills/scribe-pipeline, .claude/skills/concept-skills-layer
- plugin/scripts/code-graph.cjs (generated)
- version files: packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (this task bumps to 0.3.56)

## Blocked by

None — can start immediately
