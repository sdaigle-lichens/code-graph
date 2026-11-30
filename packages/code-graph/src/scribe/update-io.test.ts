// The git reads and the report section that the 083 review left without tests:
// - `gitText` (state-ignore.ts): null when git fails, and null when it exceeds its 10 s timeout;
// - `runGit` (update-commit.ts, private): the output is decoded as UTF-8 across chunk boundaries, checked
//   through `snapshotBeforeRun(...).dirty`, which reads `git status -z` over more than 64 KB of output;
// - `finishSessionRun` (update-run.ts): a pending-renames section that cannot be built is written as
//   "The section could not be built: ...", and the report is still written.
// Real git in real temp repositories; the timeout uses a fake `git` on a PATH bin dir.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tryLoadConfig } from "../config.js";
import { gitText } from "./state-ignore.js";
import { snapshotBeforeRun } from "./update-commit.js";
import { finishSessionRun } from "./update-run.js";
import { PENDING_RENAMES_FILE } from "./pending-renames.js";
import { assertDist, buildBehindProject, cg, cleanEnv, git, makeBase } from "./update-fixture.js";

let base: string;
const savedPath = process.env.PATH;

beforeEach(() => {
  assertDist();
  base = makeBase("cg-io-");
});
afterEach(() => {
  process.env.PATH = savedPath;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("gitText: a git read that fails or hangs counts as failed", () => {
  it("returns the output of a git read that succeeds", () => {
    const root = buildBehindProject(base);
    const head = gitText(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
    assert.equal(typeof head, "string");
    assert.ok((head ?? "").trim().length > 0);
  });

  it("returns null outside a repository (git exits non-zero)", () => {
    const outside = path.join(base, "not-a-repo");
    fs.mkdirSync(outside);
    assert.equal(gitText(outside, ["rev-parse", "HEAD"]), null);
  });

  it("returns null when git runs past its timeout (a fake git that sleeps 30 s, about 10 s here)", () => {
    const bin = path.join(base, "bin");
    fs.mkdirSync(bin);
    // Absolute sleep: the shell's PATH is the bin dir alone, which holds no sleep.
    const sleep = fs.existsSync("/bin/sleep") ? "/bin/sleep" : "/usr/bin/sleep";
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\nexec ${sleep} 30\n`, { mode: 0o755 });
    process.env.PATH = bin;
    const started = Date.now();
    const out = gitText(base, ["status"]);
    const took = Date.now() - started;
    assert.equal(out, null);
    assert.ok(took >= 9_000, `returned before the timeout: ${took} ms`);
    assert.ok(took < 25_000, `did not stop at the timeout: ${took} ms`);
  });
});

describe("runGit: git output is decoded as UTF-8 across chunk boundaries", () => {
  it("snapshotBeforeRun sees every untracked non-ASCII name of more than 64 KB of git status output", async () => {
    const root = buildBehindProject(base);
    const config = tryLoadConfig(root);
    assert.ok(config, "the project has a config");
    // Each name is 60 two-byte characters plus a counter: about 130 bytes per status entry, 800 entries.
    const names: string[] = [];
    for (let i = 0; i < 800; i++) {
      const name = `${"é".repeat(60)}-${i}.txt`;
      names.push(name);
      fs.writeFileSync(path.join(root, name), "x");
    }
    const snap = await snapshotBeforeRun(config, cleanEnv());
    assert.ok(!("blocked" in snap), `the run was blocked: ${"blocked" in snap ? snap.blocked : ""}`);
    const dirty = new Set([...snap.dirty]);
    const missing = names.filter((n) => !dirty.has(n));
    assert.equal(missing.length, 0, `names not decoded: ${missing.slice(0, 3).join(", ")}`);
    const bytes = Buffer.byteLength(git(root, "status", "--porcelain", "-z", "--untracked-files=all"), "utf-8");
    assert.ok(bytes > 64 * 1024, `the status output was only ${bytes} bytes`);
  });
});

describe("finishSessionRun: a pending-renames section that cannot be built is said, and the report is written", () => {
  it("writes the 'could not be built' line into the report, and still finishes the run", () => {
    const root = buildBehindProject(base);
    // A record that cannot be read as a pending rename: the section throws (a missing score), so the
    // report must say so instead of dropping the section or the whole report.
    const stateDir = path.join(root, "scribe-output");
    fs.writeFileSync(
      path.join(stateDir, PENDING_RENAMES_FILE),
      JSON.stringify({ renames: [{ concept: "alpha", oldKey: "gone", oldName: "a", newKey: "new", newName: "b" }] })
    );
    const claim = cg(root, ["refresh-skills", "--claim-update", "--concepts", "alpha"], cleanEnv());
    assert.equal(claim.code, 0, claim.stderr);
    const finished = finishSessionRun(root);
    assert.equal(finished.finished, true);
    const line = finished.pending.find((l) => l.startsWith("The section could not be built:"));
    assert.ok(line, `no failure line in: ${JSON.stringify(finished.pending)}`);
    assert.match(line ?? "", /toFixed/);
    const report = fs.readFileSync(path.join(stateDir, "update-skills-report.md"), "utf-8");
    assert.ok(report.includes("## Ambiguous renames left for a person"), report);
    assert.ok(report.includes("The section could not be built:"), report);
  });
});
