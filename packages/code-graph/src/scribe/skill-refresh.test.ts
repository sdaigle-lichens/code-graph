// `apply --defer-renames` and `refresh-skills` (the plugin's Stop / SubagentStop hook), end to end:
// the built CLI (dist/cli.js) is spawned against temp projects with a real SQLite store, and the
// detection / message helpers are called in-process on the same stores. Nothing is stubbed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tryLoadConfig } from "../config.js";
import { closeStores, resolveDbPath } from "./db.js";
import {
  EXIT_RENAMES_DEFERRED,
  HOOK_TIMEOUT_SECONDS,
  changedSkillConcepts,
  hookCwd,
  hookMessage,
  refreshSkipReason,
  releaseLock,
  takeLock,
  parseLock,
  type RefreshReport,
} from "./skill-refresh.js";
import { fromSnapshot } from "../fixture-snapshot.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "../..");
const DIST = path.join(PKG, "dist/cli.js");

let tmp: string;
let elsewhere: string;

beforeEach(() => {
  assert.ok(fs.existsSync(DIST), `${DIST} is missing — run \`pnpm build\` from the repository root first`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-refresh-"));
  elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "cg-refresh-cwd-"));
});
afterEach(() => {
  closeStores();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(elsewhere, { recursive: true, force: true });
});

function run(args: string[], opts: { input?: string; cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  // A suite run from a non-interactive session must not silence the hook under test.
  delete env.CLAUDE_CODE_SESSION_ATTENDED;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  // The trigger's off switches come from the operator's shell, not the test: a shell with
  // CODE_GRAPH_AUTO_UPDATE=0 would silence the untrack notice before it is computed.
  delete env.CODE_GRAPH_AUTO_UPDATE;
  delete env.CODE_GRAPH_UNATTENDED;
  delete env.CODE_GRAPH_UNATTENDED_ROOT;
  Object.assign(env, opts.env);
  const r = spawnSync(process.execPath, [DIST, ...args], {
    encoding: "utf8",
    env,
    cwd: opts.cwd ?? tmp,
    input: opts.input ?? "",
  });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** `refresh-skills --hook` as Claude Code runs it: payload on stdin, process cwd somewhere else. */
const hook = (cwd = tmp) => run(["refresh-skills", "--hook"], { input: JSON.stringify({ cwd }), cwd: elsewhere });
const refreshJson = () => {
  const r = run(["refresh-skills", "--json"]);
  return { ...r, report: JSON.parse(r.stdout) as RefreshReport };
};

function write(rel: string, content: string): string {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

const DB = () => path.join(tmp, "scribe-output/graph.db");
const sha = (rel: string) =>
  "sha256:" +
  createHash("sha256")
    .update(fs.readFileSync(path.join(tmp, rel)))
    .digest("hex");

function dbRows(sql: string, dbFile = DB()): any[] {
  const db = new DatabaseSync(dbFile);
  try {
    return db.prepare(sql).all() as any[];
  } finally {
    db.close();
  }
}
const bodyHash = (concept: string, dbFile = DB()): string | undefined =>
  dbRows(`SELECT doc FROM docs WHERE key = '${concept}::skill'`, dbFile).map((r) => JSON.parse(r.doc).body_hash)[0];
const conceptVertices = (concept: string): string =>
  JSON.stringify(dbRows(`SELECT key, doc FROM vertices WHERE concept = '${concept}' ORDER BY key`));
const archived = (): any[] =>
  dbRows("SELECT doc FROM vertices")
    .map((r) => JSON.parse(r.doc))
    .filter((v) => v.status === "archived");
const live = (concept: string): string[] =>
  dbRows(`SELECT doc FROM vertices WHERE concept = '${concept}'`)
    .map((r) => JSON.parse(r.doc))
    .filter((v) => v.status !== "archived")
    .map((v) => v.name)
    .sort();

const CODE_SKILL = ".claude/skills/code/SKILL.md";
const GUIDE_SKILL = "docs/SKILL.md";
const skillBody = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: "x"\n---\n\n# ${name}\n\nBody.${extra}\n`;

const SRC =
  "export function computeTotalAmount(price: number, qty: number): number {\n  return price * qty;\n}\n" +
  'export function formatLabel(s: string): string {\n  return "[" + s + "]";\n}\n';
// computeTotalAmount -> computeTotalAmounts: same file, same type, similarity well above 0.8.
const RENAMED = SRC.replace("computeTotalAmount(", "computeTotalAmounts(");
const BODY_EDIT = SRC.replace("price * qty", "price * qty + 0");

type ProjectOpts = { tsconfig?: "declared" | "missing" | "none"; concepts?: Record<string, unknown>; extra?: object };

/** A code concept (`code`) and a docs-only concept (`guide`), each with a declared SKILL.md. */
function project(o: ProjectOpts = {}): void {
  const tsconfig = o.tsconfig ?? "declared";
  write(
    "scribe.config.json",
    JSON.stringify({
      project: "p",
      ...(tsconfig !== "none" && { tsconfig: "tsconfig.json" }),
      concepts: o.concepts ?? {
        code: { globs: ["src/**/*.ts"], skill: CODE_SKILL },
        guide: { globs: ["docs/**/*.md"], skill: GUIDE_SKILL },
      },
      ...o.extra,
    })
  );
  if (tsconfig === "declared") {
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { lib: ["ES2022"], target: "ES2022", module: "ESNext", strict: true },
        include: ["src"],
      })
    );
  }
  write("src/a.ts", SRC);
  write(CODE_SKILL, skillBody("code"));
  write(GUIDE_SKILL, skillBody("guide"));
  write("docs/a.md", "x");
  fs.symlinkSync(path.join(PKG, "node_modules"), path.join(tmp, "node_modules"), "dir");
}

