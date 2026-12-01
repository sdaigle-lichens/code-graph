// Task 090, the cases the not-logged-in skip must leave alone and what it must never leak: a logged-in
// session still installs (not a skip), a token in the environment reaches neither the state, the report nor
// the hook message, and the skip path reads no credential file. Injected claude only (no real claude).

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  maybeStartUpdate,
  NOT_LOGGED_IN_LINE,
  runUpdate,
  UPDATE_REPORT_FILE,
  updateHookMessage,
  type ClaudeRun,
  type UpdateLaunch,
} from "./update-run.js";
import { noticesAllowed } from "./hook-notice.js";
import {
  assertDist,
  buildBehindProject,
  cleanEnv,
  DIST,
  git,
  makeBase,
  PKG,
  readRel,
  stateOf,
} from "./update-fixture.js";
import { REVISED, session, stageRevisedAlpha } from "./update-commit-fixture.js";

const TOKEN = "sk-ant-oat01-secret-token-value";
const NOT_LOGGED_IN: ClaudeRun = async () => ({ code: 1, stdout: "Not logged in · Please run /login\n", stderr: "" });

let base: string;
let root: string;
let launches: UpdateLaunch[];

beforeEach(() => {
  assertDist();
  base = makeBase("cg-login-session-");
  root = buildBehindProject(base);
  launches = [];
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

async function stop(env: NodeJS.ProcessEnv = cleanEnv()) {
  const trigger = await maybeStartUpdate(root, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: "Stop" }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
    intervalMinutes: 0,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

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

describe("a hook-started run whose claude is logged in", () => {
  it("is not a skip: the staged revision is installed and the report carries the session output", async () => {
    assert.equal((await stop()).trigger.started, true);
    const headBefore = git(root, "rev-parse", "HEAD");
    await runLaunch(
      session((staging) => stageRevisedAlpha(staging)),
      cleanEnv()
    );

    const state = stateOf(root);
    assert.equal(state?.skipped, undefined, "a logged-in run is never a skip");
    assert.equal(state?.complete, true, "the install completes as before");
    assert.match(report(), /- result: complete/);
    assert.doesNotMatch(report(), /SKIPPED|## Skipped/);
    assert.match(report(), /## Session report/);
    assert.match(report(), /session output/);
    assert.match(readRel(root, ".claude/skills/alpha/SKILL.md"), /before any discount/, "the draft was installed");
    assert.notEqual(git(root, "rev-parse", "HEAD"), headBefore, "a complete run may commit, as before");
  });

  it("is not announced as a skip on the next stop", async () => {
    await stop();
    await runLaunch(
      session((staging) => stageRevisedAlpha(staging)),
      cleanEnv()
    );
    const next = await stop();
    assert.ok(!(next.message ?? "").includes(NOT_LOGGED_IN_LINE), "no skip line for a logged-in run");
  });
});

describe("a token in the environment never reaches a record or a message", () => {
  it("is absent from the state, the report and the hook message of a skipped run", async () => {
    const env = cleanEnv({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: TOKEN });
    await stop(env);
    await runLaunch(NOT_LOGGED_IN, env);

    assert.ok(!JSON.stringify(stateOf(root)).includes(TOKEN), "the state file");
    assert.ok(!report().includes(TOKEN), "the report");
    const again = await stop(env);
    assert.ok(!(again.message ?? "").includes(TOKEN), "the hook message");
  });
});

describe("the skip line", () => {
  it("is one line naming the cause and the three fixes", () => {
    assert.equal(NOT_LOGGED_IN_LINE.includes("\n"), false, "a single line");
    assert.match(NOT_LOGGED_IN_LINE, /not logged in/);
    assert.match(NOT_LOGGED_IN_LINE, /Log in/);
    assert.match(NOT_LOGGED_IN_LINE, /claude setup-token/);
    assert.match(NOT_LOGGED_IN_LINE, /CODE_GRAPH_AUTO_UPDATE=0/);
  });
});

describe("the skip path reads no credential file", () => {
  it("the update-run and notice modules never name ~/.claude.json or .credentials.json", () => {
    const srcDir = path.join(PKG, "src", "scribe");
    for (const file of ["update-run.ts", "hook-notice.ts", "state-ignore.ts", "update-staging.ts"]) {
      const text = fs.readFileSync(path.join(srcDir, file), "utf8");
      assert.doesNotMatch(text, /\.credentials\.json|\.claude\.json/, file);
    }
  });
});
