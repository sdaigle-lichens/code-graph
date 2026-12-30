## Goal
Check the update run against real `claude` output, close task 113's test gaps (parts 1-4).

## Deviations
None.

## Decisions
- Tests written. Captures parse as expected: no parser or logged-out code fix.
- Next: fix the 'Add a concept' line in `unattended.md` (hook run does no extract/apply), drop `credential_expires_at` in the capture mode, bump version, bundle.
- `@frontend` step has no work (the desktop change is a test, already done): it will be skipped.
- One test red until the `unattended.md` fix.

## Touches
`claude-output.test.ts` + 2 capture fixtures beside it, `plugin-surface.test.ts`, `update-subconcepts.test.ts`, `apps/desktop/test/graph.test.ts`.
Still to change: `plugin/skills/update-concept-skills/references/unattended.md`, `e2e-update-run.mjs`, three version files, `code-graph.cjs`.

## Sibling impact
None known.

## Questions
None.

## Commit request
Message:

    test(scribe): check the update run against real claude output (ticket 114)

    Use real captures as parser fixtures, pin the enrichment and hook-session
    rules, check the stored SKILL.md after an update, skip store tests without
    a graph store. Exempt the hook's run from the first graph build of an added
    concept, drop credential_expires_at in capture mode. Bump to 0.3.82.

Files: 12 (10 changed, 2 new fixtures), all in the task-114 worktree.
Run on the uncommitted tree: typecheck, check, affected tests green; desktop test script 130 pass, 2 skipped (no /proc on macOS). Full verification left to the landing.

## Merge request
Merge task-114 (8dda7a6) into main. One merge step (--no-ff, removes the worktree and branch). No local change to set aside; main has not moved.
full verification green on it (`pnpm run verify` on 8dda7a6).
The sandbox blocks the merge command: after approval you run it as one `!` line in the worker session.
