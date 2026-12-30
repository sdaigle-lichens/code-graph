// The commit of an unattended update run (task 082), made by the runner and never by the
// session. Before the session starts, `snapshotBeforeRun` records the files each concept's update may
// write and what is already uncommitted; after the run `commitRun` commits exactly the files that changed
// for the concepts the run finished (task 095; an incomplete run too), as one pathspec commit on the current branch. It leaves everything uncommitted,
// with the reason, whenever that could take along work that is not the run's: a file of the run was
// dirty beforehand, a rebase, merge, squash merge, cherry-pick or revert is in progress, HEAD is detached
// or the branch changed, `CODE_GRAPH_AUTO_COMMIT=0`, or git refuses (a hook, a locked index). A refused
// commit is never retried and hooks are never bypassed. A concept's `.ast.json` is generated output the
// run re-extracts: it never blocks, but a staged removal of it is left staged, outside the commit. So is
// any staged change to a state `.gitignore`. The runner's state files are never run files, tracked or not.
//
// The caller names the concepts the run did not finish; their files are put back (by the install, and by
// `restoreFailedArtifacts`) and never committed. No store, ts-morph or typescript here.
//
// The Stop hook's own commit (task 095) is here too, under the same rules: `snapshotBeforeRefresh` before the
// hook's extract, then `commitRefresh` before the update trigger, so before any run it starts. It commits only
// the `.ast.json` files the refresh left different from HEAD.

import { spawn } from "node:child_process";
import { gitEnv } from "../git-run.js";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ScribeConfig } from "../config.js";
import { findConceptSkill, resolveConceptSkillPath, SUB_CONCEPTS_DIR } from "../skills/concept-skills.js";
import { LOCAL_NO_COMMIT_REASON, readInstallMode } from "../install-mode.js";
import type { HookItem } from "./hook-message.js";
import {
  AST_IGNORE_HEADER,
  AST_IGNORE_PATTERN,
  isStateFile,
  keepAsideCopy,
  patternsFor,
  realish,
  STATE_IGNORE_HEADER,
} from "./state-ignore.js";

/** `0`, `false`, `off` or `no` leave a run's files uncommitted. */
export const AUTO_COMMIT_ENV = "CODE_GRAPH_AUTO_COMMIT";
export const COMMIT_SUBJECT = "docs(skills): unattended update";
/** The subject of a skill cleanup's commit: `<CLEANUP_SUBJECT> (<concept> <size> -> <size>)`. */
export const CLEANUP_SUBJECT = "docs(skills): unattended cleanup";
/** The subject of the hook's commit: `<REFRESH_SUBJECT> <concepts> after merge`. */
export const REFRESH_SUBJECT = "chore(skills): re-extract";
/** The hook's commit must end, and be reported, within the Stop hook's own timeout (120 s). */
const HOOK_COMMIT_TIMEOUT_MS = 60_000;
/** With less time than this left, the hook does not start its commit. */
const MIN_HOOK_COMMIT_MS = 5_000;
/** The hook's timeout (plugin/hooks/hooks.json) less what reporting and the update trigger need. */
export const HOOK_BUDGET_MS = 105_000;
/** What the hook's refresh leaves unspent for its commit step (which needs `MIN_HOOK_COMMIT_MS` to start). */
export const HOOK_REFRESH_RESERVE_MS = 15_000;
/** A commit (its hooks included) that takes longer than this is stopped and reported. */
const GIT_TIMEOUT_MS = 10 * 60_000;
/** Paths named in a reason before "and N more". */
const MAX_NAMED = 10;

/** The commit that was made, or why the result was left uncommitted (reads after "because"). */
export type CommitOutcome =
  | {
      sha: string;
      subject: string;
      files: string[];
      /** git's words when `git commit` ended badly but made the commit. */ trouble?: string;
    }
  | { reason: string };

/**
 * What one concept's update may write: files, and directories whose whole content counts. `generated`
 * files are re-made by the run, so an uncommitted change to one does not block the commit.
 */
type ConceptPaths = { files: string[]; dirs: string[]; generated: string[] };

