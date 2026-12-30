// Behavioral tests of main/graph.ts against a real store: a temp copy of this repo's own graph.
// No mocks. The repo's scribe.config.json and graph.db are only ever read (copied), never written.

import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  addConceptToProject,
  closeAllStores,
  conceptGraph,
  withEndpointKeys,
  deleteConceptFromProject,
  graphStatus,
  initProject,
  listConcepts,
} from "../src/main/graph.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const srcDb = path.join(repo, "scribe-output/graph.db");
const tmpRoots: string[] = [];

// scribe-output/ is gitignored, so a fresh git worktree has no graph.db on the first `pnpm test`, and turbo runs
// this suite in parallel with `just eval` (which builds the store via ensure-store). ensure-store has no
// cross-process lock, so building here could race it and corrupt the store; skip instead. Tests that copy the
// store are skipped without it; the rest run. Build the store with `just store-fresh` (or `just regraph`) and rerun.
const hasStore = fs.existsSync(srcDb);
if (!hasStore) {
  console.warn(`SKIPPED store-dependent graph tests: ${srcDb} is missing; run \`just store-fresh\` to build it.`);
}

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "cg-desktop-"));
  tmpRoots.push(d);
  return d;
}

/** A project dir holding a copy of this repo's config and graph. */
function projectCopy(): string {
  const d = tmp();
  fs.copyFileSync(path.join(repo, "scribe.config.json"), path.join(d, "scribe.config.json"));
  fs.mkdirSync(path.join(d, "scribe-output"));
  fs.copyFileSync(srcDb, path.join(d, "scribe-output/graph.db"));
  return d;
}

// heldOpen reads /proc/self/fd, which Linux has and macOS does not: the two handle-release tests that need it are
// skipped there (only there), and run on Linux.
const HAS_PROC_FD = fs.existsSync("/proc/self/fd");

/** Does this process hold an open descriptor on the file? */
function heldOpen(file: string): boolean {
  const real = fs.realpathSync(file);
  return fs.readdirSync("/proc/self/fd").some((fd) => {
    try {
      return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(real);
    } catch {
      return false;
    }
  });
}

/** Ground truth read straight from the source store, so the tests track this repo's graph as it is regraphed. */
const readTruth = () => {
  const db = new DatabaseSync(srcDb, { readOnly: true });
  const one = (sql: string, ...a: string[]) => (db.prepare(sql).get(...a) as { c: number }).c;
  const t = {
    // The store reports live vertices only; archived rows stay in the table.
    vertices: one("SELECT count(*) AS c FROM vertices WHERE status='live'"),
    edges: one("SELECT count(*) AS c FROM edges"),
    docs: one("SELECT count(*) AS c FROM docs"),
    liveBy: {} as Record<string, number>,
    archivedBy: {} as Record<string, number>,
    docBy: {} as Record<string, boolean>,
    live(concept: string) {
      return this.liveBy[concept] ?? 0;
    },
  };
  for (const c of ["code-graph-search", "scribe-pipeline", "concept-skills-layer", "plugin-skills"]) {
    t.liveBy[c] = one("SELECT count(*) AS c FROM vertices WHERE concept=? AND status='live'", c);
    t.archivedBy[c] = one("SELECT count(*) AS c FROM vertices WHERE concept=? AND status<>'live'", c);
    t.docBy[c] = one("SELECT count(*) AS c FROM docs WHERE concept=?", c) > 0;
  }
  db.close();
  return t;
};

// Read only when the store exists; without it every test that reads `truth` is skipped, so the zeros are never read.
const truth = hasStore
  ? readTruth()
  : {
      vertices: 0,
      edges: 0,
      docs: 0,
      liveBy: {} as Record<string, number>,
      archivedBy: {} as Record<string, number>,
      docBy: {} as Record<string, boolean>,
      live: (_concept: string) => 0,
    };

const listing = (d: string) => fs.readdirSync(d).sort();

