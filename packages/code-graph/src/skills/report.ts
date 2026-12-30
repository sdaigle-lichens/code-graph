// `skills check` and `skills status`: concept skills held up against the config's concepts, and
// against git.
//
// A concept (a `concepts.<name>` entry of scribe.config.json) is matched to its concept skill by
// the `skill` path it declares, else by a marked skill whose id or directory name equals the
// concept key. A marked skill that matches no concept is allowed — it is a docs-only concept, which
// is how a repo with no graph (or no TypeScript) keeps concept skills at all.
//
// Layer 1: git is the only freshness source here. Nothing may load `node:sqlite`, `typescript` or
// `ts-morph`.

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, relative, resolve } from "node:path";
import { gitRead } from "../git-run.js";
import { discoverConceptSkills, SUB_CONCEPTS_DIR, type ConceptSkill } from "./concept-skills.js";
import { frontmatterDescription } from "./frontmatter.js";
import { measureSkill, overBy, oversizedParts, readCleanupLimits, type OversizedPart } from "./skill-size.js";
import { readConcepts, readConceptSkillsState, type SkillsConcept } from "./state.js";
// Graph-free on purpose (fs + hashing + minimatch): see the header and the layer-1 import guard test.
import { unextractedChanges, type UnextractedChanges } from "../scribe/unextracted.js";

interface Matched {
  concept: string;
  config: SkillsConcept;
  /** The declared `skill` path, absolute; null when the concept declares none. */
  declared: string | null;
  /** The marked skill at the declared path. */
  byPath: ConceptSkill | null;
  /** A marked skill whose id or directory name is the concept key. */
  byName: ConceptSkill | null;
}

function matchConcepts(projectRoot: string, skills: ConceptSkill[]): Matched[] {
  return Object.entries(readConcepts(projectRoot)).map(([concept, config]) => {
    const declared = config.skill ? resolve(projectRoot, config.skill) : null;
    return {
      concept,
      config,
      declared,
      byPath: declared ? (skills.find((s) => s.skillPath === declared) ?? null) : null,
      byName: skills.find((s) => s.id === concept || basename(s.dir) === concept) ?? null,
    };
  });
}

const rel = (projectRoot: string, p: string) => relative(projectRoot, p).replace(/\\/g, "/");

// ---------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------

export interface CheckReport {
  /** No missing skills, no path mismatches and no bad stamps. Unmarked and docs-only entries do not clear it. */
  ok: boolean;
  /** Concepts with no SKILL.md: none declared and none found by name, or a declared path that is not there. */
  missing: { concept: string; declared: string | null }[];
  /** A concept whose declared `skill` path disagrees with the marked skill named after it. */
  mismatches: { concept: string; declared: string; found: string }[];
  /** A concept whose declared SKILL.md exists but carries no concept-skill marker yet. */
  unmarked: { concept: string; path: string }[];
  /** Marked skills that belong to no concept — allowed: docs-only concepts. */
  docsOnly: { id: string; path: string }[];
  /**
   * Marked skills, and the repo-level record, whose `last-update` names no commit of the repository: `empty`
   * (blank) or `unresolvable` (malformed, or unknown to git). `concept` is the concept key, a docs-only skill's
   * id, or null for the repo-level record (`path` is then the file holding it). Never listed outside git.
   */
  badStamps: { concept: string | null; path: string; reason: StampProblem }[];
  /**
   * Concept skills whose frontmatter description is over `MAX_DESCRIPTION_LENGTH` characters, including a
   * concept's declared SKILL.md that has no marker yet. A warning: it does not clear `ok`. `concept` is the
   * concept key, or a docs-only skill's id.
   */
  longDescriptions: { concept: string; path: string; length: number }[];
  /**
   * Marked skills due for a cleanup (`skills/skill-size.ts`): over the size cap, or grown since their last
   * cleanup. A warning: it does not clear `ok`. Empty when `skills.cleanup` is `false`.
   */
  oversized: { concept: string; path: string; parts: OversizedPart[] }[];
}

/** A concept skill's description is loaded into every agent's skill listing: longer than this is reported. */
export const MAX_DESCRIPTION_LENGTH = 300;

