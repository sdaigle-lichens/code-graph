import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { applySchema, rebuildSearchIndex } from "../scribe/bootstrap.js";
import { putRecord } from "../scribe/rows.js";
import { searchStore } from "./search.js";

// Ticket 100 follow-up: a doc seed whose concept has live vertices but no hit yet brings in that concept's
// own best query matches (DOC_CONCEPT_MATCH_CAP = 5), unexpanded, with their own boosted match score and
// reported bm25 0. These pin that rule. Without it, the concept of the doc seed never shows as a cluster
// when its vertices only match below SEED_LIMIT behind another concept's seeds.

const QUERY = "config check";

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
    concept: "rules",
    crosses_concept: false,
  };
}

function newStore(): DatabaseSync {
  const store = new DatabaseSync(":memory:");
  applySchema(store);
  return store;
}

function doc(store: DatabaseSync, concept: string, body: string): void {
  putRecord(store, "docs", `${concept}::skill`, {
    _key: `${concept}::skill`,
    concept,
    path: `.claude/skills/${concept}/SKILL.md`,
    body_md: body,
  });
}

// Concept "cli": ten seeds whose names carry both query words (they fill the seed limit), and one
// more name match (one word, ranked 11th) that the concept's own seeds must keep out of the result.
function addCli(store: DatabaseSync): void {
  for (let i = 0; i < 10; i++) {
    putRecord(store, "vertices", `s${i}`, vertex(`s${i}`, `checkConfig${"ABCDEFGHIJ"[i]}`, "cli"));
  }
  putRecord(store, "vertices", "c10", vertex("c10", "loadProjectConfigFromDisk", "cli"));
}

// Concept "rules": eight un-enriched vertices whose names match only "config", all below the seed limit,
// one of them linked to a non-matching helper (the expansion trap).
function addRules(store: DatabaseSync): void {
  for (const L of "ABCDEFGH") {
    putRecord(store, "vertices", `r${L}`, vertex(`r${L}`, `configRule${L}`, "rules"));
  }
  putRecord(store, "vertices", "rHelper", vertex("rHelper", "ruleHelper", "rules"));
  putRecord(store, "edges", "eRule", edge("eRule", "rA", "rHelper"));
}

function fillers(store: DatabaseSync, n: number): void {
  for (let i = 0; i < n; i++) putRecord(store, "vertices", `f${i}`, vertex(`f${i}`, `filler${i}`, "other"));
}

