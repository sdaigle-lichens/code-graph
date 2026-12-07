# Make just eval measure a store that matches the code, and make just regraph say when it skipped a concept

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Found in task 095 (report r021): `just eval` reported 7/7 through three review rounds while the store still held the code from before the task; once re-extracted it was 6/7. Two causes, as reported by the worker (not re-checked):

(1) `just eval` / `just eval-as-is` run `just store-fresh` (`packages/code-graph/scripts/ensure-store.mjs`), which builds a concept only when it is missing from `graph.db`. A concept that is present is scored as is, even when its code changed since its last extract (its `.ast.json` `meta.files` hashes or the store no longer match the files). Also, archived vertices (functions that were deleted, kept with `status: archived`) are reported to still rank in search through `rebuildSearchIndex` (`scribe/bootstrap.ts`), so an old store can score differently from a fresh one. Check that claim first; if search really returns or scores archived vertices, fix it at the index (and bump `FTS_FORMAT` if the indexed text changes) rather than in eval.

Change: before scoring, eval re-extracts and re-applies every concept whose code differs from what the store holds (reuse the existing unextracted / drift detection, `scribe/unextracted.ts`, rather than a new check), not only missing ones. It still never rewrites a concept that is current, never touches `scribe-output/<concept>.enriched.json` beyond what `apply` already does, and its `store:` line says which concepts it rebuilt and why. A rebuild that needs a rename decision (apply's interactive rename prompt) does not guess: it exits non-zero naming `just regraph` / `code-graph apply <concept>`, so a stale store never shows up as a pass.

(2) `just regraph` runs `extract` + `apply` per concept. Reported: without a terminal (a Claude session, a script), `apply`'s rename prompt can leave a concept unapplied while the recipe still looks successful. Change: when `apply` cannot ask (no TTY) and a rename decision is needed, the concept is not silently skipped: the recipe fails (non-zero) or ends with a clear line naming each concept left unapplied and the command to finish it. Interactive use is unchanged.

Do not change the eval tasks, their expected results or the search ranking to get a pass. Tests use real stores and real extracts. Docs: CLAUDE.md working rules on `just eval` / `store-fresh` / `regraph`, docs/usage.md if it describes them, the code-graph-search and scribe-pipeline concept skills where affected. Bump the three version files together and regenerate the bundle with just bundle if `packages/code-graph/src/` changes.

## Acceptance criteria

- [ ] With a store built before a code change to a present concept, just eval re-extracts and re-applies that concept before scoring, and its store: line names the concept and why; a current concept is not rebuilt and its enriched file is not rewritten
- [ ] If eval's rebuild needs a rename decision it exits non-zero naming the command to run, and prints no score
- [ ] Whether archived vertices are returned or scored by search is checked; if they are, they no longer are (FTS_FORMAT bumped if the indexed text changed), with a test
- [ ] just regraph without a terminal never leaves a concept unapplied silently: it fails or names each unapplied concept and the command to finish it; interactive use is unchanged
- [ ] Eval tasks, expected results and search ranking are unchanged; just eval is 7/7 on a freshly rebuilt store
- [ ] Tests use real stores and real extract/apply, nothing stubbed; TURBO_FORCE=true just verify is green
- [ ] CLAUDE.md, docs/usage.md where relevant and the affected concept skills describe the new behaviour; versions bumped together and the bundle regenerated if src changed; just check passes

## Touched surfaces

- packages/code-graph/scripts/ensure-store.mjs and its tests
- justfile (eval, eval-as-is, store-fresh, regraph recipes)
- packages/code-graph/src/scribe/apply.ts (rename prompt without a terminal), possibly scribe/bootstrap.ts (rebuildSearchIndex) and scribe/unextracted.ts
- CLAUDE.md working rules, docs/usage.md
- .claude/skills code-graph-search and scribe-pipeline concept skills
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps if src changes)
- plugin/scripts/code-graph.cjs (generated bundle)

## Blocked by

None — can start immediately