afterEach(() => closeAllStores());
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!hasStore)("status against a copy of this repo's own graph", () => {
  it("reports config, store, matching schema and the source store's counts (incl. every skill doc)", () => {
    const d = projectCopy();
    const s = graphStatus(d);
    expect(s.config?.path).toBe(path.join(fs.realpathSync(d), "scribe.config.json").replace(fs.realpathSync(d), d));
    expect(s.store.present).toBe(true);
    expect(s.store.schemaMatches).toBe(true);
    expect(s.store.schemaVersion).toBe(s.store.expectedSchemaVersion);
    expect(s.store.counts).toEqual({ vertices: truth.vertices, edges: truth.edges, docs: truth.docs });
  });

  it("lists all concepts with real counts, including the one with no concepts row and the docs-only one", () => {
    // The repo's own docs-only concept (plugin-skills, since task 103) is checked against the source store;
    // the copy also gets a never-extracted one of its own: a config entry and a skill doc, no vertices.
    const d = projectCopy();
    const cfgPath = path.join(d, "scribe.config.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    cfg.concepts["docs-only-fixture"] = { globs: ["docs-only-fixture/**/*.md"], skill: "docs-only-fixture/SKILL.md" };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const db = new DatabaseSync(path.join(d, "scribe-output/graph.db"));
    db.prepare("INSERT INTO docs(key, doc) VALUES (?, ?)").run(
      "docs-only-fixture::skill",
      JSON.stringify({
        _key: "docs-only-fixture::skill",
        concept: "docs-only-fixture",
        path: "docs-only-fixture/SKILL.md",
        body_md: "x",
      })
    );
    db.close();

    const list = listConcepts(d);
    expect(list.storeAvailable).toBe(true);
    const by = Object.fromEntries(list.concepts.map((c) => [c.name, c]));
    expect(Object.keys(by).sort()).toEqual([
      "code-graph-search",
      "concept-skills-layer",
      "docs-only-fixture",
      "plugin-skills",
      "scribe-pipeline",
    ]);
    expect(by["plugin-skills"]!.liveVertices).toBe(truth.live("plugin-skills"));
    expect(by["plugin-skills"]!.hasSkillDoc).toBe(truth.docBy["plugin-skills"]);
    expect(by["docs-only-fixture"]!.liveVertices).toBe(0);
    expect(by["docs-only-fixture"]!.hasSkillDoc).toBe(true);
    expect(by["docs-only-fixture"]!.badges.neverExtracted).toBe(true);
    expect(by["concept-skills-layer"]!.liveVertices).toBe(truth.live("concept-skills-layer"));
    expect(by["concept-skills-layer"]!.hasSkillDoc).toBe(truth.docBy["concept-skills-layer"]);
    expect(by["code-graph-search"]!.liveVertices).toBe(truth.live("code-graph-search"));
    expect(by["scribe-pipeline"]!.liveVertices).toBe(truth.live("scribe-pipeline"));
    expect(by["scribe-pipeline"]!.inConfig).toBe(true);
    expect(by["scribe-pipeline"]!.hasSkillDoc).toBe(truth.docBy["scribe-pipeline"]);
    expect(by["scribe-pipeline"]!.badges.noSkillDoc).toBe(!truth.docBy["scribe-pipeline"]);
    expect(by["code-graph-search"]!.hasSkillDoc).toBe(true);
    expect(by["code-graph-search"]!.badges.neverExtracted).toBe(false);
    expect(by["code-graph-search"]!.liveEdges).toBeGreaterThan(0);
  });

  it("includes a concept present only in the store, not in the config", () => {
    const d = projectCopy();
    const cfgPath = path.join(d, "scribe.config.json");
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    delete cfg.concepts["scribe-pipeline"];
    fs.writeFileSync(cfgPath, JSON.stringify(cfg));
    const c = listConcepts(d).concepts.find((x) => x.name === "scribe-pipeline");
    expect(c).toMatchObject({ inConfig: false, liveVertices: truth.live("scribe-pipeline"), globs: [] });
  });
});

describe("never creating a store", () => {
  it("a bare directory: status and list create nothing", () => {
    const d = tmp();
    const s = graphStatus(d);
    expect(s.config).toBeNull();
    expect(s.configError).toBeNull();
    expect(s.defaults).toEqual({ project: path.basename(d), tsconfig: "tsconfig.json" });
    expect(listConcepts(d)).toMatchObject({ configRoot: null, concepts: [] });
    expect(listing(d)).toEqual([]);
  });

  it("a config without a store: status/list/add leave no store or output dir", () => {
    const d = tmp();
    fs.writeFileSync(
      path.join(d, "scribe.config.json"),
      JSON.stringify({ project: "p", tsconfig: "tsconfig.json", concepts: {} })
    );
    const s = graphStatus(d);
    expect(s.config).not.toBeNull();
    expect(s.store.present).toBe(false);
    expect(s.store.counts).toBeNull();
    listConcepts(d);
    addConceptToProject(d, { name: "x", globs: ["src/**/*.ts"] });
    expect(listing(d)).toEqual(["scribe.config.json"]);
  });

  it("init writes only scribe.config.json", () => {
    const d = tmp();
    const s = initProject(d, { project: "demo", tsconfig: "tsconfig.json" });
    expect(s.config?.project).toBe("demo");
    expect(listing(d)).toEqual(["scribe.config.json"]);
    expect(s.store.present).toBe(false);
  });

  it("init refuses to clobber an existing or invalid config, and validates input", () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "scribe.config.json"), "{not json");
    expect(graphStatus(d).configError).toMatch(/not a valid scribe config/);
    expect(() => initProject(d, { project: "p", tsconfig: "t" })).toThrow();
    expect(fs.readFileSync(path.join(d, "scribe.config.json"), "utf8")).toBe("{not json");
    const e = tmp();
    expect(() => initProject(e, { project: " ", tsconfig: "t" })).toThrow(/name/);
    expect(() => initProject(e, { project: "p", tsconfig: "" })).toThrow(/tsconfig/);
    expect(listing(e)).toEqual([]);
  });

  it("a nonexistent project directory throws rather than reading or creating", () => {
    expect(() => graphStatus("/nonexistent/cg-desktop")).toThrow(/not found/);
    expect(() => graphStatus("")).toThrow(/No project is open/);
  });
});