/** project() plus a first extract + apply of every listed concept. */
function applied(concepts = ["code", "guide"], o: ProjectOpts = {}): void {
  fromSnapshot(`applied:${JSON.stringify([concepts, o])}`, tmp, () => {
    project(o);
    for (const c of concepts) assert.equal(run(["extract", c]).code, 0, `extract ${c}`);
    assert.equal(run(["bootstrap"]).code, 0);
    for (const c of concepts) {
      const ap = run(["apply", c]);
      assert.equal(ap.code, 0, ap.stdout + ap.stderr);
    }
  });
}

describe("apply --defer-renames", () => {
  it("with a rename candidate: prints the drift, writes nothing and exits 10", () => {
    applied(["code"]);
    write("src/a.ts", RENAMED);
    write(CODE_SKILL, skillBody("code", " Edited."));
    assert.equal(run(["extract", "code"]).code, 0);
    const vBefore = conceptVertices("code");
    const hBefore = bodyHash("code");

    const r = run(["apply", "code", "--defer-renames"]);
    assert.equal(r.code, EXIT_RENAMES_DEFERRED, r.stdout + r.stderr);
    assert.equal(EXIT_RENAMES_DEFERRED, 10);
    assert.match(r.stdout, /Rename candidates:/);
    assert.match(r.stdout, /Deferred: 1 rename candidate\(s\) need a decision; the store was not written\./);
    assert.doesNotMatch(r.stdout, /enriched file was updated/, "no orphan was remapped, so no enriched sentence");
    assert.match(r.stdout, /run: code-graph apply code/);
    assert.doesNotMatch(r.stdout, /Approve rename/, "never prompts");

    assert.equal(conceptVertices("code"), vBefore, "vertices untouched");
    assert.equal(bodyHash("code"), hBefore, "doc row untouched");
    assert.deepEqual(archived(), [], "no insert + archive recorded");
    assert.deepEqual(live("code"), ["computeTotalAmount", "formatLabel"]);

    const d = JSON.parse(run(["drift", "code", "--json"]).stdout.trim());
    assert.equal(d.renameCandidates.length, 1, "the same drift is left for the person who applies");
    assert.equal(d.doc.bodyHashChanged, true);
  });

  it("with no rename candidate: applies normally and exits 0", () => {
    applied(["code"]);
    write("src/a.ts", BODY_EDIT);
    write(CODE_SKILL, skillBody("code", " Edited."));
    assert.equal(run(["extract", "code"]).code, 0);

    const r = run(["apply", "code", "--defer-renames"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /Deferred/);
    assert.equal(bodyHash("code"), sha(CODE_SKILL));
    assert.deepEqual(JSON.parse(run(["drift", "code", "--json"]).stdout.trim()).changed, []);
  });

  it("is rejected with --approve-drift (exit 1, nothing written)", () => {
    applied(["code"]);
    write("src/a.ts", RENAMED);
    assert.equal(run(["extract", "code"]).code, 0);
    const vBefore = conceptVertices("code");

    const r = run(["apply", "code", "--defer-renames", "--approve-drift"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--defer-renames and --approve-drift are mutually exclusive/);
    assert.equal(conceptVertices("code"), vBefore);
  });

  it("without the flag, apply still prompts for the rename and records the answer", () => {
    applied(["code"]);
    write("src/a.ts", RENAMED);
    assert.equal(run(["extract", "code"]).code, 0);

    const r = run(["apply", "code"], { input: "y\n" });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.match(
      r.stdout,
      /Approve rename: computeTotalAmount → computeTotalAmounts \(score: [\d.]+\)\? \[y\/n\/skip-all\]/
    );
    assert.doesNotMatch(r.stdout, /Deferred/);
    assert.deepEqual(live("code"), ["computeTotalAmounts", "formatLabel"]);
  });

  it("without the flag, --approve-drift still approves without prompting", () => {
    applied(["code"]);
    write("src/a.ts", RENAMED);
    assert.equal(run(["extract", "code"]).code, 0);
    const r = run(["apply", "code", "--approve-drift"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /Approve rename:|Deferred/);
    assert.deepEqual(live("code"), ["computeTotalAmounts", "formatLabel"]);
  });
});

describe("refresh-skills: clean case", () => {
  it("extracts and applies every concept whose SKILL.md changed; a second run does nothing", () => {
    applied();
    write(CODE_SKILL, skillBody("code", " Edited."));
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    assert.notEqual(bodyHash("code"), sha(CODE_SKILL));

    const { code, report } = refreshJson();
    assert.equal(code, 0);
    assert.equal(report.skipped, undefined);
    assert.deepEqual([...report.changed].sort(), ["code", "guide"]);
    assert.deepEqual(report.results.map((r) => [r.concept, r.status]).sort(), [
      ["code", "refreshed"],
      ["guide", "refreshed"],
    ]);
    assert.equal(typeof report.ms, "number");
    assert.equal(bodyHash("code"), sha(CODE_SKILL));
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output/.refresh-skills.lock")), false, "lock removed");

    const again = refreshJson();
    assert.equal(again.code, 0);
    assert.deepEqual(again.report.changed, []);
    assert.deepEqual(again.report.results, []);
    assert.equal(again.report.skipped, undefined);
  });

  it("--hook reads the payload cwd, prints one systemMessage line naming the refreshed concept, exits 0", () => {
    applied();
    write(GUIDE_SKILL, skillBody("guide", " Edited."));

    const r = hook();
    assert.equal(r.code, 0, r.stderr);
    const lines = r.stdout.split("\n").filter((l) => l.trim());
    assert.equal(lines.length, 1, r.stdout);
    const msg = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(msg), ["systemMessage"]);
    assert.equal(msg.systemMessage, "code-graph\n\nDone\n  • Skill text changed, graph refreshed for guide.");
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));

    const silent = hook();
    assert.equal(silent.code, 0);
    assert.equal(silent.stdout, "", "a stop with nothing changed prints nothing");
  });

  it("text mode: reports the refresh and exits 0; says nothing changed on the next run", () => {
    applied();
    write(CODE_SKILL, skillBody("code", " Edited."));
    const r = run(["refresh-skills"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /graph refreshed for code\./);
    const r2 = run(["refresh-skills"]);
    assert.equal(r2.code, 0);
    assert.match(r2.stdout, /no SKILL\.md changed since the last apply/);
  });
});

describe("refresh-skills: deferred rename", () => {
  it("leaves a concept with a rename candidate unapplied and names it; other concepts still refresh", () => {
    applied();
    write("src/a.ts", RENAMED);
    write(CODE_SKILL, skillBody("code", " Edited."));
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const vBefore = conceptVertices("code");
    const hBefore = bodyHash("code");

    const r = hook();
    assert.equal(r.code, 0, "a hook never fails the stop");
    const lines = r.stdout.split("\n").filter((l) => l.trim());
    assert.equal(lines.length, 1);
    const msg: string = JSON.parse(lines[0]).systemMessage;
    assert.match(msg, /graph refreshed for guide\./);
    assert.match(msg, /The graph of code waits for your answer on 1 possible rename\. Run this in a terminal/);
    assert.match(msg, /^ {4}→ code-graph apply code$/m);
    assert.match(msg, /do not use --approve-drift/);
    assert.doesNotMatch(msg, /refreshed for [^\n]*code/);

    assert.equal(conceptVertices("code"), vBefore, "deferred concept untouched");
    assert.equal(bodyHash("code"), hBefore);
    assert.deepEqual(archived(), [], "no rename recorded as insert + archive");
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));

    // Re-reported at the next stop until someone decides; the CLI exits 10.
    const { code, report } = refreshJson();
    assert.equal(code, EXIT_RENAMES_DEFERRED);
    assert.deepEqual(report.changed, ["code"]);
    assert.deepEqual(report.results, [{ concept: "code", status: "deferred", detail: "1 rename candidate(s)" }]);
    assert.deepEqual(archived(), []);

    // Deciding by hand clears it.
    assert.equal(run(["apply", "code"], { input: "y\n" }).code, 0);
    assert.equal(bodyHash("code"), sha(CODE_SKILL));
    assert.deepEqual(refreshJson().report.changed, []);
  });
});

