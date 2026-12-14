# Direction brief, ticket 104 (round 1)

## Proposed commit (before the paid run)

Branch `task-104`, on top of 1cebe3f:

    bench: add ticket 104 thin-skill arms and pre-register the rule

    Adds skills-full, skills-thin and skills-hidden arms, hand-thinned copies of
    three maestro concept skills, the report's decision-rule computation, and the
    docs/evals.md section the user approved on 2026-12-14. No paid run yet.

    Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>

## Verified

Uncommitted tree on 1cebe3f: `node --test bench/*.test.mjs` 272 pass, 0 fail; `just check` passed. After that only the status line of the docs section changed. Full verification left to the landing.

## Proposed commit (results)

Branch `task-104`, on top of aa10d34, `docs/evals.md` only:

    docs: record the ticket 104 thin-skill bench results

    72 runs, $0.868, all valid. Verdict under the pre-registered rule: not worth
    building. Thin kept the pass rate (150 vs 141 of 184), but cost (0.937) and
    cache-create (0.939) missed their limits.

    Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>

The code is unchanged since aa10d34 (bench tests 272 pass, `just check` passed there). Full verification left to the landing.

## Proposed merge

`task-104` at 106ad13 into `main` at b75e1df (merges clean, full verification green on 106ad13, from turbo cache).

1. Stash the main checkout's uncommitted `.claude/maestro.json` and six `.claude/scripts/**` files as `maestro-merge-task-104`.
2. Merge task-104 (`maestro-task-status.cjs merge`): removes the worktree and deletes the branch.
3. Restore that stash.

Steps 1 and 3 are blocked by the worker's sandbox, so the user runs all three as one `!` line. The worktree's gitignored `bench/results/2026-12-14T18-*` are lost with it unless copied first.

## Goal

Measure, before building option A, whether thin concept skills (a map plus on-demand sub-concepts) keep Haiku 5.5's pass rate at a lower cost than full ones.

## Deviations

- The thinned copies are told apart from the full ones in the init event by a marker command plus a byte comparison, because the init event lists only skill names.
- That `skillOverrides: off` removes skills from the init event is not yet proven; only the user's `--init-check` run checks it.
- The auto-format hook reformatted `bench/lib.mjs`, `run.mjs`, `lib.test.mjs` and `cases.json` in full (about 2,900 changed lines, mostly quotes and wrapping). The delete-strip script is untouched; its tests behave the same but their text is reformatted.
- "Skill files read" misses reads after `cd` into a skill folder and searches over a whole directory.
- The docs section is written but not committed; no paid run, no `--init-check` yet.

## Decisions

- Arms: `skills-full`, `skills-thin`, `skills-hidden`, Haiku 5.5.
- Cases: `s2-concept-uninstall-purge` (9 points), `d2-scribe-spawn-cap` (8), `t3-test-session-sweep` (6). s3, d3, d4 left out.
- Thinned: installing-maestro 5405 to 972 tokens, maestro-architecture 5666 to 1488, updating-maestro 3889 to 831. task-queue (2336) unchanged.
- Proposed rule (awaits the user): thin keeps the pass rate if no more than 9 of 184 points under full and no case more than 12.5% under; worth building if it also costs at most 0.85x, or cache-create tokens at most 0.80x with cost not above full. Under 2 testable cases is inconclusive.
- Runs: 9-run pilot (not counted), then 8 per cell (72). Expected about $1.5 (estimate), cap $4.

## Touches

- bench/: hide-concept-skills.mjs (new), thin-concept-skills.mjs (new), thin-skills/ (new), skill-shape.test.mjs (new), lib.mjs, run.mjs, lib.test.mjs, cases.json, maestro-setup.sh, README.md
- docs/evals.md, .prettierignore

## Sibling impact

- Ticket 105 (keep SKILL.md files to a 3,000-token map) depends on this verdict. It is not touched here.

## Questions

- No earlier transcript shows Haiku opening a thinned skill on d2 or t3, and d2 mostly concerns task-queue, which is not thinned. The verdict could be inconclusive. The pilot gate (stop if fewer than 2 of 3 control runs open a thinned skill) covers this. Is that case set acceptable?
- The thin copies put maestro skill text into code-graph's git history. Acceptable?
- Nested `apps/maestro` concept skills are not thinned (no chosen case lists one). Fine?
