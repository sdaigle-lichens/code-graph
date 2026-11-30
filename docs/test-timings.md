# Test suite timings (task 084)

The full suite went from about 315 s to about 115 s on the same machine, back to back (0.36 to 0.37
of the time), with the same 1168 tests. The numbers below are those runs; the suite has since grown.

Current: 1172 tests, 244 suites, all passing; the latest full runs took about 112 to 113 s (111.6 s in
the last reviewer run). Run `pnpm --filter code-graph test` for the current count and time.

## Machine and method

- Intel i7-8650U laptop (4 cores, 8 threads), Node v22.19.0, pnpm 12.10.1, temp files on tmpfs.
  node:test runs 7 test files at a time here.
- Before: commit `c46de65` (0.3.50), command `node --import tsx --test "src/**/*.test.ts"`.
  After: the same commit plus the task 084 changes (0.3.51). Full runs use
  `pnpm --filter code-graph test` (`node --import tsx scripts/run-tests.mjs`).
- Each full run and each per-file pass started once the 1-minute load average was below 1.5. Other
  Claude Code sessions were open on the machine; during the full runs the load is the suite's own.
- "Alone": each file run by itself, one after the other, `node --import tsx --test <file>`, with no
  compile cache. The same way before and after. A preload that logs child processes was active in
  both.
- "Under load": the lifetime of each test-file process during a full-suite run, recorded by a
  preload.
- Machine speed varies between sessions, so only runs of the same back-to-back set are compared.

## Full suite

Every run below: 1168 tests, 242 suites, 1168 pass, 0 failed, skipped, cancelled or todo.

Final set, in the order run:

| run | tree | wall (s) |
| ---: | --- | ---: |
| 1 | after | 117.0 |
| 2 | before | 314.2 |
| 3 | after | 113.3 |
| 4 | before | 316.3 |
| 5 | after | 113.8 |
| 6 | after (final tree) | 117.7 |

Run 6 includes a last edit: one fixture (`ensure-store-cli.test.ts`) went back to the default
TypeScript libraries.

`src/test-changed.test.ts` (2 tests, under 1 s) was added after these runs. One later run of the
whole suite, outside this set: 1170 tests, 243 suites, all passing, 114.9 s.

Earlier session, before the fixtures declared `lib`: before 427.2 and 330.5 s, after 167.3, 169.5,
169.5 and 178.9 s.

## What made the difference

- `scripts/run-tests.mjs` starts the largest files first and shares one Node compile cache per run.
- Fixtures that several tests of a file need are built once and copied (`src/fixture-snapshot.ts`).
- `update-commit.test.ts` is split into three files, so its 56 tests no longer run one after another.
- Fixed 1100 ms sleeps became a wait for the next clock second (`src/test-clock.ts`).
- Fixture `tsconfig.json` files declare `"lib": ["ES2022"]`, so `extract` no longer loads the DOM
  type library. On a tiny project the median `extract` went from 738 ms to 455 ms with identical
  `.ast.json` content apart from `meta`. The fixtures of `ensure-store-cli.test.ts` and the `{}` configs in
  `skills/cli.test.ts` keep the default libraries, and `src/scribe/extract-default-libs.test.ts` extracts
  DOM-typed source under the default libraries on purpose.

## 15 slowest files, run alone

Before, share of the 622.3 s total over all 57 files:

| # | file (under `src/`) | s | share |
| ---: | --- | ---: | ---: |
| 1 | `scribe/update-commit.test.ts` | 135.0 | 21.7% |
| 2 | `scribe/update-staging.test.ts` | 54.4 | 8.7% |
| 3 | `scribe/enrich.test.ts` | 53.3 | 8.6% |
| 4 | `scribe/skill-refresh.test.ts` | 37.5 | 6.0% |
| 5 | `scribe/orphans.test.ts` | 31.5 | 5.1% |
| 6 | `scout/scout-cli.test.ts` | 31.4 | 5.0% |
| 7 | `scribe/ast-stability.test.ts` | 29.5 | 4.7% |
| 8 | `scout/scout-cli-exits.test.ts` | 25.7 | 4.1% |
| 9 | `scribe/pending-renames.test.ts` | 23.7 | 3.8% |
| 10 | `concept-batch.test.ts` | 22.6 | 3.6% |
| 11 | `skills/cli.test.ts` | 22.5 | 3.6% |
| 12 | `scribe/cross-concept-edges.test.ts` | 21.7 | 3.5% |
| 13 | `scout/scout-cli-gaps.test.ts` | 18.5 | 3.0% |
| 14 | `scribe/update-recovery.test.ts` | 16.6 | 2.7% |
| 15 | `scribe/unextracted.test.ts` | 11.8 | 1.9% |
| | these 15 | 535.4 | 86.0% |

