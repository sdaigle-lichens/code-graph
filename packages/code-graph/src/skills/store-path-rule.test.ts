// One store-path rule (config.ts `dbPathFor`) shared by the update runner, the local-install exclude code and
// the skills status action. Unit checks on the rule, the exclude patterns for a `dbPath` override (including a
// config that fails the zod schema, which the raw read must still cope with), and a CLI check that `skills
// status` reads a store at a custom `dbPath`. The CLI part spawns the built dist/cli.js.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dbPathFor } from "../config.js";
import { readInstallMode, writeInstallMode } from "../install-mode.js";
import { localExcludePatterns, refreshLocalExclude } from "./local-install.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "../..");
const CLI = path.resolve(PKG, "dist/cli.js");

let tmp = "";

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-storepath-")));
  git("init", "-q", "-b", "main");
  write("src/a.ts", "export const a = 1;\n");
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

const SKILL = (id: string) =>
  `---\nname: ${id}\ndescription: x\nmetadata:\n  type: concept-skill\n  version: "1.0"\n---\n# ${id}\n`;

describe("dbPathFor: the one store-path rule", () => {
  it("defaults to scribe-output/graph.db under the config root", () => {
    assert.equal(dbPathFor({ configRoot: "/proj" }), path.join("/proj", "scribe-output", "graph.db"));
  });

  it("resolves a relative dbPath against the config root", () => {
    assert.equal(dbPathFor({ configRoot: "/proj", dbPath: "store/g.db" }), path.join("/proj", "store", "g.db"));
  });

  it("keeps an absolute dbPath as given", () => {
    assert.equal(dbPathFor({ configRoot: "/proj", dbPath: "/elsewhere/g.db" }), "/elsewhere/g.db");
  });

  it("handles a nested relative dbPath", () => {
    assert.equal(
      dbPathFor({ configRoot: "/proj", dbPath: "a/b/c/graph.db" }),
      path.join("/proj", "a", "b", "c", "graph.db")
    );
  });
});

describe("localExcludePatterns: the state directory follows dbPath", () => {
  it("anchors the store's directory (nested dbPath) and its file name, not scribe-output", async () => {
    write("scribe.config.json", JSON.stringify({ project: "p", dbPath: "state/nested/graph.db" }));
    writeInstallMode(tmp, "local");
    const patterns = await localExcludePatterns(tmp);
    assert.ok(
      patterns.includes("/state/nested/graph.db*"),
      `expected the store file in the exclude patterns, got ${JSON.stringify(patterns)}`
    );
  });

  it("still excludes the store's directory when the config fails the zod schema", async () => {
    // concepts is the wrong type: loadConfig would reject this, the raw read used by the exclude code must not.
    write("scribe.config.json", JSON.stringify({ project: "p", concepts: "not-an-object", dbPath: "x/g.db" }));
    writeInstallMode(tmp, "local");
    const patterns = await localExcludePatterns(tmp);
    assert.ok(patterns.includes("/x/g.db*"), `expected x/g.db in ${JSON.stringify(patterns)}`);
  });

  it("refreshLocalExclude writes the override's store file into .git/info/exclude", async () => {
    write("scribe.config.json", JSON.stringify({ project: "p", dbPath: "state/graph.db" }));
    writeInstallMode(tmp, "local");
    await refreshLocalExclude(tmp);
    const exclude = fs.readFileSync(path.join(tmp, ".git", "info", "exclude"), "utf8");
    assert.match(exclude, /state\/graph\.db/);
    assert.equal(readInstallMode(tmp), "local");
  });
});

describe("skills status reads the store at a dbPath override", () => {
  function cg(...args: string[]) {
    assert.ok(fs.existsSync(CLI), "dist/cli.js is missing: run `just build` first");
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CLAUDE_PROJECT_DIR;
    delete env.NODE_OPTIONS;
    for (const k of ["CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_ENTRYPOINT"]) delete env[k];
    const r = spawnSync(process.execPath, [CLI, "--root", tmp, ...args], { encoding: "utf8", env, cwd: tmp });
    return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
  }

  it("reports graph freshness for a concept whose store sits at the dbPath, not the default", () => {
    // A code concept: graph freshness is reported only for a concept with live vertices (a docs-only one
    // keeps its git window), so the status action must find the store to report anything at all.
    write(
      "scribe.config.json",
      JSON.stringify(
        { project: "p", tsconfig: "tsconfig.json", dbPath: "custom/graph.db", concepts: { a: { globs: ["src/**"] } } },
        null,
        2
      )
    );
    // A function declaration: a bare const extracts no vertex, and a concept without live vertices has no graph row.
    write("src/a.ts", "export function a(): number {\n  return 1;\n}\n");
    write("tsconfig.json", JSON.stringify({ compilerOptions: { lib: ["ES2022"], strict: true }, include: ["src"] }));
    write(".claude/skills/a/SKILL.md", SKILL("a"));
    fs.symlinkSync(path.join(PKG, "node_modules"), path.join(tmp, "node_modules"), "dir");

    const extract = cg("extract", "a");
    assert.equal(extract.code, 0, extract.stderr);
    const apply = cg("apply", "a");
    assert.equal(apply.code, 0, apply.stderr);
    assert.ok(fs.existsSync(path.join(tmp, "custom", "graph.db")), "store written at the dbPath override");

    const status = cg("skills", "status", "--json");
    assert.equal(status.code, 0, status.stderr);
    const report = JSON.parse(status.stdout);
    const row = report.concepts.find((c: { concept?: string }) => c.concept === "a");
    assert.ok(row, "concept a in the status report");
    assert.ok(row.graph, "graph freshness present: the status action found the store at dbPath");
  });
});
