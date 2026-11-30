#!/usr/bin/env node
// The package's test runner: node:test over `src/**/*.test.ts`, or over the files named on the command line.
// Use it through `pnpm test` / `just test-changed`; it needs `--import tsx` on its own node process, which the
// per-file test processes inherit.
//
//   node --import tsx scripts/run-tests.mjs [--test-name-pattern=<regex>] [src/<file>.test.ts ...]
//
// Two things `node --test` cannot do, both about wall time:
// - Largest file first. `node --test` starts files in name order, so a long file that sorts late runs on alone
//   after the others have finished. File size stands in for duration and needs no list to maintain.
// - A V8 compile cache shared by every CLI process the tests spawn (they all load the same few large modules),
//   kept in a temp directory for this run only.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function allTestFiles(pkg = PKG) {
  return fs
    .readdirSync(path.join(pkg, "src"), { recursive: true })
    .map((rel) => path.posix.join("src", rel.split(path.sep).join("/")))
    .filter((file) => file.endsWith(".test.ts"));
}

export function largestFirst(files, pkg = PKG) {
  const size = new Map(files.map((f) => [f, fs.statSync(path.resolve(pkg, f)).size]));
  return [...files].sort((a, b) => size.get(b) - size.get(a) || a.localeCompare(b));
}

/** Runs the files (paths relative to the package) and resolves to the process exit code. */
export async function runTests(files, { testNamePatterns } = {}) {
  const ownCache = process.env.NODE_COMPILE_CACHE === undefined;
  const cache = ownCache ? fs.mkdtempSync(path.join(os.tmpdir(), "cg-compile-cache-")) : undefined;
  if (cache) process.env.NODE_COMPILE_CACHE = cache;
  let failed = false;
  try {
    const stream = run({
      files: largestFirst(files).map((f) => path.resolve(PKG, f)),
      cwd: PKG,
      concurrency: true,
      testNamePatterns,
    });
    stream.on("test:fail", (event) => {
      if (!event.todo) failed = true;
    });
    const report = stream.compose(new spec());
    report.pipe(process.stdout, { end: false });
    await new Promise((resolve, reject) => report.on("end", resolve).on("error", reject));
  } finally {
    if (cache) fs.rmSync(cache, { recursive: true, force: true });
  }
  return failed ? 1 : 0;
}

function parseArgs(argv) {
  const files = [];
  const testNamePatterns = [];
  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg.startsWith("--test-name-pattern=")) testNamePatterns.push(arg.slice("--test-name-pattern=".length));
    else if (arg.startsWith("-")) throw new Error(`run-tests: unknown option ${arg}`);
    else if (!fs.existsSync(path.resolve(PKG, arg))) throw new Error(`run-tests: no such test file ${arg}`);
    else files.push(arg);
  }
  return { files: files.length ? files : allTestFiles(), testNamePatterns };
}

const isEntrypoint =
  process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    const { files, testNamePatterns } = parseArgs(process.argv.slice(2));
    process.exitCode = await runTests(files, testNamePatterns.length ? { testNamePatterns } : {});
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
