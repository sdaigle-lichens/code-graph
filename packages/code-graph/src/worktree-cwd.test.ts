// Task 088: the checkout a code-graph command acts on, and the guards that keep one build from
// overwriting another's graph. Real git throughout: a temp main checkout with a scribe.config.json and a
// linked worktree (`git worktree add`) on its own branch, the built CLI (dist/cli.js) spawned as a child
// process. $CLAUDE_PROJECT_DIR points at the MAIN checkout, as it does in a worker, while the cwd is the
// worktree. The extractor guard uses real older / newer `.ast.json` files written by a real extract.
// Nothing is stubbed. The worktree is removed and `git worktree list` is checked in the after hook.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isNewerExtractorVersion } from "./scribe/ast-output.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
const CLI = path.join(PKG, "dist/cli.js");
const VERSION: string = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")).version;
const EXIT_AST_WRITTEN_BY_NEWER = 15;

const ALPHA = "export function alpha(x: number): number {\n  return x + 1;\n}\n";
const BETA = "export function beta(x: number): number {\n  return x * 2;\n}\n";
const SKILL = (extra = "") => `---\nname: c\ndescription: "x"\n---\n\n# c${extra}\n`;

const C_CONCEPT = { globs: ["src/main/**/*.ts"], skill: ".claude/skills/c/SKILL.md" };

let base: string;
let main: string;
let wt: string;
let plain: string;

function write(root: string, rel: string, content: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** The CLI spawned from `cwd`; CLAUDE_PROJECT_DIR comes from `env` only, never inherited. */
function cli(cwd: string, args: string[], env: Record<string, string> = {}, input?: string) {
  const e: NodeJS.ProcessEnv = { ...process.env, ...env };
  delete e.NODE_OPTIONS;
  if (!("CLAUDE_PROJECT_DIR" in env)) delete e.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: e, cwd, input });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

/** Every file under `dir` (except .git) mapped to its sha256. */
function snapshot(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        files.set(path.relative(dir, p), createHash("sha256").update(fs.readFileSync(p)).digest("hex"));
      }
    }
  };
  walk(dir);
  return files;
}

function changedPaths(before: Map<string, string>, after: Map<string, string>): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((n) => before.get(n) !== after.get(n)).sort();
}

const conceptIds = (json: string): string[] =>
  (JSON.parse(json).concepts as { concept?: string }[]).map((c) => c.concept ?? "").sort();

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-worktree-cwd-")));
  main = path.join(base, "main");
  wt = path.join(base, "wt");
  plain = path.join(base, "plain");
  fs.mkdirSync(main);
  fs.mkdirSync(plain);
  git(main, "init", "-q", "-b", "main");
  write(
    main,
    "scribe.config.json",
    JSON.stringify({ project: "main", tsconfig: "tsconfig.json", concepts: { c: C_CONCEPT } })
  );
  write(
    main,
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { lib: ["ES2022"], target: "ES2022", module: "ESNext", strict: true },
      include: ["src"],
    })
  );
  write(main, "src/main/a.ts", ALPHA);
  write(main, ".claude/skills/c/SKILL.md", SKILL());
  git(main, "add", "-A");
  git(main, "commit", "-q", "-m", "main base");

  git(main, "worktree", "add", "-q", "-b", "task-088-cwd", wt);
  write(
    wt,
    "scribe.config.json",
    JSON.stringify({
      project: "wt",
      tsconfig: "tsconfig.json",
      concepts: { c: C_CONCEPT, "wt-only": { globs: ["src/wt/**/*.ts"] } },
    })
  );
  write(wt, "src/wt/w.ts", BETA);
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "worktree config");
});

