// The update session's usage line and text in the run's report, through runUpdate (task 113): claude's JSON
// result gives tokens, cost and model; plain text or a missing figure says so and the run is not failed; a
// logged-out claude in JSON still ends as SKIPPED. Real git and the built CLI; only claude is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { type ClaudeRun, claimUpdateRun, runUpdate, UPDATE_REPORT_FILE } from "./update-run.js";
import {
  buildBehindProject,
  cleanEnv,
  DIST,
  makeBase,
  readRel,
  stagingFromPrompt,
  stageSkill,
  writeManifest,
} from "./update-fixture.js";

const DIR = ".claude/skills/alpha";

const SUCCESS = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Revised alpha.",
  total_cost_usd: 0.0123,
  modelUsage: {
    "model-a": { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 },
  },
});
const LOGGED_OUT = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: true,
  result: "Not logged in · Please run /login",
});

let base: string;
let root: string;

beforeEach(() => {
  base = makeBase("cg-usage-");
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** One hook-started run in which claude writes a revised alpha SKILL.md and prints `stdout`. */
async function runWith(stdout: string, code: number | null = 0, notStarted = false) {
  const stateDir = path.join(root, "scribe-output");
  const claim = claimUpdateRun(stateDir, {
    by: "hook",
    concepts: ["alpha"],
    now: Date.now(),
    interval: 0,
    keepLock: true,
  });
  assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
  const claude: ClaudeRun = async (args) => {
    const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
    stageSkill(staging, "alpha", readRel(root, `${DIR}/SKILL.md`) + "\nRevised.\n");
    writeManifest(staging, [{ id: "alpha", action: "revised" }]);
    return { code, stdout, stderr: "", notStarted };
  };
  await runUpdate(root, claim.token, ["alpha"], { claude, env: cleanEnv(), cliScript: DIST });
  return readRel(root, `scribe-output/${UPDATE_REPORT_FILE}`);
}

describe("the update session's usage and text in the run's report", () => {
  it("gives the session's tokens, cost and model as one line, and its text readably", async () => {
    const report = await runWith(SUCCESS);
    assert.match(report, /^- result: complete$/m, report);
    assert.ok(
      report.includes(
        "- update session usage: model model-a; tokens: input 10, output 20, cache read 30, cache write 40; cost $0.0123"
      ),
      report
    );
    assert.match(report, /Revised alpha\./);
    assert.doesNotMatch(report, /"type": "result"|"subtype"/);
  });

  it("says the usage is unavailable for plain text, and does not fail the run", async () => {
    const report = await runWith("done, revised alpha\n");
    assert.match(report, /^- result: complete$/m, report);
    assert.match(report, /^- update session usage: unavailable \(claude gave no token, cost or model figures\)$/m);
    assert.match(report, /done, revised alpha/);
  });

  it("says the usage is unavailable for a session stopped before it printed anything", async () => {
    const report = await runWith("", null);
    assert.match(report, /^- claude exit: none \(stopped before it ended\)$/m, report);
    assert.match(report, /^- update session usage: unavailable /m, report);
  });

  it("gives no usage line when claude was never started", async () => {
    const report = await runWith("", null, true);
    assert.match(report, /^- claude exit: did not start$/m, report);
    assert.doesNotMatch(report, /update session usage/);
  });

  it("a logged-out claude in JSON still ends the run as SKIPPED, changing nothing", async () => {
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const report = await runWith(LOGGED_OUT, 1);
    assert.match(report, /^- result: SKIPPED/m, report);
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
  });
});
