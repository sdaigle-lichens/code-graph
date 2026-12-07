# Task 094: direction brief

## Goal

`refresh-skills --hook` writes nothing and names the blocking worktrees while any other worktree's branch is not merged into HEAD. The refresh lock records who holds it (kind, concepts, start time, pid) and every held-lock message prints that. Implemented as version 0.3.62, uncommitted.

## Deviations

- A fourth lock kind, `manual refresh`, for a hand-run `refresh-skills` (the ticket names three).

## Decisions

- The pause line repeats at every stop, SubagentStop included. A paused stop also defers the finished-run announcement and the other hook notices.
- A worktree in the middle of a rebase counts as unmerged. Other detached or prunable worktrees do not.
- A squash-merged branch pauses until its worktree is removed.
- A git failure does not pause.
- A background run that had already started is not stopped by the pause and may still commit.
- Task 087's per-concept hold-back stays in the code, though the pause makes it effectively unreachable through the hook.

## Touches

- `packages/code-graph/src/scribe/`: `skill-refresh.ts`, `update-run.ts`, `worktree-holdback.ts` (now also holds the pause check), new `update-pause.test.ts`
- `packages/code-graph/src/cli.ts`
- Existing tests adjusted: `skill-refresh.test.ts`, `update-recovery.test.ts`, `update-run.test.ts`, `worktree-cwd.test.ts`
- `docs/usage.md`, `plugin/skills/scribe/refresh-hook.md`
- The three version files and `plugin/scripts/code-graph.cjs`
- Left for the scribe step: the `scribe-pipeline` concept skill and the lock bullet in `packages/code-graph/CLAUDE.md`

## Sibling impact

Any consumer with a long-lived unmerged worktree gets no automatic refresh until it is merged or removed.

## Questions

- Should task 087's hold-back be removed in a follow-up, or kept?

## Changed

14 modified files and 1 new test file, listed under Touches.

## Did

- @backend: implemented the pause and the lock holder, added real-git tests, updated two docs, bumped to 0.3.62 and regenerated the bundle.

## Deviations from the ticket

- The extra `manual refresh` lock kind (see Deviations above).

## Verified

HEAD 27af791 plus the uncommitted changes in `/home/superadmin/gits/code-graph-task-094`: `just verify` passed (turbo replayed cached results). `just eval` 7/7 as reported by @backend, not rerun by me.

## Fallback to human review

The `PreToolUse` approval guard refused `maestro-epic.cjs review-request` twice with its manager-only `approve` message, so the manager could not be asked.

Decided by the user's answer: Approve.
