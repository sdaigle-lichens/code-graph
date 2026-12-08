## Goal
ensure-store counts a concept as behind when its SKILL.md differs from the applied docs row body (code and docs-only concepts), via the shared changedSkillsIn.

## Changed
ensure-store.mjs, scribe/skill-refresh.ts (exported changedSkillsIn), ensure-store-cli.test.ts, ensure-store.test.ts, CLAUDE.md, scribe-pipeline SKILL.md, 3 version files (0.3.66), regenerated plugin/scripts/code-graph.cjs. 10 files, uncommitted in /home/superadmin/gits/code-graph-task-098 on top of 8422cab.

## Did
backend: implementation + manager condition (skip line on stderr when check cannot load); test: real-CLI tests + negative control; reviewer: SUCCESS; scribe: docs verified, no edits.

## Deviations from the ticket
- docs/usage.md unchanged: it has no ensure-store text (no gap sentence to remove).
- Skip line is on stderr, printed each run while the check cannot load.

## Verified
Base commit 8422cab plus the uncommitted diff: just build, typecheck, check pass; just eval 7/7; the two ensure-store test files pass 27/27. just test exits 1 on 5 container-only entries (git 2.39.5 worktree add --orphan x2 in update-pause-cases, node-on-PATH in update-command-guardrails, plus 2 parent suites), shown failing identically on main by @test. TURBO_FORCE=true just verify was NOT run as one command. Not a fully green suite: the commit stop needs your decision on that.

## Proposed commit message
feat(ensure-store): rebuild a concept whose SKILL.md changed since it was applied (task 098, 0.3.66)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
