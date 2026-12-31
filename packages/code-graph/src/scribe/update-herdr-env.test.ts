// No HERDR_* variable of the terminal reaches an unattended session: herdr links a pane to a Claude session
// through them, and an update session hijacked the manager's pane link. Covers the detached runner the hook
// starts, the update session and the cleanup session (hook-started, `--run-update` by hand, `--cleanup-only`).
// Everything else (PATH, HOME, a login variable, CODE_GRAPH_*) must arrive unchanged.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import { claimUpdateRun, spawnDetachedRunner, withoutHerdrEnv } from "./update-run.js";
import {
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  PKG,
  git,
  readRel,
  waitFor,
  writeRel,
} from "./update-fixture.js";

const BETA = ".claude/skills/beta/SKILL.md";
const HERDR = { HERDR_PANE_ID: "w1:p1F", HERDR_WORKSPACE_ID: "w1", HERDR_ENV: "1", HERDR_FUTURE_THING: "x" };
const KEPT = {
  CLAUDE_CODE_OAUTH_TOKEN: "dummy-login-token",
  CODE_GRAPH_FUTURE_SETTING: "keep-me",
  CODE_GRAPH_UPDATE_INTERVAL_MINUTES: "5",
};

let base: string;
let dumps: string;

before(assertDist);
beforeEach(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "cg-herdr-"));
  dumps = path.join(base, "dumps");
  fs.mkdirSync(dumps);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A fake `claude` first on PATH that writes its environment to one file per call. */
