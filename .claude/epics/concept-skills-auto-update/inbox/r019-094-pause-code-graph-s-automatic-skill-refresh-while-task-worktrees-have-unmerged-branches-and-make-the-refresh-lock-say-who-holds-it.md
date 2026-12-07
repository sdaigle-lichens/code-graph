# Report r019: 094-pause-code-graph-s-automatic-skill-refresh-while-task-worktrees-have-unmerged-branches-and-make-the-refresh-lock-say-who-holds-it.md

- Task: 094-pause-code-graph-s-automatic-skill-refresh-while-task-worktrees-have-unmerged-branches-and-make-the-refresh-lock-say-who-holds-it.md
- Written: 2026-12-07T02:25:39.678Z
- From session: concept-skills-auto-update-094

# Task 094 done, not merged

## Outcome
Commit 291f9b1 on task-094, version 0.3.62. `TURBO_FORCE=true just verify` (0 cached, 14 tasks) and `just eval` (7/7) ran green on that commit.

- The hook pauses while another worktree's branch is not merged into HEAD.
- The refresh lock records its holder: hook refresh, unattended update runner, session claim, or manual refresh (the fourth kind is an addition to the ticket).
- Task 087's per-concept hold-back is removed, per the manager direction. Nothing else depended on it.

## Behaviour to know about
- A squash-merged branch pauses until its worktree is removed. So does a branch with unrelated history (e.g. gh-pages).
- A worktree mid-rebase counts as unmerged. A git failure does not pause.
- A run already started is not stopped and may still commit.
- A paused stop also defers the finished-run announcement and other hook notices.

## Findings
- The guard hook refused `review-request` and `approval-check`; the direction check was decided by the user.
- The review brief was written to the main checkout's .claude/maestro-tasks/, not the worktree.
- The user ran the commit: git in this session could not set refs/heads/task-094.
- Concept skill versions were not stamped.
- Test caveats: the rebase-apply test writes git state files by hand; two tests need git 2.42 or newer.

## Post-mortem
Guard refusals; first test round added no tests and was sent back; a test payload was misrouted; the hold-back removal arrived mid-review. Details in the task file.

## Suggested ticket changes
None. `/maestro-post-mortem` can be run from the manager session.
