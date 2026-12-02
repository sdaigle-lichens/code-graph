// Task 091: every concept a complete run stamped is re-extracted after its stamp, so the committed
// `<concept>.ast.json` holds the stamped SKILL.md (body and contentHash) and a later stop leaves nothing
// modified. A stamp-only concept (no staged file) was the one the install never extracted.
// Only the claude process is injected; extract and apply are the built CLI's.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  DIST,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  git,
  makeBase,
  mustCg,
  readRel,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, session, stageRevisedAlpha } from "./update-commit-fixture.js";
import { type CliRun, nodeCli } from "./update-staging.js";
import { type ClaudeRun, claimUpdateRun, runUpdate, UPDATE_REPORT_FILE } from "./update-run.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status } = commitHelpers(() => root);

const STAMP_ONLY = () => session((s) => writeManifest(s, [{ id: "alpha", action: "stamp-only", reason: "reviewed" }]));

/** One hook-claimed runner pass with an injected CLI, for a step that must fail. */
async function runWithCli(claude: ClaudeRun, cli: CliRun) {
  const claim = claimUpdateRun(path.join(root, "scribe-output"), {
    by: "hook",
    concepts: ["alpha"],
    now: Date.now(),
    interval: 0,
    keepLock: true,
  });
  assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
  await runUpdate(root, claim.token, ["alpha"], { claude, env: cleanEnv(), cliScript: DIST, cli });
  const state = JSON.parse(readRel(root, "scribe-output/.update-skills.json")) as {
    complete?: boolean;
    commit?: string;
  };
  return { report: readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE)), state };
}

/** The skill block of the committed ast.json against the committed SKILL.md. */
function assertAstMatchesSkill(concept: string, skillPath: string): void {
  const committedSkill = git(root, "show", `HEAD:${skillPath}`);
  const ast = JSON.parse(git(root, "show", `HEAD:scribe-output/${concept}.ast.json`)) as {
    skill: { body: string; contentHash: string };
  };
  assert.equal(ast.skill.body, committedSkill);
  assert.equal(ast.skill.contentHash, "sha256:" + createHash("sha256").update(committedSkill).digest("hex"));
}

describe("the ast.json a complete run commits", () => {
  it("matches the stamped SKILL.md of a revised concept, and a later extract modifies nothing", async () => {
    const r = await runOnce(session(stageRevisedAlpha));
    assert.equal(r.state.complete, true, r.report);
    assert.ok(r.state.commit, r.report);
    assert.match(readRel(root, ALPHA_PATH), /last-update/);
    assertAstMatchesSkill("alpha", ALPHA_PATH);
    mustCg(root, ["extract", "alpha"]);
    assert.deepEqual(status(), []);
  });

  it("matches the stamped SKILL.md of a stamp-only concept (no staged file)", async () => {
    const stampOnly = session((s) => writeManifest(s, [{ id: "alpha", action: "stamp-only", reason: "reviewed" }]));
    const r = await runOnce(stampOnly);
    assert.equal(r.state.complete, true, r.report);
    assert.ok(r.state.commit, r.report);
    assert.ok(committedFiles().includes("scribe-output/alpha.ast.json"), committedFiles().join(", "));
    assertAstMatchesSkill("alpha", ALPHA_PATH);
    mustCg(root, ["extract", "alpha"]);
    assert.deepEqual(status(), []);
  });
});

describe("a following hook stop after the commit", () => {
  const cases: [string, () => ClaudeRun][] = [
    ["a revised concept", () => session(stageRevisedAlpha)],
    ["a stamp-only concept", STAMP_ONLY],
  ];
  for (const [name, claude] of cases) {
    it(`leaves nothing modified after ${name} is committed`, async () => {
      const r = await runOnce(claude());
      assert.equal(r.state.complete, true, r.report);
      assert.ok(r.state.commit, r.report);
      assert.deepEqual(status(), []);
      // Auto-update off: this checks the refresh a stop runs, not a second runner.
      const stop = cg(root, ["refresh-skills", "--hook"], cleanEnv({ CODE_GRAPH_AUTO_UPDATE: "0" }));
      assert.equal(stop.code, 0, stop.stderr);
      assert.deepEqual(status(), [], "the stop changed a tracked file");
      assertAstMatchesSkill("alpha", ALPHA_PATH);
    });
  }
});

describe("a stamp-only concept whose graph refresh fails", () => {
  it("has its SKILL.md restored, ends INCOMPLETE and is not committed", async () => {
    const skillBefore = readRel(root, ALPHA_PATH);
    const astBefore = git(root, "show", "HEAD:scribe-output/alpha.ast.json");
    const headBefore = head();
    const real = nodeCli(DIST, root);
    const r = await runWithCli(STAMP_ONLY(), async (args) =>
      args[0] === "extract" ? { code: 1, stdout: "", stderr: "error: extract broke" } : real(args)
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, /^- failed: extract alpha exited 1: error: extract broke$/m);
    assert.match(r.report, /^- alpha: \.claude\/skills\/alpha\/SKILL\.md restored, not stamped/m);
    assert.equal(readRel(root, ALPHA_PATH), skillBefore, "the stamp was not left in the SKILL.md");
    assert.equal(r.state.complete, false);
    assert.equal(r.state.commit, undefined);
    assert.equal(head(), headBefore, "nothing was committed");
    assert.equal(git(root, "show", "HEAD:scribe-output/alpha.ast.json"), astBefore);
  });
});

describe("a complete run beside an unrelated dirty file", () => {
  it("commits the re-extracted ast.json with the run's files and leaves the unrelated file uncommitted", async () => {
    writeRel(root, "notes.txt", "one\n");
    git(root, "add", "notes.txt");
    git(root, "commit", "-q", "-m", "add notes");
    writeRel(root, "notes.txt", "two\n");
    const r = await runOnce(session(stageRevisedAlpha));
    assert.equal(r.state.complete, true, r.report);
    assert.ok(r.state.commit, r.report);
    assert.ok(committedFiles().includes("scribe-output/alpha.ast.json"), committedFiles().join(", "));
    assert.ok(!committedFiles().includes("notes.txt"), "the commit is pathspec-limited to the run's files");
    assertAstMatchesSkill("alpha", ALPHA_PATH);
    assert.deepEqual(status(), [" M notes.txt"]);
  });
});
