// The behind count of `skills status` (task 095): a commit that made a real update of a concept's own SKILL.md
// is not counted toward that concept; a commit whose SKILL.md change is only the stamp lines is. Real git
// repositories, nothing stubbed. The three output forms are checked by spawning the built CLI.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { conceptSkillsStatus } from "./report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, "../../dist/cli.js");

const AUTH_SKILL = ".claude/skills/auth/SKILL.md";
const BILLING_SKILL = ".claude/skills/billing/SKILL.md";

let tmp: string; // the git repository's top
let root: string; // the project root: the top, or a directory below it

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-count-")));
  root = tmp;
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function write(rel: string, text: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

/** git in the repository top, with a fixed identity. */
function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
}

/** git's exit status, without throwing (a conflicting merge exits 1). */
function gitStatus(...args: string[]): number {
  const r = spawnSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8" }
  );
  return r.status ?? -1;
}

function commitAll(msg: string): string {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
  return git("rev-parse", "HEAD");
}

/** Commits only `paths` (an untracked skill must not be re-added by `add -A`). */
function commitPaths(msg: string, paths: string[]): string {
  git("add", "--", ...paths);
  git("commit", "-q", "-m", msg);
  return git("rev-parse", "HEAD");
}

const marked = (name: string, lastUpdate: string, version = "1.0") =>
  [
    "---",
    `name: ${name}`,
    'description: "x"',
    "metadata:",
    "  type: concept-skill",
    `  version: "${version}"`,
    `  last-update: ${lastUpdate}`,
    "---",
    "",
    "# Body",
    "",
  ].join("\n");

/** A real update: the stamp moves, and the body says something new. */
const revised = (name: string, stamp: string, note = "A new rule.") => `${marked(name, stamp, "1.1")}\n${note}\n`;

/**
 * auth and billing are stamped at the returned base commit (their SKILL.md names it) and nothing is behind yet.
 * The stamp commit itself touches only SKILL.md files, which no concept's globs match.
 */
function stampedRepo(): string {
  git("init", "-q", "-b", "main");
  write(
    "scribe.config.json",
    JSON.stringify(
      { project: "p", concepts: { auth: { globs: ["src/auth/**"] }, billing: { globs: ["src/billing/**"] } } },
      null,
      2
    ) + "\n"
  );
  write("src/auth/a.ts", "1");
  write("src/billing/b.ts", "1");
  write(AUTH_SKILL, marked("auth", ""));
  write(BILLING_SKILL, marked("billing", ""));
  const base = commitAll("base");
  write(AUTH_SKILL, marked("auth", base));
  write(BILLING_SKILL, marked("billing", base));
  commitAll("stamp");
  return base;
}

async function row(id: string) {
  const report = await conceptSkillsStatus(root);
  const found = report.concepts.find((c) => c.concept === id);
  assert.ok(found, `no status row for ${id}`);
  return found;
}

