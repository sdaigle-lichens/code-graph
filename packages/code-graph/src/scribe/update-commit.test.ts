// The commit of a complete unattended update run (update-commit.ts), on real git repositories: a complete
// run commits exactly the files it changed and leaves everything else as it was, a linked worktree and a
// project nested below the repository top included. A modified .ast.json does not block. Runs that must not
// commit: update-commit-refused.test.ts; state files and `.gitignore`: update-commit-state.test.ts.
// Only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  claimUpdateRun,
  conceptsBehindHead,
  maybeStartUpdate,
  runUpdate,
  updateHookMessage,
  UPDATE_REPORT_FILE,
} from "./update-run.js";
import { stateIgnorePatterns } from "./state-ignore.js";
import {
  ALPHA_SRC,
  CONCEPTS,
  DIST,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  git,
  gitInitCommit,
  makeBase,
  mustCg,
  readRel,
  stageSkill,
  writeManifest,
  writeProjectFiles,
  writeRel,
} from "./update-fixture.js";
import {
  ALPHA_PATH,
  REVISED,
  RUN_FILES,
  commitHelpers,
  lines,
  session,
  stageRevisedAlpha,
} from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const {
  runOnce,
  head,
  committedFiles,
  staged,
  status,
  trackScribeOutput,
  trackScribeOutputWithoutHooks,
  assertUncommitted,
} = commitHelpers(() => root);