describe("refresh-skills: the rename question at most once per HEAD", () => {
  const NOT_APPLIED = /The graph of code waits for your answer on 1 possible rename\./;

  /** git in the temp project, with a fixed identity; a failure fails the test. */
  function gitT(...args: string[]): void {
    const r = spawnSync(
      "git",
      ["-c", "user.name=qa", "-c", "user.email=qa@example.invalid", "-c", "commit.gpgsign=false", ...args],
      { cwd: tmp, encoding: "utf8" }
    );
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  }
  const newHead = (msg: string) => gitT("commit", "-q", "--allow-empty", "-m", msg);
  const gitOut = (...args: string[]): string => {
    const r = spawnSync("git", args, { cwd: tmp, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };

  /** The applied project as a git repository (state files ignored), then one deferred rename. */
  function deferred(): void {
    applied();
    write(".gitignore", "node_modules\nscribe-output/\n");
    gitT("init", "-q", "-b", "main");
    gitT("add", "-A");
    gitT("commit", "-q", "-m", "applied");
    write("src/a.ts", RENAMED);
    write(CODE_SKILL, skillBody("code", " Edited."));
  }

  /** `refresh-skills --hook` with the given payload fields; the default is an interactive Stop. */
  const hookWith = (payload: object = {}, env?: NodeJS.ProcessEnv) =>
    run(["refresh-skills", "--hook"], { input: JSON.stringify({ cwd: tmp, ...payload }), cwd: elsewhere, env });

  it("an interactive Stop shows the question once per HEAD and again at a new HEAD", () => {
    deferred();
    const first = hookWith();
    assert.equal(first.code, 0, "a hook never fails the stop");
    assert.match(first.stdout, NOT_APPLIED);
    assert.equal(hookWith().stdout, "", "the same HEAD is not asked again");
    newHead("next");
    assert.match(hookWith().stdout, NOT_APPLIED, "a new HEAD asks again");
    assert.equal(hookWith().stdout, "", "and then not again at that HEAD");
  });

  it("a SubagentStop never shows it, records nothing, and the refresh still runs", () => {
    deferred();
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const sub = hookWith({ hook_event_name: "SubagentStop" });
    assert.equal(sub.code, 0);
    assert.doesNotMatch(sub.stdout, /waits for your answer|Needs you/);
    assert.match(sub.stdout, /graph refreshed for guide\./, "the refreshed line is not gated by the question");
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL), "the refresh of the other concept ran");
    assert.match(hookWith().stdout, NOT_APPLIED, "the next interactive stop at that HEAD is still told");
  });

  it("a SubagentStop at a new HEAD does not use up that HEAD's question", () => {
    deferred();
    assert.match(hookWith().stdout, NOT_APPLIED);
    newHead("after the first stop");
    assert.equal(hookWith({ hook_event_name: "SubagentStop" }).stdout, "");
    assert.match(hookWith().stdout, NOT_APPLIED, "the interactive stop at the new HEAD is told");
  });

  it("the record is written only when a concept was deferred, and the state ignore lists it", () => {
    applied();
    gitT("init", "-q", "-b", "main");
    write(".gitignore", "node_modules\nscribe-output/\n");
    gitT("add", "-A");
    gitT("commit", "-q", "-m", "applied");
    const record = path.join(tmp, "scribe-output/.refresh-skills.renames");

    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const plain = hookWith();
    assert.match(plain.stdout, /graph refreshed for guide\./);
    assert.equal(fs.existsSync(record), false, "nothing deferred: no record");

    write("src/a.ts", RENAMED);
    write(CODE_SKILL, skillBody("code", " Edited."));
    assert.match(hookWith().stdout, NOT_APPLIED);
    assert.equal(fs.readFileSync(record, "utf8").trim(), gitOut("rev-parse", "HEAD").trim(), "the HEAD is recorded");
    assert.match(
      fs.readFileSync(path.join(tmp, "scribe-output/.gitignore"), "utf8"),
      /^\/\.refresh-skills\.renames$/m,
      "the record is never committed"
    );
  });

  it("the untrack command is shown at an attended stop only, behind the same gate; a suppressed stop records nothing", () => {
    deferred();
    write("scribe-output/.update-skills.json", "{}\n");
    gitT("add", "-f", "scribe-output/.update-skills.json");
    gitT("commit", "-q", "-m", "track a state file");
    const UNTRACK = /git rm --cached .*\.update-skills\.json/;

    assert.doesNotMatch(hookWith({ hook_event_name: "SubagentStop" }).stdout, UNTRACK, "not in a SubagentStop");
    assert.doesNotMatch(
      hookWith({}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }).stdout,
      UNTRACK,
      "not in a non-interactive run"
    );
    const first = hookWith();
    assert.match(first.stdout, UNTRACK, "the first attended stop names it");
    assert.match(first.stdout, NOT_APPLIED, "beside the rename question");
    assert.doesNotMatch(hookWith().stdout, UNTRACK, "the same HEAD is not told again");
  });

  it("a non-interactive session never shows it and records nothing; the first attended stop is still told", () => {
    deferred();
    const suppressed: [string, () => { code: number; stdout: string }][] = [
      ["an SDK entry point (claude -p)", () => hookWith({}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })],
      ["CLAUDE_CODE_SESSION_ATTENDED=0", () => hookWith({}, { CLAUDE_CODE_SESSION_ATTENDED: "0" })],
      ["a dontAsk permission mode", () => hookWith({ permission_mode: "dontAsk" })],
      ["a payload inside a subagent (agent_id)", () => hookWith({ agent_id: "agent-1" })],
      ["an unattended update run", () => hookWith({}, { CODE_GRAPH_UNATTENDED: "1" })],
    ];
    for (const [label, stop] of suppressed) {
      const r = stop();
      assert.equal(r.code, 0, `${label}: a hook never fails the stop`);
      assert.equal(r.stdout, "", `${label}: nothing is shown`);
    }
    assert.match(hookWith().stdout, NOT_APPLIED, "no record was written by any of them");
  });
});