export type RunSnapshot =
  | { blocked: string }
  | {
      /** The repository's top directory (real path). */
      top: string;
      /** The checked-out branch ref; null on a detached HEAD. */
      branch: string | null;
      /** A rebase, merge, cherry-pick or revert already in progress. */
      operation: string | null;
      /** Repo-relative paths with an uncommitted change before the run. */
      dirty: string[];
      concepts: Map<string, ConceptPaths>;
    };

type GitResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

/** Runs git asynchronously (the runner's lock heartbeat must keep beating while hooks run). */
function runGit(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string,
  timeoutMs: number = GIT_TIMEOUT_MS
): Promise<GitResult> {
  const scrubbed: NodeJS.ProcessEnv = { ...gitEnv(env), GIT_TERMINAL_PROMPT: "0" };
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const child = spawn("git", ["-C", cwd, ...args], { env: scrubbed, stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code, stdout, stderr, timedOut });
    };
    // Decoded by the stream, so a character split across two chunks (a non-ASCII path) stays whole.
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.on("error", () => {}); // git exited before reading the message
    child.stdin.end(input ?? "");
    child.on("error", (err) => {
      stderr += err.message;
      finish(null);
    });
    // A process a hook left in the background keeps the pipes open: do not wait for it.
    child.on("exit", (code) => setTimeout(() => finish(code), 500).unref());
    child.on("close", (code) => finish(code));
  });
}

const gitFailure = (what: string, r: GitResult, timeoutMs: number = GIT_TIMEOUT_MS): string => {
  if (r.timedOut) return `${what} did not finish within ${timeoutMs / 1000} seconds`;
  const lines = `${r.stderr}\n${r.stdout}`
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // git names the cause first (`fatal: ... index.lock`) and a hook usually last: keep both ends.
  const tail = lines.slice(-3);
  const cause = lines.find((l) => /^(fatal|error):/.test(l));
  const said = (cause && !tail.includes(cause) ? [cause, ...tail] : tail).join(" / ");
  return `${what} failed (exit ${r.code ?? "unknown"})${said ? `: ${said}` : ""}`;
};

const literal = (paths: string[]) => paths.map((p) => `:(literal)${p}`);

const repoPath = (top: string, abs: string): string => relative(top, realish(abs)).replace(/\\/g, "/");

/** Every path git reports as uncommitted (ignored files excluded), with its two status letters. */
async function uncommitted(top: string, env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  const r = await runGit(
    top,
    ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
    env
  );
  if (r.code !== 0) throw new Error(gitFailure("git status", r));
  return new Map(
    r.stdout
      .split("\0")
      .filter(Boolean)
      .map((e) => [e.slice(3), e.slice(0, 2)])
  );
}

/** Repo-relative paths whose index entry differs from HEAD, with the status letter (`D` for a removal). */
async function stagedChanges(top: string, env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  const r = await runGit(top, ["diff", "--cached", "--name-status", "-z", "--no-renames"], env);
  if (r.code !== 0) throw new Error(gitFailure("git diff --cached", r));
  const fields = r.stdout.split("\0");
  const staged = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2) staged.set(fields[i + 1] as string, fields[i] as string);
  return staged;
}

async function currentBranch(top: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await runGit(top, ["symbolic-ref", "-q", "HEAD"], env);
  return r.code === 0 ? r.stdout.trim() : null;
}

const OPERATIONS: [string, string][] = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  // `git merge --squash` leaves no MERGE_HEAD, and any commit deletes the message it prepared.
  ["SQUASH_MSG", "squash merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["sequencer", "cherry-pick or revert sequence"],
];

/** The git operation in progress (this worktree's), or null. */
async function operationInProgress(top: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await runGit(top, ["rev-parse", ...OPERATIONS.flatMap(([file]) => ["--git-path", file])], env);
  if (r.code !== 0) throw new Error(gitFailure("git rev-parse", r));
  const paths = r.stdout.split("\n");
  const hit = OPERATIONS.find((_, i) => paths[i] && existsSync(resolve(top, paths[i] as string)));
  return hit ? hit[1] : null;
}

