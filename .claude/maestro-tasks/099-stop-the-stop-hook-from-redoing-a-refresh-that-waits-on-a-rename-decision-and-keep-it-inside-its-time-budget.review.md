# Manager review brief, task 099

## Goal
The Stop hook skips extract and apply for a concept that ended deferred on a rename until one of its inputs changes, and works inside a time budget.

## Deviations
- New `atomic-write.ts` (temp file + rename) used for `.ast.json` and `.enriched.json`, so a killed child leaves a usable file.
- New `HOOK_REFRESH_RESERVE_MS` (15 s) in update-commit.ts for the commit step; a concept stopped for time is recorded as slow and runs last at later stops.
- Backend added no tests (the @test step owns them). `just verify` in the worker container fails only in the desktop graph test (needs graph.db) and some container-env suites; to confirm on the host.

## Decisions
- Record: `.refresh-skills.deferred.json` beside the store, added to both state-ignore lists. Two fingerprints per concept: inputs (SKILL.md hash, config entry, code-graph version, scanConceptFiles hash) taken before the work, stored (doc hash, vertex rows, .ast.json bytes) taken after.
- Only the hook reads/writes the record; a skipped concept is reported deferred with `reused:true` so the rename gate still asks once per HEAD.
- `refreshSkills` takes a `RefreshBudget` (fifth parameter): no child starts under minStartMs (10 s), each child runs under a SIGKILL timeout of the time left.

## Touches
packages/code-graph/src/scribe/{skill-refresh,refresh-memo,atomic-write,state-ignore,update-commit,ast-output,enrich}.ts, src/cli.ts, packages/code-graph/CLAUDE.md, docs/usage.md, scribe-pipeline SKILL.md, three version files (0.3.68), regenerated plugin bundle.

## Sibling impact
None known; ChangedSkill shape unchanged after fixing a first attempt.

## Questions
None.

## Commit approval (on top of e8a62ad)

Proposed commit message:

    fix: stop the Stop hook redoing a deferred refresh and bound its time (0.3.68)

    Task 099. The hook skips extract and apply for a concept deferred on a rename
    until its inputs or stored data change, and starts no concept without enough
    time left; a slow or failing concept goes to the back of the queue.

    Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>

Files: the 13 modified files (3 version files, 3 docs, cli.ts, five src/scribe modules,
the regenerated plugin bundle) and 3 new ones (atomic-write.ts, refresh-memo.ts,
refresh-memo.test.ts). Not included: the gitignored eval/results files.

Checked on e8a62ad plus these changes: `just typecheck` and `just check` pass, and the
refresh-memo and skill-refresh tests pass (86/86). The full verification is left to the
landing; `just verify` and `just eval` (7/7) passed before the fast-forward to e8a62ad.

## Merge approval (task-099 at 1402041 into main)

Main has not moved (`BEHIND 0`, merges clean). `pnpm run verify` is recorded green for 1402041
(turbo replayed cached task results); `just eval` was not re-run after the fast-forward.

Plan: one step, the merge, which the sandbox blocks, so the user runs it with `!`. The merge
commits the epic and tracker bookkeeping itself, removes the worktree and deletes task-099.
Nothing is pushed.

    ! CLAUDE_PROJECT_DIR='/home/superadmin/gits/code-graph' node '/home/superadmin/gits/code-graph/.claude/scripts/maestro-task-status.cjs' merge 099-stop-the-stop-hook-from-redoing-a-refresh-that-waits-on-a-rename-decision-and-keep-it-inside-its-time-budget.md --accept-ignored

`--accept-ignored`: three gitignored `eval/results-*.json` outputs of test-agent `just eval`
runs are lost with the worktree. The user already chose "Lose them" when asked in the worker pane.
