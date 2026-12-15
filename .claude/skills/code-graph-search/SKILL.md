---
name: code-graph-search
description: Reference for how `code-graph search` works — BM25 seed → graph expansion → score → cluster. Read before refactoring packages/code-graph/src/query/search.ts.
allowed-tools: Read
metadata:
  type: concept-skill
  version: "1.7"
  last-update: cbd57a0986b107e492e9b7ee37c24d4ebf531016
---

## When to use

Read before touching `packages/code-graph/src/query/search.ts`, `search_fts` in `packages/code-graph/src/scribe/bootstrap.ts`, `toMatchExpr` in `packages/code-graph/src/scribe/rows.ts`, or any retrieval path. The pipeline is shaped for relevance; refactors regress it silently.

## Pipeline

```
query → [1] BM25 seed (FTS5 search_fts, vertices + docs)
      → [2] partition: vertex seeds vs doc seeds
      → [3] expand vertex seeds (graph, depth-bounded)
      → [4] expand doc seeds
      → [5] score = 0.7 × (bm25/max) + 0.3 × (degree/max)
      → [6] cluster by concept, sort, format markdown
```

## Phase 1 — BM25 seed (`search.ts`)

One SQL statement over `search_fts`, ranked by `bm25()` with weights from `FTS_WEIGHTS` (`bootstrap.ts`):
`name` 3.0, `purpose` 2.0, `tags` 1.5, `body_md` 1.0. `bm25()` is negative-is-better; it is negated.

- **Exact-name hit is a sort tier**, not a weight: `ORDER BY exact DESC, base DESC`. Its `bm25` is scaled by 5/3 downstream.
- **Stopwords are stripped in JS** (`toMatchExpr`, `rows.ts`) before `MATCH`. `unicode61` strips nothing, so filler words would float long `body_md` above name matches.
- **Every token is quoted.** A bare `AND`/`OR`/`NEAR`/`*`/`-`/`:` is an FTS5 syntax error.
- **`unicode61` does not split camelCase.** The `name` column holds the identifier plus its words (`nameIndexText`: `parseGapsHandled parse gaps handled`). A digit stays on its word (`config0`), so a fixture needing a name hit uses letter suffixes. `toMatchExpr` also offers the words of a `SCREAMING_SNAKE` token beside the phrase.
- **Index format:** `FTS_FORMAT` (`bootstrap.ts`) is stored in `meta` by `rebuildSearchIndex`. `search` calls `ensureSearchIndexFormat`, which rebuilds once when missing or older. On a lock or busy write failure it prints a stderr hint to run `code-graph reindex`. Bump `FTS_FORMAT` when the indexed text changes. Format 3 indexes live vertices only; archived ones were searchable before (`query/index-format.test.ts`).
- **One FTS table** for vertices and docs: `bm25()` is only comparable within a single index.
- **Seeds:** the top 10 (`SEED_LIMIT`) plus the best `DOC_SEED_RESERVE` (2) docs outside it. The query returns every match, flagged seed or not. No surviving tokens or no match → `SearchNoResultsError` (exit 6).

**Partly enriched stores.** Column weights cannot separate enriched peers from name hits without costing other cases, so two multipliers do:

- `NAME_HIT_FACTOR` (3): a vertex whose name matches a query word gets its seed `base` × 3 (`-bm25(name column only) > 0`). Whole-token over the camelCase-split words, never a substring. Multiplicative, so the order among name hits is unchanged. It feeds only the blended `score`; reported `bm25` and the low-confidence threshold stay unboosted.
- `NAME_EQUALS_TOKEN_FACTOR` (3): when a non-`type-def` vertex's whole lowercased name equals a query token (`queryTokens`, `rows.ts`) and it is not already an exact whole-query hit, its blended score × 3 more. Kept out of `maxBm25`, so the blended score can exceed 1.
- A docs-only concept has no purpose, so the doc reserve keeps its doc in the top set.

The regression map (which eval task fails when which factor breaks) is in the root `CLAUDE.md`; `search-partly-enriched.test.ts` and `search-expansion-score.test.ts` pin the cases.

## Phase 2 — Partition

`vertexSeeds` = seeds with `ref_kind` `vertex`; `docSeeds` = the rest. `docLoadsVertices = vertexSeeds.length === 0`.