/** The SKILL.md of a concept (absolute), or null when none can be resolved. */
async function skillFile(config: ScribeConfig, id: string): Promise<string | null> {
  const rel = await resolveConceptSkillPath(config.configRoot, id, config.concepts[id]?.skill, config.skillsDir);
  return rel ? resolve(config.configRoot, rel) : null;
}

/** The files an update of concept `id` may write, besides scribe.config.json. */
async function conceptPaths(config: ScribeConfig, id: string): Promise<ConceptPaths> {
  const output = join(config.configRoot, "scribe-output");
  const skill = await skillFile(config, id);
  return {
    files: [join(output, `${id}.enriched.json`), ...(skill ? [skill] : [])],
    dirs: skill ? [join(dirname(skill), SUB_CONCEPTS_DIR)] : [],
    generated: [join(output, `${id}.ast.json`)],
  };
}

const message = (err: unknown) => ((err as Error)?.message ?? String(err)).replace(/\s+/g, " ");

/** Records, before the session starts, what the run may write and what is already uncommitted. Never throws. */
export async function snapshotBeforeRun(config: ScribeConfig | null, env: NodeJS.ProcessEnv): Promise<RunSnapshot> {
  if (/^(0|false|off|no)$/i.test(env[AUTO_COMMIT_ENV] ?? "")) {
    return { blocked: `${AUTO_COMMIT_ENV}=${env[AUTO_COMMIT_ENV]} turns the automatic commit off` };
  }
  if (!config) return { blocked: "scribe.config.json could not be loaded before the run" };
  if (readInstallMode(config.configRoot) === "local") return { blocked: LOCAL_NO_COMMIT_REASON };
  try {
    const found = await runGit(config.configRoot, ["rev-parse", "--show-toplevel"], env);
    if (found.code !== 0) return { blocked: gitFailure("git rev-parse --show-toplevel", found) };
    const top = realish(found.stdout.replace(/\r?\n$/, ""));
    const concepts = new Map<string, ConceptPaths>();
    for (const id of Object.keys(config.concepts)) concepts.set(id, await conceptPaths(config, id));
    return {
      top,
      branch: await currentBranch(top, env),
      operation: await operationInProgress(top, env),
      dirty: [...(await uncommitted(top, env)).keys()],
      concepts,
    };
  } catch (err) {
    return { blocked: `the state of the tree before the run could not be read: ${message(err)}` };
  }
}

/**
 * Why the files of concept `id` could not be rewritten and committed now, or null: the commit is off or
 * blocked, a git operation is in progress, HEAD is detached, or one of them (its `sub-concepts/` included)
 * already has an uncommitted change.
 */
export function commitBlocker(snapshot: RunSnapshot, id: string): string | null {
  if ("blocked" in snapshot) return snapshot.blocked;
  if (snapshot.operation) return `a ${snapshot.operation} was in progress`;
  if (!snapshot.branch) return "HEAD is detached";
  const paths = snapshot.concepts.get(id);
  if (!paths) return `${id} is not in scribe.config.json`;
  const files = new Set(paths.files.map((f) => repoPath(snapshot.top, f)));
  const dirs = paths.dirs.map((d) => `${repoPath(snapshot.top, d)}/`);
  const dirty = snapshot.dirty.filter((p) => files.has(p) || dirs.some((d) => p.startsWith(d)));
  return dirty.length > 0 ? `these files have uncommitted changes: ${named(dirty)}` : null;
}

/** Whether a changed `.gitignore` differs from HEAD only by lines code-graph appended. */
async function onlyStateLinesAdded(
  top: string,
  path: string,
  dbName: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  const lines = (text: string) => text.split("\n").map((l) => l.trim());
  const head = await runGit(top, ["show", `HEAD:${path}`], env);
  const before = head.code === 0 ? lines(head.stdout).filter(Boolean) : [];
  const after = lines(readFileSync(join(top, path), "utf-8")).filter(Boolean);
  // What code-graph appends depends on the directory. A session claim does not know `dbPath` and writes
  // the default name, so both names are ours.
  const dir = dirname(join(top, path));
  const ours = new Set([
    STATE_IGNORE_HEADER,
    ...patternsFor(dir),
    ...patternsFor(dir, dbName),
    AST_IGNORE_HEADER,
    AST_IGNORE_PATTERN,
  ]);
  return before.every((l, i) => after[i] === l) && after.slice(before.length).every((l) => ours.has(l));
}