afterEach(() => {
  try {
    if (fs.existsSync(wt)) git(main, "worktree", "remove", "--force", wt);
    const worktrees = git(main, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((l) => l.startsWith("worktree "));
    assert.deepEqual(worktrees, [`worktree ${main}`], "only the main checkout is left");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

describe("start directory: the cwd in a linked worktree beats $CLAUDE_PROJECT_DIR of the same repository", () => {
  it("extract, apply, skills stamp/status and search act on the worktree; the main checkout stays byte-identical", () => {
    const env = { CLAUDE_PROJECT_DIR: main };
    const sha = git(wt, "rev-parse", "HEAD");
    const mainBefore = snapshot(main);

    const ext = cli(wt, ["extract", "--all"], env);
    assert.equal(ext.code, 0, ext.stdout + ext.stderr);
    assert.ok(fs.existsSync(path.join(wt, "scribe-output/wt-only.ast.json")), "the worktree's ast was written");

    const ap = cli(wt, ["apply", "--all"], env);
    assert.equal(ap.code, 0, ap.stdout + ap.stderr);
    assert.ok(fs.existsSync(path.join(wt, "scribe-output/graph.db")), "the worktree's store was written");

    const status = cli(wt, ["skills", "status", "--json"], env);
    assert.equal(status.code, 0, status.stderr);
    assert.deepEqual(conceptIds(status.stdout), ["c", "wt-only"], "the worktree's config is the one read");

    const stamp = cli(wt, ["skills", "stamp", "c", "--sha", git(wt, "rev-parse", "HEAD")], env);
    assert.equal(stamp.code, 0, stamp.stdout + stamp.stderr);
    assert.match(fs.readFileSync(path.join(wt, ".claude/skills/c/SKILL.md"), "utf8"), /type: concept-skill/);
    assert.ok(sha.length > 0);

    const search = cli(wt, ["search", "beta"], env);
    assert.ok([0, 7].includes(search.code), search.stdout + search.stderr);
    assert.match(search.stdout, /beta/, "search read the worktree's store, which alone holds beta");

    assert.deepEqual(snapshot(main), mainBefore, "the main checkout is byte-identical");
    assert.equal(fs.existsSync(path.join(main, "scribe-output")), false);
  });

  it("a subdirectory of the worktree counts as the worktree", () => {
    const sub = path.join(wt, "src", "wt");
    const status = cli(sub, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: main });
    assert.deepEqual(conceptIds(status.stdout), ["c", "wt-only"]);
  });

  it("--root still wins over everything", () => {
    const status = cli(wt, ["--root", main, "skills", "status", "--json"], { CLAUDE_PROJECT_DIR: main });
    assert.deepEqual(conceptIds(status.stdout), ["c"], "--root main beats the worktree cwd");
    const other = cli(main, ["--root", wt, "skills", "status", "--json"], { CLAUDE_PROJECT_DIR: main });
    assert.deepEqual(conceptIds(other.stdout), ["c", "wt-only"], "--root worktree beats the env dir");
  });

  it("$CLAUDE_PROJECT_DIR is still used from the same checkout, from a subdirectory of it, and outside any repository", () => {
    const env = { CLAUDE_PROJECT_DIR: main };
    assert.deepEqual(conceptIds(cli(main, ["skills", "status", "--json"], env).stdout), ["c"]);
    write(main, "src/deep/.keep", "");
    assert.deepEqual(conceptIds(cli(path.join(main, "src/deep"), ["skills", "status", "--json"], env).stdout), ["c"]);
    assert.deepEqual(conceptIds(cli(plain, ["skills", "status", "--json"], env).stdout), ["c"], "not in a repository");
    // The reverse is unchanged too: a main-checkout cwd does not displace an env dir that is a worktree.
    assert.deepEqual(conceptIds(cli(main, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: wt }).stdout), [
      "c",
      "wt-only",
    ]);
  });

  it("a worktree of another repository does not override the env dir", () => {
    const otherMain = path.join(base, "other-main");
    const otherWt = path.join(base, "other-wt");
    fs.mkdirSync(otherMain);
    git(otherMain, "init", "-q", "-b", "main");
    write(otherMain, "README.md", "x\n");
    git(otherMain, "add", "-A");
    git(otherMain, "commit", "-q", "-m", "x");
    git(otherMain, "worktree", "add", "-q", "-b", "o", otherWt);
    try {
      const status = cli(otherWt, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: main });
      assert.deepEqual(conceptIds(status.stdout), ["c"], "a different repository keeps the env rule");
    } finally {
      git(otherMain, "worktree", "remove", "--force", otherWt);
    }
  });
});

describe("refresh-skills --hook in a linked worktree", () => {
  /** Applies the graph at `root` through --root, then edits its SKILL.md so a refresh would have work. */
  function appliedWithEditedSkill(root: string): void {
    for (const cmd of [
      ["extract", "c"],
      ["apply", "c"],
    ]) {
      const r = cli(base, ["--root", root, ...cmd]);
      assert.equal(r.code, 0, r.stdout + r.stderr);
    }
    write(root, ".claude/skills/c/SKILL.md", SKILL(" Edited."));
  }

  it("on the main checkout the hook refreshes a changed SKILL.md as before (control)", () => {
    appliedWithEditedSkill(main);
    // The unmerged worktree branch would pause the hook (task 094), so the control runs without it.
    git(main, "worktree", "remove", "--force", wt);
    const r = cli(plain, ["refresh-skills", "--hook"], { CLAUDE_PROJECT_DIR: main }, JSON.stringify({ cwd: main }));
    assert.equal(r.code, 0, r.stderr);
    assert.match(JSON.parse(r.stdout.trim()).systemMessage, /graph refreshed for c/);
  });

  it("from a session working in the worktree it prints nothing and writes nothing anywhere", () => {
    appliedWithEditedSkill(wt);
    const mainBefore = snapshot(main);
    const wtBefore = snapshot(wt);
    // The hook process starts in the main checkout with its project dir, like a worker's; the payload
    // cwd is the worktree.
    const r = cli(main, ["refresh-skills", "--hook"], { CLAUDE_PROJECT_DIR: main }, JSON.stringify({ cwd: wt }));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "", "no output");
    assert.deepEqual(changedPaths(wtBefore, snapshot(wt)), [], "nothing written in the worktree");
    assert.deepEqual(changedPaths(mainBefore, snapshot(main)), [], "nothing written in the main checkout");
  });

  it("the payload cwd is not overridden by the start-directory logic that runs before the hook", () => {
    appliedWithEditedSkill(wt);
    // cwd of the process is the main checkout and the env dir is main: the preAction hook resolves to
    // main, yet the payload (the worktree) must still be what the hook reads, so it stays silent.
    const viaPayload = cli(
      main,
      ["refresh-skills", "--hook"],
      { CLAUDE_PROJECT_DIR: main },
      JSON.stringify({ cwd: wt })
    );
    assert.equal(viaPayload.stdout, "");
    // Control: no payload cwd, so the hook falls back to the main checkout and acts on it (nothing to
    // refresh there, but the run is not skipped for being a worktree: update trigger reasons are silent).
    const viaEnv = cli(main, ["refresh-skills", "--hook"], { CLAUDE_PROJECT_DIR: main }, "{}");
    assert.equal(viaEnv.code, 0, viaEnv.stderr);
  });
});

