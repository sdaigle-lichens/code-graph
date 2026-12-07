// The checkout stays clean around an unattended update (task 095): no `.ast.json` that code-graph wrote there is
// left modified. Real git repositories, stores and CLI processes; only the claude process is injected (or a
// fake one on PATH).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ClaudeRun } from "./update-run.js";
import { UPDATE_REPORT_FILE } from "./update-run.js";
import {
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  fakeClaudeOnPath,
  git,
  makeBase,
  readRel,
  waitFor,
  writeRel,
} from "./update-fixture.js";
import { commitHelpers, stageRevisedAlpha, stagingFromSession } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, status } = commitHelpers(() => root);

/** A session that extracts and reads the drift, as the update skill does, then ends with `code`. */
function extractingSession(code: number, seen: { dirty?: string[]; drift?: string }): ClaudeRun {
  return async (args, o) => {
    const extract = cg(root, ["extract", "alpha"], o.env);
    assert.equal(extract.code, 0, extract.stderr);
    seen.drift = cg(root, ["drift", "alpha", "--json"], o.env).stdout;
    seen.dirty = status();
    stageRevisedAlpha(stagingFromSession(args));
    return { code, stdout: "session output", stderr: "" };
  };
}

describe("a session's own extract", () => {
  for (const [label, code] of [
    ["a complete run", 0],
    ["a run whose session fails", 1],
  ] as const) {
    it(`leaves the tree clean during and after ${label}`, async () => {
      const before = head();
      const seen: { dirty?: string[]; drift?: string } = {};

      const r = await runOnce(extractingSession(code, seen));

      assert.deepEqual(seen.dirty, [], "while the session runs");
      assert.match(seen.drift ?? "", /computeDiscountedTotal/, "drift reads what the session extracted");
      assert.deepEqual(status(), []);
      if (code === 0) {
        assert.ok(r.state.commit, r.report);
        assert.match(readRel(root, "scribe-output/alpha.ast.json"), /computeDiscountedTotal/);
      } else {
        assert.equal(head(), before);
      }
    });
  }
});

describe("an install whose graph refresh fails", () => {
  it("puts the .ast.json back with the SKILL.md", async () => {
    const db = path.join(root, "scribe-output/graph.db");
    const before = head();
    fs.chmodSync(db, 0o444); // extract writes the .ast.json, apply cannot write the store
    try {
      const r = await runOnce();
      assert.equal(r.state.complete, false, r.report);
    } finally {
      fs.chmodSync(db, 0o644);
    }
    assert.equal(head(), before);
    assert.deepEqual(status(), []);
  });
});

describe("a stop that refreshes the graph and starts an update", () => {
  it("commits the re-extracted .ast.json before the run, and nothing is left modified", async () => {
    writeRel(root, "src/beta/b.ts", "export const quiet = (label: string): string => label.toLowerCase();\n");
    const skill = ".claude/skills/beta/SKILL.md";
    writeRel(root, skill, readRel(root, skill) + "\n`quiet(label)` lower-cases a label.\n");
    git(root, "commit", "-q", "-am", "beta: quiet, with its skill");
    const log = path.join(base, "claude.log");

    const r = cg(root, ["refresh-skills", "--hook"], cleanEnv(fakeClaudeOnPath(base, log, 1)));

    const message = (JSON.parse(r.stdout) as { systemMessage: string }).systemMessage;
    assert.match(message, /committed the re-extracted \.ast\.json of beta as /);
    const report = path.join(root, "scribe-output", UPDATE_REPORT_FILE);
    const lock = path.join(root, "scribe-output/.refresh-skills.lock");
    await waitFor(() => fs.existsSync(report) && !fs.existsSync(lock));
    assert.equal(fs.readFileSync(log, "utf8"), "call\n", "alpha is behind, so a run started");
    assert.equal(git(root, "log", "-1", "--format=%s").trim(), "chore(skills): re-extract beta after merge");
    assert.deepEqual(git(root, "show", "--name-only", "--format=", "HEAD").trim(), "scribe-output/beta.ast.json");
    assert.deepEqual(status(), []);
  });
});
