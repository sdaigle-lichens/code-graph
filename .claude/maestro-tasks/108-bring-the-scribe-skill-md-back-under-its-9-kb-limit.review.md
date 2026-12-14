## Goal
Bring plugin/skills/scribe/SKILL.md under its 9216-byte test limit without dropping an instruction, then patch-bump and rebundle.

## Deviations
- None from the ticket. The file went from 9227 to 9022 bytes (194 bytes of headroom). The size test and its limit are unchanged.

## Decisions
- One edit only, in the "enrich only" gap paragraph. The enrich-only sub-steps (targets command, inline 20-target rule, merge, spot-check, apply) are removed. The paragraph already tells the reader to run `update-single-concept-skill`, whose step 8 holds those same steps. That skill is unchanged.
- Reworked with `maestro:create-skill`, as the ticket directs.
- Version 0.3.72 -> 0.3.73.

## Touches
- plugin/skills/scribe/SKILL.md
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json
- plugin/scripts/code-graph.cjs (regenerated; version string only)

## Sibling impact
- Task 106 shares the version files and bundle: it rebases after this one and takes the next version.
- Task 104's landing is waiting for this one.

## Questions
- None.

## Commit stop
Proposed commit on `task-108` (parent 1339ee2), five files:

`fix(scribe): bring SKILL.md back under its 9 KB limit (0.3.73, task 108)`

- plugin/skills/scribe/SKILL.md
- packages/code-graph/package.json
- plugin/.claude-plugin/plugin.json
- .claude-plugin/marketplace.json
- plugin/scripts/code-graph.cjs

## Merge stop
Merge `task-108` (57e81e01a88d) into `main` (1339ee2; not behind, merges cleanly). `just verify` green on 57e81e01a88d.

The sandbox blocks all three steps here, so after approval you get one `!` command:
1. Stash (`maestro-merge-task-108`) the uncommitted changes in the main checkout to: .claude/maestro.json, .claude/scripts/lib/maestro-epic.cjs, .claude/scripts/lib/maestro-session.cjs, .claude/scripts/lib/maestro-worker-runtime.cjs, .claude/scripts/maestro-secret-guard.cjs, .claude/scripts/maestro-task-status.cjs, .claude/scripts/maestro-worker-runtime.cjs
2. `maestro-task-status.cjs merge` (--no-ff, removes the task worktree and branch, commits tracker bookkeeping)
3. Pop that stash, restoring those seven files.

Nothing is pushed.

## Verified
Commit 57e81e01a88d: full verification green on it (`pnpm run verify`, exit 0).

Before the commit, on the same content:
Uncommitted work on 1339ee2: skills CLI tests 111/111 (size test included), `just typecheck` and `just check` passed. Full verification left to the landing.

Note: the reviewer (verdict SUCCESS) could not write its note for the scribe (auto mode check denied it). Nobody else wrote it; the scribe worked from the diff and reported nothing to document.
