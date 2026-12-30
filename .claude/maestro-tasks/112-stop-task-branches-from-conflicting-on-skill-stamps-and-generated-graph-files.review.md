## Goal
Task 112: stop task branches conflicting on SKILL.md stamp lines and on `scribe-output/*.ast.json`.

## Deviations
Choices the ticket does not settle (from @backend):
- Ignore line is written even where `.ast.json` is tracked: a new concept's graph there stays uncommitted.
- The update runner passes `--in-worktree` to its own stamps, so a hand-run `--finish-update` in a linked worktree stamps.
- Cleanup-only runs do not self-stamp covered concepts (ticket: "every update run that starts must").
- `--print` also skips stamped skills in a worktree.
- Query commands say "not built" only when the store is wholly empty.
- "Already stamped" means non-empty `last-update`.

## Decisions
- Version 0.3.80, bundle regenerated.
- Existing test expectations changed; the update fixture now tracks `.ast.json`.

## Touches
`skills/commands.ts`, `skills/report.ts`, `cli.ts`; `scribe/` update-run, update-commit, update-staging, state-ignore, ast-path, ast-output, apply, enrich, freshness, hook-notice; `query/preflight.ts`, `scout/run.ts`; plugin skills (install, uninstall, scribe, refresh-hook, update-concept-skills, update-single-concept-skill). New test `scribe/task-branch-merge.test.ts`. docs/ and `.claude/skills/` are left to @scribe.

Ran on 7e81654 + uncommitted changes: typecheck, test (1690/1690), check, eval 8/8. `just verify` left to the landing. The untrack command skipping an ignored `.gitignore` has no test.

## Sibling impact
Task 113 is in the same epic; no overlap checked.

## Questions
Are the first three deviations acceptable?
