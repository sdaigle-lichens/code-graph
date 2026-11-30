#!/usr/bin/env node
// Runs only the test files related to what changed against `main`, for quick iteration (`just test-changed`).
// It is not the gate: many tests reach a module only through the spawned CLI, which no import shows, so the
// full suite still runs once before a task is reported done.
//
//   node --import tsx scripts/test-changed.mjs [--list] [--base=<ref>]
//
// "Changed" = committed since the merge base with <ref> (default `main`), staged, unstaged and untracked.
// A changed test file runs. A changed module under src/ runs `<module>.test.ts` and every test file that
// imports it, directly or through other modules. Ignored: .claude/, docs/ (not docs/usage.md) and CLAUDE.md
// files, which no test reads; a version file whose "version" is its only change, while all three agree; and the
// plugin bundle beside such a bump or a module change, which is what regenerates it. Anything the rule cannot
// place runs the full suite and says why: any other file, a deleted module, src/cli.ts (every CLI test spawns
// it), a module with no related test, or git failing.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTestFiles, runTests } from "./run-tests.mjs";

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG_PREFIX = "packages/code-graph/";
const BUNDLE = "plugin/scripts/code-graph.cjs";
// Each published version file, with the objects in it that carry the version (check-versions.mjs reads the same).
const VERSION_FILES = new Map([
  [`${PKG_PREFIX}package.json`, (json) => [json]],
  ["plugin/.claude-plugin/plugin.json", (json) => [json]],
  [".claude-plugin/marketplace.json", (json) => json.plugins],
]);
// docs/usage.md is pinned by a test; the other documents, and everything under .claude/, are read by none.
const UNREAD_BY_TESTS = [/^\.claude\//, /(^|^packages\/[^/]+\/)CLAUDE\.md$/, /^docs\/(?!usage\.md$)/];
const IMPORT = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)\.js["']/g;
// A test may load a built module by path (`dist/scribe/ast-output.js`). `dist/cli.js` is what tests spawn,
// not a sign of what they exercise.
const BUILT_IMPORT = /["'`]dist\/((?!cli\.js)[\w./-]+)\.js["'`]/g;

/** Paths of `src/` modules (package-relative, `.ts`) that `file` imports. */
function importsOf(pkg, file) {
  const text = fs.readFileSync(path.join(pkg, file), "utf8");
  const relative = [...text.matchAll(IMPORT)].map((m) => path.posix.join(path.posix.dirname(file), `${m[1]}.ts`));
  const built = [...text.matchAll(BUILT_IMPORT)].map((m) => `src/${m[1]}.ts`);
  return [...relative, ...built].filter((f) => fs.existsSync(path.join(pkg, f)));
}

function importClosure(pkg, file, cache) {
  const seen = new Set();
  const queue = [file];
  while (queue.length) {
    const current = queue.pop();
    if (!cache.has(current)) cache.set(current, importsOf(pkg, current));
    for (const next of cache.get(current)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** A version file's text split into its version strings and everything else. */
function splitVersions(file, text) {
  const json = JSON.parse(text);
  const versions = VERSION_FILES.get(file)(json).map((holder) => {
    const { version } = holder;
    if (typeof version !== "string") throw new Error(`${file} has no version`);
    holder.version = "";
    return version;
  });
  return { versions, rest: JSON.stringify(json) };
}

/**
 * The version files among `changed` whose only difference from `mergeBase` is the version. None when the three
 * files disagree afterwards (a test pins that they match) or when either side cannot be read.
 */
function versionBumps(changed, repo, mergeBase) {
  const candidates = changed.filter((f) => VERSION_FILES.has(f));
  if (!mergeBase || !candidates.length) return new Set();
  try {
    const current = (file) => splitVersions(file, fs.readFileSync(path.join(repo, file), "utf8"));
    if (new Set([...VERSION_FILES.keys()].flatMap((f) => current(f).versions)).size !== 1) return new Set();
    return new Set(
      candidates.filter((file) => {
        const before = git(repo, "show", `${mergeBase}:${file}`);
        return splitVersions(file, before).rest === current(file).rest;
      })
    );
  } catch {
    return new Set();
  }
}

/**
 * Chooses the test files for `changed` (repository-relative paths). Returns `{ full: reason }` when the full
 * suite is needed, else `{ files }` (package-relative, possibly empty). Without `mergeBase`, no version file
 * counts as a mere version bump.
 */
export function selectTests(changed, pkg = PKG, mergeBase = undefined) {
  const tests = allTestFiles(pkg);
  const cache = new Map();
  const closures = new Map();
  const imports = (test) => {
    if (!closures.has(test)) closures.set(test, importClosure(pkg, test, cache));
    return closures.get(test);
  };
  const selected = new Set();
  const moduleChanged = changed.some((f) => f.startsWith(`${PKG_PREFIX}src/`) && !f.endsWith(".test.ts"));
  const bumps = versionBumps(changed, path.resolve(pkg, "../.."), mergeBase);
  for (const file of changed) {
    if (UNREAD_BY_TESTS.some((pattern) => pattern.test(file)) || bumps.has(file)) continue;
    // The bundle is generated from src/ and the version. With neither changed, nothing explains it, and many
    // tests spawn it.
    if (file === BUNDLE) {
      if (moduleChanged || bumps.size) continue;
      return { full: `${file} changed without a module or version change` };
    }
    const local = file.startsWith(PKG_PREFIX) ? file.slice(PKG_PREFIX.length) : undefined;
    if (!local?.startsWith("src/") || !local.endsWith(".ts")) return { full: `${file} is not a module under src/` };
    const exists = fs.existsSync(path.join(pkg, local));
    if (local.endsWith(".test.ts")) {
      if (exists) selected.add(local);
      continue;
    }
    if (!exists) return { full: `${file} was deleted or moved` };
    if (local === "src/cli.ts") return { full: `${file} is what every CLI test spawns` };
    const sameName = local.replace(/\.ts$/, ".test.ts");
    const related = tests.filter((t) => t === sameName || imports(t).has(local));
    if (!related.length) return { full: `no test file is named after or imports ${file}` };
    for (const t of related) selected.add(t);
  }
  return { files: [...selected].sort() };
}

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: "pipe" });

export function mergeBaseOf(base, repo) {
  return git(repo, "merge-base", base, "HEAD").trim();
}

/** Repository-relative paths changed since `mergeBase`, including uncommitted ones. */
export function changedFiles(mergeBase, repo) {
  const tracked = git(repo, "diff", "--name-only", "--no-renames", "-z", mergeBase, "--");
  const untracked = git(repo, "ls-files", "--others", "--exclude-standard", "-z");
  return [...new Set(`${tracked}${untracked}`.split("\0").filter(Boolean))].sort();
}

async function main(argv) {
  let base = "main";
  let list = false;
  for (const arg of argv) {
    if (arg === "--") continue;
    if (arg === "--list") list = true;
    else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else throw new Error(`test-changed: unknown argument ${arg}`);
  }
  let changed;
  let choice;
  try {
    const repo = path.resolve(PKG, "../..");
    const mergeBase = mergeBaseOf(base, repo);
    changed = changedFiles(mergeBase, repo);
    choice = selectTests(changed, PKG, mergeBase);
  } catch (error) {
    const why = String(error.stderr || error.message).trim();
    choice = { full: `cannot list the changes against ${base}: ${why}` };
  }
  const files = choice.full ? allTestFiles() : choice.files;
  if (choice.full) console.log(`test-changed: full suite (${files.length} files), because ${choice.full}`);
  else if (!files.length) console.log(`test-changed: no test file is related to the changes against ${base}`);
  else console.log(`test-changed: ${files.length} test file(s) related to the changes against ${base}`);
  if (!choice.full) for (const f of files) console.log(`  ${f}`);
  if (list || !files.length) return 0;
  // Tests spawn dist/cli.js and the plugin bundle: both must hold the code under test.
  execFileSync(process.execPath, [path.join(PKG, "scripts/ensure-dist.mjs")], { stdio: "inherit" });
  execFileSync(process.execPath, [path.join(PKG, "scripts/build-plugin.mjs")], { cwd: PKG, stdio: "inherit" });
  return runTests(files);
}

const isEntrypoint =
  process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
