# Report r013: 089-make-the-full-test-suite-green-on-macos-inside-the-claude-code-sandbox.md

- Task: 089-make-the-full-test-suite-green-on-macos-inside-the-claude-code-sandbox.md
- Written: 2026-12-01T03:27:45.052Z
- From session: concept-skills-auto-update-089

Outcome: task 089 done on branch task-089, commit 7597e504e808fdd16eb1f08d9767dbd2bdeb350f. Full `just test` was green on this tree inside the sandbox (code-graph and desktop; 2 desktop /proc cases skipped on macOS only), as were `just typecheck`, `just check` and `just eval` (7/7). Not yet run outside the sandbox: the user should run `just test` from a plain terminal in the worktree (`just store-fresh` first if scribe-output/graph.db is missing).

Findings (causes differ from 088's report):
- skills `list --json` x2: /tmp vs /private/tmp. Test temp root is now realpath'd.
- update-run staging case and scout-cli-exits clean-up x2: claude WAS started. On macOS recursive rmSync reports the parent's ENOTEMPTY and swallows the child's EACCES, so the EPERM/EROFS/EACCES guards never fired. Real src bug, fixed with new src/remove-tree.ts, used by removeStaging and freshPromptDir.
- desktop graph.test.ts x2: need /proc/self/fd; it.skipIf(!HAS_PROC_FD), still run on Linux. The suite also needs the gitignored scribe-output/graph.db (just store-fresh in a fresh worktree).
- Eighth failure, not in the ticket: skill-refresh "stale lock taken over atomically: exactly one wins" failed 3/3 (2 winners). Real race in takeLock. Fixed in src: stale lock replaced in place under a <lock>.takeover wx gate; a gate older than one timeout is removed. This changes lock semantics. The reviewer judged it correct, with a narrow residual race (two takers removing a crashed taker's stale gate at once) and no test for a lock released and re-acquired inside the gate window. The new gate tests and the removeTree errno test were not shown failing against the old code.

Because src changed, the merger must bump the three version files and commit the regenerated bundle (plugin/scripts/code-graph.cjs is already regenerated in the commit). scribe-pipeline skill updated 1.21 -> 1.22.

Post-mortem: none. Suggested ticket changes: none.
