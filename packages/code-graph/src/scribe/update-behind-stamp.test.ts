// The Stop hook's behind list (`conceptsBehindHead`) and a stamp that names no commit (task 101): a marked concept
// skill whose `last-update` is empty or unknown to the repository is behind, so the next stop re-stamps it; outside
// a git repository, or for a concept with no marked skill, nothing is (or the hook would start a run at every
// stop). Real git repositories; nothing is stubbed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { conceptsBehindHead } from "./update-run.js";
import { git, gitInitCommit, makeBase, mustCg, readRel, writeProjectFiles, writeRel } from "./update-fixture.js";

const UNKNOWN_SHA = "0123456789abcdef0123456789abcdef01234567";

let base: string;
let root: string;

beforeEach(() => {
  base = makeBase("cg-behind-stamp-");
  root = path.join(base, "repo");
  writeProjectFiles(root);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** Rewrites the `last-update` line of a concept's SKILL.md (as a hand edit or a bad stamp would leave it). */
function setLastUpdate(concept: string, value: string): void {
  const rel = `.claude/skills/${concept}/SKILL.md`;
  const text = readRel(root, rel);
  const next = text.replace(/^(\s*last-update:).*$/m, value ? `$1 ${value}` : "$1");
  assert.notEqual(next, text, `${rel} has a last-update line`);
  writeRel(root, rel, next);
}

function commit(message: string): void {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
}

describe("the Stop hook's behind list with a last-update that names no commit", () => {
  it("counts a marked skill with an empty last-update and one with an unknown sha as behind", async () => {
    gitInitCommit(root, "initial: alpha and beta");
    mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    commit("stamp alpha and beta");
    assert.deepEqual(await conceptsBehindHead(root), [], "freshly stamped: nothing is behind");

    setLastUpdate("alpha", "");
    setLastUpdate("beta", UNKNOWN_SHA);
    commit("blank and unknown stamps");
    assert.deepEqual(await conceptsBehindHead(root), ["alpha", "beta"]);
  });

  it("counts a malformed last-update as behind too", async () => {
    gitInitCommit(root, "initial: alpha and beta");
    mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    setLastUpdate("beta", "HEAD~1");
    commit("stamp alpha, malformed beta");
    assert.deepEqual(await conceptsBehindHead(root), ["beta"]);
  });

  it("starts nothing for a concept with no marked skill (never stamped)", async () => {
    gitInitCommit(root, "initial: alpha and beta, unmarked");
    assert.deepEqual(await conceptsBehindHead(root), []);
  });

  it("is empty outside a git repository, even with blank and unknown stamps", async () => {
    gitInitCommit(root, "initial");
    mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    setLastUpdate("alpha", "");
    setLastUpdate("beta", UNKNOWN_SHA);
    fs.rmSync(path.join(root, ".git"), { recursive: true, force: true });
    assert.deepEqual(await conceptsBehindHead(root), []);
  });

  it("is empty while HEAD cannot be resolved (the branch has no commit), even with blank and unknown stamps", async () => {
    gitInitCommit(root, "initial: alpha and beta");
    mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    commit("stamp alpha and beta");
    setLastUpdate("alpha", "");
    setLastUpdate("beta", UNKNOWN_SHA);
    commit("blank and unknown stamps");
    assert.deepEqual(await conceptsBehindHead(root), ["alpha", "beta"], "precondition: behind while HEAD resolves");

    // Drop the branch's only commit: the repository stays, HEAD no longer names a commit.
    const branch = git(root, "symbolic-ref", "HEAD").trim();
    git(root, "update-ref", "-d", branch);
    const head = spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: root, encoding: "utf8" });
    assert.notEqual(head.status, 0, "precondition: HEAD does not resolve");
    assert.deepEqual(await conceptsBehindHead(root), []);
  });
});
