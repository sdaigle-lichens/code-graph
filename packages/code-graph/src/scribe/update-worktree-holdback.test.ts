// Concepts held back because a branch checked out in another worktree changes them (task 087, worktree-holdback.ts):
// real temp git repos, a real `git worktree add` (and detach, orphan and remove), the built CLI's project from
// buildBehindProject. Only the claude process and the spawner are injected; the trigger's behind list, HEAD and
// worktree check are the real ones.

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
  assertDist,
  BETA_SRC,
  buildBehindProject,
  cleanEnv,
  DIST,
  git,
  makeBase,
  readRel,
  stateOf,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const ALPHA_HELD = "alpha held back: task-1 (../repo-task) changes it";

let base: string;
let root: string;
let launches: UpdateLaunch[];
const repoTask = () => path.join(base, "repo-task");

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

beforeEach(() => {
  assertDist();
  base = makeBase("cg-worktree-holdback-");
  root = buildBehindProject(base);
  // beta moves too, so that a run which does not hold it back has a concept to start with.
  writeRel(root, "src/beta/b.ts", BETA_SRC + "\nexport const beta = 2;\n");
  commitAll(root, "beta: more");
  launches = [];
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** One trigger through the real `maybeStartUpdate`, as the Stop hook calls it. */
async function stop(event: "Stop" | "SubagentStop" = "Stop", intervalMinutes?: number) {
  const env = cleanEnv();
  const trigger = await maybeStartUpdate(root, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: event }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
    intervalMinutes,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

/** A worktree of the project on a new branch `task-1`, with one commit made in it by `edit`. */
function taskWorktree(edit: (dir: string) => void): string {
  git(root, "worktree", "add", "-q", "-b", "task-1", repoTask());
  edit(repoTask());
  commitAll(repoTask(), "task-1 change");
  return repoTask();
}

const inSrc = (dir: string) => writeRel(dir, "src/alpha/task.ts", "export const fromTask = 1;\n");

describe("a branch in another worktree holds back the concept it changes", () => {
  it("a file under the concept's globs: alpha is held back, the untouched beta still runs, and the message and state name both", async () => {
    taskWorktree(inSrc);
    const { trigger, message } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["beta"]);
    assert.deepEqual(trigger.heldBack, [ALPHA_HELD]);
    assert.deepEqual(launches[0]?.concepts, ["beta"], "the runner is handed only beta");
    assert.ok(message?.split("\n").includes(`code-graph: ${ALPHA_HELD}`), message ?? "no message");
    assert.deepEqual(stateOf(root)?.heldBackConcepts, ["alpha"]);
  });

  it("the run's report names the concept, the branch and the worktree path", async () => {
    taskWorktree(inSrc);
    await stop();
    const [launch] = launches as [UpdateLaunch];
    const claude: ClaudeRun = async () => ({ code: 0, stdout: "", stderr: "" });
    await runUpdate(root, launch.lockToken, launch.concepts, { claude, env: cleanEnv(), cliScript: DIST });
    const report = readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE));
    assert.ok(report.split("\n").includes(`- ${ALPHA_HELD}`), report);
  });

  it("a SKILL.md-only change: alpha is held back although no file under its globs moved", async () => {
    taskWorktree((dir) => writeRel(dir, ALPHA_REL, readRel(root, ALPHA_REL) + "\nA note from the task branch.\n"));
    const { trigger } = await stop();
    assert.deepEqual(trigger.heldBack, [ALPHA_HELD]);
    assert.deepEqual(trigger.concepts, ["beta"]);
  });

  it("a change outside every concept's globs and SKILL.md holds nothing: both concepts run", async () => {
    taskWorktree((dir) => writeRel(dir, "notes/task.md", "unrelated\n"));
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.equal(trigger.heldBackNote, undefined);
  });
});

describe("what holds nothing back", () => {
  it("a plain local branch with no worktree, even one that changes alpha, holds nothing back", async () => {
    taskWorktree(inSrc);
    git(root, "worktree", "remove", "--force", repoTask());
    assert.match(git(root, "branch", "--list", "task-1"), /task-1/, "the branch is still there");
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
  });

  it("a detached worktree holds nothing back, even with a commit that changes alpha", async () => {
    git(root, "worktree", "add", "-q", "--detach", repoTask());
    inSrc(repoTask());
    commitAll(repoTask(), "detached change");
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.equal(trigger.heldBackNote, undefined);
  });

  it("a branch with no merge base with HEAD holds nothing back", async () => {
    git(root, "worktree", "add", "-q", "--orphan", "-b", "orphan-1", repoTask());
    inSrc(repoTask());
    commitAll(repoTask(), "orphan change");
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.equal(trigger.heldBackNote, undefined, "no merge base is not a git failure");
  });

  it("a git failure holds nothing back and adds one note; the run still starts with both concepts", async () => {
    taskWorktree(inSrc);
    // A loose ref naming an object git does not have: `merge-base HEAD <branch>` fails (exit 128).
    fs.writeFileSync(path.join(root, ".git", "refs", "heads", "task-1"), "0123456789abcdef0123456789abcdef01234567\n");
    const { trigger, message } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.match(
      trigger.heldBackNote ?? "",
      /^worktree check: git merge-base HEAD refs\/heads\/task-1 failed: .*; nothing is held back on what git could not answer$/
    );
    assert.equal((message ?? "").split("\n").filter((l) => l.startsWith("code-graph: worktree check:")).length, 1);
  });
});

describe("a held-back concept is selected again once its worktree is gone", () => {
  it("the worktree removed with its branch unmerged: alpha is selected by the next trigger", async () => {
    taskWorktree(inSrc);
    assert.deepEqual((await stop()).trigger.concepts, ["beta"]);
    // The beta run that stop started is finished here (its claude is a no-op), so the next stop may claim again.
    const [launch] = launches as [UpdateLaunch];
    await runUpdate(root, launch.lockToken, launch.concepts, {
      claude: async () => ({ code: 0, stdout: "", stderr: "" }),
      env: cleanEnv(),
      cliScript: DIST,
    });
    git(root, "worktree", "remove", "--force", repoTask());
    const after = await stop("Stop", 0);
    assert.equal(after.trigger.started, true, after.trigger.reason);
    assert.deepEqual(after.trigger.concepts, ["alpha", "beta"]);
    assert.equal(after.trigger.heldBack, undefined);
  });

  it("the branch merged into main, then the worktree removed: alpha is still behind and is selected", async () => {
    taskWorktree(inSrc);
    git(root, "merge", "-q", "--no-ff", "-m", "merge task-1", "task-1");
    git(root, "worktree", "remove", "--force", repoTask());
    const after = await stop();
    assert.equal(after.trigger.started, true, after.trigger.reason);
    assert.ok(after.trigger.concepts.includes("alpha"), after.trigger.reason);
    assert.equal(after.trigger.heldBack, undefined);
  });
});