describe("extract refuses to overwrite an .ast.json written by a newer code-graph", () => {
  const astPath = () => path.join(main, "scribe-output/c.ast.json");

  /** A real extract, then the recorded extractor version rewritten to `version` (and `mutate` applied). */
  function extractedAs(version: string, mutate?: (ast: any) => void): string {
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const ast = JSON.parse(fs.readFileSync(astPath(), "utf8"));
    ast.meta.extractor_version = version;
    mutate?.(ast);
    fs.writeFileSync(astPath(), JSON.stringify(ast, null, 2));
    return fs.readFileSync(astPath(), "utf8");
  }

  it("a newer recorded version: exit 15, file untouched, both versions and the fix named", () => {
    const before = extractedAs("code-graph@9.9.9");
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, EXIT_AST_WRITTEN_BY_NEWER, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(astPath(), "utf8"), before, "byte-identical");
    assert.match(r.stderr, /code-graph@9\.9\.9/);
    assert.ok(r.stderr.includes(`code-graph@${VERSION}`), r.stderr);
    assert.match(r.stderr, /Update the code-graph plugin \(or the plugin copy a worker image carries\)/);
  });

  it("a newer recorded version is refused even when the source changed", () => {
    const before = extractedAs("code-graph@9.9.9");
    write(main, "src/main/b.ts", BETA);
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, EXIT_AST_WRITTEN_BY_NEWER);
    assert.equal(fs.readFileSync(astPath(), "utf8"), before);
  });

  it("a batch goes on past the refused concept, then exits 15", () => {
    write(
      main,
      "scribe.config.json",
      JSON.stringify({
        project: "main",
        tsconfig: "tsconfig.json",
        concepts: { c: C_CONCEPT, d: { globs: ["src/d/**/*.ts"] } },
      })
    );
    write(main, "src/d/d.ts", BETA);
    const before = extractedAs("code-graph@9.9.9");
    const r = cli(main, ["extract", "--all"]);
    assert.equal(r.code, EXIT_AST_WRITTEN_BY_NEWER, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(astPath(), "utf8"), before);
    assert.ok(fs.existsSync(path.join(main, "scribe-output/d.ast.json")), "the other concept was extracted");
  });

  it("the same recorded version behaves as today", () => {
    extractedAs(`code-graph@${VERSION}`);
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
  });

  it("an older recorded version with changed content is rewritten with the running version", () => {
    extractedAs("code-graph@0.0.1", (ast) => {
      ast.vertices = [];
    });
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(JSON.parse(fs.readFileSync(astPath(), "utf8")).meta.extractor_version, `code-graph@${VERSION}`);
  });

  it("an older recorded version with unchanged content keeps its meta whole (byte-stability)", () => {
    const before = extractedAs("code-graph@0.0.1");
    const r = cli(main, ["extract", "c"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const after = JSON.parse(fs.readFileSync(astPath(), "utf8"));
    assert.equal(after.meta.extractor_version, "code-graph@0.0.1");
    assert.equal(after.meta.extracted_at, JSON.parse(before).meta.extracted_at);
  });

  it("an unreadable or unversioned file is not a newer one", () => {
    fs.mkdirSync(path.join(main, "scribe-output"), { recursive: true });
    fs.writeFileSync(astPath(), "{not json");
    assert.equal(cli(main, ["extract", "c"]).code, 0);
    fs.writeFileSync(astPath(), JSON.stringify({ concept: "c", vertices: [], edges: [], meta: {} }));
    assert.equal(cli(main, ["extract", "c"]).code, 0);
  });
});

