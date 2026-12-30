// Keeps the update run's own state files, and the extracted `.ast.json` cache, out of git: a `.gitignore`
// in the directory that holds them (the state next to graph.db, `scribe-output/` by default; the cache
// always in `<configRoot>/scribe-output/`). The folder itself stays tracked (a consumer commits
// `.enriched.json` there, which cannot be regenerated). The file is written when missing and only ever
// appended to: a user's own lines are never rewritten or removed. A file git already tracks is not
// helped by an ignore line: it is named, with the command that untracks it, and left to the user.
//
// The `.ast.json` pattern is its own category, not a state file: `isStateFile` does not read a leading
// wildcard, and the commit step leaves state files out, which would stop tracked ones being committed.
//
// Node builtins only: the hook path loads this.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { GIT_READ_TIMEOUT_MS, gitRead } from "../git-run.js";
import { addExcludePatterns, anchorPrefix, readInstallMode } from "../install-mode.js";

export const STATE_IGNORE_FILE = ".gitignore";

export const STATE_IGNORE_HEADER = "# code-graph: runner state, never committed (added by code-graph)";

export const AST_IGNORE_HEADER =
  "# code-graph: extracted graph cache, rebuilt by `code-graph extract` (added by code-graph)";
export const AST_IGNORE_PATTERN = "/*.ast.json";

/** The HEAD at which the hook last named the tracked state files. */
export const UNTRACK_NOTICE_FILE = ".update-skills.tracked";
/** The HEAD at which the hook last asked for a decision on deferred renames. */
export const RENAME_NOTICE_FILE = ".refresh-skills.renames";
/** The HEAD at which the hook last said that the unattended update was skipped because claude is not logged in. */
export const LOGIN_NOTICE_FILE = ".update-skills.login";

/**
 * What the hook's refresh remembers (task 099): the concepts left deferred on a rename question with what the
 * result depended on, and the ones that ran out of time. Local state: ignored by git.
 */
export const REFRESH_MEMO_FILE = ".refresh-skills.deferred.json";

/** The SKILL.md files the staged drafts of an update run were written against (`update-staging.ts`). */
export const BASELINE_FILE = ".update-skills.baseline.json";

/** The concept skills not declared in scribe.config.json that the hook last named. */
export const UNDECLARED_NOTICE_FILE = ".update-skills.undeclared";
/** Written once the hook has named the settings of its background runs. */
export const SETTINGS_NOTICE_FILE = ".update-skills.settings";
/** The unattended cleanups that failed, and when (`update-cleanup.ts`). */
export const CLEANUP_FAILURES_FILE = ".update-skills.cleanup.json";
/** The copy of a skill an unattended cleanup session works on, next to graph.db. */
export const CLEANUP_STAGING_DIR = "cleanup-staging";

/** A git read on the hook path that takes longer than this counts as failed. */

/**
 * The ignore patterns, anchored to the directory. `.refresh-skills.lock*` covers the names a lock is
 * renamed to while it is taken over or released; `deleted/` holds what an unattended run keeps aside:
 * the enriched files of removed concepts, and copies of files it put back (`keepAsideCopy`).
 */
export function stateIgnorePatterns(dbName: string = "graph.db"): string[] {
  return [
    "/.update-skills.head",
    "/.update-skills.json",
    `/${BASELINE_FILE}`,
    `/${UNTRACK_NOTICE_FILE}`,
    `/${RENAME_NOTICE_FILE}`,
    `/${LOGIN_NOTICE_FILE}`,
    `/${REFRESH_MEMO_FILE}`,
    `/${UNDECLARED_NOTICE_FILE}`,
    `/${SETTINGS_NOTICE_FILE}`,
    `/${CLEANUP_FAILURES_FILE}`,
    "/.refresh-skills.lock*",
    "/update-staging/",
    `/${CLEANUP_STAGING_DIR}/`,
    "/update-skills-report.md",
    "/ambiguous-renames.json",
    "/deleted/",
    `/${dbName}*`,
  ];
}

