// The hook's deferred-rename record and time budget (task 099), end to end on a real SQLite store and the built
// dist/cli.js. The hook's child runs are observed through a wrapper script that logs each extract / apply it is
// asked for and then runs the built CLI; nothing in the store is stubbed. A slow child is a wrapper that sleeps
// before it runs the real CLI, so a timeout is real (the child is killed), with a small injected budget.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { closeStores } from "./db.js";
import { EXIT_RENAMES_DEFERRED, LOCK_FILE, refreshSkills, type RefreshBudget } from "./skill-refresh.js";
import { REFRESH_MEMO_FILE } from "./state-ignore.js";
import { removeTempFilesOf, writeFileAtomic } from "./atomic-write.js";
import { storedKey } from "./refresh-memo.js";
import { fromSnapshot } from "../fixture-snapshot.js";
import type { ScribeConfig } from "../config.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "../..");
const DIST = path.join(PKG, "dist/cli.js");

const CODE_SKILL = ".claude/skills/code/SKILL.md";
const GUIDE_SKILL = "docs/SKILL.md";
const SRC =
  "export function computeTotalAmount(price: number, qty: number): number {\n  return price * qty;\n}\n" +
  'export function formatLabel(s: string): string {\n  return "[" + s + "]";\n}\n';
const RENAMED = SRC.replace("computeTotalAmount(", "computeTotalAmounts(");
const NOT_APPLIED = /code-graph: code NOT applied, 1 rename candidate\(s\) need a decision\./;
const DEFERRED_RUNS = ["extract code", "apply code --defer-renames"];

let tmp: string;
let elsewhere: string;
let child: string;
let childLog: string;

const DB = () => path.join(tmp, "scribe-output/graph.db");
const memoPath = () => path.join(tmp, "scribe-output", REFRESH_MEMO_FILE);
const lockPath = () => path.join(tmp, "scribe-output", LOCK_FILE);
const astPath = (concept: string) => path.join(tmp, "scribe-output", concept + ".ast.json");
const memoBytes = (): string | null => (fs.existsSync(memoPath()) ? fs.readFileSync(memoPath(), "utf-8") : null);
const sha = (rel: string) =>
  "sha256:" +
  createHash("sha256")
    .update(fs.readFileSync(path.join(tmp, rel)))
    .digest("hex");
const skillBody = (name: string, extra = "") =>
  "---\nname: " + name + '\ndescription: "x"\n---\n\n# ' + name + "\n\nBody." + extra + "\n";
const configFor = (codeGlobs: string[] = ["src/**/*.ts"]) =>
  JSON.stringify({
    project: "p",
    tsconfig: "tsconfig.json",
    concepts: {
      code: { globs: codeGlobs, skill: CODE_SKILL },
      guide: { globs: ["docs/**/*.md"], skill: GUIDE_SKILL },
    },
  });

