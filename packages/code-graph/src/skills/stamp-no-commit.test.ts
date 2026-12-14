// `skills stamp` with no commit to record (task 101): HEAD unreadable without `--sha` (a repository with no
// commit yet, or no repository at all), or a `--sha` that names no commit. Every stamp form (one skill,
// several, the repo-level record) refuses with exit 16 and one line, and writes nothing. Spawns the built CLI
// (dist) and the committed bundle against real temp git repos; git is not stubbed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "../..");
const REPO = path.resolve(PKG, "../..");
const CLIS = [
  { name: "dist", path: path.join(PKG, "dist/cli.js") },
  { name: "bundle", path: path.join(REPO, "plugin/scripts/code-graph.cjs") },
];

const EXIT_STAMP_NO_COMMIT = 16;

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-stamp-no-commit-")));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cli: string, args: string[]): Run {
  assert.ok(fs.existsSync(cli), `${cli} is missing — run \`just build\` from the repository root first`);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [cli, ...args, "--root", tmp], { encoding: "utf8", env, cwd: tmp });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

function write(rel: string, content: string): void {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
}

const unmarked = (n: string) => `---\nname: ${n}\ndescription: "x"\n---\n\n# ${n}\n`;
const marked = (n: string) =>
  `---\nname: ${n}\ndescription: "x"\nmetadata:\n  type: concept-skill\n  version: "1.0"\n  last-update: \n---\n\n# ${n}\n`;

/** Skills a (unmarked) and b (marked, blank stamp) and a config with a repo-level record. */
function project(): void {
  write(
    "scribe.config.json",
    JSON.stringify({
      project: "p",
      concepts: { a: { globs: ["src/a/**"] }, b: { globs: ["src/b/**"] } },
      skills: { version: "1.2", last_update: "" },
    })
  );
  write("src/a/x.ts", "1");
  write("src/b/x.ts", "1");
  write(".claude/skills/a/SKILL.md", unmarked("a"));
  write(".claude/skills/b/SKILL.md", marked("b"));
}

/** Every file under tmp outside .git, with its bytes: what a refused stamp must leave as it was. */
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of fs.readdirSync(tmp, { recursive: true }) as string[]) {
    if (rel === ".git" || rel.startsWith(`.git${path.sep}`)) continue;
    const p = path.join(tmp, rel);
    if (fs.statSync(p).isFile()) out.set(rel, fs.readFileSync(p, "utf8"));
  }
  return out;
}

const forms: Array<[string, string[]]> = [
  ["single", ["skills", "stamp", "a", "--bump", "initial"]],
  ["batch", ["skills", "stamp", "a", "b", "--bump", "minor"]],
  ["repo-level", ["skills", "stamp", "--bump", "minor"]],
];

function assertRefused(r: Run, before: Map<string, string>, what: RegExp): void {
  assert.equal(r.code, EXIT_STAMP_NO_COMMIT, r.stderr);
  assert.equal(r.stdout, "");
  const lines = r.stderr.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^code-graph skills: nothing stamped: git could not resolve /);
  assert.match(lines[0], what);
  assert.match(lines[0], /--sha <commit>/);
  assert.deepEqual(snapshot(), before, "no SKILL.md and no scribe.config.json changed");
}

for (const cli of CLIS) {
  describe(`skills stamp with no commit to record (${cli.name})`, () => {
    for (const [form, args] of forms) {
      it(`${form}: HEAD unreadable (a repository with no commit yet) refuses, exit 16, nothing written`, () => {
        git("init", "-q");
        project();
        const before = snapshot();
        assertRefused(run(cli.path, args), before, /resolve HEAD/);
      });

      it(`${form}: no git repository at all refuses the same way`, () => {
        project();
        const before = snapshot();
        assertRefused(run(cli.path, args), before, /resolve HEAD/);
      });

      it(`${form}: a --sha that names no commit refuses, exit 16, nothing written`, () => {
        git("init", "-q");
        project();
        git("add", "-A");
        git("commit", "-q", "-m", "base");
        const before = snapshot();
        for (const sha of ["0123456789abcdef0123456789abcdef01234567", "not-a-sha", ""]) {
          const r = run(cli.path, [...args, "--sha", sha]);
          assertRefused(r, before, new RegExp(`resolve --sha "${sha}" to a commit`));
        }
        // A tree is an object, not a commit.
        const tree = git("rev-parse", "HEAD^{tree}");
        assertRefused(run(cli.path, [...args, "--sha", tree]), before, /to a commit/);
      });
    }

    it("--print refuses too: no lines with a blank last-update to apply by hand", () => {
      git("init", "-q");
      project();
      const before = snapshot();
      assertRefused(run(cli.path, ["skills", "stamp", "a", "--bump", "initial", "--print"]), before, /resolve HEAD/);
    });

    it("a --sha naming a commit (full or abbreviated) still stamps", () => {
      git("init", "-q");
      project();
      git("add", "-A");
      git("commit", "-q", "-m", "base");
      const head = git("rev-parse", "HEAD");
      const r = run(cli.path, ["skills", "stamp", "a", "--bump", "initial", "--sha", head.slice(0, 10)]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).lastUpdate, head.slice(0, 10));
      const repo = run(cli.path, ["skills", "stamp", "--bump", "minor"]);
      assert.equal(repo.code, 0, repo.stderr);
      assert.equal(JSON.parse(repo.stdout).last_update, head);
    });
  });
}