/** The only state files recognised in the project root, where any other name may be the user's. */
const ROOT_STATE_PATTERNS = [
  "/.update-skills.head",
  "/.update-skills.json",
  `/${BASELINE_FILE}`,
  `/${UNTRACK_NOTICE_FILE}`,
  `/${RENAME_NOTICE_FILE}`,
  `/${LOGIN_NOTICE_FILE}`,
  `/${REFRESH_MEMO_FILE}`,
  `/${UNDECLARED_NOTICE_FILE}`,
  `/${SETTINGS_NOTICE_FILE}`,
  `/${CLEANUP_FAILURES_FILE}`,
  "/.refresh-skills.lock",
  "/ambiguous-renames.json",
  "/update-skills-report.md",
];

/**
 * `stateIgnorePatterns`, narrowed when `dir` is the project root (`dbPath` puts the state there): the
 * runner's own file names only, no directory and no `<db>*`.
 */
export function patternsFor(dir: string, dbName?: string): string[] {
  return existsSync(join(dir, "scribe.config.json")) ? ROOT_STATE_PATTERNS : stateIgnorePatterns(dbName);
}

/**
 * Keeps `bytes` under `scribe-output/deleted/`, which no later run empties (the staging directory is reset
 * by the next one). `name` gets a timestamp, so no earlier copy is replaced. Returns the path relative to
 * `configRoot`; throws when it cannot be written.
 */
export function keepAsideCopy(configRoot: string, name: string, bytes: Uint8Array | string): string {
  const dir = join(configRoot, "scribe-output", "deleted");
  mkdirSync(dir, { recursive: true });
  const file = `${Date.now()}.${name}`;
  writeFileSync(join(dir, file), bytes, { flag: "wx" });
  return `scribe-output/deleted/${file}`;
}

/**
 * Appends the missing patterns to `<dir>/.gitignore` (creating it). Best effort: a directory that
 * cannot be written keeps what it has, and the caller's own write reports the refusal.
 */
export function ensureStateIgnore(dir: string, dbName?: string): void {
  if (ensureLocalStateExclude(dir, dbName)) return;
  appendIgnoreLines(dir, STATE_IGNORE_HEADER, patternsFor(dir, dbName));
}

/**
 * Ignores the extracted `.ast.json` files in `<configRoot>/scribe-output/` (they always are there). Best
 * effort, and only where that directory exists. A local install already excludes them (`localExcludePatterns`).
 */
export function ensureAstIgnore(configRoot: string): void {
  if (readInstallMode(configRoot) === "local") return;
  appendIgnoreLines(join(configRoot, "scribe-output"), AST_IGNORE_HEADER, [AST_IGNORE_PATTERN]);
}

function appendIgnoreLines(dir: string, header: string, patterns: string[]): void {
  const path = join(dir, STATE_IGNORE_FILE);
  try {
    let current = "";
    try {
      current = readFileSync(path, "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return; // unreadable: never overwrite it
    }
    const eol = current.includes("\r\n") ? "\r\n" : "\n";
    const have = new Set(current.split("\n").map((l) => l.trim()));
    const missing = patterns.filter((p) => !have.has(p));
    if (missing.length === 0) return;
    const add = have.has(header) ? missing : [header, ...missing];
    const gap = current && !current.endsWith("\n") ? eol : "";
    writeFileSync(path, gap + add.join(eol) + eol, { flag: "a" });
  } catch {
    // read-only or missing directory
  }
}

/**
 * In a local install (task 092) the state patterns go to `.git/info/exclude`, anchored to the repository
 * top, and no `.gitignore` is written. Returns true when the project is local (handled, even on failure).
 */
export function ensureLocalStateExclude(dir: string, dbName?: string): boolean {
  if (!existsSync(dir) || readInstallMode(dir) !== "local") return false;
  try {
    const prefix = anchorPrefix(dir);
    if (prefix) addExcludePatterns(dir, localStatePatterns(dir, prefix, dbName));
  } catch {
    // an exclude file that cannot be written: the run goes on, the files show in git status
  }
  return true;
}

/** `patternsFor(dir)` anchored under `prefix` (the directory's path from the repository top, with slashes). */
export function localStatePatterns(dir: string, prefix: string, dbName?: string): string[] {
  return patternsFor(dir, dbName).map((p) => prefix + p.slice(1));
}

/** `p` with the symlinks of its existing part resolved (the path may not exist, or no longer). */
export function realish(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(realish(parent), basename(p));
  }
}

