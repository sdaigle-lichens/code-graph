# Report r016: 092-offer-a-local-install-of-code-graph-that-commits-nothing.md

- Task: 092-offer-a-local-install-of-code-graph-that-commits-nothing.md
- Written: 2026-12-02T02:26:21.824Z
- From session: concept-skills-auto-update-092

Outcome: task 092 complete on branch task-092, commit a68722e (worktree /home/superadmin/gits/code-graph-task-092). Full suite green on it: `just verify` passed, `just regraph` gate 7/7.

Done: local install mode recorded once in <git common dir>/code-graph-install.json (missing = shared); `skills install-mode` and `skills local-exclude`; code-graph lines in one .git/info/exclude block; unattended update run never commits, never writes a tracked .gitignore, report says why; skills status flags untracked SKILL.md (skillUntracked) and says what it cannot tell; install/update/uninstall/create-concept-skills skills updated (ask local/shared first, worktree/teammate warning, uninstall offers, code-graph:scribe suggestion in update accepting bare `scribe` and `code-graph:scribe`); docs/usage.md and docs/installation.md; bundle regenerated; version 0.3.60 in three files.

Findings: @test fixed two gaps (unmarked declared SKILL.md now excluded as a file; blocked single stamp exit 9 now refreshes exclude first) and added an end-to-end hook test in a local project. Known limit: extract/apply do not refresh the exclude block (create flow stamps first). Reviewer notes: uninstall step labelled b0 (cosmetic); settings.local.json removal has no separate consent line. Not tested (skill text): install warning, uninstall prompts, Maestro suggestion (reviewer read them).

Post-mortem notes: commit needed a manual user run because the sandbox blocks the branch ref update; concept skill stamps had to be applied by hand (skills stamp hit EROFS).

Merge: not merged. Two ignored eval/results-*.json exist only in the worktree.
