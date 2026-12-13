# Report r030: 099-stop-the-stop-hook-from-redoing-a-refresh-that-waits-on-a-rename-decision-and-keep-it-inside-its-time-budget.md

- Task: 099-stop-the-stop-hook-from-redoing-a-refresh-that-waits-on-a-rename-decision-and-keep-it-inside-its-time-budget.md
- Written: 2026-12-13T00:42:04.449Z
- From session: concept-skills-auto-update-099

# Done: 099, Stop hook refresh repeats and time budget (0.3.68)

**Commit:** 1402041340cdbf9860f087292d7c273e52854ddf on task-099, on top of e8a62ad (main). Not merged yet, not pushed.

**Outcome:** the Stop hook skips extract and apply for a concept deferred on a rename until its inputs or stored data change, and works inside a time budget. A slow or failing concept goes to the back of the queue and is still retried.

**Verified:** full verification green on it (`pnpm run verify` through `maestro-task-status.cjs tested`, recorded; turbo replayed cached task results). Before the fast-forward to e8a62ad, `just eval` passed 7/7; it was not run again after it. No container was used and no environment failure remains: the only one seen was a missing graph.db in the fresh worktree, fixed by `just store-fresh`.

**Findings**
- With an unwritable record file, the order falls back to config order, so a slow concept can starve later ones. The hook still does not fail. Accepted by review and by you.
- Review found two defects the first tests missed (starvation between two slow concepts; a same-length stored change not detected). Both are fixed and tested.

**Post-mortem items:** p001 (stale runtime in the worktree), p002 (starvation untested), p003 (no graph store in a fresh worktree), p004 (finished test agents re-report).

**Suggested ticket changes:** none.

**Ignored files:** three eval/results-2026-12-1*.json outputs of `just eval` exist only in the worktree; the merge needs the user's choice on them.