/**
 * The marked skills no concept of scribe.config.json covers. Nothing unattended ever updates or cleans one:
 * the hook works from the declared concepts.
 */
export async function undeclaredSkills(projectRoot: string): Promise<{ id: string; path: string }[]> {
  const skills = await discoverConceptSkills(projectRoot);
  const claimed = new Set(
    matchConcepts(projectRoot, skills).flatMap((m) => [m.byPath?.skillPath, m.byName?.skillPath])
  );
  return skills
    .filter((s) => !claimed.has(s.skillPath))
    .map((s) => ({ id: s.id, path: rel(projectRoot, s.skillPath) }));
}

/** The marked skills of declared concepts due for a cleanup, the one furthest over its limit first. */
export async function oversizedConceptSkills(
  projectRoot: string
): Promise<{ concept: string; skillPath: string; parts: OversizedPart[] }[]> {
  const limits = readCleanupLimits(projectRoot);
  if (!limits) return [];
  return matchConcepts(projectRoot, await discoverConceptSkills(projectRoot))
    .flatMap((m) => {
      const skill = m.byPath ?? m.byName;
      // A declared path that disagrees with the skill found by name is a mismatch to settle first.
      if (!skill || (m.declared && m.declared !== skill.skillPath)) return [];
      return [
        {
          concept: m.concept,
          skillPath: skill.skillPath,
          parts: oversizedParts(measureSkill(skill.skillPath), limits),
        },
      ];
    })
    .filter((c) => c.parts.length > 0)
    .sort((a, b) => overBy(b.parts[0] as OversizedPart) - overBy(a.parts[0] as OversizedPart));
}

