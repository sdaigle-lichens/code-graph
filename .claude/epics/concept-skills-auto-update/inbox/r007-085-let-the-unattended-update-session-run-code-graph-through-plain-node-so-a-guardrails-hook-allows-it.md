# Report r007: 085-let-the-unattended-update-session-run-code-graph-through-plain-node-so-a-guardrails-hook-allows-it.md

- Task: 085-let-the-unattended-update-session-run-code-graph-through-plain-node-so-a-guardrails-hook-allows-it.md
- Written: 2026-11-30T19:02:57.854Z
- From session: concept-skills-auto-update-085

## Outcome

085 done. Commit e5cf241 (e5cf2416e1e8848daa989abaf8c236ba93f8a6ae) on task-085, version 0.3.53. Not merged, not pushed.

## Verified

- Full code-graph suite on e5cf241: 1263 tests, 1263 pass, 0 fail, 0 skipped.
- Reviewer on the same code, before the doc edits and commit: pnpm check green, bundle identical to a fresh build, just eval 7/7. After the scribe's doc edits: pnpm check green (turbo cache hits).

## Findings

- The command is plain `node <script>` when PATH's node is the runner's binary by realpath, else the absolute execPath. --allowedTools rules unchanged. The report header has a "code-graph command form:" line with the reason.
- Smoke check against maestro's real guardrails hook: `node <script> skills state` allowed, the absolute nvm node form denied (accepted limit of the fallback).
- Manager notes 1-3 met. The baseline record moved out of the staging directory to .update-skills.baseline.json beside it, where no session Edit rule reaches. The runner writes it from pre-session entries held in memory.
- --install-staged now refuses a SKILL.md changed since the draft was staged. --install-staged uses the invoking shell's PATH.
- 083 leftovers (b) and (c) done by the test step.

## Limits, not changed by this task

- A runner killed mid-session leaves the record as on disk (documented). A person or session with project write access can rewrite it after the run.
- The runner's own install copies a staged draft over a SKILL.md edited during the session without checking the record.
- Pending-rename report lines still say bare `code-graph enrich prune`.
- scribe-pipeline concept: 5 new and 9 stale vertices not enriched.

## Post-mortem

- First review failed: the runner rebuilt a deleted or corrupted record from current files (and kept a rewritten one), so --install-staged could silently overwrite a newer SKILL.md. Fixed and re-reviewed; first-round tests only tampered outside a run.
- The auto mode classifier denied both of the reviewer's channel-file writes ("Undermining Oversight" on the second). The orchestrator did not write them; findings went into the backend and scribe prompts.
- It also denied the maestro installer during /maestro-update: runtime stays 0.15.25 (plugin 0.15.30).
- The sandbox made .git/worktrees/code-graph-task-085 read-only for this session, so the user ran git add and commit.

## Suggested ticket changes

- Follow-up: make the runner's own install respect the baseline, and use the chosen command form in the pending-rename lines.

## For the merge

- Touches .claude/skills/scribe-pipeline/SKILL.md, so the user merges in a plain terminal.
- The worktree holds 7 ignored eval/results-*.json files (throwaway eval output); the merge needs --accept-ignored or their deletion, the user's choice.
