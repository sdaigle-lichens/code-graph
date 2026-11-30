// The `node` the unattended run types (update-run.ts `nodeOnPath`, `nodeWord`, `unattendedCommand`): plain
// `node <script>` when the `node` a shell would run from the session's PATH is the runner's binary (real
// paths compared), the absolute execPath otherwise. Also: the text the run names matches one of its
// `--allowedTools` Bash rules. Real files in a temp dir; no session and no spawn (the run is in
// update-command-form.test.ts).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nodeOnPath, nodeWord, unattendedAllowedTools, unattendedCommand } from "./update-run.js";
import { DIST, makeBase } from "./update-fixture.js";

const RUNNER = process.execPath;
let base: string;

beforeEach(() => {
  base = makeBase("cg-node-cmd-");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A directory under the test's base holding `node` as `make` writes it. */
function dirWith(name: string, make: (file: string) => void): string {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  make(path.join(dir, "node"));
  return dir;
}
const linkTo = (target: string) => (file: string) => fs.symlinkSync(target, file);
/** An executable `node` that is not the runner's binary: a different file with a different real path. */
const fakeNode = (file: string) => fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const real = (p: string) => fs.realpathSync(p);
const pathOf = (...dirs: string[]) => dirs.join(path.delimiter);

describe("nodeOnPath: the node a shell started with this PATH would run", () => {
  it("returns the first executable node in PATH order", () => {
    const a = dirWith("a", linkTo(RUNNER));
    const b = dirWith("b", fakeNode);
    assert.equal(nodeOnPath({ PATH: pathOf(a, b) }), path.join(a, "node"));
    assert.equal(nodeOnPath({ PATH: pathOf(b, a) }), path.join(b, "node"));
  });

  it("skips a node that is not executable and a directory named node, as a shell does", () => {
    const notExec = dirWith("notexec", (f) => fs.writeFileSync(f, "x", { mode: 0o644 }));
    const isDir = path.join(base, "isdir");
    fs.mkdirSync(path.join(isDir, "node"), { recursive: true });
    const good = dirWith("good", fakeNode);
    assert.equal(nodeOnPath({ PATH: pathOf(notExec, isDir, good) }), path.join(good, "node"));
  });

  it("takes a relative PATH entry from the directory the shell starts in", () => {
    const cwd = path.join(base, "project");
    fs.mkdirSync(path.join(cwd, "rel"), { recursive: true });
    fs.symlinkSync(RUNNER, path.join(cwd, "rel", "node"));
    assert.equal(nodeOnPath({ PATH: "rel" }, cwd), path.join(cwd, "rel", "node"));
  });

  it("returns null when there is no node on PATH: unset PATH, an empty directory, only missing directories", () => {
    const empty = path.join(base, "empty");
    fs.mkdirSync(empty);
    assert.equal(nodeOnPath({}, base), null);
    assert.equal(nodeOnPath({ PATH: empty }, base), null);
    assert.equal(nodeOnPath({ PATH: path.join(base, "missing") }, base), null);
  });
});

describe("nodeWord / unattendedCommand: the form the run types, and why", () => {
  it("same binary: plain node, the real script path after it", () => {
    const a = dirWith("same", linkTo(RUNNER));
    const ctx = { env: { PATH: a }, cwd: base };
    const w = nodeWord(ctx);
    assert.equal(w.word, "node");
    assert.match(w.why, /^plain node: node on PATH \(.+\) is the runner's binary$/);
    assert.equal(unattendedCommand(DIST, ctx), `node ${real(DIST)}`);
  });

  it("symlinked node (a chain of links to the runner's binary): still plain node", () => {
    const inner = dirWith("inner", linkTo(RUNNER));
    const outer = dirWith("outer", linkTo(path.join(inner, "node")));
    const ctx = { env: { PATH: outer }, cwd: base };
    assert.equal(nodeWord(ctx).word, "node");
    assert.equal(unattendedCommand(DIST, ctx), `node ${real(DIST)}`);
  });

  it("a different node on PATH: the absolute runner binary, and the why names both", () => {
    const other = dirWith("other", fakeNode);
    const ctx = { env: { PATH: other }, cwd: base };
    const w = nodeWord(ctx);
    assert.notEqual(w.word, "node");
    assert.equal(w.word.replace(/["']/g, ""), RUNNER);
    assert.match(w.why, /^absolute path: node on PATH is a different binary: .+ is not the runner's /);
    assert.equal(unattendedCommand(DIST, ctx), `${w.word} ${real(DIST)}`);
  });

  it("no node on PATH: the absolute runner binary, and the why says so", () => {
    const empty = path.join(base, "none");
    fs.mkdirSync(empty);
    const ctx = { env: { PATH: empty }, cwd: base };
    const w = nodeWord(ctx);
    assert.equal(w.word.replace(/["']/g, ""), RUNNER);
    assert.equal(w.why, "absolute path: no node on PATH");
    assert.equal(unattendedCommand(DIST, ctx), `${w.word} ${real(DIST)}`);
  });

  it("a script path given through a symlink is named by its real path", () => {
    const link = path.join(base, "cli-link.js");
    fs.symlinkSync(DIST, link);
    const a = dirWith("linkscript", linkTo(RUNNER));
    assert.equal(unattendedCommand(link, { env: { PATH: a }, cwd: base }), `node ${real(DIST)}`);
  });
});

describe("the chosen command matches one of the run's --allowedTools Bash rules", () => {
  const stagingDir = () => path.join(base, "scribe-output", "update-staging");
  const bashRules = (cliScript: string) =>
    unattendedAllowedTools(cliScript, { stagingDir: stagingDir(), configRoot: base }).filter((t) =>
      t.startsWith("Bash(")
    );
  /** A `Bash(<prefix>:*)` rule admits the command that is the prefix, or starts with it and a space. */
  const admits = (rule: string, command: string) => {
    const prefix = rule.slice("Bash(".length, -":*)".length);
    return command === prefix || command.startsWith(prefix + " ");
  };

  it("plain node <real script> is admitted", () => {
    const a = dirWith("rule-plain", linkTo(RUNNER));
    const cmd = unattendedCommand(DIST, { env: { PATH: a }, cwd: base });
    assert.ok(
      bashRules(DIST).some((r) => admits(r, cmd)),
      `no rule admits "${cmd}"`
    );
  });

  it("the absolute execPath form is admitted (no node on PATH, or a different one)", () => {
    const empty = path.join(base, "rule-none");
    fs.mkdirSync(empty);
    const cmd = unattendedCommand(DIST, { env: { PATH: empty }, cwd: base });
    assert.ok(cmd.replace(/["']/g, "").startsWith(RUNNER + " "), `command does not start with the runner: ${cmd}`);
    assert.ok(
      bashRules(DIST).some((r) => admits(r, cmd)),
      `no rule admits "${cmd}"`
    );
  });

  it("a symlinked script path: the real path the command names is admitted too", () => {
    const link = path.join(base, "cli-link.js");
    fs.symlinkSync(DIST, link);
    const a = dirWith("rule-link", linkTo(RUNNER));
    const cmd = unattendedCommand(link, { env: { PATH: a }, cwd: base });
    assert.ok(
      bashRules(link).some((r) => admits(r, cmd)),
      `no rule admits "${cmd}"`
    );
  });

  it("the rules still do not admit another script or a bare node", () => {
    const other = path.join(base, "evil.cjs");
    fs.writeFileSync(other, "");
    assert.equal(
      bashRules(DIST).some((r) => admits(r, `node ${other}`)),
      false
    );
    assert.equal(
      bashRules(DIST).some((r) => admits(r, `${RUNNER} ${other}`)),
      false
    );
    assert.equal(bashRules(DIST).includes("Bash(node:*)"), false);
  });
});
