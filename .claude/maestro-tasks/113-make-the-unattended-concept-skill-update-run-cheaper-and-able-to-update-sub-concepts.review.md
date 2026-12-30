## Merge task 113 into main

Branch `task-113`, commit f6f4f87 (0.3.81), on main 7df7aa4. Merges cleanly, one `--no-ff` merge; the worktree and branch are removed. The sandbox blocks the merge, so you run this line in the worker session:

    ! node /Users/samuel-d/.claude/plugins/cache/maestro/maestro/0.16.186/scripts/maestro-task-status.cjs --project /Users/samuel-d/Documents/gits/code-graph merge 113-make-the-unattended-concept-skill-update-run-cheaper-and-able-to-update-sub-concepts.md

## Conflict
`.claude/skills/scribe-pipeline/SKILL.md`: kept main's layout (three sub-concept files) and its stamps, added this task's two new modules to the file list and map, moved the one edited cleanup sentence into `sub-concepts/skill-cleanup.md`. The second rebase had no conflict.

## Verified
Full verification green on f6f4f87; `just eval` 8/8.

## Open
- No real `claude` output was captured: the usage field names and logged-out text are assumed. Check later with `node packages/code-graph/scripts/e2e-update-run.mjs --capture <dir>`.
- No direct test for the new instruction texts or that the store holds installed sub-concept text.
- I removed the one ignored file that blocked the merge: the results file my own `just eval` wrote.
