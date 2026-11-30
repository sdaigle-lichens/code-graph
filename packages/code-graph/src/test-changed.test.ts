// What `just test-changed` does with the version files and the plugin bundle, on a real git repository laid
// out like this one.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = (await import(pathToFileURL(path.join(PKG, "scripts/test-changed.mjs")).href)) as {
  mergeBaseOf(base: string, repo: string): string;
  changedFiles(mergeBase: string, repo: string): string[];
  selectTests(changed: string[], pkg: string, mergeBase: string): { full?: string; files?: string[] };
};

const MANIFEST = "packages/code-graph/package.json";
const PLUGIN = "plugin/.claude-plugin/plugin.json";
const MARKET = ".claude-plugin/marketplace.json";
const BUNDLE = "plugin/scripts/code-graph.cjs";

let repo: string;

const write = (rel: string, text: string) => {
  const p = path.join(repo, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const manifest = (version: string, extra = {}) => write(MANIFEST, json({ name: "code-graph", version, ...extra }));
const plugin = (version: string) => write(PLUGIN, json({ name: "code-graph", version }));
const market = (version: string) => write(MARKET, json({ name: "code-graph", plugins: [{ name: "x", version }] }));
const bump = (version: string) => {
  manifest(version);
  plugin(version);
  market(version);
  write(BUNDLE, `// ${version}\n`);
};
const select = () => {
  const mergeBase = script.mergeBaseOf("main", repo);
  return script.selectTests(script.changedFiles(mergeBase, repo), path.join(repo, "packages/code-graph"), mergeBase);
};

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), "cg-test-changed-"));
  write("packages/code-graph/src/a.ts", "export const a = 1;\n");
  write("packages/code-graph/src/a.test.ts", 'import "./a.js";\n');
  bump("1.0.0");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("test-changed and a version bump", () => {
  it("ignores version files whose version is the only change, and the bundle rebuilt with them", () => {
    bump("1.0.1");
    write(".claude/skills/a/SKILL.md", "x\n");
    write("docs/note.md", "x\n");
    assert.deepEqual(select(), { files: [] });

    // Committed on a branch counts the same, and a module change beside it still selects its tests.
    git("switch", "-q", "-c", "task");
    git("add", "-A");
    git("commit", "-q", "-m", "bump");
    write("packages/code-graph/src/a.ts", "export const a = 2;\n");
    assert.deepEqual(select(), { files: ["src/a.test.ts"] });
  });

  it("runs the full suite for any other change to those files", () => {
    bump("1.0.1");
    manifest("1.0.1", { scripts: { test: "x" } });
    assert.match(select().full ?? "", /packages\/code-graph\/package\.json/);

    // The three versions no longer match.
    bump("1.0.1");
    plugin("1.0.2");
    assert.ok(select().full);

    // Nothing explains a bundle that changed alone.
    bump("1.0.0");
    write(BUNDLE, "// edited\n");
    assert.match(select().full ?? "", /code-graph\.cjs/);

    // A test reads docs/usage.md.
    bump("1.0.0");
    write("docs/usage.md", "x\n");
    assert.match(select().full ?? "", /docs\/usage\.md/);
  });
});