describe("a complete run whose files were clean", () => {
  it("makes one commit of the files it changed and leaves every other change as it was", async () => {
    writeRel(root, "src/beta/b.ts", "export const staged = 1;\n");
    git(root, "add", "src/beta/b.ts");
    writeRel(root, "tsconfig.json", readRel(root, "tsconfig.json") + "\n");
    writeRel(root, "notes.txt", "mine\n");
    const before = head();

    const r = await runOnce();

    assert.equal(r.state.complete, true, r.report);
    assert.equal(git(root, "rev-list", "--count", `${before}..HEAD`).trim(), "1");
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(staged(), ["src/beta/b.ts"]);
    assert.deepEqual(status().sort(), [" M tsconfig.json", "?? notes.txt", "M  src/beta/b.ts"].sort());
    assert.equal(git(root, "log", "-1", "--format=%s").trim(), "docs(skills): unattended update (alpha 1.1)");
    assert.match(git(root, "log", "-1", "--format=%b"), /## Installed by the runner[\s\S]*alpha: revised/);
    const sha = r.state.commit as string;
    assert.ok(head().startsWith(sha) && sha.length >= 12, sha);
    assert.match(r.report, new RegExp(`^- commit: ${sha} docs\\(skills\\): unattended update \\(alpha 1\\.1\\)`, "m"));

    const trigger = await maybeStartUpdate(root, { env: cleanEnv(), claudeAvailable: () => false });
    assert.ok(updateHookMessage(trigger)?.includes(`Committed as ${sha}.`), updateHookMessage(trigger) ?? "no message");
  });

  it("does not leave a concept whose globs match its own SKILL.md behind its own commit", async () => {
    fs.rmSync(base, { recursive: true, force: true });
    base = makeBase();
    root = buildBehindProject(base, {
      ...CONCEPTS,
      alpha: { ...CONCEPTS.alpha, globs: ["src/alpha/**", ".claude/skills/alpha/**"] },
    });
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(await conceptsBehindHead(root), []);
    const trigger = await maybeStartUpdate(root, {
      env: cleanEnv(),
      intervalMinutes: 0,
      claudeAvailable: () => true,
      spawn: () => assert.fail("no new run"),
    });
    assert.equal(trigger.started, false);

    // A person's later commit under the same globs, leaving the SKILL.md alone, counts again.
    writeRel(root, ".claude/skills/alpha/notes.md", "By hand.\n");
    git(root, "add", "-A", ".claude/skills/alpha");
    git(root, "commit", "-q", "-m", "alpha: note");
    assert.deepEqual(await conceptsBehindHead(root), ["alpha"]);
  });

  it("starts no run at the stop right after its commit, though the skill-list record is one commit behind", async () => {
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    const summary = JSON.parse(mustCg(root, ["skills", "status", "--summary"])) as { list: { commits: number } };
    assert.ok(summary.list.commits >= 1, JSON.stringify(summary.list));
    const after = head();
    for (let stop = 0; stop < 2; stop++) {
      const trigger = await maybeStartUpdate(root, {
        env: cleanEnv(),
        intervalMinutes: 0,
        claudeAvailable: () => true,
        spawn: () => assert.fail("no new run"),
      });
      assert.equal(trigger.started, false);
      assert.equal(trigger.reason, "no concept behind HEAD");
    }
    assert.equal(head(), after);
  });

  it("commits a .ast.json that was already modified: one commit, nothing left", async () => {
    const ast = "scribe-output/alpha.ast.json";
    writeRel(root, ast, readRel(root, ast) + "\n");
    const before = head();
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.equal(git(root, "rev-list", "--count", `${before}..HEAD`).trim(), "1");
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), []);
  });

  it("commits in a linked worktree, on its branch, and leaves the main checkout alone", async () => {
    const main = root;
    const mainHead = head();
    root = path.join(base, "linked");
    git(main, "worktree", "add", "-q", "-b", "worker", root);
    fs.symlinkSync(fs.realpathSync(path.join(main, "node_modules")), path.join(root, "node_modules"), "dir");
    mustCg(root, ["apply", "alpha", "beta"]);
    assert.deepEqual(status(), []);

    // A draft that keeps the skill's stamp, as a session's copy of the SKILL.md does.
    const r = await runOnce(
      session((staging) => {
        stageSkill(staging, "alpha", readRel(root, ALPHA_PATH) + "\nBefore any discount.\n");
        writeManifest(staging, [{ id: "alpha", action: "revised" }]);
      })
    );

    assert.ok(r.state.commit, r.report);
    // No --in-worktree from the runner: the stamped skill keeps its stamp and the repo record stays for main.
    assert.deepEqual(
      committedFiles(),
      RUN_FILES.filter((f) => f !== "scribe.config.json")
    );
    assert.match(r.report, /not stamped, left for the main checkout .*: alpha, the repo-level record$/m);
    assert.doesNotMatch(r.report, /record was advanced/);
    const stamp = /last-update: .*/;
    assert.equal(stamp.exec(readRel(root, ALPHA_PATH))?.[0], stamp.exec(readRel(main, ALPHA_PATH))?.[0]);
    assert.equal(git(root, "branch", "--show-current").trim(), "worker");
    assert.deepEqual(status(), []);
    assert.equal(git(main, "rev-parse", "HEAD").trim(), mainHead);
    assert.equal(git(main, "status", "--porcelain").trim(), "");
  });

  it("commits with graph.db moved by dbPath, ignoring the state next to it", async () => {
    const config = JSON.parse(readRel(root, "scribe.config.json"));
    config.dbPath = "state/other.db";
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
    git(root, "commit", "-q", "-am", "move the store");
    mustCg(root, ["apply", "alpha", "beta"]);
    const claim = claimUpdateRun(path.join(root, "state"), {
      by: "hook",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.ok(claim.claimed);

    await runUpdate(root, claim.token, ["alpha"], {
      claude: session(stageRevisedAlpha),
      env: cleanEnv(),
      cliScript: DIST,
    });

    const report = readRel(root, `state/${UPDATE_REPORT_FILE}`);
    assert.match(report, /^- commit: /m);
    assert.ok(lines(readRel(root, "state/.gitignore")).includes("/other.db*"));
    assert.ok(committedFiles().includes("state/.gitignore"), committedFiles().join(", "));
    assert.deepEqual(status(), []);
  });

  it("writes its report when the ambiguous-renames section cannot be built", async () => {
    // A record without a score makes the section throw.
    const record = { concept: "alpha", oldKey: "gone", oldName: "a", newKey: "new", newName: "b" };
    writeRel(root, "scribe-output/ambiguous-renames.json", JSON.stringify({ renames: [record] }));
    const r = await runOnce();
    assert.match(r.report, /^- commit: /m);
    assert.match(r.report, /## Ambiguous renames left for a person\n\nThe section could not be built: .*toFixed/);
    assert.equal(r.state.complete, true);
  });

  it("shows nothing from a tracked scribe-output/ in git status after the commit", async () => {
    trackScribeOutput();
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.ok(committedFiles().includes("scribe-output/.gitignore"));
    assert.deepEqual(status(), []);
    const ignore = readRel(root, "scribe-output/.gitignore");
    for (const p of stateIgnorePatterns()) assert.ok(lines(ignore).includes(p), p);
  });

  it("leaves a state .gitignore with a user's uncommitted line out of the commit", async () => {
    trackScribeOutput();
    writeRel(root, "scribe-output/.gitignore", "mine.txt\n");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.ok(!committedFiles().includes("scribe-output/.gitignore"));
    assert.equal(lines(readRel(root, "scribe-output/.gitignore"))[0], "mine.txt");
  });

  it("commits a concept the session created, and the files of one it removed", async () => {
    writeRel(root, "src/gamma/g.ts", "export function triple(n: number): number {\n  return n * 3;\n}\n");
    git(root, "add", "src/gamma/g.ts");
    git(root, "commit", "-q", "-m", "gamma");
    const r = await runOnce(
      session((s) => {
        const removed = cg(root, ["delete-concept", "beta", "--yes", "--keep-enriched"]);
        assert.equal(removed.code, 0, removed.stderr);
        const config = JSON.parse(readRel(root, "scribe.config.json"));
        config.concepts.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
        writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
        stageRevisedAlpha(s);
        stageSkill(s, "gamma", "---\nname: gamma\ndescription: Triples.\n---\n\n# gamma\n\n`triple(n)`.\n");
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "gamma", action: "created" },
          // A removal is the run's only when the manifest names it.
          { id: "beta", action: "untouched", reason: "removed" },
        ]);
      })
    );
    assert.ok(r.state.commit, r.report);
    const files = committedFiles();
    // A new concept's .ast.json is ignored from the start, also where older ones are tracked.
    assert.ok(!files.includes("scribe-output/gamma.ast.json"), files.join(", "));
    for (const f of [...RUN_FILES, ".claude/skills/gamma/SKILL.md"]) {
      assert.ok(files.includes(f), `${f} in ${files.join(", ")}`);
    }
    assert.ok(files.includes("scribe-output/beta.ast.json"), files.join(", "));
    assert.match(git(root, "log", "-1", "--format=%s"), /alpha 1\.1, gamma 1\.0, beta removed/);
    assert.deepEqual(status(), []);
  });
});

