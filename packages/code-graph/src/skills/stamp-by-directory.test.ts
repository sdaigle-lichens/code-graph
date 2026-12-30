// `skills stamp` given a skill's directory name when its frontmatter `name` differs: the existing stamp is
// found and bumped, never reset to 1.0 (task 113). Spawns the built CLI against a real temp git repo.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");

let tmp: string;
let sha: string;

const skillPath = (dir: string) => path.join(tmp, ".claude/skills", dir, "SKILL.md");
const version = (dir: string) => /version: "?([\d.]+)"?/.exec(fs.readFileSync(skillPath(dir), "utf8"))?.[1];

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  ).trim();
}

function stamp(...args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [CLI, "skills", "stamp", ...args], { encoding: "utf8", env, cwd: tmp });
  return { code: r.status ?? -1, stderr: r.stderr };
}

const marked = (name: string, v: string) =>
  `---\nname: ${name}\ndescription: x\nmetadata:\n  type: concept-skill\n  version: "${v}"\n  last-update: ${sha}\n---\n\n# ${name}\n`;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-stamp-dir-"));
  git("init", "-q");
  write(path.join(tmp, "scribe.config.json"), JSON.stringify({ project: "p", concepts: {} }));
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  sha = git("rev-parse", "HEAD");
  write(skillPath("a-dir"), marked("alpha-name", "2.3"));
  write(skillPath("b-dir"), marked("beta-name", "4.0"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("skills stamp by directory name, frontmatter name differing", () => {
  it("bumps the existing version of one skill", () => {
    const r = stamp("a-dir", "--bump", "minor", "--reviewed");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(version("a-dir"), "2.4");
  });

  it("bumps each existing version of several skills in one call", () => {
    const r = stamp("a-dir", "b-dir", "--bump", "minor", "--reviewed");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(version("a-dir"), "2.4");
    assert.equal(version("b-dir"), "4.1");
  });

  it("an unstamped skill still gets its initial stamp", () => {
    write(skillPath("c-dir"), "---\nname: gamma-name\ndescription: x\n---\n\n# c\n");
    const r = stamp("c-dir", "--bump", "initial");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(version("c-dir"), "1.0");
  });
});
