// A concept held back because a branch checked out in another worktree changes it: what the hook says when
// that leaves no run to start, and what the runner's install does with a draft the session staged for it
// anyway. Real temp git repos with a real `git worktree add`, the built CLI (dist/cli.js) and a project
// from buildBehindProject; only the claude process and the spawner are injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  maybeStartUpdate,
  runUpdate,
  UPDATE_REPORT_FILE,
  updateHookMessage,
  type ClaudeRun,
  type UpdateLaunch,
} from "./update-run.js";
import { noticesAllowed } from "./hook-notice.js";
import {
  ALPHA_SKILL,
  assertDist,
  BETA_SKILL,
  BETA_SRC,
  buildBehindProject,
  cleanEnv,
  DIST,
  git,
  makeBase,
  readRel,
  stagingFromPrompt,
  stageSkill,
  stateOf,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const BETA_REL = ".claude/skills/beta/SKILL.md";
const ALPHA_HELD = "alpha held back: task-1 (../repo-task) changes it";

let base: string;
let root: string;
let launches: UpdateLaunch[];

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

beforeEach(() => {
  assertDist();
  base = makeBase("cg-holdback-");
  root = buildBehindProject(base);
  launches = [];
  const worktree = path.join(base, "repo-task");
  git(root, "worktree", "add", "-q", "-b", "task-1", worktree);
  writeRel(worktree, "src/alpha/task.ts", "export const fromTask = 1;\n");
  commitAll(worktree, "task: alpha");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** One stop through the real trigger (real behind list, HEAD and worktree check), as the hook calls it. */
async function stop(event: "Stop" | "SubagentStop" = "Stop") {
  const env = cleanEnv();
  const trigger = await maybeStartUpdate(root, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: event }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

describe("every behind concept held back", () => {
  it("is said at the first stop, not again at the same HEAD, and again once HEAD moves", async () => {
    const sub = await stop("SubagentStop");
    assert.equal(sub.trigger.started, false);
    assert.equal(sub.message, null, "a SubagentStop says nothing and uses up no notice");

    const first = await stop();
    assert.match(first.trigger.reason ?? "", /every concept behind HEAD is held back/);
    assert.equal(first.message, `code-graph: ${ALPHA_HELD}`);

    const second = await stop();
    assert.equal(second.message, null);
    assert.deepEqual(second.trigger.heldBack, [ALPHA_HELD], "the concept is still asked about, only not said");

    writeRel(root, "notes.txt", "unrelated\n");
    commitAll(root, "notes");
    assert.equal((await stop()).message, `code-graph: ${ALPHA_HELD}`);

    assert.equal(launches.length, 0);
    assert.equal(stateOf(root), null, "nothing was claimed");
    assert.equal(fs.existsSync(path.join(root, "scribe-output", ".update-skills.head")), false);
    git(root, "worktree", "remove", "--force", path.join(base, "repo-task"));
    const after = await stop();
    assert.equal(after.trigger.started, true, after.trigger.reason);
    assert.deepEqual(after.trigger.concepts, ["alpha"]);
  });
});

describe("a staged entry for a held-back concept", () => {
  beforeEach(() => {
    writeRel(root, "src/beta/b.ts", BETA_SRC + "\nexport const beta = 2;\n");
    commitAll(root, "beta: more");
  });

  /** A hook-started run for beta whose session also stages something for the held-back alpha. */
  async function run(stage: (staging: string) => void): Promise<string> {
    const { trigger } = await stop();
    assert.deepEqual(trigger.concepts, ["beta"], trigger.reason);
    const [launch] = launches as [UpdateLaunch];
    const claude: ClaudeRun = async (args) => {
      stage(stagingFromPrompt(args[1] as string));
      return { code: 0, stdout: "done", stderr: "" };
    };
    await runUpdate(root, launch.lockToken, launch.concepts, { claude, env: cleanEnv(), cliScript: DIST });
    return readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE));
  }

  it("is neither installed nor stamped, is reported once, and leaves the run complete", async () => {
    const report = await run((staging) => {
      stageSkill(staging, "alpha", ALPHA_SKILL + "\nA draft for the held concept.\n");
      stageSkill(staging, "beta", BETA_SKILL + "\nA second export.\n");
      writeManifest(staging, [
        { id: "alpha", action: "revised" },
        { id: "beta", action: "revised" },
      ]);
    });
    assert.equal(report.split("- alpha held back: staged draft not installed").length, 2, report);
    assert.equal(stateOf(root)?.complete, true, report);
    // Unchanged from the commit: neither the draft's text nor a new marker.
    assert.equal(git(root, "status", "--porcelain", "--", ALPHA_REL), "");
    assert.match(readRel(root, BETA_REL), /A second export\./);
  });

  it("stamp-only: not stamped, and its draft is dropped from a staging directory the run keeps", async () => {
    const alpha = readRel(root, ALPHA_REL);
    let staged = "";
    const report = await run((staging) => {
      staged = staging;
      stageSkill(staging, "alpha", ALPHA_SKILL);
      writeManifest(staging, [
        { id: "alpha", action: "stamp-only" },
        { id: "beta", action: "failed" },
      ]);
    });
    assert.match(report, /- alpha held back: staged draft not installed/);
    assert.equal(readRel(root, ALPHA_REL), alpha);
    assert.equal(fs.existsSync(staged), true, "beta's failure keeps the staging directory");
    assert.equal(fs.existsSync(path.join(staged, "alpha")), false);
  });
});
