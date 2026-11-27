# Report r002: 080-stamp-a-concept-without-starting-a-headless-claude-run-when-its-skill-md-already-moved-with-the-code.md

- Task: 080-stamp-a-concept-without-starting-a-headless-claude-run-when-its-skill-md-already-moved-with-the-code.md
- Written: 2026-11-27T18:56:37.881Z
- From session: concept-skills-auto-update-080

Outcome: task 080 is implemented and committed on branch task-080 as 15d60dc (not merged, not pushed).

Verified on 15d60dc's content (the work was tested uncommitted in the worktree and the commit has the same tree):
- pnpm build and pnpm check: pass.
- pnpm --filter code-graph test: pass (one flake in skill-refresh.test.ts "two concurrent refresh-skills runs never both apply" on the first run; the file passes alone 31/31 and the full re-run exited 0).
- apps/desktop vitest: 115/115 in the worktree and on main. The earlier graph.test.ts:70 DatabaseSync error did not reproduce, so it looks environmental.
- A single full `pnpm test` run at the root was NOT recorded green: backend's run failed on the desktop DatabaseSync error, and the packages were later verified separately.
- just eval in the worktree: 6/7. Only task 3 (checkSchemaVersion) fails, the known issue fixed on main as 6f42a0c; the branch lacks that commit. 7/7 is unverified until the branch has it.

Changes: selfStampable in skills/report.ts; installStaged selfStamped/noSession options in scribe/update-staging.ts; runUpdate pre-check with injectable selfStamp in scribe/update-run.ts (a throw sends every concept to the session); report section "Stamped without a session" with commits; 19 new tests; docs/usage.md, scribe/refresh-hook.md, update-concept-skills/SKILL.md, concept-skills-layer SKILL.md; bundle regenerated; version 0.3.48 in the three files. eval/tasks.code-graph.json untouched.

Findings:
- An uncommitted edit to a SKILL.md that is not a mapped file does not disqualify a concept (matches the spec wording; reviewer accepted). The runner can stamp uncommitted SKILL.md text.
- concept-skills-layer SKILL.md is edited but NOT stamped: a stamp needs a commit containing the code, and the sandbox could not write the worktree's git index. Run `skills stamp concept-skills-layer --bump minor` after merging.
- Extract reported concept-skills-layer as docs-only (0 vertices) although its globs match packages/code-graph/src/skills; not investigated.
- The epic records the manager as maestro-mgr-000d35f2, which no live session has; the real name is concept-skills-auto-update-manager.

Post-mortem notes: none beyond the sandbox blocks on writing the worktree git index (the user ran the commit) and on channel-file writes into the main checkout (orchestrator wrote them).

Suggested ticket changes: after merging 080 and 6f42a0c, re-run just eval to confirm 7/7; then stamp concept-skills-layer.