describe("start directory: edge cases of the worktree rule", () => {
  it("symlinked $CLAUDE_PROJECT_DIR and worktree paths compare by real path", () => {
    const mainLink = path.join(base, "main-link");
    const wtLink = path.join(base, "wt-link");
    fs.symlinkSync(main, mainLink);
    fs.symlinkSync(wt, wtLink);
    // The env dir is a symlink to the main checkout: the worktree cwd still wins.
    assert.deepEqual(conceptIds(cli(wt, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: mainLink }).stdout), [
      "c",
      "wt-only",
    ]);
    // The env dir is a symlink to the worktree, the cwd is the main checkout: env wins, same repository.
    assert.deepEqual(conceptIds(cli(main, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: wtLink }).stdout), [
      "c",
      "wt-only",
    ]);
  });

  it("a second linked worktree as $CLAUDE_PROJECT_DIR does not displace the cwd worktree", () => {
    const wt2 = path.join(base, "wt-two");
    git(main, "worktree", "add", "-q", "-b", "task-088-two", wt2);
    try {
      // wt2 holds the main config (["c"] only); the cwd worktree has ["c", "wt-only"].
      const status = cli(wt, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: wt2 });
      assert.deepEqual(conceptIds(status.stdout), ["c", "wt-only"]);
    } finally {
      git(main, "worktree", "remove", "--force", wt2);
    }
  });

  it("a non-repository $CLAUDE_PROJECT_DIR keeps the env rule even with a worktree cwd", () => {
    const cfgDir = path.join(base, "plain-cfg");
    fs.mkdirSync(cfgDir);
    write(
      cfgDir,
      "scribe.config.json",
      JSON.stringify({ project: "plain", concepts: { "plain-only": { globs: ["x/**/*.ts"] } } })
    );
    // A config in a directory that is not a checkout of the cwd's repository is not displaced.
    assert.deepEqual(conceptIds(cli(wt, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: cfgDir }).stdout), [
      "plain-only",
    ]);
  });

  it("a worktree without a scribe.config.json does not fall back to the main checkout's config", () => {
    const wt2 = path.join(base, "wt-bare");
    git(main, "worktree", "add", "-q", "-b", "task-088-bare", wt2);
    try {
      fs.rmSync(path.join(wt2, "scribe.config.json"));
      const mainBefore = snapshot(main);
      const r = cli(wt2, ["skills", "status", "--json"], { CLAUDE_PROJECT_DIR: main });
      // The cwd is the project: no config there means no concepts, never main's concept "c".
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.deepEqual(conceptIds(r.stdout), [], r.stdout);
      assert.deepEqual(changedPaths(mainBefore, snapshot(main)), [], "main checkout untouched");
    } finally {
      git(main, "worktree", "remove", "--force", wt2);
    }
  });

  it("--root writes extract output into the --root checkout, not the worktree cwd", () => {
    const r = cli(wt, ["--root", main, "extract", "c"], { CLAUDE_PROJECT_DIR: wt });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(main, "scribe-output/c.ast.json")), "written under --root");
    assert.equal(fs.existsSync(path.join(wt, "scribe-output")), false, "the worktree cwd is untouched");
  });
});