const named = (paths: string[]): string =>
  paths.slice(0, MAX_NAMED).join(", ") + (paths.length > MAX_NAMED ? ` and ${paths.length - MAX_NAMED} more` : "");

/** `(<concept> <version>, ...)` over the concepts the commit touches. */
async function commitSubject(after: ScribeConfig, ids: string[]): Promise<string> {
  const parts: string[] = [];
  for (const id of ids) {
    if (!after.concepts[id]) {
      parts.push(`${id} removed`);
      continue;
    }
    const skill = await skillFile(after, id);
    const version = skill ? (await findConceptSkill(after.configRoot, skill))?.version : undefined;
    parts.push(version ? `${id} ${version}` : id);
  }
  return parts.length > 0 ? `${COMMIT_SUBJECT} (${parts.join(", ")})` : COMMIT_SUBJECT;
}

/** The `.ast.json` and `.enriched.json` files that existed before the run. */
export type RunArtifacts = {
  /** The concepts declared before the run. */
  declared: Set<string>;
  /** By file name; undefined bytes = unreadable. Null: the directory could not be listed. */
  files: Map<string, Buffer | undefined> | null;
};

const artifactPath = (configRoot: string, id: string, kind: "ast" | "enriched") =>
  join(configRoot, "scribe-output", `${id}.${kind}.json`);

function bytesOf(file: string): Buffer | undefined {
  try {
    return readFileSync(file);
  } catch {
    return undefined;
  }
}

export function captureArtifacts(config: ScribeConfig | null): RunArtifacts {
  const declared = new Set(Object.keys(config?.concepts ?? {}));
  if (!config) return { declared, files: null };
  const dir = join(config.configRoot, "scribe-output");
  try {
    const names = readdirSync(dir).filter((n) => /\.(ast|enriched)\.json$/.test(n));
    return { declared, files: new Map(names.map((n) => [n, bytesOf(join(dir, n))])) };
  } catch (err) {
    return { declared, files: (err as NodeJS.ErrnoException).code === "ENOENT" ? new Map() : null };
  }
}

/**
 * Puts back what a session did to the generated files of concepts it did not finish: a file it removed
 * (`delete-concept`), an enrichment file it changed, and a file that did not exist before the run. A changed or
 * new file is touched only where git would show it, and is kept aside first. A file that existed before the
 * run, of a concept not declared then, is left alone. SKILL.md, a refreshed .ast.json and the config are the
 * install's to put back. Returns the report notes. Never throws.
 */
export async function restoreFailedArtifacts(o: {
  before: RunArtifacts;
  snapshot: RunSnapshot;
  configRoot: string;
  failed: string[];
  env: NodeJS.ProcessEnv;
}): Promise<string[]> {
  const { snapshot, env, configRoot } = o;
  const { declared, files } = o.before;
  if (!files) return [];
  const notes: string[] = [];
  let visible: Map<string, string> | null = null;
  for (const id of o.failed) {
    for (const kind of ["ast", "enriched"] as const) {
      const file = artifactPath(configRoot, id, kind);
      const name = `scribe-output/${id}.${kind}.json`;
      const existed = files.has(`${id}.${kind}.json`);
      const was = files.get(`${id}.${kind}.json`);
      try {
        if (existed && (!declared.has(id) || !was)) continue;
        if (was && !existsSync(file)) {
          writeFileSync(file, was);
          notes.push(`${id}: ${name} put back (the session had removed it; run extract and apply for the graph)`);
          continue;
        }
        // Only where git shows it, which a blocked commit has no view of.
        if ((existed && kind === "ast") || "blocked" in snapshot || !existsSync(file)) continue;
        const now = readFileSync(file);
        if (was?.equals(now)) continue;
        visible ??= await uncommitted(snapshot.top, env);
        if (!visible.has(repoPath(snapshot.top, file))) continue;
        const copy = keepAsideCopy(configRoot, `${id}.${kind}.json`, now);
        if (was) writeFileSync(file, was);
        else rmSync(file, { force: true });
        const did = was ? "put back" : "removed";
        notes.push(`${id}: ${name} ${did} (not finished; the session's version is in ${copy})`);
      } catch (err) {
        notes.push(`${id}: ${name} could not be put back: ${message(err)}`);
      }
    }
  }
  return notes;
}

