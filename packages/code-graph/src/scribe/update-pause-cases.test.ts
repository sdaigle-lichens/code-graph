// Task 094, independent cases for the hook pause and the lock kinds, written from the task's acceptance criteria
// and the pause's documented behaviour (docs/usage.md). Real git (a main checkout plus linked worktrees), the built
// dist/cli.js, a fake claude on PATH. Lock contents are read from inside the real extract/apply child processes with
// a NODE_OPTIONS preload, so the kind is asserted through the real refresh path, not a stub.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LOCK_FILE, parseLock, releaseLock, takeLock } from "./skill-refresh.js";
import { claimUpdateRun, maybeStartUpdate } from "./update-run.js";
import {
  assertDist,
  buildBehindProject,
  cleanEnv,
  DIST,
  fakeClaudeOnPath,
  git,
  makeBase,
  readRel,
  stateOf,
  waitFor,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";

let base: string;
let root: string;
let log: string;
const lockPath = () => path.join(root, "scribe-output", LOCK_FILE);
const worktree = (name: string) => path.join(base, name);

beforeEach(() => {
  assertDist();
  base = makeBase("cg-pause-cases-");
  root = buildBehindProject(base);
  log = path.join(base, "claude.log");
  // alpha's SKILL.md changed since its last apply, so an unpaused stop has a refresh to run.
  writeRel(root, ALPHA_REL, readRel(root, ALPHA_REL) + "\nEdited since the last apply.\n");
  git(root, "commit", "-q", "-a", "-m", "alpha: skill note");
  writeRel(root, "src/alpha/more.ts", "export const more = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "alpha: more");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A linked worktree on a new branch, with one committed change on it (so the branch is ahead of HEAD). */
function taskWorktree(branch: string, name = branch): string {
  const dir = worktree(name);
  git(root, "worktree", "add", "-q", "-b", branch, dir);
  writeRel(dir, `notes/${name}.md`, "from the task\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `${branch} change`);
  return dir;
}

/**
 * The hook. The update trigger is off unless `withTrigger` (CODE_GRAPH_AUTO_UPDATE=0 returns before a finished
 * run's announcement is taken, so the announcement cases must leave it on).
 */
function hook(extra: NodeJS.ProcessEnv = {}, withTrigger = false): { pid: number; message: string } {
  const env = cleanEnv({
    ...(withTrigger ? {} : { CODE_GRAPH_AUTO_UPDATE: "0" }),
    ...extra,
    ...fakeClaudeOnPath(base, log),
  });
  const r = spawnSync(process.execPath, [DIST, "refresh-skills", "--hook"], {
    cwd: root,
    env,
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "Stop", cwd: root }),
  });
  assert.equal(r.status, 0, r.stderr);
  const message = r.stdout ? (JSON.parse(r.stdout) as { systemMessage: string }).systemMessage : "";
  return { pid: r.pid as number, message };
}

const isPaused = (message: string) => /automatic skill refresh and update paused/.test(message);
const refreshed = (message: string) => /graph refreshed for alpha/.test(message);

/** A preload that copies the lock file as seen by each extract/apply child, into the directory in LOCK_SNAP. */
function lockRecorder(): NodeJS.ProcessEnv {
  const snap = path.join(base, "snap");
  fs.mkdirSync(snap, { recursive: true });
  const preload = path.join(base, "record-lock.cjs");
  fs.writeFileSync(
    preload,
    [
      'const fs = require("node:fs"), path = require("node:path");',
      "const [cmd] = process.argv.slice(2);",
      'if (/cli\\.js$/.test(process.argv[1] ?? "") && (cmd === "extract" || cmd === "apply")) {',
      '  const lock = path.join(process.cwd(), "scribe-output", ' + JSON.stringify(LOCK_FILE) + ");",
      "  try { fs.copyFileSync(lock, path.join(process.env.LOCK_SNAP, cmd + '-' + process.pid + '.json')); } catch {}",
      "}",
      "",
    ].join("\n")
  );
  return { LOCK_SNAP: snap, NODE_OPTIONS: `--require ${preload}` };
}

function recordedLocks(): { cmd: string; holder: ReturnType<typeof parseLock>["holder"] }[] {
  const snap = path.join(base, "snap");
  return fs.readdirSync(snap).map((f) => {
    const { holder } = parseLock(fs.readFileSync(path.join(snap, f), "utf8"));
    return { cmd: f.split("-")[0], holder };
  });
}

describe("pause: the cases the deleted hold-back tests covered, now judged by the whole-checkout pause", () => {
  it("a locked worktree still pauses the hook", () => {
    const dir = taskWorktree("task-locked");
    git(root, "worktree", "lock", dir);
    const { message } = hook();
    assert.ok(isPaused(message), message);
    assert.ok(message.includes(`task-locked (${dir})`), message);
  });

  it("an orphan branch with no commit yet does not pause and does not block the refresh", () => {
    git(root, "worktree", "add", "-q", "--orphan", "-b", "orphan-task", worktree("orphan"));
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("uncommitted changes alone in a worktree do not pause (its branch holds no commit HEAD lacks)", () => {
    const dir = worktree("dirty");
    git(root, "worktree", "add", "-q", "-b", "task-dirty", dir);
    writeRel(dir, "notes/scratch.md", "not committed\n");
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("a detached worktree with a commit of its own does not pause", () => {
    const dir = worktree("detached");
    git(root, "worktree", "add", "-q", "--detach", dir);
    writeRel(dir, "notes/detached.md", "on a detached HEAD\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "detached change");
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("a plain local branch with no worktree does not pause, even one ahead of HEAD", () => {
    git(root, "checkout", "-q", "-b", "plain-only");
    writeRel(root, "notes/plain.md", "a branch nobody has checked out elsewhere\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "plain change");
    git(root, "checkout", "-q", "-");
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("a branch being rebased in a worktree (rebase-apply state, detached HEAD) pauses", () => {
    const dir = taskWorktree("task-apply");
    git(dir, "checkout", "-q", "--detach");
    const gitDir = git(dir, "rev-parse", "--absolute-git-dir").trim();
    fs.mkdirSync(path.join(gitDir, "rebase-apply"), { recursive: true });
    fs.writeFileSync(path.join(gitDir, "rebase-apply", "head-name"), "refs/heads/task-apply\n");
    const { message } = hook();
    assert.ok(isPaused(message), message);
    assert.ok(message.includes(`task-apply (${dir})`), message);
  });

  it("a squash-merged branch (not an ancestor of HEAD) pauses until its worktree is removed", () => {
    const dir = taskWorktree("task-squash");
    git(root, "merge", "-q", "--squash", "task-squash");
    git(root, "commit", "-q", "-m", "squash task-squash");
    assert.ok(isPaused(hook().message), "paused while the worktree stays");
    git(root, "worktree", "remove", dir);
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("a branch with no merge base with HEAD (unrelated history) is not merged, so it pauses", () => {
    // The old hold-back held nothing for this; the pause counts any branch HEAD does not contain.
    const dir = worktree("unrelated");
    git(root, "worktree", "add", "-q", "--orphan", "-b", "unrelated-task", dir);
    writeRel(dir, "notes/unrelated.md", "history of its own\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "unrelated history");
    const { message } = hook();
    assert.ok(isPaused(message), message);
    assert.ok(message.includes(`unrelated-task (${dir})`), message);
  });

  it("a git failure does not pause and does not stop the refresh (real broken ref, no stub)", () => {
    taskWorktree("task-broken");
    const gitCommon = git(root, "rev-parse", "--git-common-dir").trim();
    // The branch points at an object that does not exist: merge-base fails with a git error, not "not an ancestor".
    fs.writeFileSync(
      path.join(root, gitCommon, "refs", "heads", "task-broken"),
      "0123456789abcdef0123456789abcdef01234567\n"
    );
    const { message } = hook();
    assert.doesNotMatch(message, /paused/, message);
    assert.ok(refreshed(message), message);
  });

  it("a paused stop does not use up a finished run's announcement; the next unpaused stop shows it", async () => {
    // First stop: nothing unmerged, so the refresh runs and the update starts (one claude run, finishes).
    const first = spawnSync(process.execPath, [DIST, "refresh-skills", "--hook"], {
      cwd: root,
      env: cleanEnv({ ...fakeClaudeOnPath(base, log) }),
      encoding: "utf8",
      input: JSON.stringify({ hook_event_name: "Stop", cwd: root }),
    });
    assert.equal(first.status, 0, first.stderr);
    await waitFor(() => stateOf(root)?.finishedAt !== undefined);
    assert.equal(stateOf(root)?.announced, undefined, "not yet announced");

    // A task branch appears: the stop is paused and must not announce or record the announcement.
    const dir = taskWorktree("task-after");
    const paused = hook();
    assert.ok(isPaused(paused.message), paused.message);
    assert.doesNotMatch(paused.message, /update-skills-report\.md/);
    assert.equal(stateOf(root)?.announced, undefined, "paused stop left the announcement for later");

    // The worktree is removed: the next stop shows the finished run's announcement, once.
    git(root, "worktree", "remove", dir);
    const after = hook({}, true);
    assert.doesNotMatch(after.message, /paused/, after.message);
    assert.match(after.message, /report in scribe-output\/update-skills-report\.md/, after.message);
    assert.equal(stateOf(root)?.announced, true);
  });
});

describe("lock kinds, read from inside the real refresh children and the real CLI", () => {
  it("hook refresh: the extract and apply children of `refresh-skills --hook` see a hook-refresh lock naming alpha and the hook's pid", () => {
    const env = lockRecorder();
    const { pid, message } = hook(env);
    assert.ok(refreshed(message), message);
    const locks = recordedLocks();
    assert.ok(locks.length >= 2, `extract and apply children recorded (${locks.length})`);
    for (const { cmd, holder } of locks) {
      assert.equal(holder?.kind, "hook refresh", `${cmd} child sees the hook refresh lock`);
      assert.deepEqual(holder?.concepts, ["alpha"], `${cmd} child names alpha`);
      assert.equal(holder?.pid, pid, "the holder pid is the hook process");
      assert.equal(new Date(holder?.startedAt ?? "").toISOString(), holder?.startedAt);
    }
    assert.equal(fs.existsSync(lockPath()), false, "released after the refresh");
  });

  it("manual refresh: `refresh-skills` (no --hook) children see a manual-refresh lock, not a hook one", () => {
    const env = lockRecorder();
    const r = spawnSync(process.execPath, [DIST, "refresh-skills"], {
      cwd: root,
      env: cleanEnv({ ...env, ...fakeClaudeOnPath(base, log) }),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /graph refreshed for alpha/);
    const locks = recordedLocks();
    assert.ok(locks.length >= 2, `children recorded (${locks.length})`);
    for (const { cmd, holder } of locks) {
      assert.equal(holder?.kind, "manual refresh", `${cmd} child`);
      assert.equal(holder?.pid, r.pid, "the holder pid is the refresh-skills process");
    }
  });

  it("session claim: a claim records kind `session claim`, and a later refresh names that holder", () => {
    const stateDir = path.dirname(lockPath());
    const claim = claimUpdateRun(stateDir, {
      by: "session",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.ok(claim.claimed, JSON.stringify(claim));
    const { holder } = parseLock(fs.readFileSync(lockPath(), "utf8"));
    assert.equal(holder?.kind, "session claim");
    assert.deepEqual(holder?.concepts, ["alpha"]);
    assert.equal(holder?.pid, process.pid, "the claiming process is the holder");

    const r = spawnSync(process.execPath, [DIST, "refresh-skills"], {
      cwd: root,
      env: cleanEnv(),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(
      r.stdout,
      /skipped \(another refresh-skills or update run holds the lock \(held by session claim, pid \d+/
    );
    releaseLock(lockPath(), claim.token);
    assert.equal(fs.existsSync(lockPath()), false);
  });

  it("a hook-refresh lock held by someone else is named by a manual refresh's skip reason", () => {
    const token = takeLock(lockPath(), { kind: "hook refresh", concepts: ["alpha"] });
    assert.ok(token);
    const r = spawnSync(process.execPath, [DIST, "refresh-skills"], {
      cwd: root,
      env: cleanEnv(),
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /held by hook refresh, pid \d+, started \S+, concepts: alpha/, r.stdout);
    releaseLock(lockPath(), token);
  });

  it("maybeStartUpdate's fresh-lock refusal names the holder, not only 'holds the lock'", async () => {
    const token = takeLock(lockPath(), { kind: "manual refresh", concepts: ["alpha", "beta"] });
    assert.ok(token);
    const trigger = await maybeStartUpdate(root, { env: cleanEnv() });
    assert.equal(trigger.started, false);
    assert.match(
      trigger.reason,
      new RegExp(`held by manual refresh, pid ${process.pid}, started \\S+, concepts: alpha, beta`),
      trigger.reason
    );
    releaseLock(lockPath(), token);
  });
});