describe("refresh-skills gaps", () => {
  it("a payload cwd that does not exist is not a worktree: the hook runs its normal path and exits 0", () => {
    const r = cli(
      main,
      ["refresh-skills", "--hook"],
      { CLAUDE_PROJECT_DIR: main },
      JSON.stringify({ cwd: path.join(base, "nope") })
    );
    assert.equal(r.code, 0, r.stderr);
  });

  it("refresh-skills by hand counts a child extract refused for a newer ast.json as a failed concept", () => {
    for (const cmd of [
      ["extract", "c"],
      ["apply", "c"],
    ]) {
      const ok = cli(main, cmd);
      assert.equal(ok.code, 0, ok.stdout + ok.stderr);
    }
    const ast = path.join(main, "scribe-output/c.ast.json");
    const parsed = JSON.parse(fs.readFileSync(ast, "utf8"));
    parsed.meta.extractor_version = "code-graph@9.9.9";
    fs.writeFileSync(ast, JSON.stringify(parsed, null, 2));
    write(main, ".claude/skills/c/SKILL.md", SKILL(" Edited."));
    const before = fs.readFileSync(ast, "utf8");
    const r = cli(main, ["refresh-skills"]);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.equal(fs.readFileSync(ast, "utf8"), before, "the newer ast.json is untouched");
  });
});

describe("isNewerExtractorVersion", () => {
  it("compares major, minor and patch numerically", () => {
    assert.equal(isNewerExtractorVersion("code-graph@0.3.56", "code-graph@0.3.55"), true);
    assert.equal(isNewerExtractorVersion("code-graph@0.3.100", "code-graph@0.3.99"), true);
    assert.equal(isNewerExtractorVersion("code-graph@1.0.0", "code-graph@0.9.9"), true);
    assert.equal(isNewerExtractorVersion("code-graph@0.3.55", "code-graph@0.3.55"), false);
    assert.equal(isNewerExtractorVersion("code-graph@0.3.44", "code-graph@0.3.55"), false);
  });

  it("treats an unparseable version as not newer", () => {
    assert.equal(isNewerExtractorVersion("garbage", "code-graph@0.3.55"), false);
    assert.equal(isNewerExtractorVersion("code-graph@0.3.56", "dev"), false);
  });
});
