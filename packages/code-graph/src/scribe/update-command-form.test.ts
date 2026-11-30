// The report header of an unattended run names the command the session was given and the form it took, and
// why (update-run.ts: `- code-graph command:` and `- code-graph command form:`). Both lines come from the same
// `nodeWord` / `unattendedCommand` the prompt uses, computed here on the same environment the run is given.
// A real run through runOnce (real git, the built CLI, a fake `claude` that stages).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nodeWord, unattendedCommand } from "./update-run.js";
import { stagingDirFor } from "./update-staging.js";
import {
  ALPHA_SKILL,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  DIST,
  makeBase,
  stageSkill,
} from "./update-fixture.js";
import { commitHelpers, session, stageRevisedAlpha } from "./update-commit-fixture.js";

const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";

let base: string;
let root: string;
const h = commitHelpers(() => root);

beforeEach(() => {
  assertDist();
  base = makeBase("cg-command-form-");
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("the report header names the command and its form", () => {
  it("the form the run's PATH gives, and the command it names (plain or absolute, as nodeWord decides)", async () => {
    const env = { PATH: process.env.PATH ?? "" };
    const ctx = { env: cleanEnv(env), cwd: root };
    const expectedWhy = nodeWord(ctx);
    const r = await h.runOnce(session(stageRevisedAlpha), env);
    assert.match(r.report, new RegExp(`^- code-graph command: ${escape(unattendedCommand(DIST, ctx))}$`, "m"));
    assert.ok(
      r.report.includes(`- code-graph command form: ${expectedWhy.why}`),
      `header line missing; the report says:\n${r.report.split("\n").slice(0, 20).join("\n")}`
    );
  });

  it("a different node on PATH: the header says the absolute form and why", async () => {
    const dir = path.join(base, "other-node");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const env = { PATH: dir };
    const why = nodeWord({ env: cleanEnv(env), cwd: root });
    assert.notEqual(why.word, "node");
    const r = await h.runOnce(session(stageRevisedAlpha), env);
    assert.match(r.report, /^- code-graph command form: absolute path: node on PATH is a different binary: /m);
    assert.ok(r.report.includes(`- code-graph command form: ${why.why}`), r.report);
    assert.ok(r.report.includes(`- code-graph command: ${why.word} `), r.report);
  });
});

describe("--install-staged --print names the command in the same form", () => {
  it("with a different node on PATH, the printed follow-up commands use the absolute form", () => {
    const dir = path.join(base, "other-node-print");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const staging = stagingDirFor(path.join(root, "scribe-output"));
    stageSkill(staging, "alpha", REVISED);
    const r = cg(root, ["refresh-skills", "--install-staged", "alpha", "--print"], cleanEnv({ PATH: dir }));
    const word = nodeWord({ env: cleanEnv({ PATH: dir }), cwd: root }).word;
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`${word} `), `no follow-up names the absolute form: ${r.stdout}`);
  });
});

/** Regex-escapes a literal string. */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
