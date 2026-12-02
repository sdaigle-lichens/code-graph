# Report r015: 091-commit-each-stamped-concept-s-ast-json-re-extracted-after-the-stamp.md

- Task: 091-commit-each-stamped-concept-s-ast-json-re-extracted-after-the-stamp.md
- Written: 2026-12-02T01:36:18.365Z
- From session: concept-skills-auto-update-091

Outcome: task 091 done on commit 9810733 (branch task-091). Full suite green on it (just test, typecheck, check; just eval 7/7).
Cause: only partly as assumed. Revised, created and self-stamped concepts were already extracted after their stamp. The stale ast.json came from stamp-only concepts (stamped, never extracted or applied). Fix in update-staging.ts: they join the post-stamp extract + apply batch; apply directly after extract, before the repo-level stamp and the commit; failure restores SKILL.md and leaves the run incomplete. 082 commit rules untouched.
Tests: new update-commit-ast.test.ts (6 tests): revised and stamp-only match committed SKILL.md (body, contentHash), following hook stop leaves status clean, failed refresh restores, unrelated dirty file stays uncommitted.
Docs: docs/usage.md, update-concept-skills plugin skill, scribe-pipeline concept skill, regenerated bundle. Versions not bumped (0.3.59 for the merge).
Known limit: with no graph.db the install still skips extract, so a committed ast.json can stay stale.
Post-mortem: the commit failed once in the sandbox (refs/heads/task-091 not writable); the user committed by hand.