describe("review fixes: what a complete run takes", () => {
  it("leaves a dirty .ast.json of a concept the run does not cover uncommitted", async () => {
    const ast = "scribe-output/beta.ast.json";
    writeRel(root, ast, readRel(root, ast) + "\n");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), [` M ${ast}`]);
  });

  it("commits the removal of a removed concept, though its .ast.json was dirty before", async () => {
    const ast = "scribe-output/beta.ast.json";
    writeRel(root, ast, readRel(root, ast) + "\n");
    const r = await runOnce(
      session((s) => {
        const removed = cg(root, ["delete-concept", "beta", "--yes", "--keep-enriched"]);
        assert.equal(removed.code, 0, removed.stderr);
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "untouched", reason: "removed" },
        ]);
      })
    );
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), [...RUN_FILES, ast].sort());
    assert.deepEqual(status(), []);
  });

  it("a tracked sub-concept file that was dirty before the run is not the run's: it stays out of the commit", async () => {
    const sub = ".claude/skills/alpha/sub-concepts/notes.md";
    writeRel(root, sub, "one\n");
    git(root, "add", sub);
    git(root, "commit", "-q", "-m", "alpha sub-concept");
    writeRel(root, sub, "two\n");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), [` M ${sub}`]);
  });

  it("a file with glob characters in its name that the run did not write stays out", async () => {
    writeRel(root, "notes [draft]*.md", "mine\n");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(status(), ['?? "notes [draft]*.md"']);
  });

  it("a session-claimed run never commits, even when every file it changed was clean", () => {
    const claim = claimUpdateRun(path.join(root, "scribe-output"), {
      by: "session",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: false,
    });
    assert.ok(claim.claimed);
    const before = head();
    writeRel(root, ALPHA_PATH, REVISED);

    mustCg(root, ["refresh-skills", "--finish-update"]);

    assert.equal(head(), before);
    assert.match(readRel(root, `scribe-output/${UPDATE_REPORT_FILE}`), /session's own run never commits/);
    assert.deepEqual(status(), [` M ${ALPHA_PATH}`]);
  });

  for (const value of ["false", "off", "no", "OFF"]) {
    it(`CODE_GRAPH_AUTO_COMMIT=${value} leaves the files uncommitted and says so`, async () => {
      const before = head();
      const r = await runOnce(session(stageRevisedAlpha), { CODE_GRAPH_AUTO_COMMIT: value });
      assert.equal(r.state.complete, true, r.report);
      assertUncommitted(r, before, new RegExp(`CODE_GRAPH_AUTO_COMMIT=${value}`));
    });
  }

  it("with a squash merge that stopped on a conflict, leaves the result uncommitted", async () => {
    git(root, "switch", "-q", "-c", "other");
    writeRel(root, "src/beta/b.ts", "export const theirs = 1;\n");
    git(root, "commit", "-q", "-am", "theirs");
    git(root, "switch", "-q", "main");
    writeRel(root, "src/beta/b.ts", "export const ours = 1;\n");
    git(root, "commit", "-q", "-am", "ours");
    assert.throws(() => git(root, "merge", "--squash", "other"), "the squash stops on a conflict");
    const before = head();
    assertUncommitted(await runOnce(), before, /a squash merge was in progress/);
    assert.ok(fs.existsSync(path.join(root, ".git/SQUASH_MSG")));
  });

  it("a hook that leaves a background process holding its output does not hold the commit", async () => {
    trackScribeOutputWithoutHooks();
    // The hook records the background sleep's pid so the test can kill it: no orphan outlives the test.
    writeRel(
      root,
      ".git/hooks/pre-commit",
      '#!/bin/sh\nsleep 60 &\necho $! > "$(git rev-parse --git-dir)/hook-pid"\nexit 0\n'
    );
    fs.chmodSync(path.join(root, ".git/hooks/pre-commit"), 0o755);
    const started = Date.now();
    try {
      const r = await runOnce();
      assert.ok(r.state.commit, r.report);
      // A runner that waited for the held output would take at least the 60 s sleep; 30 s leaves room under load.
      assert.ok(Date.now() - started < 30_000, `the run waited ${Date.now() - started} ms for the background process`);
      assert.deepEqual(committedFiles(), [...RUN_FILES, "scribe-output/.gitignore"].sort());
    } finally {
      const pidFile = path.join(root, ".git/hook-pid");
      if (fs.existsSync(pidFile)) {
        try {
          process.kill(Number(fs.readFileSync(pidFile, "utf8").trim()));
        } catch {
          // already exited
        }
      }
    }
  });

  it("a state .gitignore marked with git add -N, holding a user's line, stays out and is not overwritten", async () => {
    trackScribeOutput();
    writeRel(root, "scribe-output/.gitignore", "mine.txt\n");
    git(root, "add", "-N", "scribe-output/.gitignore");
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.equal(lines(readRel(root, "scribe-output/.gitignore"))[0], "mine.txt");
  });
});