## Phase 3 — Expand vertex seeds (`expandVertex`)

| Traversal | Direction | Depth | Edge filter |
|-----------|-----------|-------|-------------|
| Structural outbound | OUTBOUND | 1 | `calls`, `reads`, `writes`, `uses-hook`, `mounts`, `has-type` |
| Impact inbound | INBOUND | 1..2 | `calls`, `triggers`, `delegates-to` |
| Cross-concept | ANY | 1 | `crosses_concept = 1` |

All go through `oneHop` / `twoHops` (`queries.ts`). Depth 2 is an explicit second leg, not a recursive CTE; `e2.key <> d1.ekey` stops a walk back down the arrival edge.

- Edges are scanned in **reverse insertion order** (`EDGE_SCAN_ORDER`). It decides which edge stands for a vertex reached two ways, so changing it changes `impact` and `vertex` output.
- Inbound depth-2 rows are attributed **to the seed as well**, inflating its degree. Scores and the inbound list depend on it; keep it.
- Neighbours get `bm25 = 0` (or their own boosted match score if they matched) and are **not expanded**. `incidentEdges` feeds `degree`. The seed's concept skill goes into `skillDocs`.

## Phase 4 — Expand doc seeds (`expandDoc`)

- Always: capture the skill doc into `skillDocs`.
- **Only when there are zero vertex seeds:** load the concept's live vertices with `bm25 = 0`, sorted by degree desc (stable, ties by `type, key`), top `DOC_VERTEX_CAP` (20). Degree comes from `collectEdges(..., addNeighbors=false)`. This is the fallback for pure-concept queries that hit only a skill body. `SearchResult.docOnly` is then true, and `formatSearch` adds a hint to enrich the concept with the `scribe` skill.
- **Vertex seeds exist and a doc seed's concept has no hit:** add up to `DOC_CONCEPT_MATCH_CAP` (5) of that concept's own matches in match order, `bm25 = 0`, degree only, no neighbours, no duplicates. A concept with no live vertices gets the empty docs-only cluster.
- **Why conditional:** with vertex seeds, loading every concept vertex floods the result with unrelated symbols.

## Phase 5 — Score

`score = 0.7 × (bm25 / maxBm25) + 0.3 × (degree / maxDegree)`

- `bm25` is the vertex's match score: the seed's or a matched neighbour's, with both boosts; 0 for a non-matching neighbour.
- `maxBm25` is taken over vertex seeds and matching result vertices, without `NAME_EQUALS_TOKEN_FACTOR`.
- Reported `bm25` and the low-confidence threshold are seed-only and unboosted (0 for neighbours).
- `degree` counts incident edges within the result set. Hits sort desc by score.

## Phase 6 — Cluster and format

Hits group by `vertex.concept`; each cluster gets its skill doc (full body or a pointer, per `skillMode`); clusters sort by best hit.

- `### Skill`, `### Relevant code`, `### Cross-concept side effects` (deduped `crosses_concept` edges).
- A hit with no `purpose` ends ` — _not enriched_`, so "not enriched" is distinguishable from "nothing to say". The `code-graph-retrieval` skill reports used ones as `enrich only:` gaps. Plain text only; `--json` adds no field.
- Inbound labels come from `INBOUND_LABELS` (`← called by`, `← mounted by`, `← triggered by` for `triggers`; unknown types fall back to `<type> from`). Only `calls`, `triggers` and `delegates-to` reach `edges_in` through `searchStore`; test other labels through `formatSearch`.
- **`groupEdges`** (plain text only) collapses edges sharing `(other vertex, type)`: ` (line 5)`, ` (lines 5, 9)`, or ` ×N`. Do not group in `expandVertex` or `collectEdges`, since `degree` counts raw edges.
- **Totals:** `formatSearch` emits `__TOTALS_PLACEHOLDER__`; `withTotals` fills it, iterating up to 3 times until `~N tokens` matches the text. `applyTokenBudget` trims afterwards, so `restateTokens` (`TOTALS_LINE_RE`) re-states the figure.

## Low confidence (exit 7)

