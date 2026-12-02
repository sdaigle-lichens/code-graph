// The install mode of a project (task 092): `shared` (today: code-graph files are committed) or `local`
// (nothing lands in git: the files are listed in `.git/info/exclude`, the plugin is enabled in
// `.claude/settings.local.json`, an unattended update run never commits).
//
// It is recorded in one place: `<git common dir>/code-graph-install.json`. That file lives inside `.git`,
// so recording it touches no tracked file; every reader (the skills, the runner, the CLI) asks
// `readInstallMode`. A missing or unreadable record is `shared`.
//
// The exclude lines code-graph adds sit in one delimited block of `<git common dir>/info/exclude`, so they
// can be listed and removed without touching the user's own lines.
//
// Node builtins only: the hook path loads this.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

export type InstallMode = "local" | "shared";

export const INSTALL_MODE_FILE = "code-graph-install.json";
export const EXCLUDE_BEGIN = "# >>> code-graph (local install): added by code-graph, removed by /code-graph-uninstall";
export const EXCLUDE_END = "# <<< code-graph";

/** Why a local project's complete run is left uncommitted (reads after "because"). */
export const LOCAL_NO_COMMIT_REASON =
  "this project is a local code-graph install (its files are excluded through .git/info/exclude, nothing is committed)";

function git(cwd: string, args: string[]): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).replace(/\r?\n$/, "");
  } catch {
    return null;
  }
}

/** The repository's common git directory (shared by linked worktrees) for a directory, or null outside git. */
export function gitCommonDir(dir: string): string | null {
  const out = git(dir, ["rev-parse", "--git-common-dir"]);
  return out ? resolve(dir, out) : null;
}

/** The top of the working tree `dir` is in, or null. */
export function gitTop(dir: string): string | null {
  const out = git(dir, ["rev-parse", "--show-toplevel"]);
  return out ? resolve(out) : null;
}

/** The recorded mode of the project at `dir`; `shared` when none is recorded or git is absent. */
export function readInstallMode(dir: string): InstallMode {
  const common = gitCommonDir(dir);
  if (!common) return "shared";
  try {
    const parsed = JSON.parse(readFileSync(join(common, INSTALL_MODE_FILE), "utf-8")) as { mode?: unknown };
    return parsed.mode === "local" ? "local" : "shared";
  } catch {
    return "shared";
  }
}

/** Records `mode` for the project at `dir` (`shared` removes the record). Throws outside a git repository. */
export function writeInstallMode(dir: string, mode: InstallMode): void {
  const common = gitCommonDir(dir);
  if (!common) throw new Error("not a git repository: a local install needs git's .git/info/exclude");
  const path = join(common, INSTALL_MODE_FILE);
  if (mode === "shared") {
    rmSync(path, { force: true });
    return;
  }
  writeFileSync(path, JSON.stringify({ mode }) + "\n");
}

export function excludeFile(dir: string): string | null {
  const common = gitCommonDir(dir);
  return common ? join(common, "info", "exclude") : null;
}

/** The patterns of code-graph's block in `<common>/info/exclude`, or [] when it has none. */
export function readExcludeBlock(dir: string): string[] {
  const file = excludeFile(dir);
  if (!file) return [];
  try {
    const lines = readFileSync(file, "utf-8").split(/\r?\n/);
    const start = lines.findIndex((l) => l.trim() === EXCLUDE_BEGIN);
    if (start === -1) return [];
    const end = lines.findIndex((l, i) => i > start && l.trim() === EXCLUDE_END);
    return lines.slice(start + 1, end === -1 ? undefined : end).filter((l) => l.trim());
  } catch {
    return [];
  }
}

/** `/<path from the repository top>/` prefix for patterns anchored in `dir` ("/" when `dir` is the top). */
export function anchorPrefix(dir: string): string | null {
  const top = gitTop(dir);
  if (!top) return null;
  const rel = relative(realTop(top), realTop(resolve(dir))).replace(/\\/g, "/");
  return rel ? `/${rel}/` : "/";
}

function realTop(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Adds `patterns` (already anchored to the repository top) to code-graph's block of
 * `<common>/info/exclude`, creating the file and block when missing. Returns the patterns that were added.
 * Never touches a line outside the block. Throws when the file cannot be written.
 */
export function addExcludePatterns(dir: string, patterns: string[]): string[] {
  const file = excludeFile(dir);
  if (!file) throw new Error("not a git repository: a local install needs git's .git/info/exclude");
  const have = readExcludeBlock(dir);
  const added = patterns.filter((p, i) => !have.includes(p) && patterns.indexOf(p) === i);
  if (added.length === 0) return [];
  let text = "";
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    // no exclude file yet
  }
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === EXCLUDE_BEGIN);
  let next: string[];
  if (start === -1) {
    if (lines[lines.length - 1] === "") lines.pop();
    next = [...lines, EXCLUDE_BEGIN, ...added, EXCLUDE_END, ""];
  } else {
    const end = lines.findIndex((l, i) => i > start && l.trim() === EXCLUDE_END);
    const at = end === -1 ? lines.length : end;
    next = [...lines.slice(0, at), ...added, ...lines.slice(at)];
    if (end === -1) next.splice(at + added.length, 0, EXCLUDE_END);
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, next.join(eol));
  return added;
}

/** Removes code-graph's block (and only it) from `<common>/info/exclude`; returns the patterns removed. */
export function removeExcludeBlock(dir: string): string[] {
  const file = excludeFile(dir);
  if (!file || !existsSync(file)) return [];
  const removed = readExcludeBlock(dir);
  const text = readFileSync(file, "utf-8");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === EXCLUDE_BEGIN);
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && l.trim() === EXCLUDE_END);
  lines.splice(start, (end === -1 ? lines.length : end + 1) - start);
  writeFileSync(file, lines.join(eol));
  return removed;
}
