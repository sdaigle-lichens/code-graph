// The unattended run's behind list and trigger use the same count as `skills status` (task 095): a concept whose
// every commit since its stamp updated its own SKILL.md starts no update run. Real git repositories, stores and
// hook processes; the claude process is a fake on PATH.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { conceptsBehindHead } from "./update-run.js";
import {
  ALPHA_SRC,
  assertDist,
  cg,
  cleanEnv,
  fakeClaudeOnPath,
  git,
  gitInitCommit,
  makeBase,
  mustCg,
  readRel,
  writeProjectFiles,
  writeRel,
} from "./update-fixture.js";

const ALPHA_SKILL_PATH = ".claude/skills/alpha/SKILL.md";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = path.join(base, "repo");
  writeProjectFiles(root);
  gitInitCommit(root, "initial: alpha and beta");
  mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
  mustCg(root, ["skills", "stamp", "--bump", "initial"]);
  mustCg(root, ["extract", "alpha", "beta"]);
  mustCg(root, ["apply", "alpha", "beta"]);
  git(root, "add", "-A");
  git(root, "add", "-f", "scribe-output/alpha.ast.json", "scribe-output/beta.ast.json");
  git(root, "commit", "-q", "-m", "stamp concept skills 1.0 and graph");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** alpha's code and its SKILL.md change in one commit: a real update, so it is not behind. */
function alphaCodeAndSkill(): void {
  writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "\nexport const extra = 1;\n");
  writeRel(root, ALPHA_SKILL_PATH, readRel(root, ALPHA_SKILL_PATH) + "\nThe extra export is documented here.\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "alpha: extra export and its skill");
}

/** beta's code alone: behind, its SKILL.md is not touched. */
function betaCodeOnly(): void {
  writeRel(root, "src/beta/b.ts", "export const quiet = (label: string): string => label.toLowerCase();\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "beta: quiet, code only");
}

describe("the runner's concepts-behind list", () => {
  it("leaves out a concept whose every commit since its stamp updated its SKILL.md", async () => {
    alphaCodeAndSkill();
    assert.deepEqual(await conceptsBehindHead(root), []);
  });

  it("keeps a concept that has a code-only commit since its stamp, beside one that is fully updated", async () => {
    alphaCodeAndSkill();
    betaCodeOnly();
    assert.deepEqual(await conceptsBehindHead(root), ["beta"]);
  });
});

describe("the hook's update trigger", () => {
  it("starts no run for a concept whose every commit updated its skill, and still refreshes and commits its .ast.json", async () => {
    alphaCodeAndSkill();
    const log = path.join(base, "claude.log");

    const r = cg(root, ["refresh-skills", "--hook"], cleanEnv(fakeClaudeOnPath(base, log, 0)));

    assert.equal(r.code, 0, r.stderr);
    const message = (JSON.parse(r.stdout || "{}") as { systemMessage?: string }).systemMessage ?? "";
    assert.match(message, /Committed the refreshed graph file of alpha as /, message);
    // The trigger decides before the hook returns: a started run has already written its state file.
    assert.equal(fs.existsSync(log), false, "claude was not run");
    assert.equal(fs.existsSync(path.join(root, "scribe-output/.update-skills.json")), false);
    assert.deepEqual(await conceptsBehindHead(root), []);
  });
});
