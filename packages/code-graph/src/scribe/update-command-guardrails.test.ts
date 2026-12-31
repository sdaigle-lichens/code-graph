// A guardrails-style PreToolUse check, mirrored inline (no dependency on the maestro repo), run over the
// command the unattended session is told to type. The mirror denies a command-position program given by an
// absolute path outside the project and the standard roots (project, os.tmpdir, /tmp, ~/.claude), exempts
// system binaries, and looks through the wrappers env / exec / command / time / nohup / xargs. Only the
// program is checked: the script argument is the run's own file and is out of this check's scope.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { nodeOnPath, unattendedCommand } from "./update-run.js";
import { DIST, makeBase } from "./update-fixture.js";

const RUNNER = process.execPath;
const SYSTEM_BIN = ["/usr/bin/", "/bin/", "/usr/sbin/", "/sbin/", "/usr/local/bin/"];
const WRAPPERS = new Set(["env", "exec", "command", "time", "nohup", "xargs"]);

/** Splits a command into words, honouring single and double quotes (no shell expansion). */
function words(command: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  for (const m of command.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** The mirror: returns the reason to deny, or null when the command passes. */
function guardrailDeny(command: string, project: string): string | null {
  const roots = [project, os.tmpdir(), "/tmp", path.join(os.homedir(), ".claude")].map((r) => path.resolve(r));
  const inside = (p: string) => roots.some((r) => p === r || p.startsWith(r + path.sep));
  let ws = words(command);
  while (ws.length > 0 && WRAPPERS.has(path.basename(ws[0]))) ws = ws.slice(1).filter((w) => !w.includes("="));
  const program = ws[0];
  if (!program || !path.isAbsolute(program)) return null;
  if (SYSTEM_BIN.some((d) => program.startsWith(d))) return null;
  return inside(program) ? null : `absolute program outside the project and roots: ${program}`;
}

let base: string;
beforeEach(() => {
  base = makeBase("cg-guard-");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("guardrails mirror: the mirror itself", () => {
  it("denies an absolute program outside the roots and passes a bare name", () => {
    assert.match(guardrailDeny("/opt/elsewhere/node x.js", base) ?? "", /absolute program outside/);
    assert.equal(guardrailDeny("node x.js", base), null);
  });

  it("looks through wrappers before judging the program", () => {
    assert.match(guardrailDeny("env FOO=1 /opt/elsewhere/node x.js", base) ?? "", /outside/);
    assert.equal(guardrailDeny("env FOO=1 node x.js", base), null);
  });
});

describe("the command the run types passes the guardrails-style check", () => {
  it("same binary: plain node <real script> passes", () => {
    const dir = path.join(base, "same");
    fs.mkdirSync(dir);
    fs.symlinkSync(RUNNER, path.join(dir, "node"));
    const cmd = unattendedCommand(DIST, { env: { PATH: dir }, cwd: base });
    assert.equal(cmd, `node ${fs.realpathSync(DIST)}`);
    assert.equal(guardrailDeny(cmd, base), null);
  });

  it("a symlinked node resolving to the runner's binary passes", () => {
    const dir = path.join(base, "link");
    fs.mkdirSync(dir);
    fs.symlinkSync(RUNNER, path.join(dir, "node"));
    const cmd = unattendedCommand(DIST, { env: { PATH: dir }, cwd: base });
    assert.equal(guardrailDeny(cmd, base), null);
  });

  it("a different node on PATH: the absolute form is what the mirror denies (the known limit, stated not hidden)", () => {
    const dir = path.join(base, "other");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const cmd = unattendedCommand(DIST, { env: { PATH: dir }, cwd: base });
    assert.notEqual(cmd.startsWith("node "), true);
    // A runner under the home directory's nvm tree is outside these roots, so the mirror denies the
    // absolute form. The report names it; the run does not pretend the form is plain. A runner in a
    // system bin folder (a container image's node) is exempt in the mirror, so that form is allowed.
    const denied = guardrailDeny(cmd, base);
    if (SYSTEM_BIN.some((dir) => RUNNER.startsWith(dir))) {
      assert.equal(denied, null);
    } else if (!RUNNER.startsWith(os.tmpdir()) && !RUNNER.startsWith(path.join(os.homedir(), ".claude"))) {
      assert.ok(denied !== null, `expected the mirror to deny ${cmd}`);
    }
  });

  it("no node on PATH: the absolute form is the only one the run can name", () => {
    const empty = path.join(base, "none");
    fs.mkdirSync(empty);
    assert.equal(nodeOnPath({ PATH: empty }, base), null);
    const cmd = unattendedCommand(DIST, { env: { PATH: empty }, cwd: base });
    assert.ok(cmd.replace(/["']/g, "").startsWith(RUNNER + " "));
  });
});
