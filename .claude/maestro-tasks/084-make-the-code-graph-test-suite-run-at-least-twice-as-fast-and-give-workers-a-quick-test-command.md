# Make the code-graph test suite run at least twice as fast, and give workers a quick test command

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

`pnpm --filter code-graph test` takes about 5.5 minutes on 8 cores for 1112 tests (measured on main at 0.3.49), and each Maestro worker runs it several times per ticket (backend, test, review, the merge's verify). 30 of the 56 test files spawn child processes or create real git repositories: the CLI tests (scout-cli*, skills/cli, eval-cli, ensure-store-cli, root-option, search-exit, concept-batch, sqlite-guard, worktree-root) and the update-runner tests (update-run, update-recovery, update-commit, skill-refresh, docs-only). Measure first: record the wall time of each test file (for example with `--test-reporter=spec` durations, or by timing each file alone) and write the 15 slowest, with their share of the total, into the task's Post-Mortem or a short note in docs/. Then fix the biggest costs, in the order the measurement shows. Likely fixes, each to be confirmed by the numbers: (1) run CLI cases in-process by calling the CLI's entry function with captured stdout/stderr and exit code, keeping a small number of real process-spawn tests per command as end-to-end checks (exit codes, argv parsing, the bundled plugin/scripts/code-graph.cjs); (2) where a spawn stays, run the built dist/cli.js instead of `node --import tsx` when dist is fresh (use the existing ensure-dist logic), or share one process across cases; (3) build each git fixture once per file (`before`) and copy it (cp -r of a template repo, or `git clone --local`) instead of running git init and commits per test, keeping per-test isolation; (4) check that node's test runner concurrency is not limited (files run in parallel) and that no test sleeps or waits on a fixed timer. Do not change what any test asserts, do not delete or skip tests, and do not mock git or sqlite (tests run against real conditions). Also add a quick command for workers: `just test-changed` (and the same as a package script) that runs only the test files related to the files changed against main (same-name .test.ts files plus test files that import a changed module, or a simple directory-based rule if that is clearer), falling back to the full suite when it cannot tell; document in packages/code-graph/CLAUDE.md that workers use it while iterating and run the full suite once before reporting done. Includes the measurement before and after, docs, and a version bump in the three version files.

## Acceptance criteria

- [ ] Per-file timings before and after are recorded (the 15 slowest files and their share of the total), in the task's Post-Mortem or a docs/ note
- [ ] `pnpm --filter code-graph test` wall time on the same machine is at most half of the before measurement, with the same number of tests or more, 0 failed and 0 skipped
- [ ] No test assertion is weakened, no test is deleted or skipped, and git and sqlite are still real in every test; each CLI command keeps at least one real process-spawn test
- [ ] `just test-changed` runs only the related test files for a change and falls back to the full suite when it cannot tell; packages/code-graph/CLAUDE.md says when to use it
- [ ] Version bumped in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated if src changed, just eval 7/7

## Touched surfaces

- packages/code-graph/src/**/*.test.ts and shared test helpers (for example scribe/update-fixture.ts)
- packages/code-graph/src/cli.ts (only if an in-process entry point is needed)
- packages/code-graph/package.json (test scripts, version), justfile
- packages/code-graph/CLAUDE.md, docs/
- plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version), plugin/scripts/code-graph.cjs if regenerated

## Blocked by

- `083-stop-repeating-the-rename-question-in-worker-stops-and-give-a-sandboxed-session-a-way-to-install-a-staged-draft.md`
