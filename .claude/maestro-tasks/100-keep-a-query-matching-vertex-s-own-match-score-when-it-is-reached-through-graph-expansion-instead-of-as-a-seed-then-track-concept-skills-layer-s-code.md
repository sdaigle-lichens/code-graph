# Keep a query-matching vertex's own match score when it is reached through graph expansion instead of as a seed, then track concept-skills-layer's code

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Search ranks a vertex in two ways: the top 10 full-text matches become seeds and keep their match (bm25) score; every other vertex reached through graph expansion gets a match score of 0 and is ranked by degree alone. A vertex whose name matches the query as well as the 10th seed, but sits 11th, therefore loses its whole score: a cliff on a near-tie.

Observed (2026-12-13, reproduced on a stripped copy of the store): giving the concept-skills-layer concept code globs (its source files: everything under the skills module, plus the install-mode and git-run modules) added six vertices whose names contain 'config' or 'check' (CheckReport, checkConceptSkills, configPath, readRawConfig, findConfigRoot, ...) with bm25 8.0 to 9.0. loadConfigOrExit (bm25 8.47, called by preflight) fell from seed 8 to outside the top 10, its match score went from 8.47 to 0, and it dropped from rank 3 to rank 16 to 21. Eval task 3 (prompt 'preflight config and schema version checks', expects loadConfigOrExit in the top 5) failed, so just eval went 6/7 and the glob change was reverted. concept-skills-layer has stayed docs-only on purpose (its glob matches only markdown under the skills module, which holds none), so skills status and the Stop hook can never see it fall behind its code; its four latest code changes were caught only because each author edited the SKILL.md by hand.

Build, in this order:
1. The ranking fix in the search store's seed scoring: a vertex brought in by graph expansion that also matched the query keeps its own full-text score (with the same name-hit and whole-name boosts a seed would get) in the blended score, instead of 0. The top 10 seeds still decide where expansion starts; only the score of vertices already in the result changes. Keep the reported bm25 and the low-confidence threshold semantics the code-graph-search skill documents (they use the unboosted score). Add a regression test next to the existing partly-enriched search tests: a vertex that matches the query, ranks just below the seed limit and is a neighbour of a seed must keep a non-zero match score and outrank a non-matching neighbour of equal degree.
2. Measure with the store as it is now: just eval must stay 7/7.
3. Give concept-skills-layer its code globs in scribe.config.json (the skills module's TypeScript files, the install-mode module and the git-run module; the SKILL.md already documents all three), extract and apply it (a first-time graph build, no enrichment), and run just eval again. Required: 7/7.
4. Decision if step 3 is not 7/7: try raising the seed limit (10 to 15) on top of the fix and measure again. If task 3 still fails, stop and ask the user whether to rephrase task 3's prompt to name what it tests (several of the new vertices are fair answers to 'config ... checks'); never loosen a criterion silently, and never ship below 7/7: leave the glob docs-only and report the numbers instead.
5. Docs in the same change: the code-graph-search skill's ranking sections (score formula, seed limit), the ranking bullet in packages/code-graph/CLAUDE.md, the root CLAUDE.md eval paragraph (it says the store is not enriched for concept-skills-layer; it now has code vertices), eval task 6's provenance if concept-skills-layer is no longer docs-only (task 6 must still pass), and the concept-skills-layer SKILL.md only where it says the concept is docs-only. A version bump of the three version files together (the package, the plugin manifest and the marketplace manifest) and a regenerated plugin bundle via just build.

## Acceptance criteria

- [ ] A vertex reached through expansion whose name matched the query is scored with its own full-text score in the blended ranking, not 0; a new test pins this and fails on the old code.
- [ ] just eval is 7/7 after the ranking fix with the current concept globs, and its output is quoted in the done report.
- [ ] concept-skills-layer declares its code globs, has been extracted and applied, and just eval is 7/7 with them; or, if step 4's decision ended with the user keeping it docs-only, the done report gives the task 3 rank with and without the fix and the glob is unchanged.
- [ ] query/search-partly-enriched.test.ts and the rest of the query tests pass; the full suite runs once at landing, by whoever lands.
- [ ] The code-graph-search skill, packages/code-graph/CLAUDE.md and the root CLAUDE.md describe the new scoring; the three version files carry the same new version and the plugin bundle is regenerated.
- [ ] Host check in the done report: just eval-as-is on the main checkout (its partly enriched store, which a fresh worktree does not have) is 7/7, run by whoever lands; the worker states whether it could run it.

## Touched surfaces

- packages/code-graph/src/query/search.ts
- packages/code-graph/src/query/search-partly-enriched.test.ts (or a new test beside it)
- scribe.config.json (concept-skills-layer globs)
- .claude/skills/code-graph-search/SKILL.md
- .claude/skills/concept-skills-layer/SKILL.md
- packages/code-graph/CLAUDE.md
- CLAUDE.md
- eval/tasks.code-graph.json (task 6 provenance; task 3 prompt only with the user's approval)
- scribe-output/concept-skills-layer.ast.json (generated)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version, this task bumps)

## Blocked by

None — can start immediately

## Post-Mortem

## Post-Mortem

- **Problem:** The ticket's planned fix (expansion-score) did not make the concept-skills-layer globs pass eval task 3 (rank 10, or 9 at seed limit 15); the user had to approve rewording task 3's prompt. With the reworded prompt the unfixed code also scores 7/7, so eval no longer shows the fix.
  **Fix:** none
- **Problem:** `just eval-as-is` (partly enriched store) was run only after review and docs, and failed task 6 because of the new globs; this forced a second ranking rule (DOC_CONCEPT_MATCH_CAP) and a full second round of test, review and docs. Builder steps should run eval-as-is as well as eval when they change globs or ranking.
  **Fix:** none
- **Problem:** `plugin/scripts/code-graph.cjs` is read-only in the sandbox, so `just build` fails its bundle step for agents; the user had to run it twice.
  **Fix:** none
- **Problem:** `just store-fresh` does not notice a docs-only concept gaining code globs (its .ast.json has no file list), so extract + apply had to be run by hand through dist/cli.js.
  **Fix:** none
- **Problem:** The reviewer wrote its scribe payload as reviewer.2.md while the handoff check expected reviewer.1.md, giving a false missing-payload flag.
  **Fix:** none
