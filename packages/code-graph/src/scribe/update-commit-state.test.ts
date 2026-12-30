// The runner's state files and `.gitignore` files around the commit of an unattended update run
// (update-commit.ts, state-ignore.ts), on real git repositories: state files git tracks are never committed
// and are named with the command that untracks them, and what the user staged or wrote in a `.gitignore`
// is left as it was. Only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { claimUpdateRun, maybeStartUpdate, updateHookMessage, UPDATE_REPORT_FILE } from "./update-run.js";
import { ensureStateIgnore, STATE_IGNORE_HEADER } from "./state-ignore.js";
import {
  DIST,
  assertDist,
  buildBehindProject,
  cleanEnv,
  git,
  makeBase,
  mustCg,
  readRel,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, RUN_FILES, commitHelpers, lines, session, stageRevisedAlpha } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, stagedChanges, status, trackScribeOutput } = commitHelpers(() => root);

describe("state files git already tracks", () => {
  const TRACKED = ["scribe-output/.update-skills.head", `scribe-output/${UPDATE_REPORT_FILE}`];
  // The fixture tracks its .ast.json files: the same notice names them.
  const AST = ["scribe-output/alpha.ast.json", "scribe-output/beta.ast.json"];
  const COMMAND = `git rm --cached ${[...TRACKED, ...AST].join(" ")} && git commit -m 'stop tracking code-graph state files'`;

  beforeEach(() => {
    for (const f of TRACKED) writeRel(root, f, "old\n");
    git(root, "add", "-f", ...TRACKED);
    git(root, "commit", "-q", "-m", "state files committed by mistake");
    // Modified before the run: neither blocks the commit nor goes into it.
    writeRel(root, TRACKED[0] as string, "newer\n");
  });

  const stop = () => maybeStartUpdate(root, { env: cleanEnv(), claudeAvailable: () => false });
  const tracked = () => lines(git(root, "ls-files", "--", ...TRACKED)).sort();

  it("are left out of the commit, and the report names the command without running it", async () => {
    const r = await runOnce();
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.ok(r.report.includes(`run in ${root}: \`${COMMAND}\``), r.report);
    assert.deepEqual(tracked(), [...TRACKED].sort(), "the runner never untracks");
    assert.deepEqual(status().sort(), TRACKED.map((f) => ` M ${f}`).sort());
  });

  it("are named by the hook once per HEAD, until the user runs the command", async () => {
    await runOnce();
    const first = updateHookMessage(await stop()) ?? "";
    assert.ok(first.includes(`run in ${root}:\n    → ${COMMAND}`), first);
    for (let again = 0; again < 2; again++) {
      assert.doesNotMatch(updateHookMessage(await stop()) ?? "", /git rm/);
    }
    git(root, "commit", "-q", "--allow-empty", "-m", "next");
    assert.ok(updateHookMessage(await stop())?.includes(COMMAND), "a new HEAD hears it again");
    assert.deepEqual(tracked(), [...TRACKED].sort());

    execFileSync("sh", ["-c", COMMAND], { cwd: root, stdio: "ignore" });

    assert.deepEqual(tracked(), []);
    for (const f of TRACKED) assert.ok(fs.existsSync(path.join(root, f)), f);
    assert.doesNotMatch(updateHookMessage(await stop()) ?? "", /git rm/);
    assert.deepEqual(status(), []);
  });

  it("are not named at a SubagentStop, which leaves the HEAD's notice for the next Stop", () => {
    // This HEAD counts as already looked at, so no stop starts a run: only the notice is under test.
    writeRel(root, TRACKED[0] as string, head() + "\n");
    const hook = (event: string) => {
      const r = spawnSync(process.execPath, [DIST, "refresh-skills", "--hook"], {
        cwd: root,
        encoding: "utf8",
        env: cleanEnv(),
        input: JSON.stringify({ cwd: root, hook_event_name: event }),
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const record = path.join(root, "scribe-output/.update-skills.tracked");

    assert.doesNotMatch(hook("SubagentStop"), /git rm/);
    assert.ok(!fs.existsSync(record), "the once-per-HEAD record is not consumed");
    assert.match(hook("Stop"), /git rm --cached/);
    assert.ok(fs.existsSync(record));
    assert.doesNotMatch(hook("Stop"), /git rm/);
  });

  it("are named by a session run's --finish-update report", () => {
    const claim = claimUpdateRun(path.join(root, "scribe-output"), {
      by: "session",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: false,
    });
    assert.ok(claim.claimed);

    mustCg(root, ["refresh-skills", "--finish-update"]);

    const report = readRel(root, `scribe-output/${UPDATE_REPORT_FILE}`);
    assert.match(report, /^# update-concept-skills \(session run\)/);
    assert.ok(report.includes(`run in ${root}: \`${COMMAND}\``), report);
    assert.deepEqual(tracked(), [...TRACKED].sort());
  });
});

describe("what the user staged", () => {
  const IGNORE = "scribe-output/.gitignore";

  /** A tracked state .gitignore holding only code-graph's header: the run appends to it. */
  beforeEach(() => {
    trackScribeOutput();
    writeRel(root, IGNORE, STATE_IGNORE_HEADER + "\n");
    git(root, "add", IGNORE);
    git(root, "commit", "-q", "-m", "state ignore");
  });

  it("a staged removal of a state .gitignore is not undone by the commit", async () => {
    git(root, "rm", "-q", "--cached", IGNORE);

    const r = await runOnce();

    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.deepEqual(stagedChanges(), [`D\t${IGNORE}`]);
  });

  it("a staged change to a state .gitignore is not overwritten by the commit", async () => {
    const mine = STATE_IGNORE_HEADER + "\nmine.txt\n";
    writeRel(root, IGNORE, mine);
    git(root, "add", IGNORE);
    writeRel(root, IGNORE, STATE_IGNORE_HEADER + "\n");

    const r = await runOnce();

    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    assert.equal(git(root, "show", `:${IGNORE}`), mine);
  });

  for (const ignored of [false, true]) {
    it(`a staged removal of a .ast.json${ignored ? " that is now ignored" : ""} stays, and the rest is committed`, async () => {
      const ast = "scribe-output/alpha.ast.json";
      if (ignored) {
        writeRel(root, ".gitignore", `node_modules\n${ast}\n`);
        git(root, "commit", "-q", "-m", "ignore the ast", "--", ".gitignore");
      }
      git(root, "rm", "-q", "--cached", ast);

      const r = await runOnce();

      assert.ok(r.state.commit, r.report);
      assert.ok(!committedFiles().includes(ast), committedFiles().join(", "));
      assert.ok(committedFiles().includes(ALPHA_PATH));
      assert.deepEqual(stagedChanges(), [`D\t${ast}`]);
    });
  }
});

describe("the root .gitignore, with graph.db in the project root", () => {
  /** dbPath at the root, the store built, `ignore` (the user's own lines) committed. */
  function storeInRoot(...ignore: string[]): void {
    const config = JSON.parse(readRel(root, "scribe.config.json"));
    config.dbPath = "graph.db";
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
    writeRel(root, ".gitignore", readRel(root, ".gitignore") + ignore.map((l) => `${l}\n`).join(""));
    git(root, "commit", "-q", "-am", "move the store to the root");
    mustCg(root, ["apply", "alpha", "beta"]);
  }

  it("is committed when code-graph's lines are its only change", async () => {
    storeInRoot("/graph.db*");

    const r = await runOnce(session(stageRevisedAlpha), {}, ".");

    assert.ok(r.state.commit, r.report);
    assert.ok(lines(readRel(root, ".gitignore")).includes("/.refresh-skills.lock"));
    assert.deepEqual(committedFiles(), [...RUN_FILES, ".gitignore"].sort());
    assert.deepEqual(status(), []);
  });

  for (const line of ["/graph.db*", "/deleted/", "/update-staging/", "/.refresh-skills.lock*"]) {
    it(`is left alone when the user added ${line} without committing it`, async () => {
      storeInRoot();
      ensureStateIgnore(root);
      git(root, "commit", "-q", "-m", "code-graph's lines", "--", ".gitignore");
      writeRel(root, ".gitignore", readRel(root, ".gitignore") + `${line}\n`);

      const r = await runOnce(session(stageRevisedAlpha), {}, ".");

      assert.ok(r.state.commit, r.report);
      assert.ok(!committedFiles().includes(".gitignore"), committedFiles().join(", "));
      assert.ok(status().includes(" M .gitignore"), status().join(" | "));
      assert.ok(lines(git(root, "diff", "--", ".gitignore")).includes(`+${line}`));
    });
  }
});

describe("state in the project root (dbPath)", () => {
  it("never names or ignores a user's file there: only the runner's own file names", async () => {
    const config = JSON.parse(readRel(root, "scribe.config.json"));
    config.dbPath = "graph.db";
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
    const users = ["deleted/keep.ts", "update-staging/mine.txt", "graph.db.sql", ".refresh-skills.lock.md"];
    for (const f of [...users, ".update-skills.head"]) writeRel(root, f, "tracked\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "store in the root");

    const message =
      updateHookMessage(await maybeStartUpdate(root, { env: cleanEnv(), claudeAvailable: () => false })) ?? "";

    assert.ok(
      message.includes(
        `run in ${root}:\n    → git rm --cached .update-skills.head scribe-output/alpha.ast.json scribe-output/beta.ast.json`
      ),
      message
    );
    for (const f of users) assert.ok(!message.includes(f), f);
    const ignore = lines(readRel(root, ".gitignore"));
    assert.ok(ignore.includes("/.update-skills.tracked"), ignore.join(" "));
    for (const p of ["/deleted/", "/update-staging/", "/graph.db*", "/.refresh-skills.lock*"]) {
      assert.ok(!ignore.includes(p), p);
    }
  });
});

describe("review fixes: the root .gitignore with graph.db in the project root", () => {
  /** dbPath at the root and the store built; the root `.gitignore` (fixture's, plus the user's `/graph.db*`) committed. */
  function storeInRootCommitted(eol = "\n"): void {
    const config = JSON.parse(readRel(root, "scribe.config.json"));
    config.dbPath = "graph.db";
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
    const ignore = readRel(root, ".gitignore").replace(/\r?\n/g, eol) + `/graph.db*${eol}`;
    writeRel(root, ".gitignore", ignore);
    git(root, "commit", "-q", "-am", "move the store to the root");
    mustCg(root, ["apply", "alpha", "beta"]);
  }

  it("with a user's uncommitted line and code-graph's lines both new, is left out whole", async () => {
    storeInRootCommitted();
    writeRel(root, ".gitignore", readRel(root, ".gitignore") + "mine.txt\n");

    const r = await runOnce(session(stageRevisedAlpha), {}, ".");

    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
    const ignore = lines(readRel(root, ".gitignore"));
    assert.ok(ignore.includes("/.refresh-skills.lock"), ignore.join(" "));
    assert.ok(ignore.includes("mine.txt"));
    assert.deepEqual(status(), [" M .gitignore"]);
  });

  it("with CRLF line endings, is committed when code-graph's lines are its only change", async () => {
    storeInRootCommitted("\r\n");

    const r = await runOnce(session(stageRevisedAlpha), {}, ".");

    assert.ok(r.state.commit, r.report);
    assert.ok(committedFiles().includes(".gitignore"), committedFiles().join(", "));
    assert.ok(readRel(root, ".gitignore").includes("\r\n/.refresh-skills.lock\r\n"));
    assert.deepEqual(status(), []);
  });
});
