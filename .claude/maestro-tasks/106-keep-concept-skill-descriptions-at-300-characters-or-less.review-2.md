Round 2

Redirect (m030), point by point:

1. "Revert your 12-byte trim of plugin/skills/scribe/SKILL.md. The size test's failure at base is 108's; report it as already failing on the default branch, not yours."
   Done: the file is identical to HEAD (1339ee2). The scribe "stays at or under 9 KB" test (9227 bytes, limit 9216) is already failing on the default branch. It is the only failure in the two skills test files (144/145).
2. "Don't claim 0.3.73. Bump to the next version after 108's once 108 has merged and you rebase onto main, and regenerate the bundle then."
   Done for now: the three version files are back to 0.3.72 and `just build` regenerated the bundle to match. The bump follows the rebase after 108 merges.
3. "If the 300-character rule itself needs a change in the scribe skill, make it after 108 merges, on top of 108's version of that file."
   Nothing changed in the scribe skill. See Questions.

## Goal

Unchanged: state the 300-character cap in the create, update-all, update-single and cleanup flows, and warn about longer concept-skill descriptions in `skills check`.

## Deviations

- The version bump and the green suite wait for 108: both are closed after the rebase onto `main`.

## Decisions

Unchanged from round 1.

## Touches

- `packages/code-graph/src/skills/`: `report.ts`, `commands.ts`, `frontmatter.ts`, `report.test.ts`, `cli.test.ts`
- `plugin/skills/`: `create-concept-skills`, `update-concept-skills`, `update-single-concept-skill`, `cleanup-skill` (SKILL.md each)
- `docs/usage.md`, `plugin/scripts/code-graph.cjs` (regenerated)

## Sibling impact

- This task lands after 108. No file overlap with 108 remains apart from the regenerated bundle and, at the rebase, the version files.

## Commit stop

Proposed message:

```
feat(skills): cap concept-skill descriptions at 300 characters (task 106)

The create, update and cleanup flows state the limit, and `skills check`
lists longer descriptions as a warning (text and JSON).
The version bump follows once task 108 has merged.

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
```

13 files: `packages/code-graph/src/skills/` (3 source, 3 test), 4 plugin flow SKILL.md files, `plugin/scripts/code-graph.cjs`, `docs/usage.md`, `.claude/skills/concept-skills-layer/SKILL.md`.

## Verified

Uncommitted tree on 1339ee2. `just typecheck` and `just check` pass; `just eval` 8/8. Affected skills test files: 162 passed, 1 failed (the scribe 9 KB test, already failing on the default branch, task 108). Review: no blockers. Full verification left to the landing.

## Commit stop 2: version bump (after rebase onto main)

The first commit is now 8e3eee5, rebased onto main (b75e1df, task 108 merged). The only conflict was the generated bundle, rebuilt with `just build`.

Proposed message:

```
chore: bump version to 0.3.74 (task 106)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
```

4 files: the three version files and `plugin/scripts/code-graph.cjs`. On this tree `just build` and `just check` pass, and `cli.test.ts` is 113/113. Full verification left to the landing.

## Merge stop

Merge `task-106` (ca45ca9) into `main` (bfa400e), `--no-ff`. `just verify` is green on ca45ca9. 0 commits behind, no conflicts.

Plan (sandbox-blocked, so you run it as one `!` line):

1. Stash the main checkout's local changes to `.claude/maestro.json` and six `.claude/scripts/**` files as `maestro-merge-task-106`.
2. `maestro-task-status.cjs merge` for task 106 (also removes the worktree and deletes the branch).
3. Restore that stash.

Separate question, asked in the worker session: `eval/results-2026-12-14T21-49-27-959Z.json` is git-ignored, exists only in the worktree and is lost when it is removed.

## Questions

- The scribe skill's "Writing a concept skill" section says nothing about the description. The acceptance criteria do not require it. Recommendation: add one short bullet there after 108 merges, on top of 108's version and within the 9 KB limit.