/** Whether `path` (absolute, symlinks resolved) is one of the state files of one of the `dirs`. */
export function isStateFile(path: string, dirs: string[], dbName?: string): boolean {
  return dirs.some((dir) => {
    const rel = relative(realish(dir), path).replace(/\\/g, "/");
    return [...patternsFor(dir), ...patternsFor(dir, dbName)].some((pattern) => {
      const name = pattern.slice(1);
      if (name.endsWith("/")) return rel.startsWith(name);
      if (name.endsWith("*")) return !rel.includes("/") && rel.startsWith(name.slice(0, -1));
      return rel === name;
    });
  });
}

/** `git -C <cwd> <args>`'s output, or null when it fails or exceeds GIT_READ_TIMEOUT_MS. */
export function gitText(cwd: string, args: string[]): string | null {
  return gitRead(cwd, args, GIT_READ_TIMEOUT_MS);
}

/** The state files of the `dirs` that git tracks, relative to `root`; [] outside a repository. */
export function trackedStateFiles(root: string, dirs: string[], dbName?: string): string[] {
  const base = realish(root);
  const found = new Set<string>();
  for (const dir of dirs) {
    // One call per directory: one outside the repository must not hide the others.
    const out = gitText(base, ["ls-files", "-z", "--", `:(literal)${realish(dir)}`]);
    for (const path of out?.split("\0").filter(Boolean) ?? []) {
      if (isStateFile(resolve(base, path), dirs, dbName)) found.add(path);
    }
  }
  return [...found].sort();
}

/** The `<configRoot>/scribe-output/*.ast.json` files git tracks, relative to `root`; [] outside a repository. */
export function trackedAstFiles(root: string, configRoot: string): string[] {
  const base = realish(root);
  const dir = join(realish(configRoot), "scribe-output");
  const out = gitText(base, ["ls-files", "-z", "--", `:(literal)${dir}`]);
  const found = (out?.split("\0").filter(Boolean) ?? []).filter(
    (path) => path.endsWith(".ast.json") && dirname(resolve(base, path)) === dir
  );
  return found.sort();
}

export const shellWord = (s: string): string => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The command (run in the project root) that stops git tracking `files`, or null when there are none.
 * `alsoAdd` is committed with it (the ignore file, so a clone ignores what it no longer tracks).
 */
export function untrackCommand(files: string[], alsoAdd: string[] = []): string | null {
  if (files.length === 0) return null;
  const add = alsoAdd.length > 0 ? ` && git add ${alsoAdd.map(shellWord).join(" ")}` : "";
  return `git rm --cached ${files.map(shellWord).join(" ")}${add} && git commit -m 'stop tracking code-graph state files'`;
}

/** The command that untracks everything code-graph keeps out of git but git still tracks, or null. */
export function untrackTrackedCommand(
  root: string,
  configRoot: string,
  dirs: string[],
  dbName?: string
): string | null {
  const ast = trackedAstFiles(root, configRoot);
  // The ignore lines are in place before the command is shown, so the command can commit them.
  if (ast.length > 0) ensureAstIgnore(configRoot);
  const ignore = join(configRoot, "scribe-output", STATE_IGNORE_FILE);
  // Not one the project ignores itself: `git add` refuses it, and the `&&` chain would stop before the commit.
  const addable = ast.length > 0 && existsSync(ignore) && gitText(root, ["check-ignore", "--", ignore]) === null;
  const alsoAdd = addable ? [relative(realish(root), realish(ignore))] : [];
  return untrackCommand([...trackedStateFiles(root, dirs, dbName), ...ast], alsoAdd);
}
