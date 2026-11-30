// Which concepts an unattended update run must leave alone because another worktree is working on them
// (task 087): a branch checked out there changed the concept's SKILL.md or a file under its globs, so a
// run revising the concept here would conflict with that branch at merge time. Asked by the hook trigger
// (`maybeStartUpdate`) before it claims a run; the headless session never runs it.
//
// Read-only git, no shell. Only a branch checked out in another worktree counts: not a plain local
// branch, a detached or prunable worktree, the current worktree or a branch with no merge base with HEAD.
// A git failure holds nothing back for what it was asked about and is named in one note; nothing throws.
//
// Globs are matched by git's own `:(glob)` pathspecs, as `skills status` does to find a concept behind
// HEAD (`gitWindow`). No store, ts-morph or typescript here.

import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { ScribeConfig } from "../config.js";
import { resolveConceptSkillPath } from "../skills/concept-skills.js";
import { globPathspecs } from "../skills/report.js";

/** A git call that takes longer than this counts as failed. */
const GIT_TIMEOUT_MS = 10_000;

export type HoldBack = {
  /** The concepts to leave out of the run, in the order they were given. */
  held: string[];
  /** One per held concept: `<concept> held back: <branch> (<worktree path>) changes it`. */
  lines: string[];
  /** Set when git failed somewhere in the check. */
  note?: string;
};

type Worktree = { path: string; head: string; branch: string | null; prunable: boolean };

function runGit(cwd: string, args: string[]): { code: number | null; stdout: string; why: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  const r = spawnSync("git", ["-C", cwd, ...args], {
    env,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
  });
  const said = (r.stderr ?? "").trim().split("\n")[0] || r.error?.message || `exit ${r.status ?? "unknown"}`;
  return { code: r.error ? null : r.status, stdout: r.stdout ?? "", why: said };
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

/** The concept's globs and its SKILL.md as git pathspecs; [] when it has neither (nothing can match). */
async function conceptPathspecs(config: ScribeConfig, id: string, top: string): Promise<string[]> {
  const concept = config.concepts[id];
  if (!concept) return [];
  const specs = globPathspecs(concept.globs ?? []);
  try {
    const skill = await resolveConceptSkillPath(config.configRoot, id, concept.skill, config.skillsDir);
    if (skill) {
      // git refuses a pathspec outside the repository, which would fail the whole diff.
      const inRepo = relative(top, realPath(resolve(config.configRoot, skill)));
      if (!inRepo.startsWith("..") && !isAbsolute(inRepo)) specs.push(`:(literal)${skill}`);
    }
  } catch {
    // unresolvable SKILL.md: the globs still count
  }
  return specs;
}

/** Which of `concepts` a branch checked out in another worktree changed since its merge base with HEAD. */
export async function holdBackConcepts(config: ScribeConfig, concepts: string[]): Promise<HoldBack> {
  const root = config.configRoot;
  const failures: string[] = [];
  const failed = (what: string, why: string) => failures.push(`git ${what} failed: ${why}`);
  const holders = new Map<string, string[]>();
  const done = (): HoldBack => {
    const held = concepts.filter((id) => holders.has(id));
    const lines = held.map((id) => {
      const by = holders.get(id) as string[];
      return `${id} held back: ${by.join(", ")} ${by.length === 1 ? "changes" : "change"} it`;
    });
    const more = failures.length > 1 ? ` (and ${failures.length - 1} more)` : "";
    return {
      held,
      lines,
      ...(failures.length > 0
        ? { note: `worktree check: ${failures[0]}${more}; nothing is held back on what git could not answer` }
        : {}),
    };
  };

  const list = runGit(root, ["worktree", "list", "--porcelain"]);
  if (list.code !== 0) {
    failed("worktree list", list.why);
    return done();
  }
  const top = runGit(root, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0) {
    failed("rev-parse --show-toplevel", top.why);
    return done();
  }
  const here = realPath(top.stdout.replace(/\n$/, ""));
  // A branch with no commit yet (an orphan checkout) reads as an all-zero HEAD: it has changed nothing.
  const others = parseWorktrees(list.stdout).filter(
    (w) => w.branch !== null && !w.prunable && !/^0+$/.test(w.head) && realPath(w.path) !== here
  );
  if (others.length === 0) return done();

  const specs = new Map<string, string[]>();
  for (const id of concepts) specs.set(id, await conceptPathspecs(config, id, here));
  for (const w of others) {
    const ref = w.branch as string;
    const base = runGit(root, ["merge-base", "HEAD", ref]);
    if (base.code === 1) continue; // no merge base
    if (base.code !== 0) {
      failed(`merge-base HEAD ${ref}`, base.why);
      continue;
    }
    const where = relative(realPath(root), realPath(w.path)).replace(/\\/g, "/");
    const label = `${ref.replace(/^refs\/heads\//, "")} (${where})`;
    for (const [id, paths] of specs) {
      if (paths.length === 0) continue; // an empty pathspec would match every file
      const diff = runGit(root, ["diff", "--name-only", "--no-renames", `HEAD...${ref}`, "--", ...paths]);
      if (diff.code !== 0) failed(`diff HEAD...${ref}`, diff.why);
      else if (diff.stdout.trim()) holders.set(id, [...(holders.get(id) ?? []), label]);
    }
  }
  return done();
}