/** The files that became uncommitted since the snapshot and still are, for the report. Never throws. */
export async function changedDuringRun(snapshot: RunSnapshot, env: NodeJS.ProcessEnv): Promise<string[]> {
  if ("blocked" in snapshot) return [];
  try {
    const before = new Set(snapshot.dirty);
    const left = [...(await uncommitted(snapshot.top, env)).keys()].filter((p) => !before.has(p));
    return left.length > 0 ? [`changed during the run and left uncommitted: ${named(left)}`] : [];
  } catch (err) {
    return [`what the run left uncommitted could not be listed: ${message(err)}`];
  }
}

async function headOf(top: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await runGit(top, ["rev-parse", "--short=12", "HEAD"], env);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** The short hash of HEAD's parent; null for a root commit. */
async function parentOfHead(top: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const r = await runGit(top, ["rev-parse", "--short=12", "HEAD^"], env);
  return r.code === 0 ? r.stdout.trim() : null;
}

/** The paths HEAD's commit changed (repo-relative). */
async function headFiles(top: string, env: NodeJS.ProcessEnv): Promise<string[] | null> {
  const r = await runGit(
    top,
    ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-z", "--no-renames", "HEAD"],
    env
  );
  return r.code === 0 ? r.stdout.split("\0").filter(Boolean) : null;
}

/**
 * The commit `git commit` made although it ended badly (killed while a post-commit hook was still running).
 * It is ours only when it proves it: HEAD moved from `from` to a commit whose parent is `from` and that holds
 * exactly `paths`, which are clean. Another process's commit at that moment (a merge, a person) is not ours.
 * Null when nothing of ours was committed.
 */
async function madeAnyway(
  top: string,
  from: string | null,
  paths: string[],
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  const head = await headOf(top, env);
  if (!head || head === from) return null;
  if ((await parentOfHead(top, env)) !== from) return null;
  const made = await headFiles(top, env);
  if (!made || made.length !== paths.length || !paths.every((p) => made.includes(p))) return null;
  return (await statusOf(top, literal(paths), env)).length === 0 ? head : null;
}

/**
 * Commits the files a run changed for the concepts it finished, or says why not. The run's concepts are `concepts` plus
 * those it added to or removed from scribe.config.json, without the `failed` ones; `ignoreFiles` (absolute) are the state
 * `.gitignore` files, taken along only when code-graph's lines are their whole change. Never throws.
 */
export async function commitRun(o: {
  snapshot: RunSnapshot;
  /** scribe.config.json as the run left it. */
  config: ScribeConfig | null;
  concepts: string[];
  /**
   * It commits the files of these concepts only, by name, whatever else changed, and
   * scribe.config.json only when `config` says every change in it is theirs.
   */
  finished?: { ids: string[]; config: boolean };
  /** More files the caller wrote itself, absolute (a run's installed `sub-concepts/` files): committed by name too. */
  extraFiles?: string[];
  /** The commit's subject, instead of the update run's. */
  subject?: string;
  ignoreFiles: string[];
  dbName: string;
  /** The commit message body: the run's summary. */
  summary: string[];
  env: NodeJS.ProcessEnv;
}): Promise<CommitOutcome> {
  const { snapshot, config, env } = o;
  if ("blocked" in snapshot) return { reason: snapshot.blocked };
  if (!config) return { reason: "scribe.config.json could not be loaded after the run" };
  const { top } = snapshot;
  try {
    const operation = (await operationInProgress(top, env)) ?? snapshot.operation;
    if (operation) return { reason: `a ${operation} was in progress` };
    const branch = await currentBranch(top, env);
    if (!branch) return { reason: "HEAD is detached" };
    if (branch !== snapshot.branch) return { reason: "the checked-out branch changed during the run" };

    const ids = new Set(o.finished?.ids ?? o.concepts);
    if (!o.finished) {
      for (const id of Object.keys(config.concepts)) if (!snapshot.concepts.has(id)) ids.add(id);
      for (const id of snapshot.concepts.keys()) if (!config.concepts[id]) ids.add(id);
    }
    /** Per concept (scribe.config.json under ""), as matchers on repo-relative paths. */
    const owners: { id: string; owns: (path: string) => boolean }[] = [];
    const generated = new Set<string>();
    const stateDirs = o.ignoreFiles.map((f) => dirname(f));
    const matcher = (id: string, p: ConceptPaths) => {
      for (const f of p.generated) generated.add(repoPath(top, f));
      const files = new Set([...p.files, ...p.generated].map((f) => repoPath(top, f)));
      // An incomplete run owns files by name: the sub-concepts files the runner installed are named in
      // `extraFiles`, and whatever else is under a directory is someone else's.
      const dirs = o.finished ? [] : p.dirs.map((d) => `${repoPath(top, d)}/`);
      owners.push({ id, owns: (path) => files.has(path) || dirs.some((d) => path.startsWith(d)) });
    };
    if (o.finished?.config !== false) {
      matcher("", { files: [join(config.configRoot, "scribe.config.json")], dirs: [], generated: [] });
    }
    if (o.extraFiles) matcher("", { files: o.extraFiles, dirs: [], generated: [] });
    // Config order, then the removed ones.
    const ordered = [...new Set([...Object.keys(config.concepts), ...snapshot.concepts.keys(), ...ids])];
    for (const id of ordered.filter((c) => ids.has(c))) {
      const before = snapshot.concepts.get(id);
      if (before) matcher(id, before);
      if (config.concepts[id]) matcher(id, await conceptPaths(config, id));
    }
    const mine = (path: string) =>
      owners.some((w) => w.owns(path)) && !isStateFile(resolve(top, path), stateDirs, o.dbName);

    const dirtyBefore = snapshot.dirty.filter((p) => mine(p) && !generated.has(p));
    if (dirtyBefore.length > 0) {
      return { reason: `these files had uncommitted changes before the run: ${named(dirtyBefore)}` };
    }
    const now = await uncommitted(top, env);
    // Read before any `git add`. A staged removal also shows as untracked, which hides it from `now`.
    const staged = await stagedChanges(top, env);
    const files = [...now.keys()].filter((p) => mine(p) && !(generated.has(p) && staged.get(p) === "D"));
    for (const ignore of new Set(o.ignoreFiles.map((f) => repoPath(top, f)))) {
      if (!now.has(ignore) || staged.has(ignore)) continue;
      if (await onlyStateLinesAdded(top, ignore, o.dbName, env)) files.push(ignore);
    }
    if (files.length === 0) return { reason: "the run changed none of its files (nothing to commit)" };

    const touched = [...new Set(owners.filter((w) => w.id && files.some(w.owns)).map((w) => w.id))];
    const subject = o.subject ?? (await commitSubject(config, touched));
    // A pathspec commit only knows tracked files: new ones are added first, and taken out again on failure.
    const added = files.filter((p) => now.get(p) === "??");
    if (added.length > 0) {
      const add = await runGit(top, ["add", "--", ...literal(added)], env);
      if (add.code !== 0) return { reason: gitFailure("git add", add) };
    }
    const from = await headOf(top, env);
    const commit = await runGit(
      top,
      ["commit", "--quiet", "--cleanup=whitespace", "--file=-", "--", ...literal(files)],
      env,
      `${subject}\n\n${o.summary.join("\n")}\n`
    );
    if (commit.code !== 0) {
      const sha = await madeAnyway(top, from, files, env);
      if (sha) return { sha, subject, files, trouble: gitFailure("git commit", commit) };
      if (added.length > 0) await runGit(top, ["reset", "--quiet", "--", ...literal(added)], env);
      return { reason: gitFailure("git commit", commit) };
    }
    return { sha: (await headOf(top, env)) ?? "", subject, files };
  } catch (err) {
    return { reason: `the commit could not be made: ${message(err)}` };
  }
}

/** The tree as it was before the hook re-extracted `concepts`. */
export type RefreshSnapshot = {
  config: ScribeConfig;
  run: RunSnapshot;
  concepts: Map<
    string,
    {
      /** The `.ast.json`, absolute. */
      file: string;
      /** Its content, or null when absent. */
      bytes: string | null;
      /** Its two status letters; "" when it matched HEAD (or is ignored). */
      status: string;
      /** Uncommitted files `extract` reads for it: its SKILL.md and its mapped files. */
      inputs: string[];
    }
  >;
};

const readOrNull = (file: string): string | null => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return null;
  }
};

