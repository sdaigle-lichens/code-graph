// apply's rename prompt when nothing can answer it (stdin closed, as in a script or a Claude session) or
// when the piped answers run out. The real built CLI (dist/cli.js) runs real extract + apply against a real
// temp project; nothing is stubbed. A candidate with no answer must fail (exit 1), write nothing and name
// the command to finish it. A piped answer that is given still works.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, "../../dist/cli.js");

const BEFORE =
  "export function computeTotal(prices: number[]): number {\n  return prices.reduce((s, p) => s + p, 0);\n}\n\n" +
  'export function formatLabel(value: string): string {\n  return "[" + value + "]";\n}\n';
// One rename candidate (computeTotal): formatLabel stays.
const ONE_RENAME = BEFORE.replace("computeTotal", "computeTotalAmounts");
// Two rename candidates (computeTotal and formatLabel, each with an identical body under a new name).
const TWO_RENAMES = ONE_RENAME.replace("formatLabel", "formatLabels");

let tmp = "";

function write(rel: string, text: string): void {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

/** The real CLI, run in the temp project. `input` is what stdin carries ("" is closed, nothing to answer). */
function cg(args: string[], input: string) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  env.XDG_CACHE_HOME = path.join(tmp, "empty-cache");
  const r = spawnSync(process.execPath, [DIST, "--root", tmp, ...args], {
    cwd: tmp,
    encoding: "utf8",
    env,
    input,
    timeout: 120_000,
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** The live function names of concept c in the real store. */
function liveNames(): string[] {
  const db = new DatabaseSync(path.join(tmp, "scribe-output", "graph.db"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT json_extract(doc, '$.name') AS n FROM vertices WHERE concept = 'c' AND status = 'live' ORDER BY n"
      )
      .all() as { n: string }[];
    return rows.map((r) => r.n);
  } finally {
    db.close();
  }
}

/** The store as it was built from BEFORE: extracted and applied, with no rename pending. */
function buildBeforeStore(): void {
  assert.equal(cg(["extract", "c"], "").code, 0);
  const a = cg(["apply", "c"], "");
  assert.equal(a.code, 0, a.stderr);
  assert.deepEqual(liveNames(), ["computeTotal", "formatLabel"]);
}

beforeEach(() => {
  assert.ok(fs.existsSync(DIST), `${DIST} is missing, run pnpm build first`);
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-apply-stdin-")));
  write(
    "scribe.config.json",
    JSON.stringify({ project: "p", tsconfig: "tsconfig.json", concepts: { c: { globs: ["src/**/*.ts"] } } })
  );
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { lib: ["ES2022"], target: "ES2022", module: "ESNext", strict: true, noEmit: true },
      include: ["src"],
    })
  );
  write("src/a.ts", BEFORE);
  buildBeforeStore();
});

afterEach(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  tmp = "";
});

describe("apply's rename prompt without a terminal", () => {
  it(
    "a rename candidate with nothing to answer it (stdin closed) exits 1, names the command, and writes nothing",
    { timeout: 120_000 },
    () => {
      write("src/a.ts", ONE_RENAME);
      assert.equal(cg(["extract", "c"], "").code, 0);
      const r = cg(["apply", "c"], "");
      assert.equal(r.code, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
      assert.match(r.stderr, /1 rename candidate\(s\) in "c" need a decision and there is no terminal to ask/);
      assert.match(r.stderr, /code-graph apply c/);
      assert.doesNotMatch(r.stdout, /Applied:/);
      assert.deepEqual(
        liveNames(),
        ["computeTotal", "formatLabel"],
        "the store still holds the code it was built from"
      );
    }
  );

  it(
    "two candidates with nothing to answer them exit 1 and name both as one decision the store needs",
    { timeout: 120_000 },
    () => {
      write("src/a.ts", TWO_RENAMES);
      assert.equal(cg(["extract", "c"], "").code, 0);
      const r = cg(["apply", "c"], "");
      assert.equal(r.code, 1, r.stderr);
      assert.match(r.stderr, /2 rename candidate\(s\) in "c" need a decision/);
      assert.deepEqual(liveNames(), ["computeTotal", "formatLabel"]);
    }
  );

  it(
    "a piped 'y' for the one candidate still applies the rename (non-interactive use is unchanged)",
    { timeout: 120_000 },
    () => {
      write("src/a.ts", ONE_RENAME);
      assert.equal(cg(["extract", "c"], "").code, 0);
      const r = cg(["apply", "c"], "y\n");
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /Applied: 1 inserted, 0 updated, 1 archived/);
      assert.deepEqual(liveNames(), ["computeTotalAmounts", "formatLabel"]);
    }
  );

  it(
    "a piped 'n' is an answer, not a missing one: the rename is rejected and apply exits 0 without the no-terminal error",
    { timeout: 120_000 },
    () => {
      write("src/a.ts", ONE_RENAME);
      assert.equal(cg(["extract", "c"], "").code, 0);
      const r = cg(["apply", "c"], "n\n");
      assert.equal(r.code, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /no terminal to ask/);
      assert.doesNotMatch(r.stdout, /need a decision/);
    }
  );

  it(
    "two candidates with one piped answer: the second has none, so apply exits 1 and writes nothing",
    { timeout: 120_000 },
    () => {
      write("src/a.ts", TWO_RENAMES);
      assert.equal(cg(["extract", "c"], "").code, 0);
      const r = cg(["apply", "c"], "y\n");
      assert.equal(r.code, 1, r.stderr);
      assert.match(r.stderr, /need a decision and there is no terminal to ask/);
      assert.deepEqual(liveNames(), ["computeTotal", "formatLabel"]);
    }
  );
});
