# Report r023: 096-make-just-eval-measure-a-store-that-matches-the-code-and-make-just-regraph-say-when-it-skipped-a-concept.md

- Task: 096-make-just-eval-measure-a-store-that-matches-the-code-and-make-just-regraph-say-when-it-skipped-a-concept.md
- Written: 2026-12-07T23:48:42.267Z
- From session: concept-skills-auto-update-096

# Done report: task 096

Outcome: implemented and committed on task-096 as d9655da (user-approved commit stop), worktree /home/superadmin/gits/code-graph-task-096. Not merged.

Verified: TURBO_FORCE=true just verify is NOT green in the container: 1483 tests, 3 fail (update-pause-cases orphan worktree x2, git 2.39.5 lacks worktree add --orphan; update-command-guardrails different-node-on-PATH). The same 3 fail identically on base e3fa695 (clean archive). just check, typecheck pass; just eval 7/7; bundle regenerated and identical on re-run; versions 0.3.64 x3. The tests were run before the final commit on the same tree (commit adds no changes beyond it).

Findings: archived vertices were indexed and returned by search; index now live-only, FTS_FORMAT 3. Existing assertion in delete-concept.test.ts changed. Known gaps: never-closing stdin pipe waits; SKILL.md-only change to a docs-only concept not seen as behind; no test for the interactive TTY prompt or the regraph recipe itself.

Post-mortem notes: channel-file writes into the main checkout were denied for backend and reviewer, so the orchestrator wrote them. 4 gitignored eval/results-*.json exist only in the worktree (merge will list them; deleting or waiving is the user's call).

Merge: needs the host command printed by done.
