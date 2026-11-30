# Task 086 — direction brief (round 1)

## Goal

The runner's own install must not overwrite a SKILL.md edited during the session, and runner-written report lines must name the run's chosen command form. Implementation is in worktree `code-graph-task-086`, uncommitted; tests not yet written (next step).

## Deviations

- Command form also applied to the `permissions:` header's `git` command and to a `code-graph <subcommand>` quoted from a failed step's output.
- `plugin/skills/scribe/refresh-hook.md` edited too (not in Touched surfaces).
- `finishSessionRun` (`--finish-update`) keeps bare `code-graph`: it has no run-chosen form.
- The backend agent's test-hints channel file write was denied by the permission classifier and has not been written.

## Decisions

- The runner reuses `--install-staged`'s comparison rule (shared helpers) against the record held in memory: record deleted or rewritten by the session is ignored.
- A deleted SKILL.md is not "changed": the draft recreates it. A target equal to the staged draft installs.
- Edited target: step `install`, other concepts install and refresh, run incomplete, no repo stamp or commit.
- "To finish" keeps the standard `--install-staged` wording; that command exits 1 until the file holds the recorded bytes or the draft, and the reason line says to compare and carry over by hand.
- Left open: `stamp-only` entries are still stamped even if edited during the run; a concept first declared during the session has its record taken after it, so edits there are not detected; if the record cannot be written to disk, a later `--install-staged` skips its check (report header says so).

## Touches

- `packages/code-graph/src/scribe/update-staging.ts`, `update-run.ts`, `pending-renames.ts`
- `docs/usage.md`, `plugin/skills/update-concept-skills/SKILL.md`, `plugin/skills/scribe/refresh-hook.md`
- `plugin/scripts/code-graph.cjs` (regenerated), three version files (0.3.54)

## Sibling impact

- `installStaged` now requires `baselines` and `command`.

## Questions

- Is leaving the `stamp-only` and newly-declared-concept cases open acceptable?
