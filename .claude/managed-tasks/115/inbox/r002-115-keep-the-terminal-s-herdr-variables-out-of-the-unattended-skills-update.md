# Report r002: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md

- Task: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md
- Written: 2026-12-31T13:38:59.219Z
- From session: task-115

Outcome: done
Commit: bbd68df286051ced868316564e3069a83ba93ccb on task-115 (approved record for 0f83677's content; commit made from it).
Ran on the working tree before commit: just typecheck exit 0; just check exit 0; update-herdr-env.test.ts 7/7; update-run + update-cleanup 65/65; mutation check (reverted fix fails tests). Reviewer SUCCESS after one loop-back to @test (independent tests). full verification left to the landing.
Changed: update-run.ts (withoutHerdrEnv prefix HERDR_, spawnDetachedRunner), cli.ts --run-update branch (covers --cleanup-only), new update-herdr-env.test.ts, unattended-update.md Environment rule+why, docs/usage.md, version 0.3.83 in 3 files, bundle via just build.
Not done / doubts:
- scribe-pipeline SKILL.md stamp (1.38) not bumped: linked worktree refuses; main checkout stamps after merge.
- Library callers passing own o.env to runUpdate/runCleanupOnly are not stripped (untested).
- HOST CHECK PENDING (needs updated plugin and a real herdr pane): run a real unattended update from a herdr pane, then 'herdr pane get <pane>' must still show the interactive session's id. If not, the assumption about herdr's hook is wrong and the fix is incomplete.
Note: git printed 'Unable to create packed-refs.lock: Read-only file system' during commit; commit succeeded.
