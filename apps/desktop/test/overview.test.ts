// Behavioral tests of the concept overview page: real files in real temporary git repositories, no mocks.

import { afterAll, afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeAllStores, conceptOverview } from "../src/main/graph.js";
import { overviewPath, parseOverview } from "../src/main/overview.js";

const tmpRoots: string[] = [];

function git(cwd: string, ...args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  return execFileSync("git", ["-C", cwd, ...id, ...args], { env, encoding: "utf8" }).trim();
}

function write(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function commitAll(root: string, msg: string): string {
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", msg);
  return git(root, "rev-parse", "HEAD");
}

const page = (commit: string, rows = "| 1 · Engine | `src/engine.ts`, `src/parts/` |") => `---
type: concept-overview
concept: demo
commit: ${commit}
updated: 2026-12-25
---

# How the demo works

## Where each box lives

| Box | Start reading at |
| --- | --- |
${rows}

## Observations

| Not a box | \`src/other.ts\` |
`;

/** A git repository with a config at `configDir` and two source files, committed once. */
function project(configDir = ""): { root: string; config: string; first: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-overview-")));
  tmpRoots.push(root);
  const config = path.join(root, configDir);
  write(
    config,
    "scribe.config.json",
    JSON.stringify({
      project: "demo",
      tsconfig: "tsconfig.json",
      concepts: { demo: { globs: ["a.ts"] }, "web/gantt": { globs: ["b.ts"] } },
    })
  );
  write(root, "src/engine.ts", "export const a = 1;\n");
  write(root, "src/parts/bolt.ts", "export const b = 1;\n");
  write(root, "src/other.ts", "export const c = 1;\n");
  git(root, "init", "-q");
  return { root, config, first: commitAll(root, "first") };
}

afterEach(() => closeAllStores());
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

describe("parseOverview", () => {
  it("reads the frontmatter, drops it from the body, and reads only the box table's rows", () => {
    const p = parseOverview(page("abc1234"));
    expect(p.commit).toBe("abc1234");
    expect(p.updated).toBe("2026-12-25");
    expect(p.body.trimStart().startsWith("# How the demo works")).toBe(true);
    expect(p.boxes).toEqual([{ box: "1 · Engine", paths: ["src/engine.ts", "src/parts/"] }]);
  });

  it("accepts CRLF line ends and a page with no frontmatter", () => {
    expect(parseOverview(page("abc1234").replace(/\n/g, "\r\n")).boxes).toHaveLength(1);
    expect(parseOverview("# Only text\n")).toEqual({ commit: null, updated: null, body: "# Only text\n", boxes: [] });
  });
});

describe("overviewPath", () => {
  it("nests a nested name and refuses one that leaves docs/concepts", () => {
    expect(overviewPath("/p", "web/gantt")).toBe(path.join("/p", "docs/concepts/web/gantt.md"));
    expect(overviewPath("/p", "../../secret")).toBeNull();
  });
});

describe("conceptOverview", () => {
  it("offers the command that writes the page when there is none, and creates nothing", async () => {
    const { root } = project();
    const o = await conceptOverview(root, { concept: "demo" });
    expect(o).toEqual({
      concept: "demo",
      path: "docs/concepts/demo.md",
      writeCommand: "/code-graph:write-concept-overview demo",
      page: null,
    });
    expect(fs.existsSync(path.join(root, "docs"))).toBe(false);
    expect(fs.existsSync(path.join(root, "scribe-output"))).toBe(false);
  });

  it("is current until a listed file changes, and ignores files the page does not list", async () => {
    const { root, first } = project();
    write(root, "docs/concepts/demo.md", page(first));
    write(root, "src/other.ts", "export const c = 2;\n");
    const read = async () => (await conceptOverview(root, { concept: "demo" })).page!.freshness;
    expect(await read()).toEqual({ state: "current", since: first });

    // Uncommitted, then committed: outdated both times.
    write(root, "src/parts/bolt.ts", "export const b = 2;\n");
    expect(await read()).toEqual({ state: "outdated", since: first, files: ["src/parts/bolt.ts"] });
    commitAll(root, "second");
    expect(await read()).toEqual({ state: "outdated", since: first, files: ["src/parts/bolt.ts"] });
  });

  it("resolves the listed paths from the git root when the config is in a subdirectory", async () => {
    const { config, first } = project("apps/web");
    write(config, "docs/concepts/web/gantt.md", page(first));
    const o = await conceptOverview(config, { concept: "web/gantt" });
    expect(o.page!.freshness).toEqual({ state: "current", since: first });
  });

  it("reports a listed path that does not exist", async () => {
    const { root, first } = project();
    write(root, "docs/concepts/demo.md", page(first, "| 1 · Gone | `src/gone.ts` |"));
    const o = await conceptOverview(root, { concept: "demo" });
    expect(o.page!.freshness).toEqual({ state: "outdated", since: first, files: ["src/gone.ts"] });
  });

  it("falls back to the page's own last commit when the recorded one is unknown", async () => {
    const { root } = project();
    write(root, "docs/concepts/demo.md", page("0123456789abcdef0123456789abcdef01234567"));
    const read = async () => (await conceptOverview(root, { concept: "demo" })).page!.freshness;
    expect((await read()).state).toBe("unknown");
    const second = commitAll(root, "page");
    expect(await read()).toEqual({ state: "current", since: second });
  });

  it("never hands git a commit that is not a sha, nor a path outside the repository", async () => {
    const { root, first } = project();
    write(root, "docs/concepts/demo.md", page("--output=pwned"));
    expect((await conceptOverview(root, { concept: "demo" })).page!.freshness.state).toBe("unknown");
    expect(fs.existsSync(path.join(root, "pwned"))).toBe(false);

    write(root, "docs/concepts/demo.md", page(first, "| 1 · Out | `../../etc/hosts` |"));
    expect((await conceptOverview(root, { concept: "demo" })).page!.freshness).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("outside the repository"),
    });
  });

  it("refuses a concept name that is neither declared nor valid", async () => {
    const { root } = project();
    await expect(conceptOverview(root, { concept: "../../secret" })).rejects.toThrow(/Concept name/);
  });
});