describe("refresh-skills: failure", () => {
  it("reports the failing step; --hook still exits 0, text mode exits 1", () => {
    applied();
    write(CODE_SKILL, skillBody("code", " Edited."));
    write("tsconfig.json", "{ not json");

    const h = hook();
    assert.equal(h.code, 0, h.stderr);
    const msg: string = JSON.parse(h.stdout.trim()).systemMessage;
    assert.match(msg, /The graph refresh of code failed at extract: .* To see the full error:/);
    assert.match(msg, /^ {4}→ code-graph extract code && code-graph apply code$/m);

    const t = run(["refresh-skills"]);
    assert.equal(t.code, 1, t.stdout + t.stderr);
    assert.match(t.stdout, /refresh of code failed at extract/);
  });
});

describe("refresh-skills: no-op cases", () => {
  function assertNoop(reason: string) {
    const h = hook();
    assert.equal(h.code, 0, h.stderr);
    assert.equal(h.stdout, "", `hook is silent (${reason})`);
    const { code, report } = refreshJson();
    assert.equal(code, 0);
    assert.deepEqual(report, { skipped: reason, changed: [], results: [], ms: report.ms });
  }

  it("no scribe.config.json", () => {
    write(CODE_SKILL, skillBody("code"));
    assertNoop("no scribe.config.json");
  });

  it("no concepts configured", () => {
    project({ concepts: {} });
    assertNoop("no concepts configured");
  });

  it("no tsconfig declared (even with docs-only concepts)", () => {
    project({ tsconfig: "none", concepts: { guide: { globs: ["docs/**/*.md"], skill: GUIDE_SKILL } } });
    assert.equal(run(["extract", "guide"]).code, 0);
    run(["bootstrap"]);
    assert.equal(run(["apply", "guide"]).code, 0);
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const before = bodyHash("guide");
    assertNoop("no tsconfig");
    assert.equal(bodyHash("guide"), before, "nothing applied");
  });

  it("tsconfig declared but the file is missing", () => {
    project({ tsconfig: "missing" });
    assertNoop("no tsconfig");
  });

  it("no graph store: skipped, and the store is not created", () => {
    project();
    assertNoop("no graph store");
    assert.equal(fs.existsSync(DB()), false);
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output")), false);
  });

  it("no SKILL.md changed: no extract and no apply runs", async () => {
    applied();
    const ast = path.join(tmp, "scribe-output/code.ast.json");
    const astGuide = path.join(tmp, "scribe-output/guide.ast.json");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(ast, old, old);
    fs.utimesSync(astGuide, old, old);
    const m1 = fs.statSync(ast).mtimeMs;
    const m2 = fs.statSync(astGuide).mtimeMs;
    const meta = JSON.stringify(dbRows("SELECT doc FROM docs ORDER BY key"));
    // A code edit without a SKILL.md edit is not this hook's business.
    write("src/a.ts", BODY_EDIT);

    const h = hook();
    assert.equal(h.code, 0);
    assert.equal(h.stdout, "");
    const { report } = refreshJson();
    assert.deepEqual([report.changed, report.results, report.skipped], [[], [], undefined]);
    assert.equal(fs.statSync(ast).mtimeMs, m1, "code not re-extracted");
    assert.equal(fs.statSync(astGuide).mtimeMs, m2, "guide not re-extracted");
    assert.equal(JSON.stringify(dbRows("SELECT doc FROM docs ORDER BY key")), meta, "nothing applied");
    assert.deepEqual(JSON.parse(run(["drift", "code", "--json"]).stdout.trim()).changed, []);
  });
});

