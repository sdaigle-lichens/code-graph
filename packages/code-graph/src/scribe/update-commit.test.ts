// The commit of a complete unattended update run (update-commit.ts) and the state `.gitignore`
// (state-ignore.ts), on real git repositories: a complete run commits exactly the files it changed and
// leaves everything else as it was; an incomplete run, a dirty file of the run, a merge, rebase or
// cherry-pick or revert in progress, a detached HEAD, CODE_GRAPH_AUTO_COMMIT=0 and a refused commit (hook,
// locked index) commit nothing and say why. A modified .ast.json does not block. State files git tracks are
// never committed and are named with the command that untracks them. Only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  type ClaudeRun,
  claimUpdateRun,
  conceptsBehindHead,
  maybeStartUpdate,
  runUpdate,
  updateHookMessage,
  UPDATE_REPORT_FILE,
} from "./update-run.js";
import { ensureStateIgnore, stateIgnorePatterns, STATE_IGNORE_HEADER } from "./state-ignore.js";
import {
  ALPHA_SKILL,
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
  stagingFromPrompt,
  stageSkill,
  writeManifest,
  writeProjectFiles,
  writeRel,
} from "./update-fixture.js";

const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";
const ALPHA_PATH = ".claude/skills/alpha/SKILL.md";
const RUN_FILES = [ALPHA_PATH, "scribe-output/alpha.ast.json", "scribe.config.json"];

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function session(write: (staging: string) => void, code = 0): ClaudeRun {
  return async (args) => {
    write(stagingFromPrompt(args[args.indexOf("-p") + 1] as string));
    return { code, stdout: "session output", stderr: "" };
  };
}

function stageRevisedAlpha(s: string): void {
  stageSkill(s, "alpha", REVISED);
  writeManifest(s, [{ id: "alpha", action: "revised" }]);
}

/** One claimed hook run; `stateDir` (relative to the project) is where graph.db is. */
async function runOnce(
  claude: ClaudeRun = session(stageRevisedAlpha),
  env: NodeJS.ProcessEnv = {},
  stateDir = "scribe-output"
) {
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

const head = () => git(root, "rev-parse", "HEAD").trim();
const lines = (text: string) => text.split("\n").filter(Boolean);
const committedFiles = () => lines(git(root, "show", "--name-only", "--format=", "HEAD")).sort();
const staged = () => lines(git(root, "diff", "--cached", "--name-only"));
const status = () => lines(git(root, "status", "--porcelain", "--untracked-files=all"));

/** Replaces the fixture's ignore rules with none for scribe-output/, as a consumer that commits it. */
function trackScribeOutput(): void {
  writeRel(root, ".gitignore", "node_modules\n");
  git(root, "add", ".gitignore");
  git(root, "commit", "-q", "-m", "stop ignoring scribe-output");
}

/** The result was left uncommitted: HEAD unmoved, the revision on disk, report and state say why. */
function assertUncommitted(r: Awaited<ReturnType<typeof runOnce>>, before: string, why: RegExp): void {
  assert.equal(head(), before, "nothing was committed");
  assert.equal(r.state.commit, undefined);
  assert.match(r.state.uncommitted ?? "", why);
  const line = lines(r.report).find((l) => l.startsWith("- changes are left uncommitted"));
  assert.match(line ?? "", why);
  assert.doesNotMatch(r.report, /^- commit: /m);
}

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
    assert.ok(updateHookMessage(trigger)?.includes(`committed as ${sha}`), updateHookMessage(trigger) ?? "no message");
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

    // A person's later commit to the same file counts again.
    writeRel(root, ALPHA_PATH, readRel(root, ALPHA_PATH) + "\nBy hand.\n");
    git(root, "commit", "-q", "-am", "alpha: note");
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

    const r = await runOnce();

    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), RUN_FILES);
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
        ]);
      })
    );
    assert.ok(r.state.commit, r.report);
    const files = committedFiles();
    for (const f of [...RUN_FILES, ".claude/skills/gamma/SKILL.md", "scribe-output/gamma.ast.json"]) {
      assert.ok(files.includes(f), `${f} in ${files.join(", ")}`);
    }
    assert.ok(files.includes("scribe-output/beta.ast.json"), files.join(", "));
    assert.match(git(root, "log", "-1", "--format=%s"), /alpha 1\.1, gamma 1\.0, beta removed/);
    assert.deepEqual(status(), []);
  });
});

describe("a run that must not commit", () => {
  it("an incomplete run, with the line before To finish", async () => {
    const before = head();
    const r = await runOnce(session((s) => writeManifest(s, [{ id: "alpha", action: "failed" }])));
    assertUncommitted(r, before, /the run is incomplete/);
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

  it("an untracked sub-concept file of the concept", async () => {
    writeRel(root, ".claude/skills/alpha/sub-concepts/mine.md", "mine\n");
    const before = head();
    assertUncommitted(await runOnce(), before, /sub-concepts\/mine\.md/);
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
    assert.match(updateHookMessage(trigger) ?? "", /left uncommitted.*CODE_GRAPH_AUTO_COMMIT=0/);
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

/** `trackScribeOutput` for a test whose pre-commit hook is already in place. */
function trackScribeOutputWithoutHooks(): void {
  writeRel(root, ".gitignore", "node_modules\n");
  git(root, "add", ".gitignore");
  git(root, "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "stop ignoring scribe-output");
}

describe("state files git already tracks", () => {
  const TRACKED = ["scribe-output/.update-skills.head", `scribe-output/${UPDATE_REPORT_FILE}`];
  const COMMAND = `git rm --cached ${TRACKED.join(" ")} && git commit -m 'stop tracking code-graph state files'`;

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
    assert.ok(first.includes(`run in ${root}: ${COMMAND}`), first);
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

/** What is staged, as `<letter> <path>`. */
const stagedChanges = () => lines(git(root, "diff", "--cached", "--name-status", "--no-renames"));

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

    assert.ok(message.includes(`run in ${root}: git rm --cached .update-skills.head && git commit`), message);
    for (const f of users) assert.ok(!message.includes(f), f);
    const ignore = lines(readRel(root, ".gitignore"));
    assert.ok(ignore.includes("/.update-skills.tracked"), ignore.join(" "));
    for (const p of ["/deleted/", "/update-staging/", "/graph.db*", "/.refresh-skills.lock*"]) {
      assert.ok(!ignore.includes(p), p);
    }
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
        stageRevisedAlpha(s);
      })
    );
    assert.ok(r.state.commit, r.report);
    assert.deepEqual(committedFiles(), [...RUN_FILES, ast].sort());
    assert.deepEqual(status(), []);
  });

  it("a tracked sub-concept file that was dirty before the run blocks the commit", async () => {
    const sub = ".claude/skills/alpha/sub-concepts/notes.md";
    writeRel(root, sub, "one\n");
    git(root, "add", sub);
    git(root, "commit", "-q", "-m", "alpha sub-concept");
    writeRel(root, sub, "two\n");
    const before = head();
    assertUncommitted(await runOnce(), before, /before the run: .*sub-concepts\/notes\.md/);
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