describe("review fixes: a project nested below the repository top", () => {
  it("commits its own files under the repository's paths and leaves what is outside it", async () => {
    const outer = path.join(base, "outer");
    const app = path.join(outer, "packages", "app");
    writeProjectFiles(app);
    gitInitCommit(outer, "initial: alpha and beta");
    mustCg(app, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    mustCg(app, ["skills", "stamp", "--bump", "initial"]);
    mustCg(app, ["extract", "alpha", "beta"]);
    mustCg(app, ["apply", "alpha", "beta"]);
    git(outer, "add", "-A");
    git(outer, "add", "-f", "packages/app/scribe-output/alpha.ast.json", "packages/app/scribe-output/beta.ast.json");
    git(outer, "commit", "-q", "-m", "stamp concept skills 1.0 and graph");
    writeRel(
      app,
      "src/alpha/a.ts",
      ALPHA_SRC +
        "\n/** Total after a percentage discount. */\nexport function computeDiscountedTotal(prices: number[], percent: number): number {\n  return computeTotal(prices) * (1 - percent / 100);\n}\n"
    );
    git(outer, "add", "-A");
    git(outer, "commit", "-q", "-m", "alpha: add computeDiscountedTotal");
    writeRel(outer, "notes.txt", "outside the project\n");
    writeRel(app, "unrelated.txt", "mine\n");
    root = app;
    const before = head();

    const r = await runOnce();

    assert.ok(r.state.commit, r.report);
    assert.equal(git(app, "rev-list", "--count", `${before}..HEAD`).trim(), "1");
    assert.deepEqual(
      lines(git(app, "show", "--name-only", "--format=", "HEAD")).sort(),
      RUN_FILES.map((f) => `packages/app/${f}`).sort()
    );
    assert.deepEqual(lines(git(outer, "status", "--porcelain", "--untracked-files=all")).sort(), [
      "?? notes.txt",
      "?? packages/app/unrelated.txt",
    ]);
  });
});
