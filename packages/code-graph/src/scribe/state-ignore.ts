// Keeps the update run's own state files out of git: a `.gitignore` in the directory that holds them
// (next to graph.db, `scribe-output/` by default). The folder itself stays tracked (a consumer commits
// `<concept>.ast.json` and `.enriched.json` there). The file is written when missing and only ever
// appended to: a user's own lines are never rewritten or removed. A state file git already tracks is not
// helped by an ignore line: it is named, with the command that untracks it, and left to the user.
//
// Node builtins only: the hook path loads this.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

export const STATE_IGNORE_FILE = ".gitignore";

export const STATE_IGNORE_HEADER = "# code-graph: runner state, never committed (added by code-graph)";

/** The HEAD at which the hook last named the tracked state files. */
export const UNTRACK_NOTICE_FILE = ".update-skills.tracked";

/**
 * The ignore patterns, anchored to the directory. `.refresh-skills.lock*` covers the names a lock is
 * renamed to while it is taken over or released; `deleted/` holds the enriched files an unattended
 * removal keeps aside.
 */
export function stateIgnorePatterns(dbName: string = "graph.db"): string[] {
  return [
    "/.update-skills.head",
    "/.update-skills.json",
    `/${UNTRACK_NOTICE_FILE}`,
    "/.refresh-skills.lock*",
    "/update-staging/",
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
  `/${UNTRACK_NOTICE_FILE}`,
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
 * Appends the missing patterns to `<dir>/.gitignore` (creating it). Best effort: a directory that
 * cannot be written keeps what it has, and the caller's own write reports the refusal.
 */
export function ensureStateIgnore(dir: string, dbName?: string): void {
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
    const missing = patternsFor(dir, dbName).filter((p) => !have.has(p));
    if (missing.length === 0) return;
    const add = have.has(STATE_IGNORE_HEADER) ? missing : [STATE_IGNORE_HEADER, ...missing];
    const gap = current && !current.endsWith("\n") ? eol : "";
    writeFileSync(path, gap + add.join(eol) + eol, { flag: "a" });
  } catch {
    // read-only or missing directory
  }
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

function gitText(cwd: string, args: string[]): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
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

const shellWord = (s: string): string => (/^[\w./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The command (run in the project root) that stops git tracking `files`, or null when there are none. */
export function untrackCommand(files: string[]): string | null {
  if (files.length === 0) return null;
  return `git rm --cached ${files.map(shellWord).join(" ")} && git commit -m 'stop tracking code-graph state files'`;
}

/**
 * `untrackCommand` for the hook: once per HEAD. The HEAD is recorded in `UNTRACK_NOTICE_FILE` in
 * `stateDir`; null when nothing is tracked, this HEAD was already told, or the record cannot be written
 * (it would otherwise be repeated at every stop; the run's report still names the command).
 */
export function takeUntrackNotice(root: string, stateDir: string, dirs: string[], dbName?: string): string | null {
  const command = untrackCommand(trackedStateFiles(root, dirs, dbName));
  if (!command) return null;
  const head = gitText(root, ["rev-parse", "-q", "--verify", "HEAD"])?.trim() || "unborn";
  const record = join(stateDir, UNTRACK_NOTICE_FILE);
  try {
    if (readFileSync(record, "utf-8").trim() === head) return null;
  } catch {
    // not recorded yet
  }
  try {
    mkdirSync(stateDir, { recursive: true });
    ensureStateIgnore(stateDir, dbName);
    writeFileSync(record, head + "\n");
  } catch {
    return null;
  }
  return command;
}
