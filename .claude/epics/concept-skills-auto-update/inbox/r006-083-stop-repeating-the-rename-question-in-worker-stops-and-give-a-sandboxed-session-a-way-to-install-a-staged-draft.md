# Report r006: 083-stop-repeating-the-rename-question-in-worker-stops-and-give-a-sandboxed-session-a-way-to-install-a-staged-draft.md

- Task: 083-stop-repeating-the-rename-question-in-worker-stops-and-give-a-sandboxed-session-a-way-to-install-a-staged-draft.md
- Written: 2026-11-30T18:04:01.398Z
- From session: concept-skills-auto-update-083

Merge request: task 083, commit 634fb5219360ec8a50004a3ad9ed8c53fba825e2 on branch task-083 (0.3.52). Done, committed, not merged.

Outcome: all four acceptance criteria met (reviewer). The rename question and the untrack notice share one once-per-HEAD gate, never in a subagent or non-interactive stop. New `refresh-skills --install-staged <id> [--print]`; "To finish" names it. 081/082 follow-ups taken. unattendedCommand is untouched (relevant to 085).

Verified on 634fb52: full code-graph suite green (1216 pass, 0 fail), just eval 7/7, pnpm build successful (turbo cache hit), clean tree. pnpm check passed on the same content before the commit.

Merge notes: the commit touches .claude/skills/scribe-pipeline/SKILL.md, so the merge goes to the user in a plain terminal. main has moved past the branch base (e7c0376). Seven ignored eval/results-*.json files exist only in the worktree (disposable eval output; discarding them needs the user's OK).

Findings, none blocking:
- Rerunning --install-staged on a stale draft can overwrite a newer SKILL.md and suggest --bump initial.
- Non-interactive detection relies partly on undocumented CLAUDE_CODE_SESSION_ATTENDED and CLAUDE_CODE_ENTRYPOINT.
- The gate is per HEAD, not per concept.
- No test for the failing renames section in --finish-update (shared helper tested on the runner path); runGit utf8 decoding and gitText timeout are untested.
- Stale comment at update-recovery.test.ts:543 ("copy the staged file").
- Two changed scribe-pipeline graph vertices not re-enriched.

Process notes: test found one defect ("To finish" bump disagreed with --install-staged), fixed in one loop-back. git add failed in the worker sandbox (.git/worktrees read-only), so the user committed; the commit message has a double space and no Co-Authored-By trailer. The m007 direction check was approved by the user because the epic then named a manager that was not live.

Suggested ticket changes: none.
