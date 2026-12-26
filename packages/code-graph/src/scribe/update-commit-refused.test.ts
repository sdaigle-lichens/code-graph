// Unattended update runs that must not commit (update-commit.ts), on real git repositories: a run that
// finished no concept, a dirty file of the run, a merge, rebase, cherry-pick or revert in progress, a detached HEAD,
// CODE_GRAPH_AUTO_COMMIT=0 and a refused commit (hook, locked index) commit nothing and say why. Also the
// writing of the state `.gitignore` (state-ignore.ts).
// Only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { maybeStartUpdate, updateHookMessage } from "./update-run.js";
import { ensureStateIgnore, stateIgnorePatterns, STATE_IGNORE_HEADER } from "./state-ignore.js";
import {
  assertDist,
  buildBehindProject,
  cleanEnv,
  git,
  makeBase,
  readRel,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, lines, session, stageRevisedAlpha } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, staged, status, trackScribeOutput, trackScribeOutputWithoutHooks, assertUncommitted } =
  commitHelpers(() => root);

describe("a run that must not commit", () => {
  it("an incomplete run that finished no concept, with the line before To finish", async () => {
    const before = head();
    const r = await runOnce(session((s) => writeManifest(s, [{ id: "alpha", action: "failed" }])));
    assertUncommitted(r, before, /nothing to commit/);
    assert.deepEqual(status(), []);
    assert.ok(r.report.indexOf("left uncommitted") < r.report.indexOf("## To finish"));
  });

  for (const file of [ALPHA_PATH, "scribe.config.json"]) {
    it(`${file} had an uncommitted change before the run`, async () => {
      writeRel(root, file, readRel(root, file) + "\n");
      const before = head();
      const r = await runOnce();
      assert.equal(r.state.complete, true, r.report);
      assertUncommitted(r, before, new RegExp(`before the run: .*${file.replace(/\./g, "\\.")}`));
      assert.deepEqual(staged(), []);
    });
  }

  it("the concept's .enriched.json had an uncommitted change before the run", async () => {
    trackScribeOutput();
    writeRel(root, "scribe-output/alpha.enriched.json", '{ "concept": "alpha", "vertices": [], "edges": [] }\n');
    const before = head();
    assertUncommitted(await runOnce(), before, /before the run: .*scribe-output\/alpha\.enriched\.json/);
  });

  it("during a revert", async () => {
    for (const value of ["first", "second"]) {
      writeRel(root, "src/beta/b.ts", `export const ${value} = 1;\n`);
      git(root, "commit", "-q", "-am", value);
    }
    assert.throws(() => git(root, "revert", "--no-edit", "HEAD~1"), "the revert stops on a conflict");
    const before = head();
    assertUncommitted(await runOnce(), before, /a revert was in progress/);
  });

  it("an untracked sub-concept file of the concept is not the run's: it stays out of the commit", async () => {
    writeRel(root, ".claude/skills/alpha/sub-concepts/mine.md", "mine\n");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.ok(!lines(git(root, "show", "--name-only", "--format=", "HEAD")).some((f) => f.includes("sub-concepts")));
    assert.ok(status().includes("?? .claude/skills/alpha/sub-concepts/mine.md"), status().join(" | "));
  });

  for (const [operation, args] of [
    ["merge", ["merge", "other"]],
    ["rebase", ["rebase", "other"]],
    ["cherry-pick", ["cherry-pick", "other"]],
  ] as const) {
    it(`during a ${operation}`, async () => {
      git(root, "switch", "-q", "-c", "other");
      writeRel(root, "src/beta/b.ts", "export const theirs = 1;\n");
      git(root, "commit", "-q", "-am", "theirs");
      git(root, "switch", "-q", "main");
      writeRel(root, "src/beta/b.ts", "export const ours = 1;\n");
      git(root, "commit", "-q", "-am", "ours");
      assert.throws(() => git(root, ...args), "the operation stops on a conflict");
      const before = head();
      assertUncommitted(await runOnce(), before, new RegExp(`a ${operation} was in progress`));
    });
  }

  it("with a squash merge waiting to be committed, whose message survives", async () => {
    git(root, "switch", "-q", "-c", "other");
    writeRel(root, "src/beta/other.ts", "export const theirs = 1;\n");
    git(root, "add", "src/beta/other.ts");
    git(root, "commit", "-q", "-m", "theirs");
    git(root, "switch", "-q", "main");
    git(root, "merge", "--squash", "other");
    const before = head();
    assertUncommitted(await runOnce(), before, /a squash merge was in progress/);
    assert.ok(fs.existsSync(path.join(root, ".git/SQUASH_MSG")));
  });

  it("on a detached HEAD", async () => {
    git(root, "switch", "-q", "--detach");
    const before = head();
    assertUncommitted(await runOnce(), before, /HEAD is detached/);
  });

  it("after the branch changed during the run", async () => {
    const before = head();
    const r = await runOnce(
      session((s) => {
        git(root, "switch", "-q", "-c", "elsewhere");
        stageRevisedAlpha(s);
      })
    );
    assertUncommitted(r, before, /branch changed during the run/);
  });

  it("with CODE_GRAPH_AUTO_COMMIT=0", async () => {
    const before = head();
    const r = await runOnce(session(stageRevisedAlpha), { CODE_GRAPH_AUTO_COMMIT: "0" });
    assert.equal(r.state.complete, true, r.report);
    assertUncommitted(r, before, /CODE_GRAPH_AUTO_COMMIT=0/);
    const trigger = await maybeStartUpdate(root, { env: cleanEnv(), claudeAvailable: () => false });
    assert.match(updateHookMessage(trigger) ?? "", /Left uncommitted because .*CODE_GRAPH_AUTO_COMMIT=0/);
  });

  it("when a hook refuses the commit: it ran once, nothing stays staged, the report has its words", async () => {
    const ran = path.join(base, "hook-ran");
    writeRel(root, ".git/hooks/pre-commit", `#!/bin/sh\necho run >> '${ran}'\necho 'no commits today' >&2\nexit 1\n`);
    fs.chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
    trackScribeOutputWithoutHooks();
    const before = head();
    const r = await runOnce();
    assertUncommitted(r, before, /git commit failed \(exit 1\): .*no commits today/);
    assert.equal(r.state.complete, true);
    assert.equal(fs.readFileSync(ran, "utf8"), "run\n");
    assert.deepEqual(staged(), [], "the new files the runner added are unstaged again");
    assert.ok(status().includes("?? scribe-output/.gitignore"), status().join(" | "));
    assert.ok(status().includes(` M ${ALPHA_PATH}`), status().join(" | "));
  });

  it("when the index is locked", async () => {
    writeRel(root, ".git/index.lock", "");
    const before = head();
    const r = await runOnce();
    assertUncommitted(r, before, /git (add|commit) failed.*index\.lock/);
    assert.ok(fs.existsSync(path.join(root, ".git/index.lock")), "another process's lock is left alone");
  });
});

describe("the state .gitignore", () => {
  it("is created with every state file and written once", () => {
    const dir = path.join(base, "state");
    fs.mkdirSync(dir);
    ensureStateIgnore(dir);
    const first = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    assert.deepEqual(lines(first), [STATE_IGNORE_HEADER, ...stateIgnorePatterns()]);
    for (const name of [".update-skills.head", ".update-skills.json", "update-staging/", "ambiguous-renames.json"]) {
      assert.ok(lines(first).includes(`/${name}`), name);
    }
    ensureStateIgnore(dir);
    assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), first);
  });

  it("only appends: a user's lines, CRLF endings and a missing final newline survive", () => {
    const dir = path.join(base, "state");
    const mine = "*.tmp\r\n/update-staging/\r\n!keep.me";
    writeRel(dir, ".gitignore", mine);
    ensureStateIgnore(dir, "other.db");
    const after = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    assert.ok(after.startsWith(`${mine}\r\n`), after);
    assert.equal(after.split("\r\n").filter((l) => l === "/update-staging/").length, 1);
    assert.ok(after.includes("/other.db*\r\n"));
  });
});