function envDumpingClaude(): NodeJS.ProcessEnv {
  const bin = path.join(base, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const script = path.join(bin, "claude");
  fs.writeFileSync(script, `#!/bin/sh\nenv > '${dumps}'/claude.$$\necho fake claude\nexit 0\n`);
  fs.chmodSync(script, 0o755);
  return { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
}

/** Every environment a fake session or runner dumped, as name -> value maps. */
function dumped(): Record<string, string>[] {
  return fs.readdirSync(dumps).map((f) =>
    Object.fromEntries(
      fs
        .readFileSync(path.join(dumps, f), "utf8")
        .split("\n")
        .filter((l) => l.includes("="))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
    )
  );
}

function assertStripped(envs: Record<string, string>[], expectPath: string): void {
  assert.ok(envs.length > 0, "something was started");
  for (const e of envs) {
    assert.deepEqual(
      Object.keys(e).filter((k) => k.startsWith("HERDR_")),
      [],
      "no HERDR_* variable"
    );
    for (const [k, v] of Object.entries(KEPT)) assert.equal(e[k], v, k);
    assert.equal(e.PATH, expectPath, "PATH unchanged");
    assert.equal(e.HOME, process.env.HOME, "HOME unchanged");
  }
}

describe("withoutHerdrEnv", () => {
  it("drops every HERDR_ name by prefix, keeps the rest and leaves its input alone", () => {
    const input = { ...HERDR, PATH: "/bin", HOME: "/h", CODE_GRAPH_X: "1", NOT_HERDR_X: "2", herdr_lower: "3" };
    const out = withoutHerdrEnv(input);
    assert.deepEqual(out, { PATH: "/bin", HOME: "/h", CODE_GRAPH_X: "1", NOT_HERDR_X: "2", herdr_lower: "3" });
    assert.equal(input.HERDR_FUTURE_THING, "x", "the input is not modified");
  });
});

describe("the detached runner the hook starts", () => {
  it("gets no HERDR_* variable, keeps the others, and the parent's environment keeps its own", async () => {
    // A stand-in runner script: spawnDetachedRunner starts `node <cliScript> ...`.
    const script = path.join(base, "fake-runner.mjs");
    fs.writeFileSync(
      script,
      `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(dumps)} + "/runner", Object.entries(process.env).map(([k, v]) => k + "=" + v).join("\\n"));\n`
    );
    const saved = { ...process.env };
    Object.assign(process.env, HERDR, KEPT);
    try {
      // cwd is the package dir: the test runner's own execArgv (tsx) must resolve from there.
      spawnDetachedRunner({ root: PKG, cliScript: script, lockToken: "t", concepts: ["alpha"], cleanupOnly: false });
      await waitFor(() => fs.existsSync(path.join(dumps, "runner")) && dumped().length > 0, 30_000);
      assertStripped(dumped(), process.env.PATH ?? "");
      for (const [k, v] of Object.entries(HERDR)) assert.equal(process.env[k], v, `parent keeps ${k}`);
    } finally {
      for (const k of Object.keys({ ...HERDR, ...KEPT })) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe("the sessions of a run (real CLI, fake claude that dumps its environment)", () => {
  it("a hook-started run: runner and update session get no HERDR_*", async () => {
    const root = buildBehindProject(base);
    const pathEnv = envDumpingClaude();
    const env = cleanEnv({ ...pathEnv, ...HERDR, ...KEPT });
    const r = cg(root, ["refresh-skills", "--hook"], env);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Updating 1 skill whose code changed/);
    await waitFor(() => dumped().length > 0, 90_000);
    assertStripped(dumped(), pathEnv.PATH as string);
    // The hook process held HERDR_* itself (the env handed to cg); only its children are stripped.
    assert.equal(env.HERDR_PANE_ID, "w1:p1F");
  });

  it("a run started by hand with --run-update: the update session gets no HERDR_*", () => {
    const root = buildBehindProject(base);
    const pathEnv = envDumpingClaude();
    const env = cleanEnv({ ...pathEnv, ...HERDR, ...KEPT });
    const claim = claimUpdateRun(path.join(root, "scribe-output"), {
      by: "hook",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.ok(claim.claimed);
    const r = cg(root, ["refresh-skills", "--run-update", claim.token, "--concepts", "alpha"], env);
    assert.ok(r.code === 0 || r.code === 1, r.stderr);
    assertStripped(dumped(), pathEnv.PATH as string);
  });

  it("--run-update --cleanup-only: the cleanup session gets no HERDR_*", () => {
    const root = buildBehindProject(base);
    const grown =
      readRel(root, BETA) + "\n" + "A sentence that repeats what the code already says, once more.\n".repeat(400);
    writeRel(root, BETA, grown);
    git(root, "add", BETA);
    git(root, "commit", "-q", "-m", "beta: a much longer skill");
    const pathEnv = envDumpingClaude();
    const env = cleanEnv({ ...pathEnv, ...HERDR, ...KEPT });
    const claim = claimUpdateRun(path.join(root, "scribe-output"), {
      by: "hook",
      concepts: ["beta"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
      cleanupOnly: true,
    });
    assert.ok(claim.claimed);
    const r = cg(root, ["refresh-skills", "--run-update", claim.token, "--cleanup-only", "--concepts", "beta"], env);
    assert.ok(r.code === 0 || r.code === 1, r.stderr);
    assert.ok(dumped().length > 0, "the cleanup session ran: " + r.stdout + r.stderr);
    assertStripped(dumped(), pathEnv.PATH as string);
  });
});

// Criterion-derived checks (not from the implementer hints): the whole environment of the session, not a sample,
// and invented HERDR_ names of any shape, through the real hook trigger and the by-hand cleanup run.
const SETTINGS = {
  CODE_GRAPH_OTHER_SETTING: "keep",
  MY_HERDR_NOTE: "kept-not-a-prefix",
  HERDR_EMPTY: "",
  HERDR_SOCKET_PATH_V2: "/tmp/herdr.sock",
  HERDR_: "bare-prefix",
};
// Set by the runner itself (or by the shell that starts the fake session); not part of "unchanged".
const RUNNER_SET = ["CODE_GRAPH_UNATTENDED", "CODE_GRAPH_UNATTENDED_ROOT", "CODE_GRAPH_AST_STAGING_DIR"];
const SHELL_SET = ["PWD", "OLDPWD", "SHLVL", "_"];

function assertWholeEnvArrives(parent: NodeJS.ProcessEnv, envs: Record<string, string>[]): void {
  assert.ok(envs.length > 0, "a session ran");
  for (const e of envs) {
    assert.deepEqual(
      Object.keys(e).filter((k) => k.startsWith("HERDR_")),
      [],
      "no HERDR_* name in the session"
    );
    assert.equal(e.MY_HERDR_NOTE, "kept-not-a-prefix", "a name that only contains HERDR_ is kept");
    for (const [k, v] of Object.entries(parent)) {
      if (v === undefined || k.startsWith("HERDR_") || RUNNER_SET.includes(k) || SHELL_SET.includes(k)) continue;
      assert.equal(e[k], v, k + " arrives unchanged");
    }
  }
}

describe("criterion checks: whole environment and invented names", () => {
  it("hook-started run: every other variable of the hook's environment arrives unchanged, no HERDR_* name does", async () => {
    const root = buildBehindProject(base);
    const pathEnv = envDumpingClaude();
    const env = cleanEnv({ ...pathEnv, ...HERDR, ...KEPT, ...SETTINGS });
    const r = cg(root, ["refresh-skills", "--hook"], env);
    assert.equal(r.code, 0, r.stderr);
    await waitFor(() => dumped().length > 0, 90_000);
    assertWholeEnvArrives(env, dumped());
  });

  it("--run-update --cleanup-only by hand: every other variable arrives unchanged, no HERDR_* name does", () => {
    const root = buildBehindProject(base);
    const grown =
      readRel(root, BETA) + "\n" + "A sentence that repeats what the code already says, once more.\n".repeat(400);
    writeRel(root, BETA, grown);
    git(root, "add", BETA);
    git(root, "commit", "-q", "-m", "beta: a much longer skill");
    const pathEnv = envDumpingClaude();
    const env = cleanEnv({ ...pathEnv, ...HERDR, ...KEPT, ...SETTINGS });
    const claim = claimUpdateRun(path.join(root, "scribe-output"), {
      by: "hook",
      concepts: ["beta"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
      cleanupOnly: true,
    });
    assert.ok(claim.claimed);
    const r = cg(root, ["refresh-skills", "--run-update", claim.token, "--cleanup-only", "--concepts", "beta"], env);
    assert.ok(r.code === 0 || r.code === 1, r.stderr);
    assertWholeEnvArrives(env, dumped());
  });
});
