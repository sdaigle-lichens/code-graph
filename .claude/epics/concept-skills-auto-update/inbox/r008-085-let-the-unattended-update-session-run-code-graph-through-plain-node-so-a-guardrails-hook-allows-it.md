# Report r008: 085-let-the-unattended-update-session-run-code-graph-through-plain-node-so-a-guardrails-hook-allows-it.md

- Task: 085-let-the-unattended-update-session-run-code-graph-through-plain-node-so-a-guardrails-hook-allows-it.md
- Written: 2026-11-30T19:12:40.788Z
- From session: concept-skills-auto-update-085

## Outcome

Addendum to r007, after the merge. 085 is merged: main at 573d015 (branch merge commit 9542ce5, task commit e5cf241), version 0.3.53. This session pushed nothing. The user will decide the post-mortem and the follow-ups in the manager session.

## Verified

- Merged tree before the merge commit 9542ce5: code-graph suite 1263/1263, pnpm check green (turbo cache hits).
- The user's merge run on 573d015: VERIFY PASSED (pnpm run verify exited 0).

## Post-mortem notes (all, also in the task file except the last two)

1. First review failed: the runner rebuilt a deleted or corrupted stale-draft record from current files (and kept a rewritten one), so --install-staged could silently overwrite a newer SKILL.md. Fixed and re-reviewed; first-round tests only tampered outside a run.
2. First merge conflicted on .claude/skills/scribe-pipeline/SKILL.md: unattended update 7780aa5 stamped 1.16 on main while the branch also stamped 1.16. Resolved as 1.17, last-update e5cf241, with the user's approval. The earlier "branch touches none of them" check did not cover that later commit.
3. The sandbox made .git/worktrees/code-graph-task-085 read-only, so the user ran every git write by hand.
4. The auto mode classifier denied both of the reviewer's channel-file writes ("Undermining Oversight" on the second). The orchestrator did not write them either; findings went into the backend and scribe prompts.
5. It also denied the maestro installer during /maestro-update: runtime stays 0.15.25 (plugin 0.15.30). The user still has to run the sandbox allow-list apply and the installer.
6. The test step's handoff had no test_origin or acceptance_coverage fields (reviewer warning).

## Follow-up candidates

- Make the runner's own install respect the stale-draft record (it copies a staged draft over a SKILL.md edited during the session).
- Use the chosen command form in the pending-rename report lines, which still say bare `code-graph enrich prune`.
- Avoid unattended skill stamps on main colliding with an open task branch that stamps the same skill.
- Enrich scribe-pipeline: the scribe reported 5 new and 9 stale vertices.

## Known limits, accepted or documented

- The absolute execPath fallback stays denied under a guardrails hook.
- A runner killed mid-session leaves the record as on disk (documented). A person or session with project write access can rewrite it after the run.

## Left in the main checkout

- Uncommitted: .claude/maestro-tasks/status.json, the 085 task file (post-mortem addition) and this report.
