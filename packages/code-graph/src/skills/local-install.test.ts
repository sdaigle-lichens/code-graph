// A local install (task 092): the mode is recorded in one place, every code-graph file is excluded through
// .git/info/exclude so `git status` stays clean, and freshness copes with an untracked SKILL.md.
// Spawns the built CLI (dist) against temp git repos.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXCLUDE_BEGIN, EXCLUDE_END } from "../install-mode.js";
import { ensureStateIgnore } from "../scribe/state-ignore.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../dist/cli.js");

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-local-")));
  git("init", "-q", "-b", "main");
  write("src/a.ts", "export const a = 1;\n");
  write("README.md", "# p\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" }
  ).trim();
}

function write(rel: string, content: string): void {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function cg(...args: string[]) {
  assert.ok(fs.existsSync(CLI), "dist/cli.js is missing: run `just build` first");
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, cwd: tmp });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

const status = () => git("status", "--porcelain", "--untracked-files=all");
const SKILL = (id: string) =>
  `---\nname: ${id}\ndescription: x\nmetadata:\n  type: concept-skill\n  version: "1.0"\n---\n# ${id}\n`;

function createConcept(): void {
  write("scribe.config.json", JSON.stringify({ project: "p", concepts: { a: { globs: ["src/**"] } } }, null, 2));
  write(".claude/skills/a/SKILL.md", SKILL("a"));
  write(".claude/skills/a/sub-concepts/one.md", "# one\n");
}

describe("install mode record", () => {
  it("is shared until local is recorded, and shared again after", () => {
    assert.deepEqual(JSON.parse(cg("skills", "install-mode").stdout).mode, "shared");
    assert.equal(cg("skills", "install-mode", "local").code, 0);
    assert.equal(JSON.parse(cg("skills", "install-mode").stdout).mode, "local");
    assert.equal(cg("skills", "install-mode", "shared").code, 0);
    assert.equal(JSON.parse(cg("skills", "install-mode").stdout).mode, "shared");
    assert.equal(status(), "", "recording touches no working-tree file");
  });

  it("rejects an unknown mode and a non-repository", () => {
    assert.equal(cg("skills", "install-mode", "mine").code, 1);
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "cg-nogit-"));
    try {
      const r = spawnSync(process.execPath, [CLI, "skills", "install-mode", "local", "--root", plain], {
        encoding: "utf8",
      });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /not a git repository/);
    } finally {
      fs.rmSync(plain, { recursive: true, force: true });
    }
  });
});

describe("a local project shows nothing in git status", () => {
  it("before and after the concept files, a stamp, extract output and runner state", () => {
    cg("skills", "install-mode", "local");
    assert.equal(status(), "");
    createConcept();
    assert.equal(cg("skills", "stamp", "a", "--bump", "initial").code, 0);
    write("scribe-output/a.ast.json", "{}\n");
    write("scribe-output/a.enriched.json", "{}\n");
    write("scribe-output/graph.db", "x");
    write("scribe-output/graph.db-wal", "x");
    write("scribe-output/.update-skills.json", "{}");
    write("scribe-output/update-staging/m.json", "{}");
    write("scribe-output/update-skills-report.md", "r");
    assert.equal(status(), "");
    assert.equal(fs.existsSync(path.join(tmp, ".gitignore")), false);
  });

  it("ensureStateIgnore writes no .gitignore in a local project", () => {
    cg("skills", "install-mode", "local");
    fs.mkdirSync(path.join(tmp, "scribe-output"));
    ensureStateIgnore(path.join(tmp, "scribe-output"));
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output/.gitignore")), false);
    write("scribe-output/.update-skills.head", "x");
    assert.equal(status(), "");
  });

  it("a shared project keeps writing .gitignore", () => {
    fs.mkdirSync(path.join(tmp, "scribe-output"));
    ensureStateIgnore(path.join(tmp, "scribe-output"));
    assert.equal(fs.existsSync(path.join(tmp, "scribe-output/.gitignore")), true);
  });
});

describe("local-exclude", () => {
  it("lists, is idempotent, and removes only its own block", () => {
    const file = path.join(tmp, ".git/info/exclude");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "my-own-line\n");
    cg("skills", "install-mode", "local");
    createConcept();
    const first = JSON.parse(cg("skills", "local-exclude").stdout) as { added: string[]; lines: string[] };
    assert.ok(first.lines.includes("/scribe.config.json"));
    assert.ok(first.lines.includes("/.claude/skills/a/"));
    const again = JSON.parse(cg("skills", "local-exclude").stdout) as { added: string[] };
    assert.deepEqual(again.added, []);
    const text = fs.readFileSync(file, "utf8");
    assert.equal(text.split(EXCLUDE_BEGIN).length, 2);
    assert.equal(JSON.parse(cg("skills", "local-exclude", "--show").stdout).lines.length, first.lines.length);

    const removed = JSON.parse(cg("skills", "local-exclude", "--remove").stdout) as { removed: string[] };
    assert.equal(removed.removed.length, first.lines.length);
    const after = fs.readFileSync(file, "utf8");
    assert.ok(after.includes("my-own-line"));
    assert.ok(!after.includes(EXCLUDE_BEGIN) && !after.includes(EXCLUDE_END));
  });

  it("refuses in a shared project", () => {
    assert.equal(cg("skills", "local-exclude").code, 1);
  });
});

describe("freshness with an untracked SKILL.md", () => {
  function setup(): void {
    cg("skills", "install-mode", "local");
    createConcept();
    assert.equal(cg("skills", "stamp", "a", "--bump", "initial").code, 0);
    write("src/a.ts", "export const a = 2;\n");
    git("commit", "-q", "-am", "change a");
  }

  it("counts the commits over the code and flags the SKILL.md as untracked", () => {
    setup();
    const c = JSON.parse(cg("skills", "status", "--json").stdout).concepts[0];
    assert.equal(c.commitsSince, 1);
    assert.deepEqual(c.filesChanged, ["src/a.ts"]);
    assert.equal(c.skillUntracked, true);
    assert.equal(c.unknownFreshness, undefined);
  });

  it("says in the text view what it cannot tell", () => {
    setup();
    const r = cg("skills", "status");
    assert.match(r.stdout, /1 commit\(s\), 1 file\(s\)/);
    assert.match(r.stdout, /SKILL\.md is not tracked by git/);
  });

  it("stamp notes that the blind-stamp check could not run, and still stamps", () => {
    setup();
    const r = cg("skills", "stamp", "a", "--bump", "minor");
    assert.equal(r.code, 0);
    assert.match(r.stderr, /not tracked by git/);
    assert.match(fs.readFileSync(path.join(tmp, ".claude/skills/a/SKILL.md"), "utf8"), /version: "?1\.1/);
  });

  it("a tracked SKILL.md is not flagged", () => {
    createConcept();
    git("add", ".");
    git("commit", "-q", "-m", "skill");
    assert.equal(cg("skills", "stamp", "a", "--bump", "initial").code, 0);
    const c = JSON.parse(cg("skills", "status", "--json").stdout).concepts[0];
    assert.equal(c.skillUntracked, undefined);
  });
});
