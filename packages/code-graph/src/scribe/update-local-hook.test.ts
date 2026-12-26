// The hook trigger end to end in a local install (task 092): a project built from nothing through the built CLI
// (install-mode local, create-concept-skills' stamp, extract, apply), a code commit that puts the concept behind
// HEAD, then the real `maybeStartUpdate` (the Stop hook's trigger) and the real `runUpdate` (the detached runner).
// Only the claude process and the spawner are injected. Afterwards git status must be clean and nothing committed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_NO_COMMIT_REASON } from "../install-mode.js";
import { noticesAllowed } from "./hook-notice.js";
import { maybeStartUpdate, runUpdate, updateHookMessage, type ClaudeRun, type UpdateLaunch } from "./update-run.js";
import {
  assertDist,
  cleanEnv,
  DIST,
  git,
  makeBase,
  mustCg,
  readRel,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { session } from "./update-commit-fixture.js";

const SKILL_REL = ".claude/skills/a/SKILL.md";
const V0 = "export function total(xs: number[]): number {\n  return xs.reduce((s, x) => s + x, 0);\n}\n";
const V1 = "export function total(xs: number[]): number {\n  return xs.reduce((s, x) => s + x, 0) * 1;\n}\n";

let base: string;
let root: string;
let launches: UpdateLaunch[];

const status = () => git(root, "status", "--porcelain", "--untracked-files=all");
const head = () => git(root, "rev-parse", "HEAD").trim();

/**
 * A git project with only its own files committed, then code-graph set up the way a local install does it:
 * the mode, the concept skill (written unmarked, then stamped by create-concept-skills' step 7), the graph.
 */
function buildLocalProject(): string {
  const dir = path.join(base, "repo");
  writeRel(dir, "src/a/a.ts", V0);
  writeRel(
    dir,
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { lib: ["ES2022"], strict: true }, include: ["src"] }, null, 2) + "\n"
  );
  writeRel(dir, "package.json", '{"name":"local-p"}\n');
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");

  mustCg(dir, ["skills", "install-mode", "local"]);
  writeRel(
    dir,
    "scribe.config.json",
    JSON.stringify(
      {
        project: "local-p",
        tsconfig: "tsconfig.json",
        skillsDir: ".claude/skills",
        concepts: { a: { globs: ["src/a/**"] } },
      },
      null,
      2
    ) + "\n"
  );
  writeRel(dir, SKILL_REL, "---\nname: a\ndescription: totals\n---\n# a\n\nThe total of a list of numbers.\n");
  writeRel(dir, ".claude/skills/a/sub-concepts/one.md", "# one\n");
  mustCg(dir, ["skills", "stamp", "a", "--bump", "initial"]);
  mustCg(dir, ["skills", "stamp", "--bump", "initial"]);
  mustCg(dir, ["bootstrap"]);
  mustCg(dir, ["extract", "--all"]);
  mustCg(dir, ["apply", "--all"]);
  return dir;
}

/** A code commit after the stamp: the concept is behind HEAD and its SKILL.md did not move with it. */
function commitCodeChange(dir: string): void {
  writeRel(dir, "src/a/a.ts", V1);
  git(dir, "add", "-A");
  git(
    dir,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "a: change total"
  );
}

/** One Stop-hook trigger through the real `maybeStartUpdate`; the spawner only records the launch. */
async function stop() {
  const env = cleanEnv();
  const trigger = await maybeStartUpdate(root, {
    env,
    noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: "Stop" }), env),
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
  });
  return { trigger, message: updateHookMessage(trigger, env) };
}

beforeEach(() => {
  assertDist();
  base = makeBase("cg-local-hook-");
  root = buildLocalProject();
  launches = [];
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("a local install's hook-started update run", () => {
  it("the project is clean after create-concept-skills' steps, extract and apply", () => {
    assert.equal(status(), "", "git status after the setup");
    assert.equal(fs.existsSync(path.join(root, ".gitignore")), false, "no .gitignore was written");
  });

  it("commits nothing, writes no tracked file, and git status is clean after the run", async () => {
    commitCodeChange(root);
    const before = head();
    const { trigger, message } = await stop();
    assert.equal(trigger.started, true, trigger.reason);
    assert.equal(trigger.local, true, "the trigger knows the project is local");
    assert.deepEqual(trigger.concepts, ["a"]);
    assert.match(message ?? "", /local install, nothing will be committed/);
    assert.equal(launches.length, 1);
    const [launch] = launches as [UpdateLaunch];

    const claude: ClaudeRun = session((staging) => {
      stageSkill(staging, "a", readRel(root, SKILL_REL) + "\nThe sum of the elements, nothing else.\n");
      writeManifest(staging, [{ id: "a", action: "revised" }]);
    });
    const exit = await runUpdate(root, launch.lockToken, launch.concepts, {
      claude,
      env: cleanEnv(),
      cliScript: DIST,
    });
    assert.equal(exit, 0, readRel(root, "scribe-output/update-skills-report.md"));

    const state = JSON.parse(readRel(root, "scribe-output/.update-skills.json")) as Record<string, unknown>;
    assert.equal(state.complete, true);
    assert.equal(state.uncommitted, LOCAL_NO_COMMIT_REASON);
    assert.equal(head(), before, "no commit was made");
    assert.match(readRel(root, SKILL_REL), /version: "?1\.1/, "the session's draft was installed and stamped");

    assert.equal(status(), "", "git status after the hook-started run");
    assert.equal(fs.existsSync(path.join(root, ".gitignore")), false, "no tracked .gitignore was written");
    assert.equal(fs.existsSync(path.join(root, "scribe-output/.gitignore")), false);

    const report = readRel(root, "scribe-output/update-skills-report.md");
    assert.match(report, /^- local install: nothing was committed because this project is a local code-graph install/m);
    assert.doesNotMatch(report, /^- commit: /m);
  });
});