After, share of the 345.4 s total over all 59 files:

| # | file (under `src/`) | s | share |
| ---: | --- | ---: | ---: |
| 1 | `scribe/update-commit.test.ts` | 26.8 | 7.7% |
| 2 | `scribe/enrich.test.ts` | 23.9 | 6.9% |
| 3 | `skills/cli.test.ts` | 22.6 | 6.5% |
| 4 | `scout/scout-cli.test.ts` | 21.4 | 6.2% |
| 5 | `scribe/update-staging.test.ts` | 21.1 | 6.1% |
| 6 | `scribe/skill-refresh.test.ts` | 21.1 | 6.1% |
| 7 | `scribe/ast-stability.test.ts` | 19.5 | 5.6% |
| 8 | `scribe/update-commit-state.test.ts` | 15.9 | 4.6% |
| 9 | `scribe/orphans.test.ts` | 15.5 | 4.5% |
| 10 | `scribe/cross-concept-edges.test.ts` | 15.4 | 4.5% |
| 11 | `scribe/update-commit-refused.test.ts` | 15.3 | 4.4% |
| 12 | `scribe/update-recovery.test.ts` | 12.6 | 3.6% |
| 13 | `concept-batch.test.ts` | 11.8 | 3.4% |
| 14 | `scout/scout-cli-exits.test.ts` | 11.1 | 3.2% |
| 15 | `ensure-dist.test.ts` | 9.3 | 2.7% |
| | these 15 | 263.2 | 76.2% |

## 15 slowest files, under load

Before (run 4, 316.3 s), share of the 1551.8 s summed over all files:

| # | file (under `src/`) | s | share |
| ---: | --- | ---: | ---: |
| 1 | `scribe/update-commit.test.ts` | 207.7 | 13.4% |
| 2 | `scribe/enrich.test.ts` | 150.4 | 9.7% |
| 3 | `scribe/update-staging.test.ts` | 103.5 | 6.7% |
| 4 | `scribe/skill-refresh.test.ts` | 103.3 | 6.7% |
| 5 | `scout/scout-cli.test.ts` | 97.6 | 6.3% |
| 6 | `scribe/orphans.test.ts` | 94.0 | 6.1% |
| 7 | `scout/scout-cli-exits.test.ts` | 78.3 | 5.0% |
| 8 | `scribe/pending-renames.test.ts` | 72.0 | 4.6% |
| 9 | `scribe/ast-stability.test.ts` | 71.2 | 4.6% |
| 10 | `concept-batch.test.ts` | 65.4 | 4.2% |
| 11 | `scribe/cross-concept-edges.test.ts` | 65.3 | 4.2% |
| 12 | `skills/cli.test.ts` | 58.5 | 3.8% |
| 13 | `scout/scout-cli-gaps.test.ts` | 54.5 | 3.5% |
| 14 | `scribe/update-recovery.test.ts` | 47.3 | 3.0% |
| 15 | `scribe/unextracted.test.ts` | 35.3 | 2.3% |
| | these 15 | 1304.4 | 84.1% |

After (run 6, 117.7 s), share of the 770.3 s summed over all files:

| # | file (under `src/`) | s | share |
| ---: | --- | ---: | ---: |
| 1 | `scribe/update-commit.test.ts` | 66.2 | 8.6% |
| 2 | `skills/cli.test.ts` | 51.4 | 6.7% |
| 3 | `scribe/enrich.test.ts` | 50.1 | 6.5% |
| 4 | `scribe/update-staging.test.ts` | 44.6 | 5.8% |
| 5 | `scout/scout-cli.test.ts` | 44.0 | 5.7% |
| 6 | `scribe/skill-refresh.test.ts` | 40.8 | 5.3% |
| 7 | `scribe/update-commit-state.test.ts` | 40.1 | 5.2% |
| 8 | `scribe/cross-concept-edges.test.ts` | 37.2 | 4.8% |
| 9 | `scribe/ast-stability.test.ts` | 35.6 | 4.6% |
| 10 | `scribe/orphans.test.ts` | 32.5 | 4.2% |
| 11 | `ensure-dist.test.ts` | 30.8 | 4.0% |
| 12 | `scout/scout-cli-exits.test.ts` | 26.0 | 3.4% |
| 13 | `scribe/update-recovery.test.ts` | 25.3 | 3.3% |
| 14 | `concept-batch.test.ts` | 23.7 | 3.1% |
| 15 | `scribe/update-commit-refused.test.ts` | 23.0 | 3.0% |
| | these 15 | 571.4 | 74.2% |
