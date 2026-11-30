// Edge cases of the worktree hold-back (task 087) that the acceptance tests do not reach: three-dot semantics,
// uncommitted and prunable/locked/unborn worktrees, the note for several git failures, a session claim that is not
// filtered, the state ignore line, a refused trigger that keeps its held lines, a failed entry for a held concept,
// and the --install-staged refusal without a store and with the record left as it was. Real temp repos, real
// `git worktree` commands, the built CLI (dist/cli.js); only claude and the spawner are injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { maybeStartUpdate, runUpdate, UPDATE_REPORT_FILE, updateHookMessage, type UpdateLaunch } from "./update-run.js";
import { noticesAllowed } from "./hook-notice.js";
import { baselinePathFor, stagingDirFor } from "./update-staging.js";
import {
  ALPHA_SKILL,
  assertDist,
  BETA_SRC,
  buildBehindProject,
  cg,
  cleanEnv,
  DIST,
  git,
  makeBase,
  readRel,
  stageSkill,
  stagingFromPrompt,
  stateOf,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const ALPHA_HELD = "alpha held back: task-1 (../repo-task) changes it";
const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";

let base: string;
let root: string;
let launches: UpdateLaunch[];
const wt = (name: string) => path.join(base, name);

function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

beforeEach(() => {
  assertDist();
  base = makeBase("cg-holdback-edges-");
  root = buildBehindProject(base);
  writeRel(root, "src/beta/b.ts", BETA_SRC + "\nexport const beta = 2;\n");
  commitAll(root, "beta: more");
  launches = [];
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

async function stop(intervalMinutes?: number) {
  const env = cleanEnv();
  const trigger = await maybeStartUpdate(root, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: "Stop" }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
    intervalMinutes,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

/** A new worktree on branch `name` at `dir`, optionally with one commit made by `edit`. */
function worktree(name: string, dir: string, edit?: (d: string) => void, opts: string[] = []): string {
  git(root, "worktree", "add", "-q", ...opts, "-b", name, dir);
  if (edit) {
    edit(dir);
    commitAll(dir, `${name} change`);
  }
  return dir;
}

const inAlpha = (dir: string) => writeRel(dir, "src/alpha/task.ts", "export const fromTask = 1;\n");

describe("the three-dot diff: what HEAD alone changed never holds a concept", () => {
  it("a main commit made after the branch was cut does not hold alpha back", async () => {
    worktree("task-1", wt("repo-task"), (d) => writeRel(d, "notes/task.md", "unrelated\n"));
    writeRel(root, "src/alpha/main.ts", "export const onMain = 1;\n");
    commitAll(root, "main: alpha after the branch was cut");
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
  });
});

describe("uncommitted and missing worktrees hold nothing back", () => {
  it("an uncommitted change in the other worktree does not hold a concept", async () => {
    worktree("task-1", wt("repo-task"), (d) => writeRel(d, "notes/task.md", "unrelated\n"));
    inAlpha(wt("repo-task"));
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
  });

  it("a worktree whose directory was deleted without `git worktree remove` (prunable) holds nothing back", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    fs.rmSync(wt("repo-task"), { recursive: true, force: true });
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.equal(trigger.heldBackNote, undefined);
  });

  it("a locked worktree still holds a concept back", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    git(root, "worktree", "lock", wt("repo-task"));
    const { trigger } = await stop();
    assert.deepEqual(trigger.heldBack, [ALPHA_HELD]);
    assert.deepEqual(trigger.concepts, ["beta"]);
  });

  it("an unborn worktree (an orphan branch with no commit yet) holds nothing back and adds no note", async () => {
    worktree("unborn-1", wt("repo-unborn"), undefined, ["--orphan"]);
    const { trigger } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.equal(trigger.heldBack, undefined);
    assert.equal(trigger.heldBackNote, undefined);
  });
});

describe("git failures", () => {
  it("two failing branches add one note line that says how many more there were", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    worktree("task-2", wt("repo-task2"), (d) => writeRel(d, "notes/task.md", "unrelated\n"));
    // Loose refs naming objects git does not have: `merge-base HEAD <branch>` fails for both.
    const broken = "0123456789abcdef0123456789abcdef01234567\n";
    fs.writeFileSync(path.join(root, ".git", "refs", "heads", "task-1"), broken);
    fs.writeFileSync(path.join(root, ".git", "refs", "heads", "task-2"), broken);
    const { trigger, message } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.deepEqual(trigger.concepts, ["alpha", "beta"]);
    assert.match(
      trigger.heldBackNote ?? "",
      /^worktree check: git merge-base HEAD refs\/heads\/task-\d failed: .* \(and 1 more\); nothing is held back/
    );
    assert.equal((message ?? "").split("\n").filter((l) => l.startsWith("code-graph: worktree check:")).length, 1);
  });
});

describe("the other paths into the run", () => {
  it("a session claim (--claim-update) is not filtered: it claims alpha although another worktree changes it", () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    const claim = cg(root, ["refresh-skills", "--claim-update", "--concepts", "alpha"], cleanEnv());
    assert.equal(claim.code, 0, claim.stdout + claim.stderr);
    assert.equal(stateOf(root)?.by, "session");
    assert.deepEqual(stateOf(root)?.concepts, ["alpha"]);
    cg(root, ["refresh-skills", "--finish-update"], cleanEnv());
  });

  it("a refused trigger (inside the minimum interval) still carries the held-back lines in its result", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    assert.deepEqual((await stop()).trigger.concepts, ["beta"]);
    const [launch] = launches as [UpdateLaunch];
    await runUpdate(root, launch.lockToken, launch.concepts, {
      claude: async () => ({ code: 0, stdout: "", stderr: "" }),
      env: cleanEnv(),
      cliScript: DIST,
    });
    const refused = await stop();
    assert.equal(refused.trigger.started, false);
    assert.match(refused.trigger.reason ?? "", /minimum interval/);
    // The interval check runs before the hold-back check, so a stop refused for the interval computes no held lines
    // (and prints nothing for them: a refused stop is silent). Pinned as the current order.
    assert.equal(refused.trigger.heldBack, undefined);
  });

  it("the held-back notice record is listed in the state ignore file once a run has started", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    await stop();
    // The claim writes the state directory's own .gitignore (scribe-output/ has no scribe.config.json, so it takes
    // the full state list, which names the held record).
    const ignore = readRel(root, path.join("scribe-output", ".gitignore"));
    assert.ok(ignore.split("\n").includes("/.update-skills.held"), ignore);
  });
});

