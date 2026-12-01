# Task 088 — direction brief (manager review, round 1)

## Goal

Three snags from the containerized-workers trial: (1) a linked worktree's cwd wins over `$CLAUDE_PROJECT_DIR` when it is a different checkout of the same repo; (2) `refresh-skills --hook` starts no run in a linked worktree; (3) `extract` refuses to rewrite an `.ast.json` recorded by a newer extractor. Version 0.3.56.

## Deviations

- The hook skips the **whole** hook in a linked worktree (plain refresh and update trigger), not only the update run. The ticket's "prints nothing and writes nothing" criterion is the reason. `maybeStartUpdate` also returns early as a second guard.
- The downgrade guard only compares major.minor.patch. An unparseable or missing recorded version is not treated as newer. `apply` is not guarded (the ticket names extract only).
- The scribe-pipeline and concept-skills-layer skill updates are left to the later `@scribe` step.

## Decisions

- New exit code `EXIT_AST_WRITTEN_BY_NEWER = 15`, documented in `docs/usage.md`. A batch extracts the other concepts first, then exits 15.
- The payload `cwd` of the hook is not overridden by the CLI's `preAction` start-directory logic (checked, pinned by a test).
- Worktree detection uses `git rev-parse --show-toplevel --git-common-dir --git-dir` with realpath comparison.

## Touches

- `skills/state.ts` (`chooseStartDir`, `checkoutOf`, `inOtherLinkedWorktree`), `config.ts` (shared via `chooseStartDir`)
- `scribe/skill-refresh.ts`, `scribe/update-run.ts`, `cli.ts` (hook skip, exit 15)
- `scribe/ast-output.ts`, `scribe/extract.ts`, `concept-batch.ts`, `scribe/exit-codes.ts`
- `docs/usage.md`, the three version files, the regenerated plugin bundle
- New `worktree-cwd.test.ts` (17 tests, real git worktree and real `.ast.json` files)

## Sibling impact

None on other open tasks. 087's hold-back on main is unchanged (control test in the new suite).

## Questions

- Is skipping the whole hook in a worktree, not only the update run, acceptable?
- `just test` has 5 failures that the backend says also fail on untouched main (sandbox and `/proc` environment issues). The test step will confirm that.
