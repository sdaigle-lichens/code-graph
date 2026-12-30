// A hook-started update run in a local install (task 092) commits nothing, writes no tracked .gitignore,
// and its report and hook message say why. On a real git project; only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_NO_COMMIT_REASON, writeInstallMode } from "../install-mode.js";
import { updateHookMessage } from "./update-run.js";
import { assertDist, buildBehindProject, git, makeBase, readRel } from "./update-fixture.js";
import { commitHelpers, session, stageRevisedAlpha } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head } = commitHelpers(() => root);

describe("a hook-started run in a local install", () => {
  it("commits nothing, leaves .gitignore alone and says it is a local install", async () => {
    writeInstallMode(root, "local");
    const gitignoreBefore = fs.existsSync(path.join(root, ".gitignore")) ? readRel(root, ".gitignore") : null;
    // The fixture was built as a shared install, whose extract left the ignore file.
    fs.rmSync(path.join(root, "scribe-output/.gitignore"), { force: true });
    const before = head();
    const r = await runOnce(session(stageRevisedAlpha));
    assert.equal(r.state.complete, true, r.report);
    assert.equal(head(), before, "nothing was committed");
    assert.equal(r.state.commit, undefined);
    assert.equal(r.state.uncommitted, LOCAL_NO_COMMIT_REASON);
    assert.match(
      r.report,
      /^- local install: nothing was committed because this project is a local code-graph install/m
    );
    assert.doesNotMatch(r.report, /^- commit: /m);
    const gitignoreAfter = fs.existsSync(path.join(root, ".gitignore")) ? readRel(root, ".gitignore") : null;
    assert.equal(gitignoreAfter, gitignoreBefore);
    assert.equal(fs.existsSync(path.join(root, "scribe-output/.gitignore")), false);
    // The runner's state files are excluded instead.
    const exclude = readRel(root, ".git/info/exclude");
    assert.match(exclude, /\/scribe-output\/\.update-skills\.json/);
    assert.match(exclude, /\/scribe-output\/update-skills-report\.md/);
    assert.equal(
      git(root, "status", "--porcelain", "--untracked-files=all", "--", "scribe-output/.update-skills.json"),
      ""
    );
  });

  it("the hook message announces a local run without promising a commit", () => {
    const t = { started: true, local: true, firstRun: true, concepts: ["alpha"], reportPath: "r.md" };
    const msg = updateHookMessage(t) ?? "";
    assert.match(msg, /local install, nothing will be committed/);
    assert.doesNotMatch(msg, /commits its own files/);
    assert.match(updateHookMessage({ ...t, local: false }) ?? "", /commits its own files/, "a shared install does");
  });

  it("the finished announcement names the reason, not git diff", () => {
    const msg =
      updateHookMessage({
        started: false,
        concepts: [],
        finished: { exitCode: 0, reportPath: "r.md", complete: true, uncommitted: LOCAL_NO_COMMIT_REASON },
      }) ?? "";
    assert.match(msg, /Nothing was committed because this project is a local code-graph install/);
    assert.doesNotMatch(msg, /git diff/);
  });
});
