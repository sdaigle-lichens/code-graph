# Direction check: task 083 (round 1)

## Goal

Show the rename question at most once per HEAD and only to an interactive Stop; give a sandboxed session a command to install a staged draft when the target write is refused; point "To finish" at it. Take the notes from 081, 082 and 084.

## Deviations

- The documented hook input has no non-interactive field. Non-interactive is detected from `permission_mode: dontAsk`, `CODE_GRAPH_UNATTENDED`, `CLAUDE_CODE_SESSION_ATTENDED=0` or an `sdk-` `CLAUDE_CODE_ENTRYPOINT`; the two `CLAUDE_CODE_*` variables are set by Claude Code but undocumented. A non-interactive session with none of these markers counts as interactive.
- Besides the print mode, `--install-staged <id>` without `--print` writes the draft over the target SKILL.md when it can (it does not stamp, extract or apply). That writing form is refused under `CODE_GRAPH_UNATTENDED`.
- No new tests yet (next step). One existing assertion changed for the new wording; two test helpers now delete the `CLAUDE_CODE_*` variables.

## Decisions

- One shared gate (new `scribe/hook-notice.ts`) for the rename question and 082's untrack notice. A suppressed stop records nothing.
- The gate is per HEAD, not per concept: a second concept deferred at an already asked HEAD stays silent until a new HEAD. Each notice keeps its own record (`.refresh-skills.renames`, `.update-skills.tracked`).
- Plain `refresh-skills` output and the refresh itself are unchanged.
- 081/082 small fixes taken: guarded staging rmSync, guarded `pendingRenamesSection` in `--finish-update`, utf8 decoding in `runGit`, 10 s timeout on `gitText`.

## Touches

- `packages/code-graph/src/scribe/`: hook-notice.ts (new), skill-refresh.ts, state-ignore.ts, update-run.ts, update-staging.ts, update-commit.ts, unattended-guard.ts, update-fixture.ts, two test files
- `packages/code-graph/src/cli.ts`
- `docs/usage.md`, `plugin/skills/scribe/refresh-hook.md`, `plugin/skills/update-concept-skills/SKILL.md`
- `plugin/scripts/code-graph.cjs` (regenerated), three version files (0.3.52)
- Backend reports build, check, typecheck, 1172/1172 tests and eval 7/7 passing, uncommitted.
- `.claude/skills/scribe-pipeline` not updated yet; left for the scribe step.

## Sibling impact

- Task 085: `unattendedCommand` in update-run.ts is unchanged; other parts of update-run.ts changed (`TriggerDeps.noticesAllowed` replaces `hookEvent`).

## Verified

Base commit 1e12826 plus the uncommitted changes in `/home/superadmin/gits/code-graph-task-083` (no task commit yet). As reported by @backend: full suite 1172/1172 green, build, check and typecheck passing, eval 7/7. I did not re-run them, and the new behavior has no tests yet.

## Questions

- Is per-HEAD (not per-concept) gating acceptable?
- Is the writing form of `--install-staged` wanted, or should it be print-only?
