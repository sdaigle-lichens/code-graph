# Report r003: 081-make-the-unattended-update-session-able-to-run-code-graph-after-a-plugin-update-and-leave-an-incomplete-run-finishable.md

- Task: 081-make-the-unattended-update-session-able-to-run-code-graph-after-a-plugin-update-and-leave-an-incomplete-run-finishable.md
- Written: 2026-11-29T14:14:05.452Z
- From session: concept-skills-auto-update-081

Task 081 done, not merged. Commit 23ce3bbb81fe4e4eb816338e1ff8bc72b2c0f160 on branch task-081 (worktree /home/superadmin/gits/code-graph-task-081), version 0.3.49.

## Verified on 23ce3bb
build, typecheck, check and the full `pnpm test` green (code-graph 1112/1112, 0 fail, 0 skipped); `just eval` 7/7. Bundle regenerated and committed.

## Cause
The report shows `cg skills state`, `status` and `check` denied. The quoted form the skill gave fails the Bash allow rule (matched against the rule text). A different plugin root is a second, inferred cause, not proven.

## Real e2e (manual, run by the user with real claude)
- Run 1: stopped by the 5-hour usage limit, INCOMPLETE; inconclusive.
- Run 2: claude exit 0, result complete. The session re-extracted, applied and enriched alpha, and its report names no denied code-graph command. The fixture used this checkout's script and plugin, so a differing plugin root was not exercised live.

## Direction items
Allowlist as accepted. A failure building "To finish" still writes the report (no test exercises that fallback line: no real input makes it throw). The run result is decided only in `isComplete()` in `runUpdate`; "To finish" is the last report section. Tests requested for @test are in update-recovery.test.ts.

## Beyond round 1
At the user's request, two "To finish" flaws found in review were fixed: created concepts get `--bump initial`; a partly failed batch stamp lists only unstamped skills.

## Open findings
- A throw in `pendingRenamesSection` still loses the whole report (older behaviour).
- If `installStaged` throws part-way (e.g. rmSync of staging after the record advanced), "To finish" can list a stamped concept for a `--reviewed` stamp (one extra minor bump).
- `state.refused` now also holds runner or install errors; its doc comment is stale.
- scribe: 4 vertices of scribe-pipeline are stale after apply; enrichment not run.

## Post-mortem notes
Second implement/test/review round for the two flaws; @test ended once with a label that has no route; the auto mode classifier denied a reviewer channel write and the maestro-install step of /maestro-update (runtime stays 0.15.18, plugin 0.15.21). The commit and `git add` were run by the user: the sandbox held .git/worktrees read-only after the session restart.

## Suggested ticket changes
- 082: read the result from `isComplete()`; consider giving `pendingRenamesSection` its own try there.
- 083: edits `toFinishSection`; consider wrapping the staging rmSync in `installStaged`.

## Merge
Not merged. Git-ignored eval/results-*.json files exist only in the worktree (merge asks before deleting them). The main checkout has an uncommitted change to .claude/epics/concept-skills-auto-update/state.json, which a merge refuses on.
