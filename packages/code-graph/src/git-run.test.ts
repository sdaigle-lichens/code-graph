// The one git runner (git-run.ts): the env scrub, the failure and timeout paths of a synchronous read, and the
// hook-path `gitText` that rides on it. Temp repos and a fake `git` on PATH; no module is mocked.

import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GIT_READ_TIMEOUT_MS, gitEnv, gitRead } from "./git-run.js";
import { gitText } from "./scribe/state-ignore.js";

const SCRUBBED = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] as const;
const saved: NodeJS.ProcessEnv = {};
for (const k of ["PATH", ...SCRUBBED]) saved[k] = process.env[k];

const tmps: string[] = [];

afterEach(() => {
  for (const k of ["PATH", ...SCRUBBED]) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  for (const t of tmps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

function freshTmp(): string {
  const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-git-run-")));
  tmps.push(t);
  return t;
}

function repo(name: string): string {
  const dir = path.join(freshTmp(), name);
  fs.mkdirSync(dir, { recursive: true });
  const run = (...a: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...a], {
      env: gitEnvWithout(),
      stdio: "ignore",
    });
  run("init", "-q");
  fs.writeFileSync(path.join(dir, `${name}.txt`), name);
  run("add", ".");
  run("commit", "-q", "-m", name);
  return dir;
}

/** The current environment with the repository pointers removed (the test's own git calls). */
function gitEnvWithout(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of SCRUBBED) delete env[k];
  return env;
}

/**
 * A PATH whose first entry holds an executable `git` with body `script`, the rest of PATH kept so `sleep` and
 * `sh` still resolve (a PATH of the bin dir alone makes the script fail at once, which would pass a timeout
 * test vacuously).
 */
function pathWithFakeGit(script: string): string {
  const bin = path.join(freshTmp(), "bin");
  fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, "git");
  fs.writeFileSync(exe, `#!/bin/sh\n${script}\n`);
  fs.chmodSync(exe, 0o755);
  return [bin, saved.PATH ?? ""].join(path.delimiter);
}

describe("gitEnv: the env scrub", () => {
  it("drops GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE and keeps everything else", () => {
    const input: NodeJS.ProcessEnv = {
      GIT_DIR: "/x/.git",
      GIT_WORK_TREE: "/x",
      GIT_INDEX_FILE: "/x/index",
      KEEP_ME: "1",
    };
    assert.deepEqual(gitEnv(input), { KEEP_ME: "1" });
  });

  it("returns a copy: the input object and process.env are left alone", () => {
    process.env.GIT_DIR = "/somewhere/.git";
    const input: NodeJS.ProcessEnv = { GIT_DIR: "/a", PATH: "/bin" };
    const out = gitEnv(input);
    assert.equal(out.GIT_DIR, undefined);
    assert.equal(input.GIT_DIR, "/a");
    assert.equal(process.env.GIT_DIR, "/somewhere/.git");
  });

  it("defaults to process.env", () => {
    process.env.GIT_WORK_TREE = "/elsewhere";
    process.env.CG_GITENV_PROBE = "yes";
    const out = gitEnv();
    assert.equal(out.GIT_WORK_TREE, undefined);
    assert.equal(out.CG_GITENV_PROBE, "yes");
    delete process.env.CG_GITENV_PROBE;
  });
});

describe("gitRead: a synchronous git read", () => {
  it("returns stdout unchanged (trailing newline kept)", () => {
    const dir = repo("plain");
    const head = gitRead(dir, ["rev-parse", "HEAD"]);
    assert.ok(head !== null);
    assert.match(head, /^[0-9a-f]{40}\n$/);
  });

  it("ignores an inherited GIT_DIR, reading the repository it was given", () => {
    const mine = repo("mine");
    const other = repo("other");
    const expected = gitRead(mine, ["rev-parse", "HEAD"]);
    process.env.GIT_DIR = path.join(other, ".git");
    process.env.GIT_INDEX_FILE = path.join(other, ".git", "index");
    assert.equal(gitRead(mine, ["rev-parse", "HEAD"]), expected);
    assert.equal(gitRead(mine, ["ls-files", "--error-unmatch", "other.txt"]), null);
  });

  it("returns null when the directory is not a repository", () => {
    const plain = path.join(freshTmp(), "not-a-repo");
    fs.mkdirSync(plain);
    assert.equal(gitRead(plain, ["rev-parse", "HEAD"]), null);
  });

  it("returns null when the directory does not exist", () => {
    const missing = path.join(freshTmp(), "missing");
    assert.equal(gitRead(missing, ["rev-parse", "HEAD"]), null);
  });

  it("returns null when git is not on PATH", () => {
    const empty = path.join(freshTmp(), "empty-bin");
    fs.mkdirSync(empty);
    process.env.PATH = empty;
    assert.equal(gitRead(freshTmp(), ["rev-parse", "HEAD"]), null);
  });

  it("returns null after the timeout instead of waiting for git", () => {
    process.env.PATH = pathWithFakeGit("exec sleep 5");
    const t0 = Date.now();
    assert.equal(gitRead(freshTmp(), ["status"], 200), null);
    assert.ok(Date.now() - t0 < 4000, "the read must give up at the timeout, not when git would finish");
  });

  it("defaults to GIT_READ_TIMEOUT_MS (10 s)", () => {
    assert.equal(GIT_READ_TIMEOUT_MS, 10_000);
  });
});

describe("gitText (state-ignore, the hook path's git read)", () => {
  it("reads the repository, not an inherited GIT_DIR", () => {
    const mine = repo("hookmine");
    const other = repo("hookother");
    const expected = execFileSync("git", ["-C", mine, "rev-parse", "HEAD"], { env: gitEnvWithout() }).toString();
    process.env.GIT_DIR = path.join(other, ".git");
    assert.equal(gitText(mine, ["rev-parse", "HEAD"]), expected);
  });

  it("returns null outside a repository", () => {
    const plain = path.join(freshTmp(), "hook-plain");
    fs.mkdirSync(plain);
    assert.equal(gitText(plain, ["rev-parse", "HEAD"]), null);
  });

  it("returns null when the read exceeds the hook-path timeout", () => {
    // A fake git that outlives the default timeout: it must be killed and read as failed (null), not as "" (a
    // clean exit with no output). The bound is the default timeout plus slack, well short of the 30 s sleep.
    process.env.PATH = pathWithFakeGit("exec sleep 30");
    const t0 = Date.now();
    assert.equal(gitText(freshTmp(), ["status"]), null);
    assert.ok(Date.now() - t0 < GIT_READ_TIMEOUT_MS + 5000, "the hook-path read is bounded by GIT_READ_TIMEOUT_MS");
  });
});
