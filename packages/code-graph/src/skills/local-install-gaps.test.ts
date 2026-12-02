// The open gaps of a local install (task 092), settled by test: an unmarked declared SKILL.md is excluded once a
// command refreshes the exclude block; a blocked stamp (exit 9) still refreshes it, single and batch; a declared
// `skill` path excludes that one file, never its directory. Spawns the built CLI (dist) against temp git repos.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../dist/cli.js");
// Root can write a 0444 file, so the blocked-write cases need an ordinary user.
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-local-gap-")));
  git("init", "-q", "-b", "main");
  write("src/a.ts", "export const a = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  cg("skills", "install-mode", "local");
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
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env, cwd: tmp });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

const status = () => git("status", "--porcelain", "--untracked-files=all");
const UNMARKED = "---\nname: a\ndescription: x\n---\n# a\n";
const MARKED = (v: string) =>
  `---\nname: a\ndescription: x\nmetadata:\n  type: concept-skill\n  version: "${v}"\n---\n# a\n`;

function declareConcept(id: string, skill?: string): void {
  const file = path.join(tmp, "scribe.config.json");
  const cfg = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>)
    : { project: "p", skillsDir: ".claude/skills" };
  const concepts = (cfg.concepts ?? {}) as Record<string, unknown>;
  concepts[id] = skill ? { globs: ["src/**"], skill } : { globs: ["src/**"] };
  cfg.concepts = concepts;
  write("scribe.config.json", JSON.stringify(cfg, null, 2) + "\n");
}

describe("gap: an unmarked SKILL.md is excluded only after a refresh", () => {
  it("shows untracked until a command refreshes the exclude block, then local-exclude hides it", () => {
    declareConcept("a");
    write(".claude/skills/a/SKILL.md", UNMARKED);
    // Known limit, pinned: nothing has run since the file was written.
    assert.match(status(), /\?\? \.claude\/skills\/a\/SKILL\.md/);
    assert.equal(cg("skills", "local-exclude").code, 0);
    assert.equal(status(), "", "git status after local-exclude");
  });

  it("the declared file is excluded whether or not it carries the marker yet", () => {
    declareConcept("a");
    write(".claude/skills/a/SKILL.md", UNMARKED);
    cg("skills", "local-exclude");
    const lines = JSON.parse(cg("skills", "local-exclude", "--show").stdout).lines as string[];
    assert.ok(lines.includes("/.claude/skills/a/SKILL.md"), lines.join("\n"));
  });

  it("a declared skill path excludes that one file, never a whole directory of the repository", () => {
    declareConcept("a", "docs/guide.md");
    write("docs/guide.md", "# guide\n");
    write("docs/other.md", "# other, a human doc\n");
    cg("skills", "local-exclude");
    const lines = JSON.parse(cg("skills", "local-exclude", "--show").stdout).lines as string[];
    assert.ok(lines.includes("/docs/guide.md"), lines.join("\n"));
    assert.ok(!lines.includes("/docs/"), "the docs directory must not be excluded");
    const s = status();
    assert.doesNotMatch(s, /docs\/guide\.md/);
    assert.match(s, /\?\? docs\/other\.md/, "a human doc stays visible to git");
  });
});

describe("gap: a blocked stamp still refreshes the exclude block", () => {
  it(
    "single stamp exits 9; the hand-applied marker leaves git status clean",
    { skip: ROOT_USER && "root writes through 0444" },
    () => {
      declareConcept("a");
      write(".claude/skills/a/SKILL.md", UNMARKED);
      fs.chmodSync(path.join(tmp, ".claude/skills/a/SKILL.md"), 0o444);
      const r = cg("skills", "stamp", "a", "--bump", "initial");
      assert.equal(r.code, 9, r.stderr);
      assert.match(r.stdout, /set exactly these lines|replace the metadata block/);
      // The lines are applied by hand (Edit in the sandbox): no further code-graph command runs.
      fs.chmodSync(path.join(tmp, ".claude/skills/a/SKILL.md"), 0o644);
      write(".claude/skills/a/SKILL.md", MARKED("1.0"));
      assert.equal(status(), "", "git status after the hand-applied stamp");
    }
  );

  it(
    "batch stamp with one blocked skill exits 9 and leaves both skills excluded",
    { skip: ROOT_USER && "root writes through 0444" },
    () => {
      declareConcept("a");
      declareConcept("b");
      write(".claude/skills/a/SKILL.md", UNMARKED);
      write(".claude/skills/b/SKILL.md", UNMARKED.replace(/# a/, "# b").replace(/name: a/, "name: b"));
      fs.chmodSync(path.join(tmp, ".claude/skills/a/SKILL.md"), 0o444);
      const r = cg("skills", "stamp", "a", "b", "--bump", "initial");
      assert.equal(r.code, 9, r.stderr);
      fs.chmodSync(path.join(tmp, ".claude/skills/a/SKILL.md"), 0o644);
      write(".claude/skills/a/SKILL.md", MARKED("1.0"));
      assert.equal(status(), "", "git status after the batch and the hand-applied marker");
    }
  );
});
