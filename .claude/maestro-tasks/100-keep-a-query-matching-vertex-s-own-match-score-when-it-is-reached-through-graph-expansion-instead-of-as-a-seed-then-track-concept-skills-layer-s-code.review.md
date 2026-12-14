# Task 100 — manager review (direction), round 1

## Fallback to human review

The task belongs to no epic (`maestro-epic.cjs of` printed nothing, exit 0), so there is no manager. This direction stop runs as a human review.

## Goal

A vertex that matches the query but is reached through graph expansion, not as a seed, keeps its own match score in the blended ranking. Then concept-skills-layer tracks its code.

## Changed

- `packages/code-graph/src/query/search.ts`: the BM25 query returns every match with a `seed` flag (top 10 plus 2 reserved doc seeds). Seeds still decide where expansion starts. A matching non-seed scores `0.7 × boosted/maxBm25 + 0.3 × degree/maxDegree` instead of 0 for the match term, with the same name-hit (×3) and whole-name (×3) boosts a seed gets. `maxBm25` now covers every matching vertex in the result. The reported `bm25` (seed score only), the low-confidence threshold and the token-budget drop are unchanged.
- `packages/code-graph/src/query/search-partly-enriched.test.ts`: a "ticket 100" regression test. It fails on the old code (both neighbours 0.15) and passes with the fix (0.43 against 0.15).
- `scribe.config.json`: concept-skills-layer gets code globs (`src/skills/**/*.ts`, `install-mode.ts`, `git-run.ts`). Extracted and applied: 111 vertices, 330 edges, no enrichment.
- `eval/tasks.code-graph.json`: task 3's prompt is reworded (approved by you) from "preflight config and schema version checks" to "preflight loads the config or exits, and checks the schema version". Its expected vertices and top-5 criterion are unchanged, and its provenance records the change.
- Version 0.3.68 → 0.3.69 in the three version files. The bundle is not regenerated yet (the sandbox can't write it).

## Did

- @backend: the fix, the test, the globs plus extract and apply, eval runs, the task 3 rewording, the version bump.

## Deviations

- Eval task 3's prompt was reworded (step 4's decision, your approval).
- **With the reworded prompt, the old unfixed search.ts also scores 7/7.** So eval no longer shows the fix's effect; the fix is pinned only by its regression test.
- Task 3 rank of `loadConfigOrExit` under the old prompt with the code globs: 21 without the fix, 10 with it, 9 with the fix and seed limit 15. The seed limit stays at 10.
- The bundle `plugin/scripts/code-graph.cjs` is still the 0.3.68 bundle: you run `just build`.

## Decisions

- Seed limit stays at 10.
- The reported bm25 stays seed-only, so confidence and budget semantics don't change.

## Touches

query/search (ranking), the search tests, scribe.config.json, eval tasks, the version files. Docs come in the later @scribe step.

## Sibling impact

- `just store-fresh` doesn't notice a docs-only concept gaining code globs (its `.ast.json` has no file list), so extract and apply were run by hand. This could be a follow-up ticket.
- The eval `store:` line still says 587 vertices after the 111 new ones were added. Not investigated.

## Questions

None blocking.

## Verified

- Commit: none yet. The working tree is on HEAD 797f31d with uncommitted changes.
- `just typecheck`: pass. Query tests (86): pass. The new test fails against HEAD's search.ts, as it should.
- `just eval` (fix, old globs): 7/7. `just eval` (fix, code globs, reworded task 3, build 0.3.69): 7/7, task 6 pass.
- `just eval-as-is`: not run (the lander's host check).
- Full verification left to the landing.