describe("refresh-skills: lock", () => {
  it("a fresh lock skips the run; a lock older than the hook timeout is taken over and removed", () => {
    applied();
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const lock = write("scribe-output/.refresh-skills.lock", "99999");
    const before = bodyHash("guide");

    const held = refreshJson();
    assert.equal(held.code, 0);
    assert.equal(
      held.report.skipped,
      "another refresh-skills or update run holds the lock " +
        "(held by pid 99999, a lock with no recorded kind or concepts (older code-graph))"
    );
    assert.deepEqual(held.report.changed, ["guide"]);
    assert.deepEqual(held.report.results, []);
    assert.equal(bodyHash("guide"), before, "nothing applied under a live lock");
    assert.ok(fs.existsSync(lock), "a lock it does not own is left in place");
    assert.equal(hook().stdout, "", "the hook stays silent while another run holds the lock");

    const stale = new Date(Date.now() - (HOOK_TIMEOUT_SECONDS + 30) * 1000);
    fs.utimesSync(lock, stale, stale);
    const taken = refreshJson();
    assert.equal(taken.code, 0);
    assert.equal(taken.report.skipped, undefined);
    assert.deepEqual(taken.report.results, [{ concept: "guide", status: "refreshed" }]);
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));
    assert.equal(fs.existsSync(lock), false, "lock removed after the run");
  });

  it("with a dbPath override the lock lives next to the db file", () => {
    applied(["guide"], { extra: { dbPath: "data/g.db" } });
    const db = path.join(tmp, "data/g.db");
    assert.ok(fs.existsSync(db));
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    write("scribe-output/.refresh-skills.lock", "1"); // wrong place: ignored
    const lock = write("data/.refresh-skills.lock", "1");

    assert.match(refreshJson().report.skipped ?? "", /holds the lock \(held by pid 1, /);
    fs.rmSync(lock);
    const { report } = refreshJson();
    assert.deepEqual(report.results, [{ concept: "guide", status: "refreshed" }]);
    assert.equal(bodyHash("guide", db), sha(GUIDE_SKILL));
  });
});

