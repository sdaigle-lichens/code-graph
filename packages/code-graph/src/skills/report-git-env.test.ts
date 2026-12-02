// The status report's git calls go through the shared runner (git-run.ts): an inherited GIT_DIR (a git
// hook running us) must not point `git -C <project>` at another repository.

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { headSha, trackedByGit } from "./report.js";

const savedGitDir = process.env.GIT_DIR;
let tmp = "";

afterEach(() => {
  if (savedGitDir === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = savedGitDir;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function repo(name: string): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const run = (...a: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], {
      env: { ...process.env, GIT_DIR: undefined },
      stdio: "ignore",
    });
  run("init", "-q");
  fs.writeFileSync(path.join(dir, `${name}.txt`), name);
  run("add", ".");
  run("commit", "-q", "-m", name);
  return dir;
}

describe("status report git calls ignore an inherited GIT_DIR", () => {
  it("reads the project's own repository, not the one GIT_DIR names", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-report-gitenv-"));
    const mine = repo("mine");
    const other = repo("other");
    const expected = execFileSync("git", ["-C", mine, "rev-parse", "HEAD"], {
      env: { ...process.env, GIT_DIR: undefined },
    })
      .toString()
      .trim();
    process.env.GIT_DIR = path.join(other, ".git");
    assert.equal(headSha(mine), expected);
    assert.equal(trackedByGit(mine, "mine.txt"), true);
    assert.equal(trackedByGit(mine, "other.txt"), false);
  });
});