`assessConfidence` runs on the top cluster. It is low when the best raw seed score is under `LOW_CONFIDENCE_MIN_SCORE` (4), or the concept is un-enriched or under `LOW_CONFIDENCE_MIN_ENRICHED` (0.5) of its core (`analyzeConceptGaps`). Never low for an exact symbol-name hit or a docs-only concept. A top cluster of doc-seed matches (`bm25` 0) reads as weak. `formatSearch` prints `> Low confidence: ...`; `cli.ts` exits 7 with results still printed; `--json` adds `low_confidence` and `low_confidence_reason`, which the budget always keeps.

## Token budget

`applyTokenBudget`, when markdown exceeds `maxTokens`: (1) strip ` — why: "..."` reasons; (2) drop leaves with `degree ≤ 1` and `bm25 === 0` (a cluster keeps its top 5 so trimming never removes a concept); (3) truncate the skill body between `<!--SKILL_START-->` / `<!--SKILL_END-->` to ~2000 chars; (4) hard-truncate. Sentinels are always stripped.

`cli.ts` appends the enrichment-gap warning after the budget step, only when strength is `thin`. It sits outside the totals figure; do not move it before the budget step.

**`search --json`** (`budgetSearchJson`) is budgeted to `--max-tokens` (default 3000, sized on pretty JSON). `strength` is always kept; `gaps` is the compact `CompactGaps`. A trimmed payload adds `truncated: true` and `dropped { hits, edges, clusters, skillBodiesTruncated, gaps }`. Trimming drops `gaps` first, then hits, skill bodies, then edge lists, and the best hit last. Floor ~150 tokens: a smaller `--max-tokens` returns the skeleton anyway. `concept`, `impact`, `cross`, `vertex` and `file` `--json` (`query/run.ts`) ignore `--max-tokens`.

## Invariants

- **One BM25 query, one expansion pass.** No second-round seed phase, no recursive expansion; depth is capped for the token budget.
- **`expandDoc` loads vertices only with zero vertex seeds.** Without that guard, single-symbol searches return whole-concept dumps.
- **`has-type` stays in structural outbound.** Type-defs are useful context; this was reviewed once.
- **Inbound depth 2 filters only `impactTypes`.** Adding `mounts` or `uses-hook` pulls in whole component trees.
- **Seeds: 10 plus the 2 doc reserve; seeds alone decide expansion.** A non-seed match is scored, never expanded. Dropping the doc reserve hides docs-only concepts on partly enriched stores.
- **`toMatchExpr` joins tokens with `OR`**, never a phrase or `AND`; multi-word natural-language queries die otherwise.
- **`crosses_concept` is set at edge insert in `scribe/apply.ts`** (`crossesConceptForEdge`), not at query time; if it is not set, the Cross-concept section of `search` and `cross` comes back empty.

## Files

- `packages/code-graph/src/query/search.ts` — pipeline; `search` runs `preflight` and wraps exported `searchStore(db, query, opts)`
- `packages/code-graph/src/query/search.test.ts` — doc-only cap, edges, hint, not-enriched marker, budget
- `packages/code-graph/src/query/confidence.test.ts` — `assessConfidence` thresholds, exact-hit and docs-only exemptions
- `packages/code-graph/src/query/search-partly-enriched.test.ts` — eval tasks 2, 3, 6 and 8 on a partly enriched fixture
- `packages/code-graph/src/query/search-expansion-score.test.ts` — seed-limit expansion, unboosted reported bm25, doc-only normaliser
- `packages/code-graph/src/query/search-doc-concept-matches.test.ts` — hitless doc seed's concept gets up to 5 unexpanded matches
- `packages/code-graph/src/query/search-exit.test.ts` — exit 7 and `low_confidence` JSON
- `packages/code-graph/src/query/search-gaps-budget.test.ts` — compact `gaps` trimming, `dropped.gaps`
- `packages/code-graph/src/query/index-format.test.ts` — `fts_format` stamp and one-time reindex
- `packages/code-graph/src/scribe/bootstrap.ts` — `search_fts`, `FTS_WEIGHTS`, `rebuildSearchIndex`
- `packages/code-graph/src/scribe/rows.ts` — `toMatchExpr`, `nameIndexText`, doc-column helpers
- `packages/code-graph/src/query/queries.ts` — `oneHop`, `twoHops` and sibling query functions
- `packages/code-graph/src/query/format.ts` — markdown for non-search query types
- `packages/code-graph/src/query/run.ts` — CLI wrapper