describe("refresh-skills: lock ownership", () => {
  const staleDate = () => new Date(Date.now() - (HOOK_TIMEOUT_SECONDS + 30) * 1000);

  it("takeLock returns an owner token; a second take fails; release removes only the owner's lock", () => {
    const lock = path.join(tmp, ".refresh-skills.lock");
    const mine = takeLock(lock);
    assert.ok(mine);
    assert.equal(parseLock(fs.readFileSync(lock, "utf8")).token, mine);
    assert.equal(takeLock(lock), null, "a live lock is not taken");
    releaseLock(lock, mine);
    assert.equal(fs.existsSync(lock), false);
    assert.deepEqual(fs.readdirSync(tmp), [], "no helper files left behind");
  });

  it("releaseLock never deletes a lock another run has since taken", () => {
    const lock = path.join(tmp, ".refresh-skills.lock");
    const first = takeLock(lock)!;
    // Our run overran the timeout: the lock went stale and a second run took it over.
    fs.utimesSync(lock, staleDate(), staleDate());
    const second = takeLock(lock);
    assert.ok(second && second !== first);
    releaseLock(lock, first); // the first run finishes late
    assert.equal(parseLock(fs.readFileSync(lock, "utf8")).token, second, "the second run's lock is untouched");
    releaseLock(lock, second);
    assert.equal(fs.existsSync(lock), false);
  });

  it("a stale lock is taken over atomically: of several racing processes exactly one wins", async () => {
    const lock = path.join(tmp, ".refresh-skills.lock");
    fs.writeFileSync(lock, "dead-run");
    fs.utimesSync(lock, staleDate(), staleDate());
    const mod = pathToFileURL(path.join(PKG, "dist/scribe/skill-refresh.js")).href;
    const go = Date.now() + 1500; // every child spins until the same instant, then races
    const script =
      `const { takeLock } = await import(${JSON.stringify(mod)});` +
      `while (Date.now() < ${go}) {}` +
      `console.log(takeLock(${JSON.stringify(lock)}) ? "won" : "lost");`;
    const runs = Array.from(
      { length: 6 },
      () =>
        new Promise<string>((resolve) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
            stdio: ["ignore", "pipe", "inherit"],
          });
          let out = "";
          child.stdout.on("data", (d) => (out += d));
          child.on("close", () => resolve(out.trim()));
        })
    );
    const outcomes = await Promise.all(runs);
    assert.equal(outcomes.filter((o) => o === "won").length, 1, outcomes.join(","));
    assert.equal(outcomes.filter((o) => o === "lost").length, 5, outcomes.join(","));
    assert.ok(fs.existsSync(lock), "the winner's lock is in place");
    assert.deepEqual(
      fs.readdirSync(tmp).filter((f) => f !== ".refresh-skills.lock"),
      [],
      "no stale/release helper files left behind"
    );
  });

  it("a takeover gate a crashed taker left behind does not block a stale lock forever", () => {
    const lock = path.join(tmp, ".refresh-skills.lock");
    fs.writeFileSync(lock, "dead-run");
    fs.utimesSync(lock, staleDate(), staleDate());
    const gate = `${lock}.takeover`;
    fs.writeFileSync(gate, "crashed-taker");
    fs.utimesSync(gate, staleDate(), staleDate());
    const mine = takeLock(lock);
    assert.ok(mine, "an old gate is removed and the stale lock is taken");
    assert.equal(parseLock(fs.readFileSync(lock, "utf8")).token, mine);
    assert.equal(fs.existsSync(gate), false, "the gate is released");
    releaseLock(lock, mine);
    assert.deepEqual(fs.readdirSync(tmp), [], "no helper files left behind");
  });

  it("a fresh takeover gate (another taker is at work) makes a stale lock wait", () => {
    const lock = path.join(tmp, ".refresh-skills.lock");
    fs.writeFileSync(lock, "dead-run");
    fs.utimesSync(lock, staleDate(), staleDate());
    const gate = `${lock}.takeover`;
    fs.writeFileSync(gate, "other-taker");
    assert.equal(takeLock(lock), null, "the other taker owns the takeover");
    assert.equal(fs.readFileSync(lock, "utf8"), "dead-run", "the stale lock is left alone");
    assert.equal(fs.readFileSync(gate, "utf8"), "other-taker", "the other taker's gate is left alone");
  });

  it("two concurrent refresh-skills runs never both apply", async () => {
    applied(["guide"]);
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const go = () =>
      new Promise<RefreshReport>((resolve, reject) => {
        const env: NodeJS.ProcessEnv = { ...process.env };
        delete env.CLAUDE_PROJECT_DIR;
        delete env.NODE_OPTIONS;
        const child = spawn(process.execPath, [DIST, "refresh-skills", "--json"], { cwd: tmp, env });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.on("error", reject);
        child.on("close", () => resolve(JSON.parse(out) as RefreshReport));
      });
    const reports = await Promise.all([go(), go()]);
    const refreshed = reports.flatMap((r) => r.results).filter((r) => r.status === "refreshed");
    assert.equal(refreshed.length, 1, JSON.stringify(reports));
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output/.refresh-skills.lock")), false);
  });
});

