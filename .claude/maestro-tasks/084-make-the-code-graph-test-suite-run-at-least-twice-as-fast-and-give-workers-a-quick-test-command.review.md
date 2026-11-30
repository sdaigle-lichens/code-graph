# 084 direction brief (round 1)

Figures are the backend agent's own. The test and reviewer steps have not run yet. Work is uncommitted in `/home/superadmin/gits/code-graph-task-084` (branch task-084, HEAD c46de65).

## Goal

Make `pnpm --filter code-graph test` at least twice as fast without weakening tests, add `just test-changed`, record per-file timings, bump the version.

Result: about 315 s before, about 115 s after, back to back (0.36-0.37). 1168 tests and 242 suites before and after, all pass, 0 fail, 0 skip. Test files 57 -> 59.

| run | tree | wall (s) |
| --- | --- | --- |
| 1 | after | 117.0 |
| 2 | before | 314.2 |
| 3 | after | 113.3 |
| 4 | before | 316.3 |
| 5 | after | 113.8 |
| 6 | after, final tree | 117.7 |

Quiet before each start (load 0.79-1.49 on 8 logical CPUs), other Claude sessions open. An earlier session measured 427.2 and 330.5 s before the change.

Per file, run alone, 15 slowest (totals 622.3 s before, 345.4 s after):

| # | before | s | share | after | s | share |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | update-commit | 135.0 | 21.7% | update-commit | 26.8 | 7.7% |
| 2 | update-staging | 54.4 | 8.7% | enrich | 23.9 | 6.9% |
| 3 | enrich | 53.3 | 8.6% | skills/cli | 22.6 | 6.5% |
| 4 | skill-refresh | 37.5 | 6.0% | scout-cli | 21.4 | 6.2% |
| 5 | orphans | 31.5 | 5.1% | update-staging | 21.1 | 6.1% |
| 6 | scout-cli | 31.4 | 5.0% | skill-refresh | 21.1 | 6.1% |
| 7 | ast-stability | 29.5 | 4.7% | ast-stability | 19.5 | 5.6% |
| 8 | scout-cli-exits | 25.7 | 4.1% | update-commit-state | 15.9 | 4.6% |
| 9 | pending-renames | 23.7 | 3.8% | orphans | 15.5 | 4.5% |
| 10 | concept-batch | 22.6 | 3.6% | cross-concept-edges | 15.4 | 4.5% |
| 11 | skills/cli | 22.5 | 3.6% | update-commit-refused | 15.3 | 4.4% |
| 12 | cross-concept-edges | 21.7 | 3.5% | update-recovery | 12.6 | 3.6% |
| 13 | scout-cli-gaps | 18.5 | 3.0% | concept-batch | 11.8 | 3.4% |
| 14 | update-recovery | 16.6 | 2.7% | scout-cli-exits | 11.1 | 3.2% |
| 15 | unextracted | 11.8 | 1.9% | ensure-dist | 9.3 | 2.7% |
| sum | | 535.4 | 86.0% | | 263.2 | 76.2% |

Under-load tables and method: `docs/test-timings.md` in the worktree.

## Deviations

- No in-process CLI entry (the ticket's likely fix 1). Every CLI test still spawns a real process, so spawn coverage is unchanged.
- `src/scribe/db.ts` is a source fix outside the test infrastructure: `busy_timeout` is now set before `journal_mode = WAL`. A pre-existing race failed "two concurrent refresh-skills runs never both apply" once (1167/1168); a repro gave 8 "database is locked" in 7200 runs before, 0 in 7200 after.
- The suite dying without a summary (082 note) did not happen in these runs; its cause remains unknown. No leaked child process or leftover temp directory seen, checked inside the sandbox only.

## Decisions

- New test runner: largest file first, one Node compile cache per run.
- Fixtures built once per file, then copied (git and sqlite stay real).
- `nextSecond()` replaces fixed 1100 ms sleeps.
- `update-commit.test.ts` split into three files (23 + 17 + 16 = 56 tests), test blocks moved verbatim.
- 17 fixture tsconfig.json files declare `"lib": ["ES2022"]`. This was the last large cut. It changes what fixtures load, not what they assert; a tiny-project comparison gave identical `.ast.json` apart from `meta`. `ensure-store-cli.test.ts` and the `{}` configs in `skills/cli.test.ts` keep the default libraries.
- `just test-changed` runs related files and falls back to the full suite, with a reason, when it cannot tell.
- Version 0.3.51; bundle regenerated.
- Backend reports no assertion weakened and no test deleted or skipped. Its build, check, typecheck, full suite and `just eval` (7/7) passed; only docs changed after the final full run. The end-to-end `just test-changed` run predates the db.ts fix (only `--list` ran after).

## Touches

- `packages/code-graph/scripts/`: `run-tests.mjs`, `test-changed.mjs` (new)
- `packages/code-graph/src/`: `fixture-snapshot.ts`, `test-clock.ts`, `scribe/update-commit-fixture.ts`, `scribe/update-commit-refused.test.ts`, `scribe/update-commit-state.test.ts` (new); `scribe/db.ts`; `scribe/update-fixture.ts`
- Tests: `concept-batch`, `worktree-root`, `scout/scout-cli{,-exits,-gaps,-not-run}`, `scribe/{ast-stability,cross-concept-edges,docs-only,enrich,extract-cache,orphans,pending-renames,schema-version,skill-refresh,unextracted,update-commit}`
- `packages/code-graph/package.json`, `justfile`, `packages/code-graph/CLAUDE.md`, `docs/development.md`, `docs/test-timings.md`
- `plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `plugin/scripts/code-graph.cjs`

## Sibling impact (083)

- Commit tests now live in three files, with helpers in `update-commit-fixture.ts`.
- `update-fixture.ts` API unchanged, but `buildBehindProject` is cached by a key built from `concepts`: a new build input must be added to that key.
- New fixtures should declare `lib: ["ES2022"]` and use `nextSecond()` instead of sleeps.
- `db.ts` is not in 083's file list. 083 takes version 0.3.52.
- 083 touches `cli.ts`, so `just test-changed` will run the full suite for it.

## Questions

- `just test-changed` falls back to the full suite when a version file changes (outside `src/`), and nearly every task bumps the version, so the speed-up is lost late in a task. Ignore version-only changes? The strict rule is in place.
