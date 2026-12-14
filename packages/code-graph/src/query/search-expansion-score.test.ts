import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applySchema, rebuildSearchIndex } from "../scribe/bootstrap.js";
import { putRecord } from "../scribe/rows.js";
import { searchStore } from "./search.js";

// Ticket 100 companions: the score of a vertex reached through expansion, the reported bm25, the
// low-confidence rule and the doc-only normaliser. The regression itself is in
// search-partly-enriched.test.ts; these pin the edges of that change.

function vertex(key: string, name: string, concept: string, extra: Record<string, unknown> = {}) {
  return {
    _key: key,
    concept,
    status: "live",
    type: "function",
    name,
    filepath: `src/${concept}/${name}.ts`,
    start_line: 1,
    end_line: 5,
    ...extra,
  };
}

function edge(key: string, from: string, to: string) {
  return {
    _key: key,
    _from: `vertices/${from}`,
    _to: `vertices/${to}`,
    type: "calls",
    concept: "cli",
    crosses_concept: false,
  };
}

function newStore(): DatabaseSync {
  const store = new DatabaseSync(":memory:");
  applySchema(store);
  return store;
}

function fillers(store: DatabaseSync, n: number): void {
  for (let i = 0; i < n; i++) putRecord(store, "vertices", `f${i}`, vertex(`f${i}`, `filler${i}`, "other"));
}

// Ten seeds whose names carry both query words, so they fill the seed limit ahead of any other match.
function tenSeeds(store: DatabaseSync): void {
  for (let i = 0; i < 10; i++) {
    putRecord(store, "vertices", `s${i}`, vertex(`s${i}`, `checkConfig${"ABCDEFGHIJ"[i]}`, "cli"));
  }
}

describe("searchStore: expansion, reported bm25 and the seed limit", () => {
  it("seeds alone decide expansion: a match ranked past the seed limit with no seed neighbour is not a hit", async () => {
    const store = newStore();
    tenSeeds(store);
    // Matches "config" by name, ranks 11th, and no edge connects it to any seed.
    putRecord(store, "vertices", "t0", vertex("t0", "loadProjectConfigFromDisk", "cli"));
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, "config check", { maxTokens: 6000, json: false });
    assert.equal(
      r.hits.some((h) => h.vertex?._key === "t0"),
      false,
      "a non-seed match is only a hit when expansion reaches it"
    );
    assert.ok(
      r.hits.every((h) => h.vertex?._key !== "t0"),
      "no hit comes from the match list alone"
    );
  });

  it("the reported bm25 of a seed is the unboosted score, so the low-confidence reason quotes it", async () => {
    const store = newStore();
    // One enriched vertex whose purpose (not its name) carries the query word: no name-hit boost applies.
    putRecord(store, "vertices", "p0", vertex("p0", "buildReport", "report", { purpose: "renders a config summary" }));
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, "config", { maxTokens: 6000, json: false });
    const hit = r.hits.find((h) => h.vertex?._key === "p0");
    assert.ok(hit, "the purpose match is a hit");
    assert.ok(hit.bm25 > 0 && hit.bm25 < 4, `fixture must be a weak seed, got bm25 ${hit.bm25}`);
    assert.equal(r.confidence.low, true, "a weak best score is low confidence");
    assert.ok(
      r.confidence.reason?.includes(`best score ${hit.bm25.toFixed(1)} `),
      `reason must quote the unboosted bm25 ${hit.bm25.toFixed(1)}: ${r.confidence.reason}`
    );
  });

  it("a doc-only search (no vertex seeds) keeps every blended score within 0..1 with the new normaliser", async () => {
    const store = newStore();
    // Twelve concept docs match the query better than any vertex, so the top 10 plus the doc reserve are
    // all docs and no vertex is a seed. Concept "alpha" has vertices loaded through its doc (bm25 0), one
    // of which matches the query by purpose.
    for (let i = 0; i < 12; i++) {
      putRecord(store, "docs", `d${i}::skill`, {
        _key: `d${i}::skill`,
        concept: `d${i}`,
        path: `.claude/skills/d${i}/SKILL.md`,
        // All three query words, diluted by a long body: each matches, but the short alpha doc below is the
        // best doc match, so it takes a doc seed and the vertex with a purpose match stays out of the top 10.
        body_md: `cascade drag and drop ${"unrelated text about the module and its files ".repeat(6)}`,
      });
    }
    putRecord(store, "docs", "alpha::skill", {
      _key: "alpha::skill",
      concept: "alpha",
      path: ".claude/skills/alpha/SKILL.md",
      // Short and dense in the query words: the best doc match, so it takes a doc seed and its vertices load.
      body_md: "cascade drag drop",
    });
    // Names carry no query word, so only a0's purpose matches; a name hit would put it in the top 10.
    // A long purpose with one query word: a weak match, ranked below the docs.
    const longPurpose = `${"describes the handler in long generic words ".repeat(8)} drop`;
    putRecord(store, "vertices", "a0", vertex("a0", "zebraHandler", "alpha", { purpose: longPurpose }));
    putRecord(store, "vertices", "a1", vertex("a1", "zebraZone", "alpha"));
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, "cascade drag and drop", { maxTokens: 6000, json: false });
    assert.equal(r.docOnly, true, "no vertex is a seed, so the search is doc-only");
    assert.ok(r.hits.length > 0, "the concept's vertices are loaded");
    for (const h of r.hits) {
      assert.ok(Number.isFinite(h.score), `score of ${h.vertex?.name} is finite`);
      assert.ok(h.score >= 0 && h.score <= 1, `score of ${h.vertex?.name} is ${h.score}, want 0..1`);
    }
    const sorted = r.hits.map((h) => h.score);
    assert.deepEqual(
      sorted,
      [...sorted].sort((x, y) => y - x),
      "hits are ranked by score"
    );
    const a0 = r.hits.find((h) => h.vertex?._key === "a0");
    const a1 = r.hits.find((h) => h.vertex?._key === "a1");
    assert.ok(a0 && a1, "both alpha vertices are hits");
    assert.ok(a0.score > a1.score, "the one that matches the query outranks the one that does not");
  });
});
