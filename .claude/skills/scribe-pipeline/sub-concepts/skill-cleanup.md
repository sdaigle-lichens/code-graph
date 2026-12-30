# Unattended skill cleanup

Shortens at most one concept skill per run, the one furthest over its limit (size rule: `concept-skills-layer`). Files: `scribe/update-cleanup.ts` (`dueCleanups`, `draftProblem`, `runCleanup`), `scribe/cleanup-run.ts` (`runCleanupOnly`).

- `cleanupStep` (`update-run.ts`) serves both callers: `runUpdate`, after its own commit, when `claude` exited 0 and leaving out unfinished concepts; `runCleanupOnly` (`--run-update <token> --cleanup-only`), when `maybeStartUpdate` finds nothing behind HEAD. Same lock, interval, state file and report as the [update run](unattended-update.md).
- `dueCleanups` keeps only skills that can be committed now (`commitBlocker`: auto-commit on, not a local install, no git operation, a branch, no uncommitted file of the concept; SKILL.md tracked).
- The session edits a copy in `cleanup-staging/` and gets no code-graph command. `draftProblem` refuses a draft that changed the name or metadata, lost the description, kept under 30% of the size or broke a `sub-concepts/` link. A draft that is not smaller is dropped and only the size is recorded.
- Then install, `extract` + `apply`, and its own commit (`CLEANUP_SUBJECT`, ignored by `conceptsBehindHead`); `extraFiles` lets it commit `sub-concepts/`, as an update run does for the sub-concept files it installed.
- Any failure after the install puts every file back. A failed skill waits 24 h (`.update-skills.cleanup.json`), else a refused draft would be paid for at every interval; a skill edited during the session is not recorded and stays due.
