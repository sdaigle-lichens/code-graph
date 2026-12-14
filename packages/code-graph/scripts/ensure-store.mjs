#!/usr/bin/env node
// Builds this repo's graph store before `just eval` / `just eval-as-is` measure it. A fresh git
// worktree has no scribe-output/graph.db (gitignored), and `code-graph eval` then creates an empty
// store and scores 0/7, which reads as a retrieval regression.
//
// Does nothing (a stat and a few counts and hashes) when every concept in scribe.config.json is in the
// store AND matches the code. It rebuilds, with `extract` + `apply` (the `just regraph` steps), only the
// concepts that are missing or behind: a present concept is behind when its source files differ from the
// hashes its `<concept>.ast.json` recorded (`unextractedChanges`, the check `skills status` uses; run for
// docs-only concepts too, so globs that start matching code are noticed), when it
// has no usable `.ast.json`, when the store's live vertices differ from the `.ast.json` (extracted but
// not applied), or when its SKILL.md differs from the body last applied (`changedSkillsIn`, the
// comparison `refresh-skills` uses; any concept, code or docs-only). A current concept is never rebuilt, so its `*.enriched.json` is not touched. A rebuild
// that needs a rename decision (`apply --defer-renames` exits 10) is not guessed: it exits 3 naming
// `just regraph` / `code-graph apply <concept>`, before any score is printed. It never opens a missing
// db (that would create an empty one). A failed build exits 3 with one line naming `just regraph`.
//
// Sandbox-safe like ensure-dist.mjs: node only, no pnpm, no network.
// `--check` reports what would be built without building (exit 1 when something is missing).

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const EXIT_BUILD_FAILED = 3;
/** `apply --defer-renames`: rename candidates need a decision, the store was not written. */
const EXIT_RENAMES_DEFERRED = 10;

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "..", "..");
const cli = path.join(pkgDir, "dist", "cli.js");

function readConfig() {
  try {
    return JSON.parse(readFileSync(path.join(root, "scribe.config.json"), "utf8"));
  } catch {
    return null;
  }
}

/** What the store holds for `concept`: live vertex key -> contentHash. */
function storeVertices(db, concept) {
  const rows = db
    .prepare("SELECT key, json_extract(doc, '$.contentHash') AS h FROM vertices WHERE concept = ? AND status = 'live'")
    .all(concept);
  return new Map(rows.map((r) => [r.key, r.h]));
}

/** Why a concept the store holds is behind the code, or null when it is current. */
async function behindReason(concept, globs, db) {
  const astFile = path.join(root, "scribe-output", `${concept}.ast.json`);
  let ast;
  try {
    ast = JSON.parse(readFileSync(astFile, "utf8"));
  } catch {
    return `no readable scribe-output/${concept}.ast.json`;
  }
  const vertices = Array.isArray(ast.vertices) ? ast.vertices : [];
  // Whatever the vertex count: a docs-only extract records meta.files too (`{}` when its globs match no
  // code), so a docs-only concept whose globs start matching code reads as behind, naming the new files.
  if (!ast.meta || typeof ast.meta.files !== "object" || ast.meta.files === null || Array.isArray(ast.meta.files)) {
    return "its .ast.json records no source hashes (extract again)";
  }
  const { unextractedChanges } = await import(
    pathToFileURL(path.join(pkgDir, "dist", "scribe", "unextracted.js")).href
  );
  const u = unextractedChanges(root, concept, globs);
  if (u && u.files.length > 0) {
    const names = u.files.slice(0, 3).map((f) => `${f.path} ${f.kind}`);
    const more = u.files.length > 3 ? `, +${u.files.length - 3} more` : "";
    return `code changed since its last extract (${names.join(", ")}${more})`;
  }
  const held = storeVertices(db, concept);
  const want = new Map(vertices.map((v) => [v._key, v.contentHash]));
  const differs = held.size !== want.size || [...want].some(([k, h]) => !held.has(k) || held.get(k) !== h);
  if (differs) return "the store differs from its .ast.json (extracted, not applied)";
  return skillChanged.has(concept) ? "its SKILL.md changed since it was applied" : null;
}

/**
 * Concepts whose SKILL.md differs from the body the store last applied (the `docs/<concept>::skill` row):
 * `changedSkillsIn`, the comparison `refresh-skills` uses, loaded from dist/ like unextracted.js.
 * When dist/ lacks it, the config does not load or the comparison throws, the check cannot run: the other
 * checks still do, and a `store:` line on stderr says the SKILL.md check was skipped and why (never silent).
 */
