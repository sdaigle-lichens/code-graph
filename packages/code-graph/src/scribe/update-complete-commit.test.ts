// A complete unattended run (task 097) commits only the files it wrote or installed, and a commit that git
// reports as failed is the runner's only when HEAD holds exactly its files. Real git repositories, stores and CLI
// processes (a concurrent edit under sub-concepts during the run, a concept added during the run, a concurrent
// commit at the moment of a refused commit); only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { assertDist, buildBehindProject, git, makeBase, CONCEPTS, readRel, writeRel } from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, lines, RUN_FILES, session, stageRevisedAlpha } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status, trackScribeOutputWithoutHooks } = commitHelpers(() => root);

const SUB = ".claude/skills/alpha/sub-concepts/claims.md";

describe("a complete run commits only its own files", () => {
  it("a sub-concepts file edited by someone else during the run stays uncommitted and is named", async () => {
    writeRel(root, SUB, "one\n");
    git(root, "add", SUB);
    git(root, "commit", "-q", "-m", "alpha sub-concept");
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        writeRel(root, SUB, "one\ntwo, unfinished\n");
        writeRel(root, ".claude/skills/alpha/sub-concepts/new.md", "fresh\n");
      })
    );
    assert.equal(r.state.complete, true, r.report);
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), [` M ${SUB}`, "?? .claude/skills/alpha/sub-concepts/new.md"]);
    assert.match(r.report, /left uncommitted: .*claims\.md/);
    assert.match(r.report, /left uncommitted: .*new\.md/);
  });

  it("a concept added to scribe.config.json during the run is not committed, nor is the file", async () => {
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        const config = JSON.parse(readRel(root, "scribe.config.json"));
        config.concepts.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
        writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
      })
    );
    assert.equal(r.state.complete, true, r.report);
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), [ALPHA_PATH, "scribe-output/alpha.ast.json"]);
    assert.ok(status().includes(" M scribe.config.json"), status().join(" | "));
    assert.match(r.report, /scribe\.config\.json is not committed.*concept gamma \(added\)/);
    assert.ok(JSON.parse(readRel(root, "scribe.config.json")).concepts.gamma, "the person's declaration stays");
  });

  it("scribe.config.json is committed when every difference is the run's", async () => {
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), []);
    assert.ok(
      Object.keys(JSON.parse(readRel(root, "scribe.config.json")).concepts).includes(Object.keys(CONCEPTS)[0] as string)
    );
  });
});

/** A pre-commit hook that makes a commit of its own the way another process would, then refuses. */
function racingHook(extraFile: string | null): void {
  // GIT_INDEX_FILE is the index of the commit being made: what it holds is exactly the run's files.
  const script = [
    "#!/bin/sh",
    ...(extraFile ? [`echo other > '${extraFile}'`, `git add -- '${extraFile}'`] : []),
    "tree=$(git write-tree) || exit 2",
    "c=$(git commit-tree \"$tree\" -p HEAD -m 'another process') || exit 2",
    'git update-ref HEAD "$c" || exit 2',
    // What a finished commit leaves: the real index holds the new HEAD.
    'cp "$GIT_INDEX_FILE" "$(git rev-parse --git-dir)/index"',
    "echo 'refused after the fact' >&2",
    "exit 1",
    "",
  ].join("\n");
  const hook = path.join(root, ".git/hooks/pre-commit");
  fs.writeFileSync(hook, script);
  fs.chmodSync(hook, 0o755);
}

describe("when git reports the commit failed and HEAD moved", () => {
  it("a commit that holds more than the run's files is another process's: reported as failed, with git's text", async () => {
    trackScribeOutputWithoutHooks();
    racingHook("other-process.txt");
    const before = head();
    const r = await runOnce();
    assert.notEqual(head(), before, "the other process's commit moved HEAD");
    assert.equal(r.state.commit, undefined, r.report);
    assert.match(r.state.uncommitted ?? "", /git commit failed \(exit 1\): .*refused after the fact/);
    assert.doesNotMatch(r.report, /^- commit: /m);
    assert.match(r.report, /left uncommitted .*because git commit failed.*refused after the fact/);
    assert.ok(lines(git(root, "show", "--name-only", "--format=", "HEAD")).includes("other-process.txt"));
  });

  it("a commit that holds exactly the run's files is its own: reported, with git's text", async () => {
    trackScribeOutputWithoutHooks();
    racingHook(null);
    const before = head();
    const r = await runOnce();
    assert.notEqual(head(), before);
    assert.equal(r.state.commit, head().slice(0, 12), r.report);
    assert.match(r.report, /^- commit: .*git reported: .*refused after the fact/m);
    assert.deepEqual(status(), []);
  });
});