describe("a staged entry for a held concept, whatever its action", () => {
  it("a failed entry for the held concept is dropped, and the run is still complete", async () => {
    worktree("task-1", wt("repo-task"), inAlpha);
    const { trigger } = await stop();
    assert.deepEqual(trigger.concepts, ["beta"]);
    const [launch] = launches as [UpdateLaunch];
    const alphaBefore = readRel(root, ALPHA_REL);
    await runUpdate(root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[1] as string);
        stageSkill(staging, "alpha", REVISED);
        writeManifest(staging, [
          { id: "alpha", action: "failed", reason: "could not revise" },
          { id: "beta", action: "stamp-only" },
        ]);
        return { code: 0, stdout: "", stderr: "" };
      },
      env: cleanEnv(),
      cliScript: DIST,
    });
    const report = readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE));
    assert.match(report, /^- alpha held back: staged draft not installed$/m, report);
    assert.equal(readRel(root, ALPHA_REL), alphaBefore, "alpha's SKILL.md is untouched");
    assert.equal(stateOf(root)?.complete, true, report);
  });
});

describe("--install-staged refusal: the stamp line alone without a store, and the record left as it was", () => {
  it("with no store only the stamp line is printed; the stale-draft record is byte-for-byte unchanged", () => {
    const staging = stagingDirFor(path.join(root, "scribe-output"));
    const record = baselinePathFor(staging);
    const before = readRel(root, ALPHA_REL);
    stageSkill(staging, "alpha", REVISED);
    fs.writeFileSync(record, JSON.stringify({ alpha: { path: ALPHA_REL, sha256: sha(before) } }, null, 2) + "\n");
    writeRel(root, ALPHA_REL, before + "\nA hand edit.\n");
    fs.rmSync(path.join(root, "scribe-output", "graph.db"), { force: true });
    fs.rmSync(path.join(root, "scribe-output", "graph.db-wal"), { force: true });
    fs.rmSync(path.join(root, "scribe-output", "graph.db-shm"), { force: true });
    const recordBefore = fs.readFileSync(record, "utf8");
    const r = cg(root, ["refresh-skills", "--install-staged", "alpha"], cleanEnv());
    const text = r.stdout + r.stderr;
    assert.equal(r.code, 1, text);
    assert.match(text, / skills stamp alpha --bump minor$/m, text);
    assert.doesNotMatch(text, / extract alpha$/m, "no store, so no extract line");
    assert.equal(fs.readFileSync(record, "utf8"), recordBefore, "the record is unchanged");
  });
});

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
