// Shared test setup: build a fixture project once per test file, then hand every test its own copy.
// A fixture is real (real CLI processes, real git repo, real SQLite store); only the repetition goes away,
// because copying a built project takes milliseconds and building one takes seconds.
// Test-only helper: tsc compiles it into dist/ like every other src module, but nothing imports it at runtime.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** key -> directory holding the pristine copy of what that key's first build produced. */
const snapshots = new Map<string, string>();
let holder: string | undefined;

/**
 * Leaves in `dest` what `build()` puts there. `build` runs for the first call with `key` in this process;
 * later calls copy that result into their own `dest`, so no two tests share a file.
 *
 * - `key` must name everything `build` depends on (its arguments), never the destination.
 * - `build` is setup only: anything a test is about (and its assertions) belongs in the test, since it does
 *   not run again on a later call. Module variables it assigns keep the first call's values, so they must
 *   not depend on the destination path.
 * - A `dest` that already holds files is built in place and never cached: the result would depend on them.
 * - A result that spells out its own absolute path cannot be copied and throws.
 */
export function fromSnapshot(key: string, dest: string, build: () => void): void {
  if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
    build();
    return;
  }
  const saved = snapshots.get(key);
  if (saved !== undefined) {
    copyTree(saved, dest);
    refreshGitIndexes(dest);
    return;
  }
  build();
  assertRelocatable(dest, [...new Set([path.resolve(dest), fs.realpathSync(dest)])]);
  const copy = path.join(snapshotHolder(), String(snapshots.size));
  copyTree(dest, copy);
  snapshots.set(key, copy);
}

function snapshotHolder(): string {
  if (holder === undefined) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-snapshot-"));
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
    holder = dir;
  }
  return holder;
}

function copyTree(from: string, to: string): void {
  // verbatimSymlinks keeps the node_modules link pointing where it did; timestamps keep mtime checks honest.
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
}

function assertRelocatable(dir: string, spellings: string[]): void {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const p = path.join(entry.parentPath, entry.name);
    const content = entry.isSymbolicLink()
      ? Buffer.from(fs.readlinkSync(p))
      : entry.isFile()
        ? fs.readFileSync(p)
        : null;
    if (content && spellings.some((s) => content.includes(s))) {
      throw new Error(`fromSnapshot: ${p} contains the fixture's absolute path, so a copy would point back at it`);
    }
  }
}

/** A copied work tree has new inodes: let git re-read them, so plumbing commands see it as clean as before. */
function refreshGitIndexes(dir: string): void {
  const children = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  for (const root of [dir, ...children.map((e) => path.join(dir, e.name))]) {
    if (!fs.existsSync(path.join(root, ".git", "index"))) continue;
    execFileSync("git", ["update-index", "-q", "--refresh"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  }
}