function write(rel: string, content: string): void {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function bodyHash(concept: string): string | undefined {
  const db = new DatabaseSync(DB());
  try {
    const rows = db.prepare("SELECT doc FROM docs WHERE key = ?").all(concept + "::skill") as { doc: string }[];
    return rows.map((r) => (JSON.parse(r.doc) as { body_hash?: string }).body_hash)[0];
  } finally {
    db.close();
  }
}

function liveNames(concept: string): string[] {
  const db = new DatabaseSync(DB());
  try {
    const rows = db.prepare("SELECT doc FROM vertices WHERE concept = ?").all(concept) as { doc: string }[];
    return rows
      .map((r) => JSON.parse(r.doc) as { name: string; status?: string })
      .filter((v) => v.status !== "archived")
      .map((v) => v.name)
      .sort();
  } finally {
    db.close();
  }
}

/** A stored-data change nobody's SKILL.md or source caused: one vertex of \`code\` is gone from the store. */
function dropOneCodeVertex(): void {
  const db = new DatabaseSync(DB());
  try {
    const key = (db.prepare("SELECT key FROM vertices WHERE concept = 'code' LIMIT 1").get() as { key: string }).key;
    db.prepare("DELETE FROM vertices WHERE key = ?").run(key);
  } finally {
    db.close();
  }
}

/** A stored-data change that keeps the row count and the total length: one name in \`code\`'s rows differs. */
function changeOneCodeVertexSameLength(): void {
  const db = new DatabaseSync(DB());
  try {
    const r = db
      .prepare("UPDATE vertices SET doc = replace(doc, 'formatLabel', 'formatLabeX') WHERE concept = 'code'")
      .run();
    assert.ok(Number(r.changes) > 0, "a row was rewritten");
  } finally {
    db.close();
  }
}

/** A stored-data change of the same length in the doc row: the skill's body text inside the store. */
function changeDocRowSameLength(): void {
  const db = new DatabaseSync(DB());
  try {
    const r = db.prepare("UPDATE docs SET doc = replace(doc, 'Body.', 'Bodz.') WHERE key = 'code::skill'").run();
    assert.ok(Number(r.changes) > 0, "the doc row was rewritten");
  } finally {
    db.close();
  }
}

/** The same-length edit of the extracted file: one identifier of code's .ast.json is renamed letter for letter. */
function changeAstSameLength(): void {
  const text = fs.readFileSync(astPath("code"), "utf-8");
  assert.ok(text.includes("formatLabel"), "the extracted file names formatLabel");
  fs.writeFileSync(astPath("code"), text.replace("formatLabel", "formatLabeX"));
}

function deleteDocRow(): void {
  const db = new DatabaseSync(DB());
  try {
    db.prepare("DELETE FROM docs WHERE key = 'code::skill'").run();
  } finally {
    db.close();
  }
}

/** The built CLI, run as a child process, for the CLI-level checks (the hook's output, exit codes, manual commands). */
function run(args: string[], opts: { input?: string; cwd?: string } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of [
    "CLAUDE_PROJECT_DIR",
    "NODE_OPTIONS",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_ENTRYPOINT",
    "CODE_GRAPH_AUTO_UPDATE",
    "CODE_GRAPH_UNATTENDED",
    "CODE_GRAPH_UNATTENDED_ROOT",
  ])
    delete env[k];
  const r = spawnSync(process.execPath, [DIST, ...args], {
    encoding: "utf8",
    env,
    cwd: opts.cwd ?? tmp,
    input: opts.input ?? "",
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** \`refresh-skills --hook\` as Claude Code runs it: the payload on stdin, the process cwd elsewhere. */
const hookCli = (payload: object = {}) =>
  run(["refresh-skills", "--hook"], { input: JSON.stringify({ cwd: tmp, ...payload }), cwd: elsewhere });

/** In-process hook refresh (\`kind\` hook refresh) through the wrapper, so every child run is logged. */
const hookRun = (budget?: RefreshBudget) => refreshSkills(tmp, child, "hook refresh", undefined, budget);
const manualRun = () => refreshSkills(tmp, child, "manual refresh");
const childRuns = (): string[] =>
  fs.existsSync(childLog) ? fs.readFileSync(childLog, "utf-8").split("\n").filter(Boolean) : [];

/** Makes the wrapper sleep \`ms\` before the named step of \`concept\` (a real timeout: the child is killed). */
function setSlow(concept: string, step: "extract" | "apply", ms: number): void {
  process.env.QA_SLOW = concept;
  process.env.QA_SLOW_STEP = step;
  process.env.QA_SLOW_MS = String(ms);
}

function gitT(...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=qa", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", ...args],
    {
      cwd: tmp,
      encoding: "utf8",
    }
  );
  assert.equal(r.status, 0, "git " + args.join(" ") + ": " + r.stderr);
}
const newHead = (msg: string) => gitT("commit", "-q", "--allow-empty", "-m", msg);

function project(): void {
  write("scribe.config.json", configFor());
  write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { lib: ["ES2022"], target: "ES2022", module: "ESNext", strict: true },
      include: ["src"],
    })
  );
  write("src/a.ts", SRC);
  write(CODE_SKILL, skillBody("code"));
  write(GUIDE_SKILL, skillBody("guide"));
  write("docs/a.md", "x");
  fs.symlinkSync(path.join(PKG, "node_modules"), path.join(tmp, "node_modules"), "dir");
}

/** The project with \`code\` and \`guide\` extracted and applied (one snapshot, copied into each test). */
function applied(): void {
  fromSnapshot("refresh-memo:applied", tmp, () => {
    project();
    for (const c of ["code", "guide"]) assert.equal(run(["extract", c]).code, 0, "extract " + c);
    assert.equal(run(["bootstrap"]).code, 0);
    for (const c of ["code", "guide"]) {
      const ap = run(["apply", c]);
      assert.equal(ap.code, 0, ap.stdout + ap.stderr);
    }
  });
}

/** A git project with \`code\` deferred on one rename, and a \`src/gone.ts\` the removal trigger can delete. */
function deferredProject(): void {
  applied();
  write(".gitignore", "node_modules\nscribe-output/\n");
  write("src/gone.ts", "export const gone = 1;\n");
  gitT("init", "-q", "-b", "main");
  gitT("add", "-A");
  gitT("commit", "-q", "-m", "applied");
  write("src/a.ts", RENAMED);
  write(CODE_SKILL, skillBody("code", " Edited."));
}

/** The deferred project with \`guide\`'s SKILL.md changed too (docs-only, refreshed without a rename). */
function bothChanged(): void {
  deferredProject();
  write(GUIDE_SKILL, skillBody("guide", " Edited."));
}

/** A copy of the built package under another code-graph version (its package.json version changed). */
function versionCopy(version: string): string {
  const dir = path.join(elsewhere, "pkg-" + version);
  fs.cpSync(path.join(PKG, "dist"), path.join(dir, "dist"), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf-8")) as { version: string };
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ ...pkg, version }));
  fs.symlinkSync(path.join(PKG, "node_modules"), path.join(dir, "node_modules"), "dir");
  return dir;
}

beforeEach(() => {
  assert.ok(fs.existsSync(DIST), DIST + " is missing: run the build first");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-memo-"));
  elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "cg-memo-cwd-"));
  childLog = path.join(elsewhere, "children.log");
  child = path.join(elsewhere, "child.mjs");
  fs.writeFileSync(
    child,
    [
      'import fs from "node:fs";',
      'import path from "node:path";',
      'import { pathToFileURL } from "node:url";',
      "const args = process.argv.slice(2);",
      "fs.appendFileSync(process.env.QA_CHILD_LOG, args.join(' ') + '\\n');",
      "const slow = (process.env.QA_SLOW ?? '').split(',').filter(Boolean);",
      "if (slow.includes(args[1]) && process.env.QA_SLOW_STEP === args[0]) {",
      "  if (process.env.QA_LEAVE_TMP) fs.writeFileSync(path.join(process.cwd(), 'scribe-output', args[1] + '.ast.json.' + process.pid + '.tmp'), 'partial');",
      "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.QA_SLOW_MS));",
      "}",
      "if (process.env.QA_FAIL === args[1] && (!process.env.QA_FAIL_STEP || process.env.QA_FAIL_STEP === args[0])) {",
      "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.QA_FAIL_MS));",
      "  process.exit(1);",
      "}",
      "process.argv = [process.argv[0], " + JSON.stringify(DIST) + ", ...args];",
      "await import(pathToFileURL(" + JSON.stringify(DIST) + ").href);",
      "",
    ].join("\n")
  );
  process.env.QA_CHILD_LOG = childLog;
});
afterEach(() => {
  closeStores();
  for (const k of [
    "QA_CHILD_LOG",
    "QA_SLOW",
    "QA_SLOW_STEP",
    "QA_SLOW_MS",
    "QA_LEAVE_TMP",
    "QA_FAIL",
    "QA_FAIL_STEP",
    "QA_FAIL_MS",
  ])
    delete process.env[k];
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(elsewhere, { recursive: true, force: true });
});

describe("refresh-skills hook: a deferred rename is not redone while nothing it depends on changed", () => {
  it("a second hook stop with nothing changed runs neither extract nor apply for the deferred concept", async () => {
    deferredProject();
    const first = await hookRun();
    assert.deepEqual(childRuns(), DEFERRED_RUNS);
    assert.deepEqual(first.results, [{ concept: "code", status: "deferred", detail: "1 rename candidate(s)" }]);
    const second = await hookRun();
    assert.deepEqual(childRuns(), DEFERRED_RUNS, "no child ran at the second stop");
    assert.deepEqual(second.results, [
      { concept: "code", status: "deferred", detail: "1 rename candidate(s)", reused: true },
    ]);
  });

  it("the record is written beside the store, and the state ignore lists it", async () => {
    deferredProject();
    await hookRun();
    assert.notEqual(memoBytes(), null, "the deferred concept is recorded");
    const ignore = fs.readFileSync(path.join(tmp, "scribe-output", ".gitignore"), "utf-8");
    assert.match(ignore, new RegExp("^/" + REFRESH_MEMO_FILE.replace(/\./g, "\\.") + "$", "m"));
  });

  const triggers: [string, () => void][] = [
    ["its SKILL.md is edited", () => write(CODE_SKILL, skillBody("code", " Again."))],
    ["a mapped source file is edited", () => write("src/a.ts", SRC.replace("price * qty", "price * qty + 1"))],
    ["a mapped source file is added", () => write("src/new.ts", "export const added = 2;\n")],
    ["a mapped source file is removed", () => fs.rmSync(path.join(tmp, "src/gone.ts"))],
    ["its config entry changes", () => write("scribe.config.json", configFor(["src/**/*.ts", "src/**/*.tsx"]))],
    ["its stored data changes", () => dropOneCodeVertex()],
    ["its stored data changes without changing its length", () => changeOneCodeVertexSameLength()],
    ["its stored doc row changes without changing its length", () => changeDocRowSameLength()],
    ["its extracted file changes without changing its length", () => changeAstSameLength()],
    ["its extracted file is removed", () => fs.rmSync(astPath("code"))],
    ["its doc row is removed", () => deleteDocRow()],
    [
      "a mapped source file is edited without changing its length",
      () => write("src/a.ts", SRC.replace("price * qty", "price * quy")),
    ],
  ];
  for (const [name, mutate] of triggers) {
    it("the hook tries the deferred concept again once " + name, async () => {
      deferredProject();
      await hookRun();
      const before = childRuns().length;
      mutate();
      const again = await hookRun();
      assert.deepEqual(childRuns().slice(before), DEFERRED_RUNS);
      assert.equal(again.results[0]?.reused, undefined, "the work ran, it was not reused");
    });
  }

  it("the hook tries the deferred concept again after a code-graph version change", async () => {
    deferredProject();
    await hookRun();
    const recorded = memoBytes();
    assert.notEqual(recorded, null);
    // The same code run as another version: its fingerprint differs, so the deferred apply runs and is recorded again.
    const other = versionCopy("0.0.0-qa");
    const r = spawnSync(process.execPath, [path.join(other, "dist/cli.js"), "refresh-skills", "--hook"], {
      encoding: "utf-8",
      input: JSON.stringify({ cwd: tmp }),
      cwd: elsewhere,
      env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: "", CLAUDE_CODE_ENTRYPOINT: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(memoBytes(), recorded, "the other version re-ran the deferred work and rewrote the record");
  });

  const recordCases: [string, () => void][] = [
    ["is missing", () => fs.rmSync(memoPath(), { force: true })],
    ["is not JSON", () => fs.writeFileSync(memoPath(), "{ not json")],
    ["has the wrong shape", () => fs.writeFileSync(memoPath(), JSON.stringify({ deferred: 5, slow: "code" }))],
    [
      "cannot be written (a directory is in its place)",
      () => {
        fs.rmSync(memoPath(), { force: true });
        fs.mkdirSync(memoPath());
      },
    ],
  ];
  for (const [name, mutate] of recordCases) {
    it("a record that " + name + " never fails the hook: the refresh runs and the hook exits 0", async () => {
      deferredProject();
      await hookRun();
      mutate();
      const before = childRuns().length;
      await hookRun();
      assert.deepEqual(childRuns().slice(before), DEFERRED_RUNS);
      const cli = hookCli();
      assert.equal(cli.code, 0, cli.stderr);
      assert.match(cli.stdout, NOT_APPLIED);
    });
  }

  it("a manual refresh-skills does the work whatever the record says", async () => {
    deferredProject();
    await hookRun();
    const before = childRuns().length;
    const r = await manualRun();
    assert.deepEqual(childRuns().slice(before), DEFERRED_RUNS);
    assert.equal(r.results[0]?.reused, undefined);
    assert.equal(run(["refresh-skills"]).code, EXIT_RENAMES_DEFERRED, "the CLI reports the deferral too");
  });

  it("a manual apply does the work whatever the record says", async () => {
    deferredProject();
    await hookRun();
    const r = run(["apply", "code", "--defer-renames"]);
    assert.equal(r.code, EXIT_RENAMES_DEFERRED, r.stdout + r.stderr);
    assert.match(r.stdout, /Deferred: 1 rename candidate\(s\) need a decision/);
  });

  it("after the rename is decided, no record is left and a later SKILL.md edit is refreshed by the hook", async () => {
    deferredProject();
    await hookRun();
    assert.notEqual(memoBytes(), null);
    const ap = run(["apply", "code"], { input: "y\n" });
    assert.equal(ap.code, 0, ap.stdout + ap.stderr);
    assert.ok(liveNames("code").includes("computeTotalAmounts"), "the rename was applied");
    await hookRun();
    assert.equal(memoBytes(), null, "nothing is deferred any more: the record is removed");
    write(CODE_SKILL, skillBody("code", " Later."));
    const before = childRuns().length;
    const r = await hookRun();
    assert.deepEqual(childRuns().slice(before), ["extract code", "apply code --defer-renames"]);
    assert.deepEqual(r.results, [{ concept: "code", status: "refreshed" }]);
    assert.equal(bodyHash("code"), sha(CODE_SKILL));
  });
});

describe("refresh-skills hook: the rename question with the work skipped", () => {
  it("is asked once per HEAD, and again at a new HEAD without redoing the extract", async () => {
    deferredProject();
    assert.match(hookCli().stdout, NOT_APPLIED);
    await hookRun();
    assert.equal(hookCli().stdout, "", "the same HEAD is not asked again");
    newHead("next");
    const logged = childRuns().length;
    const skipped = await hookRun();
    assert.equal(childRuns().length, logged, "no extract or apply at the new HEAD");
    assert.equal(skipped.results[0]?.reused, true);
    assert.match(hookCli().stdout, NOT_APPLIED, "a new HEAD asks again");
    assert.equal(hookCli().stdout, "", "and then not again at that HEAD");
  });

  it("a SubagentStop at a new HEAD with the work skipped shows nothing and does not use up the question", async () => {
    deferredProject();
    assert.match(hookCli().stdout, NOT_APPLIED);
    newHead("after the first stop");
    await hookRun();
    assert.equal(hookCli({ hook_event_name: "SubagentStop" }).stdout, "");
    assert.match(hookCli().stdout, NOT_APPLIED, "the interactive stop at the new HEAD is told");
  });
});

describe("refresh-skills hook: time budget", () => {
  it("starts no concept without enough time left, and releases the lock", async () => {
    deferredProject();
    const r = await hookRun({ deadlineMs: Date.now() + 1000, reserveMs: 0, minStartMs: 10_000 });
    assert.deepEqual(childRuns(), [], "no child ran");
    assert.deepEqual(r.results, [{ concept: "code", status: "unfinished", detail: "no time was left in this stop" }]);
    assert.equal(fs.existsSync(lockPath()), false, "the lock is released");
  });

  it("stops a child that would overrun, releases the lock, and leaves the store and the extracted file usable", async () => {
    deferredProject();
    const hashBefore = bodyHash("code");
    const astBefore = fs.readFileSync(astPath("code"), "utf-8");
    setSlow("code", "extract", 60_000);
    const started = Date.now();
    const r = await hookRun({ deadlineMs: Date.now() + 1500, reserveMs: 0, minStartMs: 0 });
    const took = Date.now() - started;
    assert.ok(took < 10_000, "the child was stopped at the budget, not after its sleep: " + took + " ms");
    assert.deepEqual(r.results, [
      { concept: "code", status: "unfinished", step: "extract", detail: "stopped at the hook's time limit" },
    ]);
    assert.equal(fs.existsSync(lockPath()), false, "the lock is released");
    assert.equal(bodyHash("code"), hashBefore, "the store is untouched");
    assert.equal(fs.readFileSync(astPath("code"), "utf-8"), astBefore, "the extracted file is untouched");
    assert.equal(run(["apply", "code", "--dry-run"]).code, 0, "the store still opens and applies");
  });

  it("gives the child only the time left after the commit reserve", async () => {
    deferredProject();
    setSlow("code", "extract", 60_000);
    const started = Date.now();
    await hookRun({ deadlineMs: Date.now() + 3000, reserveMs: 2000, minStartMs: 0 });
    const took = Date.now() - started;
    assert.ok(took < 2600, "the child ran into the commit's reserve: " + took + " ms");
  });

  it("a concept not reached in this stop is refreshed at a later stop", async () => {
    bothChanged();
    setSlow("code", "extract", 60_000);
    const first = await hookRun({ deadlineMs: Date.now() + 1500, reserveMs: 0, minStartMs: 50 });
    assert.deepEqual(
      first.results.map((x) => [x.concept, x.status]),
      [
        ["code", "unfinished"],
        ["guide", "unfinished"],
      ]
    );
    assert.equal(bodyHash("guide") === sha(GUIDE_SKILL), false, "guide not reached");
    delete process.env.QA_SLOW;
    const later = await hookRun({ deadlineMs: Date.now() + 60_000, reserveMs: 0, minStartMs: 50 });
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "guide refreshed at the later stop");
    assert.deepEqual(later.results.map((x) => [x.concept, x.status]).sort(), [
      ["code", "deferred"],
      ["guide", "refreshed"],
    ]);
  });

  it("a concept that always runs out of time does not keep the others from being refreshed", async () => {
    bothChanged();
    setSlow("code", "extract", 60_000);
    // code's extract sleeps far past any budget here, so it is always killed at the deadline. The first stop
    // only has to record it as slow; the second stop gets a generous budget so guide's real extract and apply
    // always finish under load, and the assertions do not depend on how fast the machine is.
    const budget = (ms: number): RefreshBudget => ({ deadlineMs: Date.now() + ms, reserveMs: 0, minStartMs: 50 });
    await hookRun(budget(5_000));
    assert.deepEqual(JSON.parse(memoBytes() ?? "{}").slow, ["code"], "the stopped concept is recorded as slow");
    const before = childRuns().length;
    const second = await hookRun(budget(30_000));
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "guide refreshed although code is always too slow");
    assert.deepEqual(
      childRuns().slice(before),
      ["extract guide", "apply guide --defer-renames", "extract code"],
      "the slow concept goes last"
    );
    assert.deepEqual(
      second.results.map((x) => [x.concept, x.status]),
      [
        ["guide", "refreshed"],
        ["code", "unfinished"],
      ]
    );
  });

  it("two concepts recorded as slow take turns, so the one that is always too slow does not starve the other", async () => {
    bothChanged();
    setSlow("code", "extract", 60_000);
    // Both are queued as slow, code first (also the config order). Only code is still too slow.
    fs.writeFileSync(memoPath(), JSON.stringify({ deferred: {}, slow: ["code", "guide"] }));
    const budget = (ms: number): RefreshBudget => ({ deadlineMs: Date.now() + ms, reserveMs: 0, minStartMs: 50 });
    await hookRun(budget(5_000));
    assert.deepEqual(childRuns(), ["extract code"], "guide is not reached");
    assert.deepEqual(JSON.parse(memoBytes() ?? "{}").slow, ["guide", "code"], "the stopped one goes to the back");
    await hookRun(budget(30_000));
    assert.deepEqual(childRuns().slice(1), ["extract guide", "apply guide --defer-renames", "extract code"]);
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "guide refreshed");
  });

  it("a concept that fails slowly at every stop does not keep a never-started one from being refreshed", async () => {
    bothChanged();
    // code's extract fails after 8 s, leaving less than minStartMs of the 30 s budget: guide is not started.
    process.env.QA_FAIL = "code";
    process.env.QA_FAIL_MS = "8000";
    const budget = (): RefreshBudget => ({ deadlineMs: Date.now() + 30_000, reserveMs: 0, minStartMs: 25_000 });
    const first = await hookRun(budget());
    assert.deepEqual(childRuns(), ["extract code"]);
    assert.deepEqual(
      first.results.map((x) => [x.concept, x.status]),
      [
        ["code", "failed"],
        ["guide", "unfinished"],
      ]
    );
    await hookRun(budget());
    assert.deepEqual(childRuns().slice(1, 3), ["extract guide", "apply guide --defer-renames"], "guide goes first");
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "guide refreshed");
    const before = childRuns().length;
    await hookRun(budget());
    assert.deepEqual(childRuns().slice(before), ["extract code"], "the failing concept is still retried");
  });

  it("a concept whose apply fails late is queued behind the others at the next stop and retried", async () => {
    bothChanged();
    // code's extract succeeds; its apply fails after 8 s, leaving less than minStartMs of the 30 s budget.
    process.env.QA_FAIL = "code";
    process.env.QA_FAIL_STEP = "apply";
    process.env.QA_FAIL_MS = "8000";
    const budget = (): RefreshBudget => ({ deadlineMs: Date.now() + 30_000, reserveMs: 0, minStartMs: 25_000 });
    const first = await hookRun(budget());
    assert.deepEqual(childRuns(), ["extract code", "apply code --defer-renames"]);
    assert.deepEqual(
      first.results.map((x) => [x.concept, x.status, x.step]),
      [
        ["code", "failed", "apply"],
        ["guide", "unfinished", undefined],
      ]
    );
    assert.deepEqual(JSON.parse(memoBytes() ?? "{}").slow, ["code"], "the failed concept is queued, not deferred");
    const before = childRuns().length;
    await hookRun(budget());
    assert.deepEqual(
      childRuns().slice(before, before + 2),
      ["extract guide", "apply guide --defer-renames"],
      "guide goes first at the next stop"
    );
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "guide refreshed");
    const again = childRuns().length;
    await hookRun(budget());
    assert.deepEqual(
      childRuns().slice(again),
      ["extract code", "apply code --defer-renames"],
      "the failing concept is still retried"
    );
  });

  it("a refresh with no rename pending and enough time behaves as before and leaves no record", async () => {
    applied();
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const r = await hookRun({ deadlineMs: Date.now() + 60_000, reserveMs: 0 });
    assert.deepEqual(r.results, [{ concept: "guide", status: "refreshed" }]);
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));
    assert.equal(memoBytes(), null, "nothing deferred: no record");
  });
});

describe("refresh-skills hook: time budget, further cases", () => {
  it("a child stopped between extract and apply leaves the extracted file whole and no temp file behind", async () => {
    deferredProject();
    setSlow("code", "apply", 60_000);
    process.env.QA_LEAVE_TMP = "1";
    // apply sleeps 60 s, so it is always killed at the deadline; the deadline is generous so the real extract
    // step always finishes before it, however busy the machine is.
    const r = await hookRun({ deadlineMs: Date.now() + 40_000, reserveMs: 0, minStartMs: 0 });
    assert.deepEqual(r.results, [
      { concept: "code", status: "unfinished", step: "apply", detail: "stopped at the hook's time limit" },
    ]);
    assert.deepEqual(childRuns(), DEFERRED_RUNS);
    assert.equal(fs.existsSync(lockPath()), false, "the lock is released");
    const leftovers = fs.readdirSync(path.join(tmp, "scribe-output")).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(leftovers, [], "the killed child's temp file was removed");
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(astPath("code"), "utf-8")));
    assert.equal(run(["apply", "code", "--dry-run"]).code, 0, "the store still opens and applies");
  });

  it("the around hooks still run when a child is stopped, and the lock is released", async () => {
    deferredProject();
    setSlow("code", "extract", 60_000);
    const seen: string[][] = [];
    let beforeCalls = 0;
    await refreshSkills(
      tmp,
      child,
      "hook refresh",
      {
        before: async () => {
          beforeCalls++;
        },
        after: async (results) => {
          seen.push(results.map((x) => x.status));
        },
      },
      { deadlineMs: Date.now() + 1500, reserveMs: 0, minStartMs: 0 }
    );
    assert.equal(beforeCalls, 1);
    assert.deepEqual(seen, [["unfinished"]]);
    assert.equal(fs.existsSync(lockPath()), false, "the lock is released");
  });

  it("a concept whose extract fails is retried at every stop and not recorded as deferred", async () => {
    deferredProject();
    write("scribe.config.json", configFor(["src/none/**/*.ts"]));
    await hookRun();
    await hookRun();
    assert.deepEqual(childRuns(), ["extract code", "extract code"]);
    assert.deepEqual(JSON.parse(memoBytes() ?? "{}"), { deferred: {}, slow: ["code"] }, "it is only queued");
  });

  it("a lock held by another run skips the refresh and leaves the record as it was", async () => {
    deferredProject();
    await hookRun();
    const recorded = memoBytes();
    assert.notEqual(recorded, null);
    write(CODE_SKILL, skillBody("code", " Again."));
    const before = childRuns().length;
    fs.writeFileSync(
      lockPath(),
      JSON.stringify({
        token: "other",
        kind: "manual refresh",
        concepts: ["code"],
        startedAt: new Date().toISOString(),
        pid: process.pid,
      })
    );
    const r = await hookRun();
    assert.ok(r.skipped, "the held lock skips the refresh");
    assert.equal(childRuns().length, before, "no child ran");
    assert.equal(memoBytes(), recorded, "the record is untouched");
    fs.rmSync(lockPath());
  });
});

describe("refresh-memo: the stored fingerprint, in process", () => {
  // storedKey reads only the config root (for the .ast.json path), so a root-only config is enough here.
  const config = () => ({ configRoot: tmp }) as unknown as ScribeConfig;
  const keyOf = (concept = "code"): string => {
    const db = new DatabaseSync(DB());
    try {
      return storedKey(db, config(), concept);
    } finally {
      db.close();
    }
  };

  it("is the same for an unchanged store and extracted file", () => {
    applied();
    assert.equal(keyOf(), keyOf());
  });

  it("does not change when another concept's stored data changes", () => {
    applied();
    const before = keyOf();
    const db = new DatabaseSync(DB());
    try {
      db.prepare("DELETE FROM vertices WHERE concept = 'guide'").run();
    } finally {
      db.close();
    }
    assert.equal(keyOf(), before);
  });

  const changes: [string, () => void][] = [
    ["a vertex row, same length", () => changeOneCodeVertexSameLength()],
    ["a vertex row removed", () => dropOneCodeVertex()],
    ["the doc row, same length", () => changeDocRowSameLength()],
    ["the doc row removed", () => deleteDocRow()],
    ["the extracted file, same length", () => changeAstSameLength()],
    ["the extracted file removed", () => fs.rmSync(astPath("code"))],
  ];
  for (const [name, mutate] of changes) {
    it("changes when " + name + " changes", () => {
      applied();
      const before = keyOf();
      mutate();
      assert.notEqual(keyOf(), before);
    });
  }
});

describe("atomic-write", () => {
  it("writeFileAtomic replaces the file whole and leaves no temp file", () => {
    fs.mkdirSync(path.join(tmp, "d"), { recursive: true });
    const target = path.join(tmp, "d", "x.ast.json");
    fs.writeFileSync(target, "old");
    writeFileAtomic(target, "new content");
    assert.equal(fs.readFileSync(target, "utf-8"), "new content");
    assert.deepEqual(fs.readdirSync(path.join(tmp, "d")), ["x.ast.json"]);
  });

  it("removeTempFilesOf removes only the temp files of the given pid", () => {
    const dir = path.join(tmp, "d");
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ["a.json.123.tmp", "b.json.123.tmp", "c.json.456.tmp", "keep.json"])
      fs.writeFileSync(path.join(dir, n), "");
    removeTempFilesOf([dir], 123);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["c.json.456.tmp", "keep.json"]);
    removeTempFilesOf([dir], undefined);
    assert.equal(fs.readdirSync(dir).length, 2);
  });
});