export async function checkConceptSkills(projectRoot: string): Promise<CheckReport> {
  const skills = await discoverConceptSkills(projectRoot);
  const matched = matchConcepts(projectRoot, skills);
  const report: CheckReport = {
    ok: true,
    missing: [],
    mismatches: [],
    unmarked: [],
    docsOnly: [],
    badStamps: [],
    longDescriptions: [],
    oversized: [],
  };
  const badStamp = (concept: string | null, path: string, lastUpdate: string) => {
    const reason = stampProblem(projectRoot, lastUpdate);
    if (reason) report.badStamps.push({ concept, path, reason });
  };
  const claimed = new Set<string>();

  for (const m of matched) {
    if (m.byPath) claimed.add(m.byPath.skillPath);
    if (m.byName) claimed.add(m.byName.skillPath);
    const declaredExists = m.declared !== null && existsSync(m.declared);

    if (m.declared && m.byName && m.byName.skillPath !== m.declared) {
      report.mismatches.push({
        concept: m.concept,
        declared: rel(projectRoot, m.declared),
        found: rel(projectRoot, m.byName.skillPath),
      });
    } else if (!declaredExists && !m.byName) {
      report.missing.push({ concept: m.concept, declared: m.declared ? rel(projectRoot, m.declared) : null });
    }
    if (m.declared && declaredExists && !m.byPath) {
      report.unmarked.push({ concept: m.concept, path: rel(projectRoot, m.declared) });
    }
    const skill = m.byPath ?? m.byName;
    if (skill) badStamp(m.concept, rel(projectRoot, skill.skillPath), skill.lastUpdate);
  }
  for (const s of skills) {
    if (claimed.has(s.skillPath)) continue;
    report.docsOnly.push({ id: s.id, path: rel(projectRoot, s.skillPath) });
    badStamp(s.id, rel(projectRoot, s.skillPath), s.lastUpdate);
  }
  const measure = (concept: string, path: string, content: string) => {
    const length = [...frontmatterDescription(content)].length;
    if (length > MAX_DESCRIPTION_LENGTH) report.longDescriptions.push({ concept, path, length });
  };
  const limits = readCleanupLimits(projectRoot);
  for (const s of skills) {
    const owner = matched.find((m) => (m.byPath ?? m.byName)?.skillPath === s.skillPath);
    const concept = owner?.concept ?? s.id;
    const path = rel(projectRoot, s.skillPath);
    measure(concept, path, readFileSync(s.skillPath, "utf8"));
    const parts = limits ? oversizedParts(measureSkill(s.skillPath), limits) : [];
    if (parts.length > 0) report.oversized.push({ concept, path, parts });
  }
  for (const u of report.unmarked) {
    const file = resolve(projectRoot, u.path);
    if (statSync(file).isFile()) measure(u.concept, u.path, readFileSync(file, "utf8"));
  }
  report.longDescriptions.sort((a, b) => a.path.localeCompare(b.path));
  const state = readConceptSkillsState(projectRoot);
  if (state) badStamp(null, state.source, state.last_update);
  report.ok = report.missing.length === 0 && report.mismatches.length === 0 && report.badStamps.length === 0;
  return report;
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export interface GitWindow {
  /**
   * Commits in `<lastUpdate>..HEAD` touching the scope; null when it cannot be counted. For a concept with a
   * tracked SKILL.md, a commit that made a real update of that SKILL.md is left out (see `conceptWindow`).
   */
  commitsSince: number | null;
  /** Files changed in `<lastUpdate>..HEAD` within the scope by those commits; `[]` when it cannot be computed. */
  filesChanged: string[];
  /** Changed files that only commits left out of the count touched; absent when there is none. */
  filesCovered?: string[];
  /** The same files with the commits touching each since `<lastUpdate>` (`[]` when none or not computable). */
  filesChangedCounts?: { path: string; commits: number }[];
  /** Why `commitsSince` is null: never stamped, a sha git does not know, or not a git repo. */
  reason?: "unstamped" | "unknown-commit" | "malformed-sha" | "not-a-git-repo";
  /** True when the window could not be computed because the recorded sha is unusable (unknown or malformed). */
  unknownFreshness?: true;
}

/** A stored `last-update` is hand-editable: only a plain hex object name may reach a git revision range. */
const SHA_RE = /^[0-9a-f]{4,64}$/i;

export interface ConceptStatus extends GitWindow {
  /** The config's concept key; null for a docs-only concept skill. */
  concept: string | null;
  /** The concept skill's id; null when the concept has none yet. */
  skill: string | null;
  /** The SKILL.md, relative to the project root; null when there is none. */
  path: string | null;
  version: string | null;
  lastUpdate: string | null;
  /** The pathspecs the window was counted over; `[]` means the whole repository. */
  globs: string[];
  /** `globs` when counted over the concept's globs; `repo` for a docs-only skill (whole repository). */
  scope: "globs" | "repo";
  /**
   * True when the SKILL.md exists but git does not track it (a local install). The commit window above is
   * over the code globs and unaffected; what needs the SKILL.md's own history (the blind-stamp check,
   * stamping without a session) cannot be decided and is skipped.
   */
  skillUntracked?: true;
  /** Graph freshness (see `scribe/freshness.ts`); present only when a store holds this concept. */
  graph?: import("../scribe/freshness.js").GraphFreshness;
  /**
   * Source files under the globs that differ from what the last `extract` recorded (edited, new, removed).
   * Counts files, not vertices; present only when `<concept>.ast.json` records `meta.files`. A non-zero
   * count means: run `extract` then `apply`.
   */
  unextracted?: UnextractedChanges;
  /** The concept has no `.ast.json` (a local cache): the graph is not built here. Never set with `graph`. */
  notBuilt?: true;
}

export interface StatusReport {
  /** HEAD's sha; `""` outside a git repository. */
  head: string;
  /** The repo-level record, with its own window over the whole repository; null when none. */
  list: (GitWindow & { version: string; lastUpdate: string; source: string }) | null;
  concepts: ConceptStatus[];
}

export interface StatusSummary {
  head: string;
  list: { v: string; at: string; commits: number | null } | null;
  concepts: {
    id: string;
    v: string | null;
    at: string | null;
    /** Commits since `at` over the concept's globs; null when not countable. */
    commits: number | null;
    files: number;
    /** Live vertices / enriched / changed / stale; absent when the store holds none for the concept. */
    graph?: { vertices: number; enriched: number; changed: number; stale: number };
    /** Source files edited / added / removed since the last extract (counts only); absent until the .ast.json records them. */
    unextracted?: { changed: number; new: number; removed: number };
    notBuilt?: true;
  }[];
}

/** The compact form of `skills status --json` (one short entry per concept; no globs, paths or file lists). */
export function summarizeStatus(report: StatusReport): StatusSummary {
  return {
    head: report.head.slice(0, 8),
    list: report.list
      ? { v: report.list.version, at: report.list.lastUpdate.slice(0, 8), commits: report.list.commitsSince }
      : null,
    concepts: report.concepts.map((c) => ({
      id: c.concept ?? c.skill ?? "?",
      v: c.version,
      at: c.lastUpdate ? c.lastUpdate.slice(0, 8) : null,
      commits: c.commitsSince,
      files: c.filesChanged.length,
      ...(c.graph
        ? {
            graph: {
              vertices: c.graph.vertices,
              enriched: c.graph.enrichedVertices,
              changed: c.graph.changed,
              stale: c.graph.stale,
            },
          }
        : {}),
      ...(c.notBuilt && { notBuilt: c.notBuilt }),
      ...(c.unextracted
        ? { unextracted: { changed: c.unextracted.changed, new: c.unextracted.new, removed: c.unextracted.removed } }
        : {}),
    })),
  };
}

/** Runs git in `projectRoot`; null when git fails (not a repository, unknown sha, no git). */
export function git(projectRoot: string, args: string[]): string | null {
  return gitRead(projectRoot, args);
}

/** Whether git tracks `path`: null outside a repository, or when git cannot say. */
export function trackedByGit(projectRoot: string, path: string): boolean | null {
  if (git(projectRoot, ["rev-parse", "--git-dir"]) === null) return null;
  return git(projectRoot, ["ls-files", "--error-unmatch", "--", path]) !== null;
}

/** HEAD of the project's repository, or `""` outside one. */
export function headSha(projectRoot: string): string {
  return git(projectRoot, ["rev-parse", "HEAD"])?.trim() ?? "";
}

/** True when `sha` is a plain hex object name (what a stored `last-update` may hold) of a commit in the repository. */
export function isCommitSha(projectRoot: string, sha: string): boolean {
  return SHA_RE.test(sha) && git(projectRoot, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
}

/** Why a recorded `last-update` names no commit: blank, or a value git cannot resolve to one. */
export type StampProblem = "empty" | "unresolvable";

/**
 * The problem with a marked skill's (or the repo-level record's) `last-update`; null when it names a commit, and
 * always null outside a git repository (there is no commit to name, so nothing can be told).
 */
export function stampProblem(projectRoot: string, lastUpdate: string): StampProblem | null {
  if (git(projectRoot, ["rev-parse", "--git-dir"]) === null) return null;
  if (!lastUpdate.trim()) return "empty";
  return isCommitSha(projectRoot, lastUpdate) ? null : "unresolvable";
}

/** A concept's globs as git pathspecs: the one way a changed file is matched to a concept through git. */
export function globPathspecs(globs: string[]): string[] {
  return globs.map((g) => `:(glob)${g}`);
}

/** One commit of a window, with the files under the scope it changed. */
interface WindowCommit {
  full: string;
  short: string;
  parents: string[];
  subject: string;
  files: string[];
}

/** A git window with its commits split by the count rule. */
interface ConceptWindow {
  window: GitWindow;
  /** The commits `commitsSince` counts. */
  counted: WindowCommit[];
  /** The commits left out because they made a real update of the SKILL.md. */
  covered: WindowCommit[];
}

/** The git window `<sha>..HEAD` over `globs` (whole repo when empty). Globs use git's `:(glob)` magic. */
export function gitWindow(projectRoot: string, sha: string | null | undefined, globs: string[]): GitWindow {
  return conceptWindow(projectRoot, sha, globs, null).window;
}

/**
 * The window of one concept: `<sha>..HEAD` over `globs`, counting a commit only when it did not make a real
 * update of the concept's own SKILL.md (`skillPath`), that is one changing more than the `metadata.version`
 * and `metadata.last-update` lines. A merge commit counts only when it holds a change of its own under the
 * globs (a conflict resolution): what it brings in is counted, or not, on the commits that made it. With no
 * `skillPath`, or one git does not track (a local install: no history to read), every commit counts.
 */
function conceptWindow(
  projectRoot: string,
  sha: string | null | undefined,
  globs: string[],
  skillPath: string | null
): ConceptWindow {
  const unusable = (reason: GitWindow["reason"], unknown = false): ConceptWindow => ({
    window: { commitsSince: null, filesChanged: [], reason, ...(unknown && { unknownFreshness: true as const }) },
    counted: [],
    covered: [],
  });
  if (!sha) return unusable("unstamped");
  if (!SHA_RE.test(sha)) return unusable("malformed-sha", true);
  if (git(projectRoot, ["rev-parse", "--git-dir"]) === null) return unusable("not-a-git-repo");
  if (git(projectRoot, ["cat-file", "-e", `${sha}^{commit}`]) === null) return unusable("unknown-commit", true);

  const pathspecs = globs.length ? ["--", ...globPathspecs(globs)] : [];
  const commits = windowCommits(projectRoot, sha, pathspecs);
  const files = git(projectRoot, ["diff", "--name-only", `${sha}..HEAD`, ...pathspecs]);
  if (commits === null || files === null) return unusable("unknown-commit", true);

  const skillRel = skillPath && trackedByGit(projectRoot, skillPath) ? rel(projectRoot, skillPath) : null;
  const counted: WindowCommit[] = [];
  const covered: WindowCommit[] = [];
  if (skillRel === null) counted.push(...commits);
  else {
    const changes = skillChanges(projectRoot, sha, skillRel);
    for (const c of commits) {
      if (c.parents.length > 1) {
        c.files = mergeOwnFiles(projectRoot, c.full, pathspecs);
        if (c.files.length === 0) continue; // brings in only what its parents hold
        (mergeUpdatedSkill(projectRoot, c, skillRel) ? covered : counted).push(c);
      } else {
        const real = changes.get(c.full)?.some((change) => isRealUpdate(projectRoot, c, change));
        (real ? covered : counted).push(c);
      }
    }
  }

  const touches = new Map<string, number>();
  for (const c of counted) for (const f of c.files) touches.set(f, (touches.get(f) ?? 0) + 1);
  const onlyCovered = new Set(covered.flatMap((c) => c.files).filter((f) => !touches.has(f)));
  const changed = files.split("\n").filter(Boolean);
  const filesChanged = changed.filter((f) => !onlyCovered.has(f));
  const filesCovered = changed.filter((f) => onlyCovered.has(f));
  return {
    window: {
      commitsSince: counted.length,
      filesChanged,
      filesChangedCounts: filesChanged.map((p) => ({ path: p, commits: touches.get(p) ?? 1 })),
      ...(filesCovered.length > 0 && { filesCovered }),
    },
    counted,
    covered,
  };
}

/** The commits of `<sha>..HEAD` within `pathspecs`, newest first (a merge lists no files here). Null on failure. */
function windowCommits(projectRoot: string, sha: string, pathspecs: string[]): WindowCommit[] | null {
  const log = git(projectRoot, [
    "log",
    "--no-show-signature",
    "--format=%x01%H%x09%h%x09%P%x09%s",
    "--name-only",
    "--no-renames",
    `${sha}..HEAD`,
    ...pathspecs,
  ]);
  if (log === null) return null;
  return log
    .split("\x01")
    .slice(1)
    .map((block) => {
      const [header = "", ...names] = block.split("\n");
      const [full = "", short = "", parents = "", ...subject] = header.split("\t");
      return {
        full,
        short,
        parents: parents.split(" ").filter(Boolean),
        subject: subject.join("\t"),
        files: names.filter(Boolean),
      };
    });
}

/** The pathspec of a concept skill's `sub-concepts/*.md`: an edit there updates the skill like one to SKILL.md. */
function subConceptSpec(skillRel: string): string {
  const dir = dirname(skillRel).replace(/[*?[\]\\]/g, "\\$&");
  return `:(glob)${dir === "." ? "" : `${dir}/`}${SUB_CONCEPTS_DIR}/*.md`;
}

/** The pathspecs of the files that make up a concept skill's text. */
const skillSpecs = (skillRel: string): string[] => [`:(literal)${skillRel}`, subConceptSpec(skillRel)];

/** How one commit changed a file: its path, git's blob ids before and after, and the status letter. */
interface BlobChange {
  path: string;
  before: string;
  after: string;
  status: string;
}

const RAW_LINE = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) ([A-Z])\d*\t(.*)$/;

/** The non-merge commits of `<sha>..HEAD` that changed the skill's text, on every side of every merge. */
function skillChanges(projectRoot: string, sha: string, skillRel: string): Map<string, BlobChange[]> {
  const log = git(projectRoot, [
    "-c",
    "core.quotePath=false",
    "log",
    "--no-show-signature",
    "--full-history",
    "--no-merges",
    "--format=%x01%H",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--relative",
    `${sha}..HEAD`,
    "--",
    ...skillSpecs(skillRel),
  ]);
  const out = new Map<string, BlobChange[]>();
  for (const block of (log ?? "").split("\x01").slice(1)) {
    const [full = "", ...lines] = block.split("\n");
    const changes = lines.flatMap((l) => {
      const m = RAW_LINE.exec(l);
      return m ? [{ before: m[1] as string, after: m[2] as string, status: m[3] as string, path: m[4] as string }] : [];
    });
    if (changes.length > 0) out.set(full, changes);
  }
  return out;
}

/** Whether a skill file's change is more than the stamp lines. A removal never is; a pure move is not either. */
function isRealUpdate(projectRoot: string, commit: WindowCommit, change: BlobChange): boolean {
  if (change.status === "D") return false;
  let before = change.before;
  if (change.status === "A") {
    // Added at this path: it may only have moved here.
    const parent = commit.parents[0];
    const diff = parent
      ? git(projectRoot, [
          "-c",
          "core.quotePath=false",
          "diff",
          "--raw",
          "--no-abbrev",
          "--find-renames",
          "--relative",
          parent,
          commit.full,
        ])
      : null;
    const moved = (diff ?? "")
      .split("\n")
      .map((l) => RAW_LINE.exec(l))
      .find((m) => m?.[3] === "R" && m[4]?.split("\t")[1] === change.path);
    if (!moved) return true;
    before = moved[1] as string;
  }
  const old = git(projectRoot, ["cat-file", "blob", before]);
  const now = git(projectRoot, ["cat-file", "blob", change.after]);
  return old !== null && now !== null && stripMarkerLines(old) !== stripMarkerLines(now);
}

/** The files under the scope where a merge's result is neither parent's (git's dense combined diff). */
function mergeOwnFiles(projectRoot: string, merge: string, pathspecs: string[]): string[] {
  const out = git(projectRoot, [
    "show",
    "--no-show-signature",
    "--cc",
    "--no-ext-diff",
    "--no-textconv",
    "--format=",
    merge,
    ...pathspecs,
  ]);
  return (out ?? "")
    .split(/^(?=diff --(?:cc|combined) )/m)
    .filter((block) => /^(@@@|Binary files )/m.test(block))
    .map((block) => /^diff --(?:cc|combined) (.*)$/m.exec(block)?.[1] ?? "")
    .filter(Boolean);
}

/** The sub-concept files that differ between two revisions. */
function changedSubConcepts(projectRoot: string, from: string, to: string, skillRel: string): string[] {
  const args = ["diff", "--name-only", "-z", "--no-renames", "--relative", from, to, "--", subConceptSpec(skillRel)];
  return (git(projectRoot, args) ?? "").split("\0").filter(Boolean);
}

/** Whether a merge's SKILL.md or one of its sub-concepts differs, beyond the stamp lines, from every parent's. */
function mergeUpdatedSkill(projectRoot: string, merge: WindowCommit, skillRel: string): boolean {
  const at = (rev: string, path: string) => git(projectRoot, ["show", `${rev}:./${path}`]);
  const files = new Set([
    skillRel,
    ...merge.parents.flatMap((p) => changedSubConcepts(projectRoot, p, merge.full, skillRel)),
  ]);
  return [...files].some((path) => {
    const result = at(merge.full, path);
    if (result === null) return false;
    return merge.parents.every((p) => {
      const old = at(p, path);
      return old === null || stripMarkerLines(old) !== stripMarkerLines(result);
    });
  });
}

/** Files under the concept's globs at HEAD (tracked), for the changed vs. unchanged split. */
export function mappedFiles(projectRoot: string, globs: string[]): string[] {
  if (globs.length === 0) return [];
  const out = git(projectRoot, ["ls-files", "--", ...globPathspecs(globs)]);
  return (out ?? "").split("\n").filter(Boolean);
}

/** A SKILL.md without its frontmatter `metadata:` marker lines (version, last-update, cleaned sizes), line endings normalised. */
function stripMarkerLines(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return lines.join("\n");
  const end = lines.indexOf("---", 1);
  if (end === -1) return lines.join("\n");
  let inMetadata = false;
  return lines
    .filter((l, i) => {
      if (i === 0 || i >= end) return true;
      if (/^\S/.test(l)) inMetadata = /^metadata:\s*$/.test(l);
      return !(inMetadata && /^\s+(version|last-update|cleaned-size|cleaned-sub-size):/.test(l));
    })
    .join("\n");
}

export interface BlindStampWarning {
  reason: "mapped-files-changed-skill-unchanged";
  files: string[];
}

/**
 * The check behind `skills stamp <skill>`: mapped files changed since the previous stamp while the
 * skill's text (SKILL.md and sub-concepts) did not (not committed in the window, nothing staged or unstaged). Null means no warning,
 * including every case where the check cannot apply (unstamped, no globs, unusable sha, no git).
 */
export function blindStampWarning(projectRoot: string, skill: ConceptSkill): BlindStampWarning | null {
  if (!skill.lastUpdate) return null;
  const m = matchConcepts(projectRoot, [skill]).find((c) => c.byPath || c.byName);
  if (!m || m.config.globs.length === 0) return null;
  const window = gitWindow(projectRoot, skill.lastUpdate, m.config.globs);
  if (window.commitsSince === null || window.filesChanged.length === 0) return null;
  const skillRel = rel(projectRoot, skill.skillPath);
  // The commit that carried the previous stamp rewrote the metadata marker lines; that alone is not
  // an edit. Only those lines, inside the frontmatter, are ignored: a body `version:` is prose.
  const pending = git(projectRoot, ["status", "--porcelain", "--", ...skillSpecs(skillRel)]);
  if (pending === null || pending.trim()) return null;
  const before = git(projectRoot, ["show", `${skill.lastUpdate}:${skillRel}`]);
  const after = git(projectRoot, ["show", `HEAD:${skillRel}`]);
  // Absent at either end (added or removed in the window) is an edit.
  if (before === null || after === null) return null;
  if (stripMarkerLines(before) !== stripMarkerLines(after)) return null;
  const subConceptEdited = changedSubConcepts(projectRoot, skill.lastUpdate, "HEAD", skillRel).some((path) => {
    const now = git(projectRoot, ["show", `HEAD:./${path}`]);
    if (now === null) return false; // removed: not an update
    const old = git(projectRoot, ["show", `${skill.lastUpdate}:./${path}`]);
    return old === null || stripMarkerLines(old) !== stripMarkerLines(now);
  });
  if (subConceptEdited) return null;
  return { reason: "mapped-files-changed-skill-unchanged", files: window.filesChanged };
}

/** A commit that justified stamping a concept without a session. */
export interface JustifyingCommit {
  sha: string;
  subject: string;
}

/**
 * The concepts (among `concepts`) whose skill text already moved with the code: commits touched the mapped files
 * since `last-update`, every one of them made a real update of SKILL.md or a sub-concept (so the count is zero, see
 * `conceptWindow`), and the mapped files have no uncommitted change. Keyed by concept, valued with those
 * commits. Anything that cannot be decided (unstamped, no globs, unusable sha, no git, untracked) is left out.
 */
export async function selfStampable(projectRoot: string, concepts: string[]): Promise<Map<string, JustifyingCommit[]>> {
  const out = new Map<string, JustifyingCommit[]>();
  const wanted = new Set(concepts);
  const skills = await discoverConceptSkills(projectRoot);
  for (const m of matchConcepts(projectRoot, skills)) {
    if (!wanted.has(m.concept)) continue;
    const skill = m.byPath ?? m.byName;
    if (!skill?.lastUpdate || m.config.globs.length === 0) continue;
    const { window, covered } = conceptWindow(projectRoot, skill.lastUpdate, m.config.globs, skill.skillPath);
    if (window.commitsSince !== 0 || covered.length === 0) continue;
    const pending = git(projectRoot, ["status", "--porcelain", "--", ...globPathspecs(m.config.globs)]);
    if (pending === null || pending.trim()) continue;
    out.set(
      m.concept,
      covered.map((c) => ({ sha: c.short, subject: c.subject }))
    );
  }
  return out;
}

/**
 * The concepts among `concepts` whose every counted commit since `last-update` has a subject starting with one
 * of `prefixes`. The unattended run uses it to ignore code-graph's own commits: a concept whose globs match
 * its SKILL.md would otherwise be behind again after each one, forever.
 */
export async function behindOnlyBySubject(
  projectRoot: string,
  concepts: string[],
  prefixes: string[]
): Promise<Set<string>> {
  const out = new Set<string>();
  const wanted = new Set(concepts);
  const skills = await discoverConceptSkills(projectRoot);
  for (const m of matchConcepts(projectRoot, skills)) {
    if (!wanted.has(m.concept)) continue;
    const skill = m.byPath ?? m.byName;
    if (!skill?.lastUpdate || m.config.globs.length === 0) continue;
    const { counted } = conceptWindow(projectRoot, skill.lastUpdate, m.config.globs, skill.skillPath);
    if (counted.length > 0 && counted.every((c) => prefixes.some((p) => c.subject.startsWith(p)))) out.add(m.concept);
  }
  return out;
}

/** One concept's status for `skills status <skill>`, matched like `stamp` (id, directory or SKILL.md path). */
export function findConceptStatus(
  projectRoot: string,
  report: StatusReport,
  skillPath: string | null,
  target: string
): ConceptStatus | null {
  return (
    report.concepts.find(
      (c) =>
        (skillPath !== null && c.path !== null && resolve(projectRoot, c.path) === skillPath) ||
        c.skill === target ||
        c.concept === target
    ) ?? null
  );
}

export async function conceptSkillsStatus(projectRoot: string): Promise<StatusReport> {
  const skills = await discoverConceptSkills(projectRoot);
  const matched = matchConcepts(projectRoot, skills);
  const claimed = new Set<string>();
  const concepts: ConceptStatus[] = [];

  for (const m of matched) {
    const skill = m.byPath ?? m.byName;
    if (m.byPath) claimed.add(m.byPath.skillPath);
    if (m.byName) claimed.add(m.byName.skillPath);
    const path = skill ? skill.skillPath : m.declared && existsSync(m.declared) ? m.declared : null;
    const unextracted = unextractedChanges(projectRoot, m.concept, m.config.globs);
    concepts.push({
      concept: m.concept,
      skill: skill?.id ?? null,
      path: path ? rel(projectRoot, path) : null,
      version: skill?.version ?? null,
      lastUpdate: skill ? skill.lastUpdate : null,
      globs: m.config.globs,
      scope: "globs",
      ...conceptWindow(projectRoot, skill?.lastUpdate, m.config.globs, skill?.skillPath ?? null).window,
      ...(skill && trackedByGit(projectRoot, skill.skillPath) === false && { skillUntracked: true as const }),
      ...(unextracted && { unextracted }),
    });
  }
  for (const s of skills) {
    if (claimed.has(s.skillPath)) continue;
    concepts.push({
      concept: null,
      skill: s.id,
      path: rel(projectRoot, s.skillPath),
      version: s.version,
      lastUpdate: s.lastUpdate,
      globs: [],
      scope: "repo",
      ...gitWindow(projectRoot, s.lastUpdate, []),
      ...(trackedByGit(projectRoot, s.skillPath) === false && { skillUntracked: true as const }),
    });
  }

  const state = readConceptSkillsState(projectRoot);
  return {
    head: headSha(projectRoot),
    list: state
      ? {
          version: state.version,
          lastUpdate: state.last_update,
          source: state.source,
          ...gitWindow(projectRoot, state.last_update, []),
        }
      : null,
    concepts,
  };
}
