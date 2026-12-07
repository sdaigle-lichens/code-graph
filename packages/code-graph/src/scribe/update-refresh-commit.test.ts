// The hook's own commit of the .ast.json files its refresh re-extracted (task 095): after a merge it commits exactly
// those files in one commit that names the commit, and otherwise it says why it committed nothing. Real git
// repositories, merges and stores; CODE_GRAPH_AUTO_UPDATE=0 keeps the update run out so only the refresh is under
// test. Nothing is stubbed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertDist, buildBehindProject, cg, cleanEnv, git, makeBase, readRel, writeRel } from "./update-fixture.js";

const BETA_SKILL = ".claude/skills/beta/SKILL.md";
const BETA_AST = "scribe-output/beta.ast.json";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** git that may fail (a conflicting merge), returning its status. */
function gitMay(...args: string[]): number {
  const r = spawnSync(
    "git",
    ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    {
      encoding: "utf8",
    }
  );
  return r.status ?? -1;
}

const head = () => git(root, "rev-parse", "HEAD").trim();
const status = () => git(root, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean);
const committedFiles = () => git(root, "show", "--name-only", "--format=", "HEAD").split("\n").filter(Boolean);

/** Runs the hook with the update trigger off: only the refresh and its commit are under test. */
function hook(extra: NodeJS.ProcessEnv = {}): string {
  const r = cg(root, ["refresh-skills", "--hook"], cleanEnv({ CODE_GRAPH_AUTO_UPDATE: "0", ...extra }));
  assert.equal(r.code, 0, r.stderr);
  return (JSON.parse(r.stdout || "{}") as { systemMessage?: string }).systemMessage ?? "";
}

/** beta's code and SKILL.md change, written; committed when `commit` is set. */
function betaChange(commit: boolean): void {
  writeRel(root, "src/beta/b.ts", "export const quiet = (label: string): string => label.toLowerCase();\n");
  writeRel(root, BETA_SKILL, readRel(root, BETA_SKILL) + "\n`quiet(label)` lower-cases a label.\n");
  if (commit) {
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "beta: quiet, with its skill");
  }
}

/** A side branch from HEAD that adds `file`, then back on main. */
function branchFromHead(name: string, file: string, text: string): void {
  git(root, "checkout", "-q", "-b", name);
  writeRel(root, file, text);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", `${name}: ${file}`);
  git(root, "checkout", "-q", "main");
}

/** Leaves git in the middle of `kind`, with two add/add README conflicts. */
function conflictState(kind: "merge" | "cherry-pick" | "revert" | "rebase"): void {
  branchFromHead("side", "README.md", "side\n");
  writeRel(root, "README.md", "main\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main: readme");
  const first = head();
  writeRel(root, "README.md", "main two\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main: readme again");
  if (kind === "merge") gitMay("merge", "--no-edit", "side");
  if (kind === "cherry-pick") gitMay("cherry-pick", "side");
  if (kind === "revert") gitMay("revert", "--no-edit", first);
  if (kind === "rebase") {
    git(root, "checkout", "-q", "side");
    gitMay("rebase", "main");
  }
}