describe("refresh-skills: applied check", () => {
  it("an archived-only concept (no live vertex, no doc row) counts as never applied and is left alone", async () => {
    project();
    assert.equal(run(["extract", "code"]).code, 0);
    run(["bootstrap"]);
    assert.equal(run(["apply", "code"]).code, 0);
    const db = new DatabaseSync(DB());
    db.exec("DELETE FROM docs");
    for (const r of db.prepare("SELECT key, doc FROM vertices").all() as any[]) {
      db.prepare("UPDATE vertices SET doc = ? WHERE key = ?").run(
        JSON.stringify({ ...JSON.parse(r.doc), status: "archived" }),
        r.key
      );
    }
    db.close();
    const config = tryLoadConfig(tmp)!;
    const changed = await changedSkillConcepts(config, resolveDbPath(config));
    closeStores();
    assert.deepEqual(changed, [], "isConceptApplied is false: first ingest is add-concept's job");
  });
});

describe("extract: a code concept whose globs match nothing", () => {
  it("is a clear error naming the concept and its globs; nothing is written and a batch moves on", () => {
    project({
      concepts: {
        code: { globs: ["src/**/*.ts"], skill: CODE_SKILL },
        ghost: { globs: ["lib/**/*.ts", "nope/*.tsx"], skill: CODE_SKILL },
      },
    });
    const one = run(["extract", "ghost"]);
    assert.equal(one.code, 1);
    assert.match(one.stderr, /no source files matched concept "ghost" \(globs: lib\/\*\*\/\*\.ts, nope\/\*\.tsx\)/);
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output/ghost.ast.json")), false, "no empty .ast.json");

    const batch = run(["extract", "ghost", "code"]);
    assert.equal(batch.code, 1);
    assert.match(batch.stderr, /extract: 1 of 2 concept\(s\) failed: ghost/);
    assert.ok(fs.existsSync(path.join(tmp, "scribe-output/code.ast.json")), "the next concept still extracted");
  });
});

describe("changedSkillConcepts", () => {
  it("skips a never-applied concept and a declared skill path that does not exist", async () => {
    project({
      concepts: {
        code: { globs: ["src/**/*.ts"], skill: CODE_SKILL },
        guide: { globs: ["docs/**/*.md"], skill: GUIDE_SKILL },
        ghost: { globs: ["docs/**/*.md"], skill: "nope/SKILL.md" },
      },
    });
    assert.equal(run(["extract", "code"]).code, 0);
    run(["bootstrap"]);
    assert.equal(run(["apply", "code"]).code, 0);
    write(CODE_SKILL, skillBody("code", " Edited."));
    write(GUIDE_SKILL, skillBody("guide", " Edited."));

    const config = tryLoadConfig(tmp)!;
    const changed = await changedSkillConcepts(config, resolveDbPath(config));
    closeStores();
    assert.deepEqual(changed, [{ concept: "code", skillPath: CODE_SKILL }]);
  });

  it("reports an applied concept whose skill was added after its first apply (no doc row)", async () => {
    project({ concepts: { code: { globs: ["src/**/*.ts"] } }, extra: { skillsDir: "skills" } });
    fs.rmSync(path.join(tmp, ".claude"), { recursive: true, force: true });
    assert.equal(run(["extract", "code"]).code, 0);
    run(["bootstrap"]);
    assert.equal(run(["apply", "code"]).code, 0);
    assert.equal(bodyHash("code"), undefined, "no doc row yet");
    write("skills/code/SKILL.md", skillBody("code"));

    const config = tryLoadConfig(tmp)!;
    assert.deepEqual(await changedSkillConcepts(config, resolveDbPath(config)), [
      { concept: "code", skillPath: "skills/code/SKILL.md" },
    ]);
    closeStores();

    const { report } = refreshJson();
    assert.deepEqual(report.results, [{ concept: "code", status: "refreshed" }]);
    assert.equal(bodyHash("code"), sha("skills/code/SKILL.md"));
  });
});

