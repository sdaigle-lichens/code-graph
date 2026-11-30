## Goal

A complete unattended update run commits exactly the files it changed (pathspec commit, current branch), or leaves them uncommitted and says why. The run's state files are kept out of git by an append-only `scribe-output/.gitignore`. Version 0.3.50.

## Deviations

Additions or readings beyond the ticket:

- Also no commit during a revert or sequencer operation, or when the branch changed during the run. `CODE_GRAPH_AUTO_COMMIT` also accepts `false`, `off`, `no`.
- A changed state `.gitignore` goes into the commit only when code-graph's lines are its whole change; it never counts as a "dirty beforehand" file.
- The ignore list also covers `deleted/` and `graph.db*`.
- The commit body is the report's "Installed by the runner" section only (ticket: "the run's summary in the body").
- A session-claimed run never commits. The commit times out after 10 minutes.
- Loop fix not in the ticket: a concept whose globs match its own SKILL.md would be behind again after every run commit. `conceptsBehindHead` now ignores a concept when only commits with the runner's subject touched its files since `last-update` (`behindOnlyBySubject`, `src/skills/report.ts`). `skills status` still counts those commits.

## Decisions

- New modules `scribe/update-commit.ts` (commit) and `scribe/state-ignore.ts` (gitignore). `runUpdate` calls the commit only when `isComplete()`; dirty files are snapshotted before anything is written.
- The `.gitignore` is written by the claim, the head-file write, `refresh-skills` and the pending-renames writer.
- The commit / "left uncommitted because" line is in the report header, so before "To finish". `pendingRenamesSection` has its own try; the `state.refused` comment is fixed.
- EPIC.md "results left uncommitted" decision updated (082's table status unchanged).

## Touches

- `packages/code-graph/src/scribe/`: update-commit.ts (new), state-ignore.ts (new), update-commit.test.ts (new), update-run.ts, update-staging.ts and its test (one assertion changed: the run now moves HEAD), update-fixture.ts, skill-refresh.ts, pending-renames.ts
- `packages/code-graph/src/skills/report.ts`, `packages/code-graph/scripts/e2e-update-run.mjs`
- `docs/usage.md`, `plugin/skills/update-concept-skills/SKILL.md`, `plugin/skills/scribe/refresh-hook.md`
- `.claude/epics/concept-skills-auto-update/EPIC.md`, three version files, `plugin/scripts/code-graph.cjs`

Backend reports pnpm build, pnpm check, package tests (1132/1132) and eval 7/7 passing; nothing is committed yet. No dedicated test yet for: revert in progress, a throwing `pendingRenamesSection`, a `dbPath` override, a nested project root, a linked worktree.

## Sibling impact

- 083 shares `update-run.ts` and `update-staging.ts` (`InstallResult` gained `concepts`); `cli.ts` unchanged.
- The `scribe-pipeline` and `concept-skills-layer` skills need the new modules documented (@scribe step).

## Questions

Known limits to accept or redirect:

1. A user edit to one of the run's files made during the run goes into the commit.
2. State files git already tracks stay tracked until `git rm --cached`.
3. A later `refresh-skills` re-extract that leaves an ast.json dirty blocks the next run's commit.
4. A `.gitignore` the hook creates stays untracked until a run commits it (relevant to the "git status shows nothing from scribe-output" criterion, between runs).
5. If `dbPath` puts the state directory at the project root, the patterns are appended to the root `.gitignore`.
6. The repo-level skill-list record shows one commit behind after a run commit.
7. Is the loop fix (last Deviations bullet) wanted in this ticket?
