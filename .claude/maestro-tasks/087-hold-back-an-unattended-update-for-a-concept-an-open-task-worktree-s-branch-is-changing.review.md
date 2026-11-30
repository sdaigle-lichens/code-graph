## Goal

A hook-started update run leaves out any behind concept whose globs or SKILL.md a branch checked out in another worktree has changed since its merge base with HEAD. The `--install-staged` refusal of a changed SKILL.md prints the commands that finish the concept after a hand merge, and the "To finish" line names both paths.

## Deviations

- When every behind concept is held back, the hook stays silent and writes no report. The trigger reason and `heldBack` carry the per-concept lines. The ticket says "the hook message and the run's report each carry one line per held-back concept"; read here as applying to a run that starts.
- Nothing rejects a manifest entry that the headless session adds for a held-back concept.
- One existing test file changed: `update-run.test.ts` now runs `git init` in its temp root.

## Decisions

- Changed files are matched with the same git `:(glob)` pathspecs as `skills status` (new `globPathspecs` in `skills/report.ts`), so there is no second matcher.
- The holdback is applied in `maybeStartUpdate` before the claim. When all are held back nothing is claimed or written, `.update-skills.head` included, so a later trigger selects the concept again.
- A plain branch, a detached, prunable or current worktree and a branch with no merge base hold nothing back; a git failure adds one note.
- `READ_ONLY_GIT`, `--claim-update` and interactive commands are unchanged.

## Touches

- `packages/code-graph/src/scribe/worktree-holdback.ts` (new), `update-run.ts`, `update-run.test.ts`, `update-staging.ts`
- `packages/code-graph/src/skills/report.ts`
- `docs/usage.md`, `plugin/skills/update-concept-skills/SKILL.md`, `.claude/skills/scribe-pipeline/SKILL.md`
- `plugin/scripts/code-graph.cjs` (bundle) and the three version files (0.3.55)

## Sibling impact

None known. The change is limited to hook-started runs and the refusal text.

## Questions

1. All concepts held back: is silence at the hook (reason and `heldBack` only) right, or should the hook message print the held-back lines even though no run starts? The latter is a small change in `updateHookMessage`, but would repeat at every stop.
2. Is it acceptable that a manifest entry added by the session for a held-back concept is not rejected?
