// Task 094: `refresh-skills --hook` pauses while another worktree's branch is unmerged, and the lock says who
// holds it. Real temp git repos (main checkout plus linked worktrees), the built CLI, a fake `claude` on PATH.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EXIT_UPDATE_NOT_CLAIMED } from "./exit-codes.js";
import { HOOK_TIMEOUT_SECONDS, LOCK_FILE, parseLock, releaseLock, takeLock } from "./skill-refresh.js";
import { claimUpdateRun, runUpdate } from "./update-run.js";
import {
  ALPHA_SKILL,
  assertDist,
  buildBehindProject,
  cg,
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
const worktree = (name = "repo-task") => path.join(base, name);
const lockPath = () => path.join(root, "scribe-output", LOCK_FILE);

beforeEach(() => {
  assertDist();
  base = makeBase("cg-pause-");
  root = buildBehindProject(base);
  log = path.join(base, "claude.log");
  // A SKILL.md changed since its last apply, so an unpaused hook has a refresh to run too.
  writeRel(root, ALPHA_REL, readRel(root, ALPHA_REL) + "\nEdited since the last apply.\n");
  git(root, "commit", "-q", "-a", "-m", "alpha: skill note");
  writeRel(root, "src/alpha/more.ts", "export const more = 1;\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "alpha: more");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function commitInTask(dir: string, file = "notes/task.md"): void {
  writeRel(dir, file, "from the task\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "task change");
}

function addWorktree(branch = "task-1", name = "repo-task"): string {
  git(root, "worktree", "add", "-q", "-b", branch, worktree(name));
  return worktree(name);
}

function hook(event: "Stop" | "SubagentStop" = "Stop"): string {
  const env = cleanEnv(fakeClaudeOnPath(base, log));
  const r = spawnSync(process.execPath, [DIST, "refresh-skills", "--hook"], {
    cwd: root,
    env,
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: event, cwd: root }),
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? (JSON.parse(r.stdout) as { systemMessage: string }).systemMessage : "";
}

/** Every file of the main checkout (state files and the store included) with its bytes and mtime, and HEAD. */
function snapshot(): Record<string, string> {
  const out: Record<string, string> = { HEAD: git(root, "rev-parse", "HEAD") };
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(root, p)] = `${fs.statSync(p).mtimeMs}:${fs.readFileSync(p).toString("base64")}`;
    }
  };
  walk(root);
  return out;
}

/** The unpaused hook: refresh, then one update run; waits for the detached runner to end. */
async function assertRuns(message: string): Promise<void> {
  assert.match(message, /graph refreshed for alpha/);
  assert.match(message, /Running in the background\n {2}• Updating 1 skill whose code changed: alpha/);
  assert.doesNotMatch(message, /paused/);
  await waitFor(() => stateOf(root)?.finishedAt !== undefined);
  assert.equal(fs.readFileSync(log, "utf8"), "call\n", "one claude run");
}

describe("the hook pauses while a worktree branch is unmerged", () => {
  for (const event of ["Stop", "SubagentStop"] as const) {
    it(`${event}: writes nothing, starts no claude and names the worktree, its branch and how to remove it`, () => {
      commitInTask(addWorktree());
      const before = snapshot();
      const message = hook(event);
      assert.match(message, /^code-graph\n\nNeeds you\n {2}• Skill updates are paused until /, message);
      assert.equal(message.split("\n").length, 5, "one item and its command, nothing else: " + message);
      assert.ok(message.includes(`task-1 (${worktree()})`), message);
      assert.ok(message.endsWith(`\n    → git worktree remove ${worktree()}`), message);
      assert.deepEqual(snapshot(), before);
      assert.equal(fs.existsSync(log), false);
    });
  }

  it("names every blocking worktree and leaves out a merged one", () => {
    commitInTask(addWorktree("task-1", "wt-1"), "notes/one.md");
    commitInTask(addWorktree("task-2", "wt-2"), "notes/two.md");
    addWorktree("task-3", "wt-3");
    const message = hook();
    assert.ok(message.includes(`task-1 (${worktree("wt-1")})`), message);
    assert.ok(message.includes(`task-2 (${worktree("wt-2")})`), message);
    assert.doesNotMatch(message, /task-3/);
  });

  it("a worktree stopped in a conflicted rebase still pauses", () => {
    const dir = addWorktree();
    commitInTask(dir, "notes/same.md");
    writeRel(root, "notes/same.md", "from main\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "main change");
    assert.throws(() => git(dir, "rebase", "main"));
    assert.match(git(root, "worktree", "list", "--porcelain"), /^detached$/m);
    assert.ok(hook().includes(`task-1 (${dir})`));
  });
});

describe("what does not pause", () => {
  it("a worktree whose branch is merged into HEAD", async () => {
    commitInTask(addWorktree());
    git(root, "merge", "-q", "--no-ff", "-m", "merge task-1", "task-1");
    await assertRuns(hook());
  });

  it("a removed worktree whose unmerged branch is left", async () => {
    commitInTask(addWorktree());
    git(root, "worktree", "remove", worktree());
    await assertRuns(hook());
  });

  it("a worktree directory deleted by hand (prunable)", async () => {
    commitInTask(addWorktree());
    fs.rmSync(worktree(), { recursive: true });
    await assertRuns(hook());
  });

  it("the stop after the branch is merged refreshes and starts one run", async () => {
    commitInTask(addWorktree());
    assert.match(hook(), /paused/);
    git(root, "merge", "-q", "--no-ff", "-m", "merge task-1", "task-1");
    await assertRuns(hook());
  });

  it("extract, apply, skills stamp, refresh-skills and --claim-update run as usual", () => {
    commitInTask(addWorktree());
    for (const args of [
      ["extract", "alpha"],
      ["apply", "alpha"],
      ["skills", "stamp", "beta", "--bump", "minor"],
    ]) {
      const r = cg(root, args);
      assert.equal(r.code, 0, `${args.join(" ")}: ${r.stderr}`);
    }
    writeRel(root, ALPHA_REL, ALPHA_SKILL + "\nAnother edit.\n");
    assert.match(cg(root, ["refresh-skills"]).stdout, /graph refreshed for alpha/);
    assert.match(cg(root, ["refresh-skills", "--claim-update"]).stdout, /^update run claimed/);
  });
});

describe("the lock says who holds it", () => {
  const stale = () => new Date(Date.now() - (HOOK_TIMEOUT_SECONDS + 30) * 1000);

  it("records kind, concepts, start time and pid; the skip reason and exit 14 print them", () => {
    const claim = claimUpdateRun(path.dirname(lockPath()), {
      by: "hook",
      concepts: ["alpha", "beta"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.ok(claim.claimed);
    const { holder } = parseLock(fs.readFileSync(lockPath(), "utf8"));
    assert.equal(holder?.kind, "unattended update runner");
    assert.deepEqual(holder?.concepts, ["alpha", "beta"]);
    assert.equal(holder?.pid, process.pid);
    assert.equal(new Date(holder?.startedAt ?? "").toISOString(), holder?.startedAt);

    const named =
      `another refresh-skills or update run holds the lock (held by unattended update runner, ` +
      `pid ${process.pid}, started ${holder?.startedAt}, concepts: alpha, beta)`;
    const text = cg(root, ["refresh-skills", "--claim-update"]);
    assert.equal(text.code, EXIT_UPDATE_NOT_CLAIMED);
    assert.equal(text.stdout, `update run not claimed: ${named}\n`);
    const json = cg(root, ["refresh-skills", "--claim-update", "--json"]);
    assert.deepEqual(JSON.parse(json.stdout), { claimed: false, reason: named });
    assert.equal(cg(root, ["refresh-skills"]).stdout, `refresh-skills: skipped (${named})\n`);
  });

  it("the runner records its own pid over the claiming process's", async () => {
    const stateDir = path.dirname(lockPath());
    fs.mkdirSync(stateDir, { recursive: true });
    const token = takeLock(lockPath(), { kind: "unattended update runner", concepts: ["alpha"] }) as string;
    const content = parseLock(fs.readFileSync(lockPath(), "utf8"));
    fs.writeFileSync(lockPath(), JSON.stringify({ token, ...content.holder, pid: 1 }));
    let during: number | undefined;
    await runUpdate(root, token, ["alpha"], {
      claude: async () => {
        during = parseLock(fs.readFileSync(lockPath(), "utf8")).holder?.pid;
        return { code: 0, stdout: "", stderr: "" };
      },
      env: cleanEnv(),
      cliScript: DIST,
    });
    assert.equal(during, process.pid);
    assert.equal(fs.existsSync(lockPath()), false, "released");
  });

  it("an old bare pid-token lock is read, taken over when stale and released by its token", () => {
    fs.writeFileSync(lockPath(), "4242-abcdef012345");
    assert.equal(takeLock(lockPath()), null);
    const refused = cg(root, ["refresh-skills", "--claim-update"]);
    assert.equal(refused.code, EXIT_UPDATE_NOT_CLAIMED);
    assert.match(refused.stdout, /held by pid 4242, a lock with no recorded kind or concepts/);
    releaseLock(lockPath(), "someone-else");
    assert.equal(fs.readFileSync(lockPath(), "utf8"), "4242-abcdef012345");
    releaseLock(lockPath(), "4242-abcdef012345");
    assert.equal(fs.existsSync(lockPath()), false);

    fs.writeFileSync(lockPath(), "4242-abcdef012345");
    fs.utimesSync(lockPath(), stale(), stale());
    const mine = takeLock(lockPath());
    assert.ok(mine);
    assert.equal(parseLock(fs.readFileSync(lockPath(), "utf8")).token, mine);
  });
});