async function skillChangedConcepts(db) {
  const skipped = (why) => {
    console.error(`store: SKILL.md check skipped (${why}); only code and extract/apply state were compared`);
    return new Set();
  };
  try {
    const { tryLoadConfig } = await import(pathToFileURL(path.join(pkgDir, "dist", "config.js")).href);
    const { changedSkillsIn } = await import(
      pathToFileURL(path.join(pkgDir, "dist", "scribe", "skill-refresh.js")).href
    );
    const config = tryLoadConfig(root);
    if (!config) return skipped("scribe.config.json did not load");
    return new Set((await changedSkillsIn(config, db)).map((c) => c.concept));
  } catch (err) {
    return skipped(err instanceof Error ? err.message.split("\n")[0] : String(err));
  }
}

let skillChanged = new Set();

/**
 * The concepts to build and why, as `{ missing: string[], behind: {concept, why}[], reason: string } | null`.
 * `missing` concepts are absent from the store; `behind` ones are present but their code differs from what
 * the store holds. Null when the store is current (or there is no config / no concepts to check).
 */
export async function storeGap() {
  const config = readConfig();
  const concepts = config && config.concepts ? Object.keys(config.concepts) : [];
  if (concepts.length === 0) return null;

  const dbPath = path.resolve(root, config.dbPath ?? path.join("scribe-output", "graph.db"));
  if (!existsSync(dbPath)) {
    return { missing: concepts, behind: [], reason: `${path.relative(root, dbPath)} is missing` };
  }

  let db;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(dbPath, { readOnly: true });
    const live = db.prepare("SELECT count(*) AS n FROM vertices WHERE concept = ? AND status = 'live'");
    const docs = db.prepare("SELECT count(*) AS n FROM docs WHERE concept = ?");
    const missing = concepts.filter((c) => Number(live.get(c).n) === 0 && Number(docs.get(c).n) === 0);
    skillChanged = await skillChangedConcepts(db);
    const behind = [];
    for (const c of concepts) {
      if (missing.includes(c)) continue;
      const why = await behindReason(c, config.concepts[c].globs ?? [], db);
      if (why) behind.push({ concept: c, why });
    }
    if (missing.length === 0 && behind.length === 0) return null;
    const empty = missing.length === concepts.length;
    const parts = [];
    if (missing.length > 0) {
      parts.push(
        empty
          ? `${path.relative(root, dbPath)} holds none of the repo's concepts`
          : `the store has no ${missing.join(", ")}`
      );
    }
    for (const b of behind) parts.push(`${b.concept}: ${b.why}`);
    return { missing, behind, reason: parts.join("; ") };
  } catch (err) {
    return {
      missing: concepts,
      behind: [],
      reason: `${path.relative(root, dbPath)} is empty or unreadable (${err.message})`,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // nothing to release
    }
  }
}

/** True when this file is the process entrypoint (realpath of argv[1], so a symlinked checkout still runs). */
function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntrypoint()) {
  const gap = await storeGap();
  if (gap === null) process.exit(0);
  const todo = [...gap.missing, ...gap.behind.map((b) => b.concept)];

  if (process.argv.includes("--check")) {
    console.error(`store: ${gap.reason}; would build ${todo.join(", ")}`);
    process.exit(1);
  }

  const fail = (what, next = "just regraph") => {
    console.error(
      `eval: could not build the graph store (${gap.reason}; ${what}); fix the error above, then run: ${next}`
    );
    process.exit(EXIT_BUILD_FAILED);
  };
  if (!existsSync(cli)) fail("dist/cli.js is missing");

  console.log(
    `store: ${gap.reason}; ${gap.behind.length > 0 ? "rebuilding" : "building"} ${todo.length} concept(s) (${todo.join(", ")}) from ${root}`
  );
  for (const concept of todo) {
    const r = spawnSync(process.execPath, [cli, "--root", root, "extract", concept], { stdio: "inherit" });
    if (r.status !== 0) fail(`extract ${concept} exited ${r.status ?? "abnormally"}`);
    // --defer-renames: a rename candidate needs a person's decision; apply then writes nothing and exits 10.
    const a = spawnSync(process.execPath, [cli, "--root", root, "apply", "--defer-renames", concept], {
      stdio: "inherit",
    });
    if (a.status === EXIT_RENAMES_DEFERRED) {
      fail(
        `apply ${concept} needs a rename decision, so the store was left as it was`,
        `just regraph (or code-graph apply ${concept} in a terminal)`
      );
    }
    if (a.status !== 0) fail(`apply ${concept} exited ${a.status ?? "abnormally"}`);
  }
  console.log(`store: built just now from ${root} (${todo.join(", ")}; extract + apply)`);
}
