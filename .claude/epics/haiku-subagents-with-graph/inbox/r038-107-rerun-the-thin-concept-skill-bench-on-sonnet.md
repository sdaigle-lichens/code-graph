# Report r038: 107-rerun-the-thin-concept-skill-bench-on-sonnet.md

- Task: 107-rerun-the-thin-concept-skill-bench-on-sonnet.md
- Written: 2026-12-15T02:06:29.711Z
- From session: haiku-subagents-with-graph-107

Ticket 107 done, verdict INCONCLUSIVE (the user stopped after the second pilot; no main run).

Commit: 53553c2 on task-107 (rebased on 0f550ff). Full verification green on it (`pnpm run verify`, recorded with `tested`).

Findings:
- Spend $2.927 in all ($2.201 first pilot, $0.726 second), within the caps.
- Thin vs full skills on Sonnet is not answered.
- Pilot only (n=1 per cell, separate invocations, not evidence): short docs over MCP cost 0.290/0.191/0.245 vs full skills 0.259/0.167/0.236.

Manager direction: the control was full skills as loaded today vs short documents over MCP (names only), 6 runs per cell planned, $10 cap; thin-as-skills and full-text MCP were dropped; the rule was approved before the second pilot; the CLAUDE.md out-of-scope line names the bench-only server. The main run that direction describes was not run, by the user's decision.

Post-mortem items: p010, p011.
Suggested ticket changes: none.
