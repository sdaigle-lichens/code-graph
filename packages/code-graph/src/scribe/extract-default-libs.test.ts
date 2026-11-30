// Extraction under the default TypeScript libraries, DOM included, as a React consumer runs it. The shared
// fixtures pin "lib": ["ES2022"], which drops the DOM types; this file is where the DOM types are kept.
// The built CLI (dist/cli.js) is spawned against a temp project; nothing is stubbed.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "../..");
const DIST = path.join(PKG, "dist/cli.js");

let tmp: string;

beforeEach(() => {
  assert.ok(fs.existsSync(DIST), `${DIST} is missing — run \`pnpm build\` from the repository root first`);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-domlibs-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(args: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.CLAUDE_PROJECT_DIR;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, [DIST, ...args], { encoding: "utf8", env, cwd: tmp });
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

function write(rel: string, content: string): void {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

// The return type is inferred from a DOM declaration (Document.getElementById), so the signature the
// extractor records depends on whether the DOM library is loaded.
const DOM_SRC = "export function findRoot(id: string) {\n  return document.getElementById(id);\n}\n";

/** A React-style project: one concept over src/, the tsconfig's `lib` as given (undefined = not declared). */
function project(lib: string[] | undefined): void {
  write(
    "scribe.config.json",
    JSON.stringify({ project: "p", tsconfig: "tsconfig.json", concepts: { c: { globs: ["src/**/*.ts"] } } })
  );
  const compilerOptions: Record<string, unknown> = { target: "ES2022", module: "ESNext", strict: true };
  if (lib !== undefined) compilerOptions.lib = lib;
  write("tsconfig.json", JSON.stringify({ compilerOptions, include: ["src"] }));
  write("src/dom.ts", DOM_SRC);
}

/** The signature the extractor recorded for `name` in concept c, after a real `extract c`. */
function extractedSignature(name: string): string | undefined {
  const r = run(["extract", "c"]);
  assert.equal(r.code, 0, r.stderr);
  const ast = JSON.parse(fs.readFileSync(path.join(tmp, "scribe-output/c.ast.json"), "utf8"));
  return ast.vertices.find((v: { name: string }) => v.name === name)?.signature;
}

describe("extraction under the default libraries (DOM included)", () => {
  it("a tsconfig with no lib key resolves DOM types: the inferred return type is HTMLElement | null", () => {
    project(undefined);
    assert.equal(extractedSignature("findRoot"), "function findRoot(id: string): HTMLElement | null");
  });

  it("control: the same source under lib ES2022 has no DOM types, so the return type is any", () => {
    // Shows the DOM assertion above depends on the library, not on the source text alone.
    project(["ES2022"]);
    assert.equal(extractedSignature("findRoot"), "function findRoot(id: string): any");
  });
});
