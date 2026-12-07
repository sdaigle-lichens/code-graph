// The hook's pause (task 094): while another worktree's branch is not merged into HEAD, `refresh-skills
// --hook` runs nothing at all, so no refresh or update on this checkout collides with that branch's merge.
//
// Read-only git, no shell. A git failure pauses nothing. No store, ts-morph or typescript here.

import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tryLoadConfig } from "../config.js";
import { gitEnv } from "../git-run.js";

/** A git call that takes longer than this counts as failed. */
const GIT_TIMEOUT_MS = 10_000;

type Worktree = { path: string; head: string; branch: string | null; prunable: boolean };

function runGit(cwd: string, args: string[]): { code: number | null; stdout: string } {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    env: gitEnv(),
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
  });
  return { code: r.error ? null : r.status, stdout: r.stdout ?? "" };
}

/** The entries of `git worktree list --porcelain` (blank-line separated blocks of `<key> <value>` lines). */
function parseWorktrees(porcelain: string): Worktree[] {
  const out: Worktree[] = [];
  for (const line of porcelain.split("\n")) {
    const space = line.indexOf(" ");
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? "" : line.slice(space + 1);
    const current = out[out.length - 1];
    if (key === "worktree") out.push({ path: value, head: "", branch: null, prunable: false });
    else if (!current) continue;
    else if (key === "HEAD") current.head = value;
    else if (key === "branch") current.branch = value;
    else if (key === "prunable") current.prunable = true;
  }
  return out;
}

function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

/** The branch a worktree detached by a rebase in progress is rebasing, or null. */
function rebasingBranch(worktree: string): string | null {
  const gitDir = runGit(worktree, ["rev-parse", "--absolute-git-dir"]);
  if (gitDir.code !== 0) return null;
  for (const state of ["rebase-merge", "rebase-apply"]) {
    try {
      const ref = readFileSync(join(gitDir.stdout.replace(/\n$/, ""), state, "head-name"), "utf-8").trim();
      if (ref.startsWith("refs/heads/")) return ref;
    } catch {
      // no such rebase in progress
    }
  }
  return null;
}

/**
 * The other worktrees of `root`'s repository whose branch (checked out, or being rebased there) holds a
 * commit HEAD does not. A prunable (removed) worktree, a detached one and anything git cannot answer
 * about do not count.
 */
export function unmergedWorktrees(root: string): { path: string; branch: string }[] {
  const list = runGit(root, ["worktree", "list", "--porcelain"]);
  const top = runGit(root, ["rev-parse", "--show-toplevel"]);
  if (list.code !== 0 || top.code !== 0) return [];
  const here = realPath(top.stdout.replace(/\n$/, ""));
  const out: { path: string; branch: string }[] = [];
  for (const w of parseWorktrees(list.stdout)) {
    if (w.prunable || /^0+$/.test(w.head) || realPath(w.path) === here) continue;
    const ref = w.branch ?? rebasingBranch(w.path);
    if (!ref) continue;
    // Exit 1 is "not an ancestor"; any other failure is no answer.
    if (runGit(root, ["merge-base", "--is-ancestor", ref, "HEAD"]).code === 1) {
      out.push({ path: w.path, branch: ref.replace(/^refs\/heads\//, "") });
    }
  }
  return out;
}

/**
 * The hook's one line when it must not run at `cwd`, or null. Null too where the hook would do nothing
 * anyway (no readable config, no concepts), so an unrelated project with worktrees stays silent. Writes
 * nothing and records nothing: the line repeats at every stop while a branch stays unmerged.
 */
export function pausedHookLine(cwd: string): string | null {
  const config = tryLoadConfig(cwd);
  if (!config || Object.keys(config.concepts).length === 0) return null;
  const blocking = unmergedWorktrees(config.configRoot);
  if (blocking.length === 0) return null;
  const named = blocking.map((w) => `${w.branch} (${w.path})`).join(", ");
  return (
    `code-graph: automatic skill refresh and update paused, nothing written: unmerged worktree branch(es) ${named}. ` +
    `Merge the branch or remove its worktree (git worktree remove <path>) to resume.`
  );
}