describe("a commit's SKILL.md change decides whether it counts", () => {
  it("does not count a commit that changes the code and really updates the concept's SKILL.md", async () => {
    const base = stampedRepo();
    write("src/auth/a.ts", "2");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("auth: code and skill");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 0);
    assert.deepEqual(auth.filesChanged, []);
    assert.deepEqual(auth.filesCovered, ["src/auth/a.ts"]);
  });

  it("counts a commit that changes the code and whose SKILL.md change is only the stamp lines", async () => {
    const base = stampedRepo();
    write("src/auth/a.ts", "2");
    write(AUTH_SKILL, marked("auth", base, "1.1")); // version and last-update only, body unchanged
    commitAll("auth: code, stamp only");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 1);
    assert.deepEqual(auth.filesChanged, ["src/auth/a.ts"]);
    assert.equal(auth.filesCovered, undefined);
  });

  it("counts a code commit that leaves the SKILL.md alone, and not the one that updated it", async () => {
    const base = stampedRepo();
    write("src/auth/a.ts", "2");
    commitAll("auth: code only");
    write("src/auth/deep/c.ts", "1");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("auth: new file and its skill");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 1, "only the code-only commit is behind");
    assert.deepEqual(auth.filesChanged, ["src/auth/a.ts"]);
    assert.deepEqual(auth.filesCovered, ["src/auth/deep/c.ts"]);
  });

  it("counts a commit for billing's code that updates only auth's SKILL.md, for billing", async () => {
    const base = stampedRepo();
    write("src/billing/b.ts", "2");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("billing code, auth skill");

    const billing = await row("billing");
    assert.equal(billing.commitsSince, 1);
    assert.deepEqual(billing.filesChanged, ["src/billing/b.ts"]);
    const auth = await row("auth");
    assert.equal(auth.commitsSince, 0, "auth's globs were not touched");
  });

  it("does not count a documented branch merged in again, and counts a merge that resolves a conflict itself", async () => {
    const base = stampedRepo();
    git("checkout", "-q", "-b", "feature");
    write("src/auth/a.ts", "feature");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("auth: feature, with its skill");
    git("checkout", "-q", "main");
    write("src/billing/b.ts", "2");
    commitAll("billing: main");
    git("merge", "-q", "--no-ff", "-m", "merge feature", "feature");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 0, "the merge brings in what feature holds, counted or not on feature");
    assert.deepEqual(auth.filesChanged, []);
  });

  it("counts the merge of a conflict whose resolution is its own auth code change", async () => {
    const base = stampedRepo();
    git("checkout", "-q", "-b", "feature");
    write("src/auth/a.ts", "feature");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("auth: feature, with its skill");
    git("checkout", "-q", "main");
    write("src/auth/a.ts", "main");
    commitAll("auth: main, code only"); // counted: no skill change
    assert.notEqual(gitStatus("merge", "--no-edit", "feature"), 0, "the merge must conflict");
    write("src/auth/a.ts", "resolved by hand");
    commitAll("merge feature, resolving the conflict");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 2, "main's code commit, and the merge with its own resolution");
    assert.deepEqual(auth.filesChanged, ["src/auth/a.ts"]);
  });

  it("keeps the raw count for a local install, where the SKILL.md is untracked", async () => {
    const base = stampedRepo();
    git("rm", "-q", "--cached", AUTH_SKILL);
    git("commit", "-q", "-m", "stop tracking the auth skill");
    write("src/auth/a.ts", "2");
    write(AUTH_SKILL, revised("auth", base));
    commitPaths("auth: code and skill, local", ["src/auth/a.ts"]);

    const auth = await row("auth");
    assert.equal(auth.skillUntracked, true);
    assert.equal(auth.commitsSince, 1, "no history to read the SKILL.md change from: every commit counts");
    assert.deepEqual(auth.filesChanged, ["src/auth/a.ts"]);
    assert.equal(auth.filesCovered, undefined);
  });
});

describe("a project below the repository top", () => {
  it("reads the SKILL.md of its own concepts the same way", async () => {
    root = path.join(tmp, "app");
    const base = stampedRepo();
    write("src/auth/a.ts", "2");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("app: auth code and skill");
    write("src/auth/a.ts", "3");
    write(AUTH_SKILL, revised("auth", base).replace('version: "1.1"', 'version: "1.2"')); // stamp lines only
    commitAll("app: auth code, stamp only");

    const auth = await row("auth");
    assert.equal(auth.commitsSince, 1);
    // git reports paths from the repository top, as before this rule.
    assert.deepEqual(auth.filesChanged, ["app/src/auth/a.ts"]);
    assert.deepEqual(auth.filesCovered, undefined);
  });
});

describe("the three output forms of skills status", () => {
  function cli(...args: string[]): string {
    const r = spawnSync(process.execPath, [DIST, ...args, "--root", root], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }

  it("plain, --json and --summary all count auth's real update as covered", () => {
    const base = stampedRepo();
    write("src/auth/a.ts", "2");
    write(AUTH_SKILL, revised("auth", base));
    commitAll("auth: code and skill");
    write("src/billing/b.ts", "2");
    commitAll("billing: code only");

    const json = JSON.parse(cli("skills", "status", "--json")) as {
      concepts: { concept: string; commitsSince: number }[];
    };
    const jsonAuth = json.concepts.find((c) => c.concept === "auth");
    assert.equal(jsonAuth?.commitsSince, 0);
    assert.equal(json.concepts.find((c) => c.concept === "billing")?.commitsSince, 1);

    const summary = JSON.parse(cli("skills", "status", "--summary")) as {
      concepts: { id: string; commits: number | null }[];
    };
    assert.equal(summary.concepts.find((c) => c.id === "auth")?.commits, 0);
    assert.equal(summary.concepts.find((c) => c.id === "billing")?.commits, 1);

    const plain = cli("skills", "status");
    assert.match(plain, /auth/);
    assert.doesNotMatch(plain.split("\n").find((l) => /\bauth\b/.test(l)) ?? "", /\b[1-9]\d* commit/);
  });
});