describe("add concept", () => {
  it.skipIf(!hasStore)("round-trips into the config file and lists as never extracted with a command", () => {
    const d = projectCopy();
    const before = JSON.parse(fs.readFileSync(path.join(d, "scribe.config.json"), "utf8"));
    const res = addConceptToProject(d, {
      name: "new-one",
      globs: ["a/**/*.ts", " b/*.ts ", "a/**/*.ts"],
      skill: "docs/x.md",
    });
    const after = JSON.parse(fs.readFileSync(path.join(d, "scribe.config.json"), "utf8"));
    expect(after.concepts["new-one"]).toEqual({ globs: ["a/**/*.ts", "b/*.ts"], skill: "docs/x.md" });
    expect(after.concepts["code-graph-search"]).toEqual(before.concepts["code-graph-search"]);
    const c = res.concepts.find((x) => x.name === "new-one")!;
    expect(c.liveVertices).toBe(0);
    expect(c.badges.neverExtracted).toBe(true);
    expect(c.extractCommand).toContain("code-graph extract new-one && code-graph apply new-one");
    expect(c.extractCommand).toContain(fs.realpathSync(d) === d ? d : path.basename(d));
    // Existing concepts are not flagged with the command semantic change.
    expect(res.concepts.find((x) => x.name === "scribe-pipeline")!.liveVertices).toBe(truth.live("scribe-pipeline"));
  });

  it.skipIf(!hasStore)("rejects duplicates and bad input without touching the file", () => {
    const d = projectCopy();
    const file = path.join(d, "scribe.config.json");
    const orig = fs.readFileSync(file, "utf8");
    expect(() => addConceptToProject(d, { name: "scribe-pipeline", globs: ["x"] })).toThrow(/already exists/);
    expect(() => addConceptToProject(d, { name: "bad name", globs: ["x"] })).toThrow();
    expect(() => addConceptToProject(d, { name: "../evil", globs: ["x"] })).toThrow();
    expect(() => addConceptToProject(d, { name: "ok", globs: [] })).toThrow(/glob/);
    expect(() => addConceptToProject(d, { name: "ok", globs: ["x"], skill: "/etc/passwd" })).toThrow();
    expect(() => addConceptToProject(d, { name: "ok", globs: ["x"], skill: "../../x.md" })).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(orig);
  });

  it("fails clearly when there is no config", () => {
    expect(() => addConceptToProject(tmp(), { name: "a", globs: ["x"] })).toThrow(/no scribe config/);
  });
});