describe("searchStore: a doc seed brings in its concept's own query matches", () => {
  it("a code concept whose doc seed has no hit shows as a cluster with its matches", async () => {
    const store = newStore();
    addCli(store);
    addRules(store);
    // The rules doc is the best doc match, so it takes a doc seed; no rules vertex is a seed.
    doc(store, "rules", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    const rules = r.clusters.find((c) => c.concept === "rules");
    assert.ok(rules, `rules missing from clusters: ${r.clusters.map((c) => c.concept).join(", ")}`);
    assert.ok(rules.hits.length > 0, "rules cluster carries its matches");
    for (const h of rules.hits) assert.equal(h.vertex?.concept, "rules");
  });

  it("caps the concept's own matches at 5", async () => {
    const store = newStore();
    addCli(store);
    addRules(store);
    doc(store, "rules", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    const ruleHits = r.hits.filter((h) => h.vertex?.concept === "rules");
    // Eight rules vertices match; the helper does not. The cap keeps five of the matches, the helper is
    // never a hit (see the expansion test below).
    const ruleMatchHits = ruleHits.filter((h) => h.vertex!.name.startsWith("configRule"));
    assert.equal(
      ruleMatchHits.length,
      5,
      `want 5 own matches, got ${ruleMatchHits.map((h) => h.vertex!.name).join(", ")}`
    );
  });

  it("does not expand the concept's own matches: a neighbour that does not match is not a hit, the match keeps its degree", async () => {
    const store = newStore();
    addCli(store);
    addRules(store);
    doc(store, "rules", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    assert.ok(
      r.hits.every((h) => h.vertex?._key !== "rHelper"),
      "the helper is reachable only through a match, so expansion must not add it"
    );
    const ruleA = r.hits.find((h) => h.vertex?._key === "rA");
    assert.ok(ruleA, "configRuleA is a hit");
    // Its edge still counts toward degree (only the neighbour is left out).
    assert.ok(ruleA.degree >= 1, `degree ${ruleA.degree} should count the edge to the helper`);
  });

  it("reports bm25 0 for the concept's own matches while their blended score is their own", async () => {
    const store = newStore();
    addCli(store);
    addRules(store);
    doc(store, "rules", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    const ruleHits = r.hits.filter((h) => h.vertex?.concept === "rules" && h.vertex!.name.startsWith("configRule"));
    assert.ok(ruleHits.length > 0);
    for (const h of ruleHits) {
      assert.equal(h.bm25, 0, `${h.vertex!.name} reported bm25 must be 0`);
      assert.ok(h.score > 0, `${h.vertex!.name} keeps a non-zero blended score from its own match`);
    }
  });

  it("a concept with live vertices but no query match adds no cluster and no matches", async () => {
    const store = newStore();
    addCli(store);
    // Concept "quiet": live vertices whose names and purposes match nothing, and a doc that matches.
    putRecord(store, "vertices", "q0", vertex("q0", "zebraOne", "quiet", { purpose: "unrelated" }));
    putRecord(store, "vertices", "q1", vertex("q1", "zebraTwo", "quiet", { purpose: "unrelated" }));
    doc(store, "quiet", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    assert.equal(
      r.clusters.some((c) => c.concept === "quiet"),
      false,
      "a concept with no query match in its vertices must not gain a cluster"
    );
    assert.ok(r.hits.every((h) => h.vertex?.concept !== "quiet"));
  });

  it("a concept already in the result is not topped up with its non-seed matches", async () => {
    const store = newStore();
    addCli(store);
    // Make "cli" the doc seed's concept too: its vertices are already present through the seeds.
    doc(store, "cli", `config check ${"config check ".repeat(4)}`);
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    assert.ok(
      r.hits.every((h) => h.vertex?._key !== "c10"),
      "loadProjectConfigFromDisk (11th, present concept) must not be added by the doc-seed rule"
    );
  });

  it("docs-only concept: still the empty cluster, appended after the code clusters", async () => {
    const store = newStore();
    addCli(store);
    addRules(store);
    doc(store, "rules", `config check ${"config check ".repeat(4)}`);
    doc(store, "docsonly", "config check");
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    const last = r.clusters[r.clusters.length - 1];
    assert.equal(last.concept, "docsonly", `docsonly must be last, got ${r.clusters.map((c) => c.concept).join(", ")}`);
    assert.deepEqual(last.hits, [], "the docs-only cluster is empty");
    assert.ok(last.skill, "the docs-only cluster carries its skill doc");
    assert.equal(r.docOnly, false, "vertex seeds exist, so the search is not doc-only");
  });

  it("doc-only search (no vertex matches): the rule is skipped and the docs-only path is unchanged", async () => {
    const store = newStore();
    doc(store, "alpha", "config check config check");
    // Vertices with no query word: no vertex seed, so the doc loads its own vertices (bm25 0, DOC_VERTEX_CAP path).
    putRecord(store, "vertices", "a0", vertex("a0", "zebraOne", "alpha"));
    putRecord(store, "vertices", "a1", vertex("a1", "zebraTwo", "alpha"));
    fillers(store, 40);
    rebuildSearchIndex(store);

    const r = await searchStore(store, QUERY, { maxTokens: 6000, json: false });
    assert.equal(r.docOnly, true, "no vertex is a seed, so the search is doc-only");
    for (const h of r.hits) assert.equal(h.bm25, 0, `${h.vertex?.name} is loaded through its doc, bm25 0`);
    assert.ok(
      r.clusters.some((c) => c.concept === "alpha"),
      "the doc's concept is a cluster"
    );
  });
});