describe("the hook's commit of the re-extracted .ast.json", () => {
  it("after a merge, commits exactly the .ast.json the merge left stale, and names the commit", () => {
    // Side branch: beta's code and SKILL.md, without its .ast.json. The merge brings the new SKILL.md in, so the
    // refresh re-extracts beta and the .ast.json differs from the stale copy the merge kept.
    git(root, "checkout", "-q", "-b", "side");
    betaChange(true);
    git(root, "checkout", "-q", "main");
    writeRel(root, "notes.txt", "one\n");
    git(root, "add", "notes.txt");
    git(root, "commit", "-q", "-m", "notes");
    git(root, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    writeRel(root, "notes.txt", "two\n"); // an unrelated edit that must stay out of the commit
    const merged = head();

    const message = hook();

    const short = git(root, "rev-parse", "--short=12", "HEAD").trim();
    assert.notEqual(head(), merged, message);
    assert.equal(git(root, "log", "-1", "--format=%s").trim(), "chore(skills): re-extract beta after merge");
    assert.deepEqual(committedFiles(), [BETA_AST]);
    assert.match(
      message,
      new RegExp(
        `committed the re-extracted \\.ast\\.json of beta as ${short} \\(chore\\(skills\\): re-extract beta after merge\\)`
      )
    );
    assert.deepEqual(status(), [" M notes.txt"], "the unrelated edit is still there, uncommitted");
  });

  it("is not run again on the next stop: nothing is left to commit", () => {
    git(root, "checkout", "-q", "-b", "side");
    betaChange(true);
    git(root, "checkout", "-q", "main");
    git(root, "merge", "-q", "--no-ff", "-m", "merge side", "side");
    hook();
    const after = head();

    const message = hook();

    assert.equal(head(), after);
    assert.equal(message, "", "nothing to say about a clean tree");
  });

  describe("when it commits nothing, the hook says why", () => {
    const skips: [string, () => void, RegExp][] = [
      ["a merge", () => conflictState("merge"), /a merge was in progress/],
      ["a cherry-pick", () => conflictState("cherry-pick"), /a cherry-pick was in progress/],
      ["a revert", () => conflictState("revert"), /a revert was in progress/],
      ["a rebase", () => conflictState("rebase"), /a rebase was in progress/],
      [
        "a squash merge waiting for its commit",
        () => {
          branchFromHead("side", "side.txt", "side\n");
          gitMay("merge", "--squash", "side");
        },
        /a squash merge was in progress/,
      ],
      ["a detached HEAD", () => git(root, "checkout", "-q", "--detach"), /HEAD is detached/],
    ];
    for (const [label, setup, reason] of skips) {
      it(`leaves the .ast.json uncommitted during ${label}, and does not commit anything`, () => {
        setup();
        betaChange(false);
        const before = head();

        const message = hook();

        assert.equal(head(), before, "HEAD did not move");
        assert.match(message, /the re-extracted \.ast\.json of beta is left uncommitted because /, message);
        assert.match(message, reason, message);
        assert.ok(
          status().some((l) => l.endsWith(BETA_AST)),
          `still modified: ${status().join(", ")}`
        );
      });
    }

    it("names CODE_GRAPH_AUTO_COMMIT=0 and commits nothing", () => {
      betaChange(true);
      const before = head();

      const message = hook({ CODE_GRAPH_AUTO_COMMIT: "0" });

      assert.equal(head(), before);
      assert.match(message, /left uncommitted because .*CODE_GRAPH_AUTO_COMMIT/, message);
      assert.ok(status().some((l) => l.endsWith(BETA_AST)));
    });

    it("names the local install and commits nothing", () => {
      cg(root, ["skills", "install-mode", "local"]);
      betaChange(true);
      const before = head();

      const message = hook();

      assert.equal(head(), before);
      assert.match(message, /left uncommitted because .*local/i, message);
    });

    it("does not commit an .ast.json that already had an uncommitted change before the refresh", () => {
      betaChange(true);
      writeRel(root, BETA_AST, "{}\n"); // the user's own edit, before the hook
      const before = head();

      const message = hook();

      assert.equal(head(), before);
      assert.match(message, /already had an uncommitted change before the refresh/, message);
      assert.ok(status().some((l) => l.endsWith(BETA_AST)));
    });

    it("does not commit an .ast.json whose removal is staged, and leaves the removal staged", () => {
      betaChange(true);
      git(root, "rm", "-q", "--cached", BETA_AST);
      const before = head();

      const message = hook();

      assert.equal(head(), before);
      assert.match(message, /its removal is staged/, message);
      assert.deepEqual(
        git(root, "diff", "--cached", "--name-only").split("\n").filter(Boolean),
        [BETA_AST],
        "the user's staged removal is untouched"
      );
    });

    it("reports a refused commit once, without retrying it or bypassing the hook", () => {
      betaChange(true);
      const counter = path.join(base, "refused.log");
      const preCommit = path.join(root, ".git", "hooks", "pre-commit");
      fs.writeFileSync(preCommit, `#!/bin/sh\necho refused >> "${counter}"\nexit 1\n`, { mode: 0o755 });
      const before = head();

      const message = hook();

      assert.equal(head(), before);
      assert.match(message, /left uncommitted because git commit failed \(exit 1\)/, message);
      assert.equal(fs.readFileSync(counter, "utf8").trim().split("\n").length, 1, "git ran the hook once");
    });
  });
});