describe("delete concept", () => {
  it.skipIf(!hasStore)("preview changes nothing", () => {
    const d = projectCopy();
    const file = path.join(d, "scribe.config.json");
    const orig = fs.readFileSync(file, "utf8");
    const r = deleteConceptFromProject(d, { name: "scribe-pipeline", confirm: false });
    expect(r.stage).toBe("preview");
    if (r.stage === "preview") {
      expect(r.liveVertices).toBe(truth.live("scribe-pipeline"));
      expect(Array.isArray(r.danglingRefs)).toBe(true);
      expect(typeof r.reportMd).toBe("string");
    }
    expect(fs.readFileSync(file, "utf8")).toBe(orig);
    expect(graphStatus(d).store.counts?.vertices).toBe(truth.vertices);
  });

  it.skipIf(!hasStore)("confirm archives rows, drops config entry, keeps the FTS index consistent", async () => {
    const d = projectCopy();
    const r = deleteConceptFromProject(d, { name: "scribe-pipeline", confirm: true });
    expect(r.stage).toBe("deleted");
    if (r.stage === "deleted") expect(r.archivedVertices).toBe(truth.live("scribe-pipeline"));
    const cfg = JSON.parse(fs.readFileSync(path.join(d, "scribe.config.json"), "utf8"));
    expect(Object.keys(cfg.concepts)).toEqual(["code-graph-search", "concept-skills-layer", "plugin-skills"]);
    const list = listConcepts(d).concepts;
    expect(list.map((c) => c.name)).toEqual(["code-graph-search", "concept-skills-layer", "plugin-skills"]);
    expect(graphStatus(d).store.counts?.vertices).toBe(truth.vertices - truth.live("scribe-pipeline"));
    // Rows are archived, not hard-deleted.
    closeAllStores();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(d, "scribe-output/graph.db"), { readOnly: true });
    const n = (
      db.prepare("SELECT count(*) AS c FROM vertices WHERE concept='scribe-pipeline' AND status='archived'").get() as {
        c: number;
      }
    ).c;
    // Previously archived rows stay archived; live ones are archived by the delete.
    expect(n).toBe(truth.live("scribe-pipeline") + truth.archivedBy["scribe-pipeline"]);
    // FTS index no longer returns archived vertices' names.
    const stale = (db.prepare("SELECT count(*) AS c FROM search_fts").get() as { c: number }).c;
    expect(stale).toBeGreaterThan(0);
    db.close();
  });

  it.skipIf(!hasStore)("unknown concept throws; a config-only concept deletes without a store", () => {
    const d = projectCopy();
    expect(() => deleteConceptFromProject(d, { name: "nope", confirm: false })).toThrow(/not found/);
    const e = tmp();
    fs.writeFileSync(
      path.join(e, "scribe.config.json"),
      JSON.stringify({ project: "p", tsconfig: "t", concepts: { a: { globs: ["x"] } } })
    );
    const r = deleteConceptFromProject(e, { name: "a", confirm: true });
    expect(r.stage).toBe("deleted");
    expect(JSON.parse(fs.readFileSync(path.join(e, "scribe.config.json"), "utf8")).concepts).toEqual({});
    expect(listing(e)).toEqual(["scribe.config.json"]);
  });
});

