// A complete unattended run with the baseline record present (`scribe-output/.update-skills.baseline.json`,
// written by the runner before the session and rewritten after it) still commits the run's own files as
// before, leaves the record out of the commit, and cleans up: the record and the staging directory are gone
// once the staged drafts are installed. The record is one more state file beside the staging directory,
// so the run's snapshot and commit ignore it. Real git, the built CLI, a fake `claude` that stages.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { baselinePathFor, stagingDirFor } from "./update-staging.js";
import { assertDist, buildBehindProject, git, makeBase } from "./update-fixture.js";
import { commitHelpers, RUN_FILES, session, stageRevisedAlpha } from "./update-commit-fixture.js";

let base: string;
let root: string;
const h = commitHelpers(() => root);

beforeEach(() => {
  assertDist();
  base = makeBase("cg-commit-baseline-");
  root = buildBehindProject(base);
  h.trackScribeOutput();
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("a complete run with the baseline record present", () => {
  it("commits the run's own files, not the record, and leaves no record or staging directory behind", async () => {
    const before = h.head();
    const record = baselinePathFor(stagingDirFor(path.join(root, "scribe-output")));
    // A record from an earlier run that the new run resets and rewrites.
    fs.writeFileSync(
      record,
      JSON.stringify({ alpha: { path: ".claude/skills/alpha/SKILL.md", sha256: "0".repeat(64) } })
    );

    const r = await h.runOnce(session(stageRevisedAlpha));

    assert.equal(r.state.complete, true, r.report);
    assert.notEqual(h.head(), before, "the complete run committed");
    assert.ok(h.head().startsWith(r.state.commit ?? "\u0000"), `state names ${r.state.commit}, HEAD is ${h.head()}`);
    // The runner appends its state ignore lines to scribe-output/.gitignore; that file is the only one beyond the run's own.
    const committed = h.committedFiles();
    assert.deepEqual(
      committed.filter((f) => f !== "scribe-output/.gitignore"),
      [...RUN_FILES].sort()
    );
    assert.equal(
      committed.some((f) => f.includes("baseline")),
      false,
      committed.join(", ")
    );
    assert.match(git(root, "show", "HEAD:scribe-output/.gitignore"), /^\/\.update-skills\.baseline\.json$/m);
    assert.equal(fs.existsSync(record), false, "the record is removed with the staging directory");
    assert.equal(fs.existsSync(stagingDirFor(path.join(root, "scribe-output"))), false, "staging is cleaned up");
    assert.deepEqual(
      h.status().filter((l) => l.includes("baseline")),
      []
    );
  });
});
