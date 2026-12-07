// An incomplete unattended run (task 095) commits nothing when it finished nothing, nothing when the run was skipped
// (claude not logged in), and nothing of a finished concept while git is in the middle of an operation; a failed
// concept's own uncommitted edit does not stop the finished ones. Real git repositories and stores; only the claude
// process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  assertDist,
  buildBehindProject,
  git,
  makeBase,
  readRel,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, REVISED, session } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status, assertUncommitted } = commitHelpers(() => root);

const BETA_PATH = ".claude/skills/beta/SKILL.md";

describe("an incomplete run that finished nothing, or was skipped", () => {
  it("commits nothing when claude is not logged in, and the run is SKIPPED", async () => {
    const before = head();

    const r = await runOnce(async () => ({ code: 1, stdout: "Not logged in · Please run /login", stderr: "" }));

    assert.equal(head(), before, r.report);
    assert.deepEqual(status(), []);
    assert.equal(r.state.commit, undefined);
    assert.match(r.report, /SKIPPED/, r.report);
  });

  it("commits nothing when no concept was finished", async () => {
    const before = head();

    const r = await runOnce(
      session((s) => {
        writeManifest(s, [
          { id: "alpha", action: "failed" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    assert.equal(head(), before, r.report);
    assert.deepEqual(status(), []);
    assert.equal(r.state.commit, undefined);
    assert.match(r.report.slice(r.report.indexOf("## To finish")), /- alpha: /);
  });
});

describe("uncommitted edits made before an incomplete run", () => {
  it("a failed concept's own uncommitted edit does not stop the finished concept from being committed", async () => {
    const beta = readRel(root, BETA_PATH);
    writeRel(root, BETA_PATH, beta + "\nA draft the user has not committed.\n");
    const edited = readRel(root, BETA_PATH);

    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    assert.equal(r.state.complete, false, r.report);
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), [ALPHA_PATH, "scribe-output/alpha.ast.json"]);
    assert.equal(readRel(root, BETA_PATH), edited, "the user's edit is left as it was");
    assert.deepEqual(status(), [` M ${BETA_PATH}`]);
  });

  it("a finished concept whose own SKILL.md had an uncommitted edit is not committed", async () => {
    const before = head();
    writeRel(root, ALPHA_PATH, readRel(root, ALPHA_PATH) + "\nA draft the user has not committed.\n");

    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [{ id: "alpha", action: "revised" }]);
      })
    );

    assertUncommitted(r, before, /uncommitted/);
    assert.ok(status().includes(` M ${ALPHA_PATH}`), status().join(", "));
  });
});

describe("git in the middle of an operation", () => {
  it("commits nothing of a finished concept while a merge is in progress", async () => {
    // A MERGE_HEAD is what git leaves while a conflicted merge waits for its commit.
    const before = head();
    fs.writeFileSync(path.join(root, ".git", "MERGE_HEAD"), before + "\n");

    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [{ id: "alpha", action: "revised" }]);
      })
    );

    assertUncommitted(r, before, /merge/);
    assert.equal(git(root, "rev-parse", "--verify", "MERGE_HEAD").trim(), before);
  });
});