/** `git status` of `pathspecs`, as `<XY> <path>` entries; throws when git fails (no repository). */
async function statusOf(cwd: string, pathspecs: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const r = await runGit(
    cwd,
    [
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      "--",
      ...pathspecs,
    ],
    env
  );
  if (r.code !== 0) throw new Error(gitFailure("git status", r));
  return r.stdout.split("\0").filter(Boolean);
}

/** Records, before the hook's `extract`, what its commit must know. Null outside a repository. Never throws. */
export async function snapshotBeforeRefresh(
  config: ScribeConfig,
  ids: string[],
  env: NodeJS.ProcessEnv
): Promise<RefreshSnapshot | null> {
  try {
    const { globPathspecs } = await import("../skills/report.js");
    const concepts: RefreshSnapshot["concepts"] = new Map();
    for (const id of ids) {
      const file = join(config.configRoot, "scribe-output", `${id}.ast.json`);
      const own = literal([relative(config.configRoot, file)]);
      const skill = await skillFile(config, id);
      const read = [
        ...(skill ? literal([relative(config.configRoot, skill)]) : []),
        ...globPathspecs(config.concepts[id]?.globs ?? []),
      ];
      const inputs = read.length > 0 ? await statusOf(config.configRoot, read, env) : [];
      concepts.set(id, {
        file,
        bytes: readOrNull(file),
        // A staged removal with the file still there reads as two entries: keep both codes.
        status: (await statusOf(config.configRoot, own, env)).map((e) => e.slice(0, 2)).join(""),
        inputs: inputs.map((e) => e.slice(3)).filter((p) => !p.endsWith(`${id}.ast.json`)),
      });
    }
    return { config, run: await snapshotBeforeRun(config, env), concepts };
  } catch {
    return null;
  }
}

