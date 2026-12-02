// The commit of a complete unattended update run (task 082), made by the runner and never by the
// session. Before the session starts, `snapshotBeforeRun` records the files each concept's update may
// write and what is already uncommitted; after a complete run `commitRun` commits exactly the files of
// the run that changed, as one pathspec commit on the current branch. It leaves everything uncommitted,
// with the reason, whenever that could take along work that is not the run's: a file of the run was
// dirty beforehand, a rebase, merge, squash merge, cherry-pick or revert is in progress, HEAD is detached
// or the branch changed, `CODE_GRAPH_AUTO_COMMIT=0`, or git refuses (a hook, a locked index). A refused
// commit is never retried and hooks are never bypassed. A concept's `.ast.json` is generated output the
// run re-extracts: it never blocks, but a staged removal of it is left staged, outside the commit. So is
// any staged change to a state `.gitignore`. The runner's state files are never run files, tracked or not.
//
// The caller decides whether the run is complete. No store, ts-morph or typescript here.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ScribeConfig } from "../config.js";
import { findConceptSkill, resolveConceptSkillPath, SUB_CONCEPTS_DIR } from "../skills/concept-skills.js";
import { LOCAL_NO_COMMIT_REASON, readInstallMode } from "../install-mode.js";
import { isStateFile, patternsFor, realish, STATE_IGNORE_HEADER } from "./state-ignore.js";

/** `0`, `false`, `off` or `no` leave a complete run's files uncommitted. */
export const AUTO_COMMIT_ENV = "CODE_GRAPH_AUTO_COMMIT";
export const COMMIT_SUBJECT = "docs(skills): unattended update";
/** A commit (its hooks included) that takes longer than this is stopped and reported. */
const GIT_TIMEOUT_MS = 10 * 60_000;
/** Paths named in a reason before "and N more". */
const MAX_NAMED = 10;

/** The commit that was made, or why the result was left uncommitted (reads after "because"). */
export type CommitOutcome = { sha: string; subject: string; files: string[] } | { reason: string };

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
function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv, input?: string): Promise<GitResult> {
  const gitEnv: NodeJS.ProcessEnv = { ...env, GIT_TERMINAL_PROMPT: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete gitEnv[k];
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const child = spawn("git", ["-C", cwd, ...args], { env: gitEnv, stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, GIT_TIMEOUT_MS);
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

const gitFailure = (what: string, r: GitResult): string => {
  if (r.timedOut) return `${what} did not finish within ${GIT_TIMEOUT_MS / 60_000} minutes`;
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
  const ours = new Set([STATE_IGNORE_HEADER, ...patternsFor(dir), ...patternsFor(dir, dbName)]);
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

/**
 * Commits the files a complete run changed, or says why not. The run's concepts are `concepts` plus
 * those it added to or removed from scribe.config.json; `ignoreFiles` (absolute) are the state
 * `.gitignore` files, taken along only when code-graph's lines are their whole change. Never throws.
 */
export async function commitRun(o: {
  snapshot: RunSnapshot;
  /** scribe.config.json as the run left it. */
  config: ScribeConfig | null;
  concepts: string[];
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

    const ids = new Set(o.concepts);
    for (const id of Object.keys(config.concepts)) if (!snapshot.concepts.has(id)) ids.add(id);
    for (const id of snapshot.concepts.keys()) if (!config.concepts[id]) ids.add(id);
    /** Per concept (scribe.config.json under ""), as matchers on repo-relative paths. */
    const owners: { id: string; owns: (path: string) => boolean }[] = [];
    const generated = new Set<string>();
    const stateDirs = o.ignoreFiles.map((f) => dirname(f));
    const matcher = (id: string, p: ConceptPaths) => {
      for (const f of p.generated) generated.add(repoPath(top, f));
      const files = new Set([...p.files, ...p.generated].map((f) => repoPath(top, f)));
      const dirs = p.dirs.map((d) => `${repoPath(top, d)}/`);
      owners.push({ id, owns: (path) => files.has(path) || dirs.some((d) => path.startsWith(d)) });
    };
    matcher("", { files: [join(config.configRoot, "scribe.config.json")], dirs: [], generated: [] });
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
    const subject = await commitSubject(config, touched);
    const literal = (paths: string[]) => paths.map((p) => `:(literal)${p}`);
    // A pathspec commit only knows tracked files: new ones are added first, and taken out again on failure.
    const added = files.filter((p) => now.get(p) === "??");
    if (added.length > 0) {
      const add = await runGit(top, ["add", "--", ...literal(added)], env);
      if (add.code !== 0) return { reason: gitFailure("git add", add) };
    }
    const commit = await runGit(
      top,
      ["commit", "--quiet", "--cleanup=whitespace", "--file=-", "--", ...literal(files)],
      env,
      `${subject}\n\n${o.summary.join("\n")}\n`
    );
    if (commit.code !== 0) {
      if (added.length > 0) await runGit(top, ["reset", "--quiet", "--", ...literal(added)], env);
      return { reason: gitFailure("git commit", commit) };
    }
    const head = await runGit(top, ["rev-parse", "--short=12", "HEAD"], env);
    return { sha: head.stdout.trim(), subject, files };
  } catch (err) {
    return { reason: `the commit could not be made: ${message(err)}` };
  }
}
