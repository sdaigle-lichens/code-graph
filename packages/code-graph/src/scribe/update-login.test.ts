// A hook-started run whose claude is not logged in (task 090): the runner ends it as a skip, never an incomplete
// run, and the hook says so once per HEAD. Real temp git repos and the built CLI's project from buildBehindProject;
// only the claude process and the spawner are injected (no real claude).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  claudeNotLoggedIn,
  maybeStartUpdate,
  NOT_LOGGED_IN_LINE,
  runUpdate,
  UPDATE_REPORT_FILE,
  updateHookMessage,
  type ClaudeRun,
  type UpdateLaunch,
} from "./update-run.js";
import { noticesAllowed } from "./hook-notice.js";
import { LOCK_FILE } from "./skill-refresh.js";
import { assertDist, buildBehindProject, cleanEnv, DIST, git, makeBase, readRel, stateOf } from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const NOT_LOGGED_IN: ClaudeRun = async () => ({ code: 1, stdout: "Not logged in · Please run /login\n", stderr: "" });
const TOKEN = "sk-ant-oat01-secret-token-value";

let base: string;
let root: string;
let launches: UpdateLaunch[];

beforeEach(() => {
  assertDist();
  base = makeBase("cg-login-");
  root = buildBehindProject(base);
  launches = [];
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

async function stop(event: "Stop" | "SubagentStop" = "Stop", cwd: string = root) {
  const env = cleanEnv();
  const trigger = await maybeStartUpdate(cwd, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: event }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
    intervalMinutes: 0,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

/** Runs the launch the last stop started, with `claude` injected. */
async function runLaunch(claude: ClaudeRun, env: NodeJS.ProcessEnv = cleanEnv()): Promise<number | null> {
  const launch = launches[launches.length - 1] as UpdateLaunch;
  return runUpdate(root, launch.lockToken, launch.concepts, {
    claude,
    env,
    cliScript: DIST,
    selfStamp: async () => new Map(),
  });
}

const report = () => readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE));

describe("claudeNotLoggedIn", () => {
  it("matches a failed exit with the short not-logged-in output, on stdout or stderr", () => {
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: "Not logged in · Please run /login", stderr: "" }), true);
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: "", stderr: "error: not logged in" }), true);
  });
  it("never matches a zero exit, a missing CLI, other failures or a long session output", () => {
    assert.equal(claudeNotLoggedIn({ code: 0, stdout: "Not logged in", stderr: "" }), false);
    assert.equal(claudeNotLoggedIn({ code: null, stdout: "", stderr: "spawn claude ENOENT" }), false);
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: "", stderr: "rate limited" }), false);
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: "Not logged in\n" + "x".repeat(600), stderr: "" }), false);
  });
});

describe("a hook-started run whose claude is not logged in", () => {
  it("ends as a skip: nothing changed, no staging, lock released, no incomplete report or follow-up", async () => {
    const alphaBefore = readRel(root, ALPHA_REL);
    const headBefore = git(root, "rev-parse", "HEAD");
    assert.equal((await stop()).trigger.started, true);
    const code = await runLaunch(NOT_LOGGED_IN, cleanEnv({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN }));
    assert.equal(code, 1);

    const state = stateOf(root);
    assert.equal(state?.skipped, "not-logged-in");
    assert.equal(state?.complete, undefined, "neither complete nor incomplete");
    assert.equal(state?.refused, undefined);
    assert.equal(typeof state?.finishedAt, "number");

    const text = report();
    assert.match(text, /- result: SKIPPED/);
    assert.match(text, /## Skipped/);
    assert.doesNotMatch(text, /INCOMPLETE|## To finish|## Session report|uncommitted/);
    assert.ok(!text.includes(TOKEN));

    assert.equal(readRel(root, ALPHA_REL), alphaBefore, "no SKILL.md stamped or rewritten");
    assert.equal(git(root, "rev-parse", "HEAD"), headBefore, "nothing committed");
    assert.equal(fs.existsSync(path.join(root, "scribe-output", "update-staging")), false);
    assert.equal(fs.existsSync(path.join(root, "scribe-output", LOCK_FILE)), false, "lock released");
    assert.equal(fs.existsSync(path.join(root, "scribe-output", ".update-skills.head")), false);
  });

  it("the next run is not blocked by the lock or by an unfinished state", async () => {
    await stop();
    await runLaunch(NOT_LOGGED_IN);
    const next = await stop();
    assert.equal(next.trigger.started, true, next.trigger.reason);
  });

  it("is said once per HEAD, never at a SubagentStop, and again once HEAD moves", async () => {
    await stop();
    await runLaunch(NOT_LOGGED_IN);

    const sub = await stop("SubagentStop");
    assert.ok(!(sub.message ?? "").includes(NOT_LOGGED_IN_LINE), "a stop nobody answers says nothing");
    await runLaunch(NOT_LOGGED_IN); // the SubagentStop's own run (it still starts one)

    const first = await stop();
    const item = `  • ${NOT_LOGGED_IN_LINE}`;
    assert.ok((first.message ?? "").split("\n").includes(item), first.message ?? "no message");
    assert.match(NOT_LOGGED_IN_LINE, /setup-token/);
    assert.match(NOT_LOGGED_IN_LINE, /CODE_GRAPH_AUTO_UPDATE=0/);
    await runLaunch(NOT_LOGGED_IN);

    const second = await stop();
    assert.ok(!(second.message ?? "").includes(NOT_LOGGED_IN_LINE), "same HEAD: not said again");
    await runLaunch(NOT_LOGGED_IN);

    fs.writeFileSync(path.join(root, "notes.txt"), "x\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "move HEAD");
    const third = await stop();
    assert.ok((third.message ?? "").split("\n").includes(item), "a new HEAD says it again");
  });
});

describe("what is unchanged", () => {
  it("a different failure of claude is still an incomplete run, not a skip", async () => {
    await stop();
    await runLaunch(async () => ({ code: 1, stdout: "", stderr: "rate limited" }));
    assert.equal(stateOf(root)?.skipped, undefined);
    assert.equal(stateOf(root)?.complete, false);
    assert.match(report(), /INCOMPLETE/);
  });

  it("a session that exits 0 is judged by its install, whatever its text says", async () => {
    await stop();
    await runLaunch(async () => ({ code: 0, stdout: "Not logged in", stderr: "" }));
    assert.equal(stateOf(root)?.skipped, undefined);
    assert.equal(stateOf(root)?.complete, false, "no manifest staged: incomplete, as before");
  });

  it("a missing claude CLI starts nothing, as before", async () => {
    const env = cleanEnv();
    const trigger = await maybeStartUpdate(root, {
      env,
      claudeAvailable: () => false,
      spawn: (l) => launches.push(l) as unknown as void,
      cliScript: DIST,
    });
    assert.equal(trigger.started, false);
    assert.equal(trigger.reason, "no claude CLI on PATH");
    assert.equal(launches.length, 0);
  });

  it("a linked worktree starts nothing and records nothing, as before", async () => {
    const worktree = path.join(base, "repo-task");
    git(root, "worktree", "add", "-q", "-b", "task-1", worktree);
    const { trigger, message } = await stop("Stop", worktree);
    assert.equal(trigger.started, false);
    assert.equal(trigger.reason, "a linked git worktree");
    assert.equal(message, null);
    assert.equal(launches.length, 0);
  });
});