/** What became of the re-extracted `.ast.json` files: the commit, and those left uncommitted with why. */
export type RefreshCommit = {
  committed?: { sha: string; subject: string; concepts: string[]; trouble?: string };
  skipped: { concepts: string[]; reason: string }[];
};

/**
 * The concepts whose `.ast.json` the refresh left different from HEAD: re-extracted by it (`refreshed`, or its
 * bytes changed). An ignored file (the usual case: a local cache) has no status, so it is never named.
 */
async function leftDifferent(before: RefreshSnapshot, refreshed: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const root = before.config.configRoot;
  const out: string[] = [];
  for (const [id, was] of before.concepts) {
    const changed = readOrNull(was.file) !== was.bytes;
    if (!changed && !refreshed.includes(id)) continue;
    if ((await statusOf(root, literal([relative(root, was.file)]), env)).length > 0) out.push(id);
  }
  return out;
}

/**
 * Commits the `.ast.json` files the hook's refresh left different from HEAD, or says why not. Never throws,
 * never retries, never `--no-verify`.
 */
export async function commitRefresh(o: {
  before: RefreshSnapshot;
  refreshed: string[];
  env: NodeJS.ProcessEnv;
  /** What is left of the hook's own timeout; the commit gets at most this. */
  timeLeftMs?: number;
}): Promise<RefreshCommit> {
  const { before, env } = o;
  const { config, run } = before;
  const skipped: RefreshCommit["skipped"] = [];
  const skip = (id: string, reason: string) => {
    const same = skipped.find((s) => s.reason === reason);
    if (same) same.concepts.push(id);
    else skipped.push({ concepts: [id], reason });
  };
  let pending: string[] = [];
  try {
    pending = await leftDifferent(before, o.refreshed, env);
    if (pending.length === 0) return { skipped };
    const none = (reason: string): RefreshCommit => ({ skipped: [{ concepts: pending, reason }] });
    if (env.CODE_GRAPH_UNATTENDED) return none("this stop is inside an unattended update run");
    if ("blocked" in run) return none(run.blocked);
    const { top } = run;
    const operation = (await operationInProgress(top, env)) ?? run.operation;
    if (operation) return none(`a ${operation} was in progress`);
    const branch = await currentBranch(top, env);
    if (!branch) return none("HEAD is detached");
    if (branch !== run.branch) return none("the checked-out branch changed during the refresh");

    const staged = await stagedChanges(top, env);
    const files: { id: string; path: string }[] = [];
    for (const id of pending) {
      const was = before.concepts.get(id) as NonNullable<ReturnType<RefreshSnapshot["concepts"]["get"]>>;
      const path = repoPath(top, was.file);
      const tracked = (await runGit(top, ["cat-file", "-e", `HEAD:${path}`], env)).code === 0;
      if (was.status.startsWith("D") || staged.get(path) === "D") skip(id, "its removal is staged");
      else if (was.status) skip(id, "it already had an uncommitted change before the refresh");
      else if (!tracked) skip(id, "git does not track it yet");
      else if (was.inputs.length > 0) {
        skip(id, `it was extracted from uncommitted files: ${named(was.inputs)}`);
      } else files.push({ id, path });
    }
    if (files.length === 0) return { skipped };

    const concepts = files.map((f) => f.id);
    // A commit the hook's timeout would kill is not started: nobody would be told what happened.
    const timeoutMs = Math.floor(Math.min(HOOK_COMMIT_TIMEOUT_MS, o.timeLeftMs ?? HOOK_COMMIT_TIMEOUT_MS));
    if (timeoutMs < MIN_HOOK_COMMIT_MS) {
      for (const id of concepts) skip(id, "the refresh left no time for the commit within the hook's timeout");
      return { skipped };
    }
    const subject = `${REFRESH_SUBJECT} ${concepts.join(", ")} after merge`;
    const from = await headOf(top, env);
    const commit = await runGit(
      top,
      ["commit", "--quiet", "--cleanup=whitespace", "--file=-", "--", ...literal(files.map((f) => f.path))],
      env,
      `${subject}\n`,
      timeoutMs
    );
    if (commit.code !== 0) {
      const trouble = gitFailure("git commit", commit, timeoutMs);
      const paths = files.map((f) => f.path);
      const sha = await madeAnyway(top, from, paths, env);
      if (sha) return { committed: { sha, subject, concepts, trouble }, skipped };
      for (const id of concepts) skip(id, trouble);
      return { skipped };
    }
    return { committed: { sha: (await headOf(top, env)) ?? "", subject, concepts }, skipped };
  } catch (err) {
    if (pending.length === 0) return { skipped };
    return { skipped: [{ concepts: pending, reason: `the commit could not be made: ${message(err)}` }] };
  }
}

/** What the hook's message says about its own commit; [] when there is nothing to tell. */
export function refreshCommitItems(r: RefreshCommit): HookItem[] {
  const items: HookItem[] = r.skipped.map((s) => ({
    section: "done",
    text:
      `The refreshed graph file of ${s.concepts.join(", ")} is left uncommitted ` +
      `because ${s.reason.replace(/\.+$/, "")}.`,
  }));
  if (r.committed) {
    const { concepts, sha, trouble } = r.committed;
    items.unshift({
      section: "done",
      text:
        `Committed the refreshed graph file of ${concepts.join(", ")} as ${sha}` +
        (trouble ? `; the commit was made, but ${trouble.replace(/\.+$/, "")}.` : "."),
    });
  }
  return items;
}