describe("refreshSkipReason / hookMessage / hookCwd", () => {
  it("refreshSkipReason names each no-op reason", () => {
    const base = { project: "p", configRoot: tmp, concepts: { a: { globs: ["x"] } } } as any;
    assert.equal(refreshSkipReason(null), "no scribe.config.json");
    assert.equal(refreshSkipReason({ ...base, concepts: {} }), "no concepts configured");
    assert.equal(refreshSkipReason(base), "no tsconfig");
    assert.equal(refreshSkipReason({ ...base, tsconfig: "t.json" }), "no tsconfig");
    write("t.json", "{}");
    assert.equal(refreshSkipReason({ ...base, tsconfig: "t.json" }), null);
  });

  it("hookMessage is null when skipped or nothing changed, one item per outcome otherwise, what needs the person first", () => {
    assert.equal(hookMessage({ skipped: "no tsconfig", changed: [], results: [], ms: 1 }), null);
    assert.equal(hookMessage({ changed: [], results: [], ms: 1 }), null);
    assert.equal(
      hookMessage({ skipped: "another refresh-skills run holds the lock", changed: ["a"], results: [], ms: 1 }),
      null
    );
    const msg = hookMessage({
      changed: ["a", "b", "c", "d"],
      results: [
        { concept: "a", status: "refreshed" },
        { concept: "b", status: "refreshed" },
        { concept: "c", status: "deferred", detail: "2 rename candidate(s)" },
        { concept: "d", status: "failed", step: "apply", detail: "boom." },
      ],
      ms: 1,
    })!;
    assert.deepEqual(msg.split("\n"), [
      "code-graph",
      "",
      "Needs you",
      "  • The graph of c waits for your answer on 2 possible renames. Run this in a terminal (do not use --approve-drift).",
      "    → code-graph apply c",
      "  • The graph refresh of d failed at apply: boom. To see the full error:",
      "    → code-graph extract d && code-graph apply d",
      "",
      "Done",
      "  • Skill text changed, graph refreshed for a, b.",
    ]);
    const empty = hookMessage({
      changed: ["e"],
      results: [{ concept: "e", status: "failed", step: "extract", detail: "" }],
      ms: 1,
    })!;
    assert.match(empty, /failed at extract: no output\./);
  });

  it("hookCwd: payload cwd, else CLAUDE_PROJECT_DIR, else process.cwd(); bad JSON falls through", () => {
    assert.equal(hookCwd(JSON.stringify({ cwd: "/a" }), { CLAUDE_PROJECT_DIR: "/b" }), "/a");
    assert.equal(hookCwd(JSON.stringify({ cwd: "" }), { CLAUDE_PROJECT_DIR: "/b" }), "/b");
    assert.equal(hookCwd(JSON.stringify({ cwd: 3 }), { CLAUDE_PROJECT_DIR: "/b" }), "/b");
    assert.equal(hookCwd("{not json", { CLAUDE_PROJECT_DIR: "/b" }), "/b");
    assert.equal(hookCwd("", {}), process.cwd());
  });

  it("plugin/hooks/hooks.json runs the bundled refresh-skills --hook on Stop and SubagentStop with HOOK_TIMEOUT_SECONDS", () => {
    const repo = path.resolve(PKG, "../..");
    const hooks = JSON.parse(fs.readFileSync(path.join(repo, "plugin/hooks/hooks.json"), "utf8")).hooks;
    for (const event of ["Stop", "SubagentStop"]) {
      const h = hooks[event][0].hooks[0];
      assert.equal(h.type, "command");
      assert.match(h.command, /scripts\/code-graph\.cjs" refresh-skills --hook$/);
      assert.equal(h.timeout, HOOK_TIMEOUT_SECONDS);
    }

    // The committed bundle refreshes a changed SKILL.md end to end.
    applied(["guide"]);
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    delete env.NODE_OPTIONS;
    const r = spawnSync(
      process.execPath,
      [path.join(repo, "plugin/scripts/code-graph.cjs"), "refresh-skills", "--hook"],
      {
        encoding: "utf8",
        env,
        cwd: elsewhere,
        input: JSON.stringify({ cwd: tmp }),
      }
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout.trim()).systemMessage, /Skill text changed, graph refreshed for guide\./);
    assert.equal(bodyHash("guide"), sha(GUIDE_SKILL));
  });

  it("--hook with no payload cwd falls back to CLAUDE_PROJECT_DIR", () => {
    applied(["guide"]);
    write(GUIDE_SKILL, skillBody("guide", " Edited."));
    const env: NodeJS.ProcessEnv = { ...process.env, CLAUDE_PROJECT_DIR: tmp };
    delete env.NODE_OPTIONS;
    const r = spawnSync(process.execPath, [DIST, "refresh-skills", "--hook"], {
      encoding: "utf8",
      env,
      cwd: elsewhere,
      input: "{}",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout.trim()).systemMessage, /graph refreshed for guide/);
  });
});
