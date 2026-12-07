// Shared setup of the update-commit*.test.ts files, on top of update-fixture.ts: the revised skill the
// injected session stages, one claimed hook run, and what git shows afterwards. The tests are split over
// several files so that they run in parallel; keep new shared helpers here.
// Test-only helper: tsc compiles it into dist/ like every other src module, but nothing imports it at runtime.

import assert from "node:assert/strict";
import path from "node:path";
import { type ClaudeRun, claimUpdateRun, runUpdate, UPDATE_REPORT_FILE } from "./update-run.js";
import {
  ALPHA_SKILL,
  DIST,
  cleanEnv,
  git,
  readRel,
  stagingFromPrompt,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

export const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";
export const ALPHA_PATH = ".claude/skills/alpha/SKILL.md";
export const RUN_FILES = [ALPHA_PATH, "scribe-output/alpha.ast.json", "scribe.config.json"];

export const lines = (text: string) => text.split("\n").filter(Boolean);

/** The staging directory of the run these claude arguments start. */
export const stagingFromSession = (args: string[]) => stagingFromPrompt(args[args.indexOf("-p") + 1] as string);

export function session(write: (staging: string) => void, code = 0): ClaudeRun {
  return async (args) => {
    write(stagingFromSession(args));
    return { code, stdout: "session output", stderr: "" };
  };
}

export function stageRevisedAlpha(s: string): void {
  stageSkill(s, "alpha", REVISED);
  writeManifest(s, [{ id: "alpha", action: "revised" }]);
}

/** The helpers bound to the current test's project; `getRoot` is read on every call. */
export function commitHelpers(getRoot: () => string) {
  /** One claimed hook run; `stateDir` (relative to the project) is where graph.db is. */
  async function runOnce(
    claude: ClaudeRun = session(stageRevisedAlpha),
    env: NodeJS.ProcessEnv = {},
    stateDir = "scribe-output"
  ) {
    const root = getRoot();
    const claim = claimUpdateRun(path.join(root, stateDir), {
      by: "hook",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
    await runUpdate(root, claim.token, ["alpha"], { claude, env: cleanEnv(env), cliScript: DIST });
    const state = JSON.parse(readRel(root, `${stateDir}/.update-skills.json`)) as {
      complete?: boolean;
      commit?: string;
      uncommitted?: string;
    };
    return { report: readRel(root, path.join(stateDir, UPDATE_REPORT_FILE)), state };
  }

  const head = () => git(getRoot(), "rev-parse", "HEAD").trim();

  /** `core` are extra git options, e.g. one that keeps a hook already in place from running. */
  function commitNoScribeOutputIgnore(...core: string[]): void {
    writeRel(getRoot(), ".gitignore", "node_modules\n");
    git(getRoot(), "add", ".gitignore");
    git(getRoot(), ...core, "commit", "-q", "-m", "stop ignoring scribe-output");
  }

  return {
    runOnce,
    head,
    committedFiles: () => lines(git(getRoot(), "show", "--name-only", "--format=", "HEAD")).sort(),
    staged: () => lines(git(getRoot(), "diff", "--cached", "--name-only")),
    /** What is staged, as `<letter> <path>`. */
    stagedChanges: () => lines(git(getRoot(), "diff", "--cached", "--name-status", "--no-renames")),
    status: () => lines(git(getRoot(), "status", "--porcelain", "--untracked-files=all")),
    /** Replaces the fixture's ignore rules with none for scribe-output/, as a consumer that commits it. */
    trackScribeOutput: () => commitNoScribeOutputIgnore(),
    /** `trackScribeOutput` for a test whose pre-commit hook is already in place. */
    trackScribeOutputWithoutHooks: () => commitNoScribeOutputIgnore("-c", "core.hooksPath=/dev/null"),
    /** The result was left uncommitted: HEAD unmoved, the revision on disk, report and state say why. */
    assertUncommitted(r: Awaited<ReturnType<typeof runOnce>>, before: string, why: RegExp): void {
      assert.equal(head(), before, "nothing was committed");
      assert.equal(r.state.commit, undefined);
      assert.match(r.state.uncommitted ?? "", why);
      const line = lines(r.report).find((l) => l.startsWith("- changes are left uncommitted"));
      assert.match(line ?? "", why);
      assert.doesNotMatch(r.report, /^- commit: /m);
    },
  };
}