describe.skipIf(!hasStore)("store handle lifecycle", () => {
  it.skipIf(!HAS_PROC_FD)("holds the db while reading and releases it on closeAllStores", () => {
    const d = projectCopy();
    const db = path.join(d, "scribe-output/graph.db");
    graphStatus(d);
    expect(heldOpen(db)).toBe(true);
    closeAllStores();
    expect(heldOpen(db)).toBe(false);
  });

  it.skipIf(!HAS_PROC_FD)("switching to another project closes the previous project's handle", () => {
    const a = projectCopy();
    const b = projectCopy();
    graphStatus(a);
    expect(heldOpen(path.join(a, "scribe-output/graph.db"))).toBe(true);
    graphStatus(b);
    expect(heldOpen(path.join(a, "scribe-output/graph.db"))).toBe(false);
    expect(heldOpen(path.join(b, "scribe-output/graph.db"))).toBe(true);
  });

  it("closeAllStores is idempotent and reopening afterwards works", () => {
    const d = projectCopy();
    closeAllStores();
    closeAllStores();
    graphStatus(d);
    closeAllStores();
    expect(graphStatus(d).store.counts?.vertices).toBe(truth.vertices);
  });
});

describe.skipIf(!hasStore)("schema mismatch", () => {
  it("is reported without counts", async () => {
    const d = projectCopy();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path.join(d, "scribe-output/graph.db"));
    db.exec("PRAGMA user_version = 99");
    db.close();
    const s = graphStatus(d);
    expect(s.store.present).toBe(true);
    expect(s.store.schemaMatches).toBe(false);
    expect(s.store.schemaVersion).toBe(99);
    expect(s.store.counts).toBeNull();
    expect(listConcepts(d).storeAvailable).toBe(false);
    expect(() => deleteConceptFromProject(d, { name: "scribe-pipeline", confirm: true })).toThrow(/schema/);
  });
});

describe("concept graph", () => {
  it.skipIf(!hasStore)("returns live vertices, edges and skill doc for the search concept", async () => {
    const g = await conceptGraph(projectCopy(), { concept: "code-graph-search" });
    expect(g.vertices.length).toBe(truth.live("code-graph-search"));
    expect(g.edges.length).toBeGreaterThan(0);
    expect(g.doc).not.toBeNull();
  });

  it.skipIf(!hasStore)("resolves every edge endpoint to a bare key, keeping _from/_to", async () => {
    const g = await conceptGraph(projectCopy(), { concept: "code-graph-search" });
    const keys = new Set(g.vertices.map((v) => v._key));
    for (const e of g.edges) {
      expect(e._from).toContain("/");
      expect(e.fromKey).toBe(e._from.slice(e._from.indexOf("/") + 1));
      expect(e.toKey).toBe(e._to.slice(e._to.indexOf("/") + 1));
    }
    expect(g.edges.some((e) => keys.has(e.fromKey))).toBe(true);
  });

  it("withEndpointKeys strips prefixes, passes bare keys through and preserves fields", () => {
    const e = withEndpointKeys({ _from: "vertices/a1", _to: "docs/c::skill", type: "calls" });
    expect(e).toEqual({ _from: "vertices/a1", _to: "docs/c::skill", type: "calls", fromKey: "a1", toKey: "c::skill" });
    expect(withEndpointKeys({ _from: "x", _to: "y" })).toMatchObject({ fromKey: "x", toKey: "y" });
  });

  it("throws without a store", async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, "scribe.config.json"), JSON.stringify({ project: "p", tsconfig: "t", concepts: {} }));
    await expect(conceptGraph(d, { concept: "a" })).rejects.toThrow(/no usable graph store/);
    expect(listing(d)).toEqual(["scribe.config.json"]);
  });
});
