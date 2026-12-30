// The unattended cleanup of one concept skill: which one is due, a headless `cleanup-skill` session on a copy
// of it, and the install of what the session left. Run by the update runner after its own commit, or alone
// (`cleanup-run.ts`) when no concept is behind HEAD.
//
// One skill per run, the one furthest over its limit first (`skills/skill-size.ts`), in a commit of its own,
// so a bad cut is one `git revert`. It only starts where that commit can be made: a cleanup nobody would see
// in git is not worth its risk. The session never touches the skill itself; it edits a copy under
// `cleanup-staging/`, which is checked before anything is replaced. Whatever fails afterwards (the graph
// refresh, the commit) puts every file back, and the skill is left alone for `RETRY_AFTER_MS`.
//
// No store, ts-morph or typescript here: the hook path loads this.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { dbPathFor, type ScribeConfig } from "../config.js";
import { gitRead } from "../git-run.js";
import { removeTree } from "../remove-tree.js";
import { listMarkdown, SUB_CONCEPTS_DIR } from "../skills/concept-skills.js";
import { frontmatterDescription, parseFrontmatter, parseFrontmatterMetadata } from "../skills/frontmatter.js";
import {
  bodyBytes,
  CLEANED_SIZE_KEY,
  CLEANED_SUB_SIZE_KEY,
  describeOversized,
  formatKb,
  planCleanedSize,
  type OversizedPart,
} from "../skills/skill-size.js";
import { astWritePath } from "./ast-path.js";
import { parseClaudeOutput, usageLine } from "./claude-output.js";
import { CLEANUP_FAILURES_FILE, CLEANUP_STAGING_DIR, STATE_IGNORE_FILE } from "./state-ignore.js";
import {
  CLEANUP_SUBJECT,
  commitBlocker,
  commitRun,
  snapshotBeforeRun,
  type CommitOutcome,
  type RunSnapshot,
} from "./update-commit.js";
import type { CliRun } from "./update-staging.js";

const MINUTE_MS = 60_000;
/** A skill whose cleanup failed is left alone this long. */
const RETRY_AFTER_MS = 24 * 60 * MINUTE_MS;
/** A cleanup is not started with less than this left of the run's time. */
const MIN_SESSION_MS = 10 * MINUTE_MS;
const MAX_SESSION_MS = 45 * MINUTE_MS;
/** Kept for the install, the graph refresh and the commit after the session. */
const INSTALL_RESERVE_MS = 5 * MINUTE_MS;
/** A draft smaller than this share of the original lost content: it is refused. */
const MIN_KEPT_SHARE = 0.3;

export interface CleanupCandidate {
  concept: string;
  /** Absolute. */
  skillPath: string;
  /** Why it is due, the worst part first. */
  parts: OversizedPart[];
}

type Failures = Record<string, { at: number; why: string }>;

function readFailures(stateDir: string): Failures {
  try {
    const raw = JSON.parse(readFileSync(join(stateDir, CLEANUP_FAILURES_FILE), "utf-8")) as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Failures) : {};
  } catch {
    return {};
  }
}

/** Records (`why`) or clears (null) the failure of `id`, and drops the expired ones. Best effort. */
function noteFailure(stateDir: string, id: string, why: string | null, now: number): void {
  const kept = Object.entries(readFailures(stateDir)).filter(([k, f]) => k !== id && now - f.at < RETRY_AFTER_MS);
  const next: Failures = { ...Object.fromEntries(kept), ...(why ? { [id]: { at: now, why } } : {}) };
  try {
    writeFileSync(join(stateDir, CLEANUP_FAILURES_FILE), JSON.stringify(next, null, 2) + "\n");
  } catch {
    // unwritable: the skill is tried again at the next run
  }
}

/** The concept skills an unattended run could clean up now, the one furthest over its limit first. Never throws. */
export async function dueCleanups(
  config: ScribeConfig,
  stateDir: string,
  env: NodeJS.ProcessEnv,
  now: number = Date.now()
): Promise<{ due: CleanupCandidate[]; snapshot: RunSnapshot | null }> {
  const nothing = { due: [], snapshot: null };
  try {
    const { oversizedConceptSkills } = await import("../skills/report.js");
    const failures = readFailures(stateDir);
    const oversized = (await oversizedConceptSkills(config.configRoot)).filter(
      ({ concept }) => !(now - (failures[concept]?.at ?? -Infinity) < RETRY_AFTER_MS)
    );
    if (oversized.length === 0) return nothing; // the common case: git is not asked
    const snapshot = await snapshotBeforeRun(config, env);
    const due = oversized.filter(
      (c) =>
        commitBlocker(snapshot, c.concept) === null &&
        // An ignored SKILL.md never shows as uncommitted, and could not be committed either.
        gitRead(config.configRoot, ["ls-files", "--error-unmatch", "--", c.skillPath]) !== null
    );
    return { due, snapshot };
  } catch {
    return nothing;
  }
}

/** Runs one headless session with `prompt`; it may edit files under `stagingDir` only. */
export type CleanupSession = (o: {
  prompt: string;
  stagingDir: string;
  timeoutMs: number;
}) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export interface CleanupResult {
  /** `none`: nothing was due (or no time was left). `unchanged`: the session found nothing to cut. */
  status: "none" | "cleaned" | "unchanged" | "failed" | "not-logged-in";
  concept?: string;
  /** One sentence for the hook's message; empty for `none`. */
  summary: string;
  /** The report section (markdown lines); empty when there is nothing to say. */
  lines: string[];
  /** The session's exit code; null when it did not start. */
  exitCode: number | null;
  commit?: CommitOutcome;
}

interface SkillFiles {
  skill: string;
  /** `sub-concepts/*.md`, by file name. */
  subs: Map<string, string>;
}

/** A skill's own Markdown; an empty sub-file counts as removed (the session has no way to delete one). */
function readSkillFiles(dir: string): SkillFiles {
  const subDir = join(dir, SUB_CONCEPTS_DIR);
  const subs = listMarkdown(subDir).map((f) => [f, readFileSync(join(subDir, f), "utf-8")] as const);
  return {
    skill: readFileSync(join(dir, "SKILL.md"), "utf-8"),
    subs: new Map(subs.filter(([, text]) => text.trim() !== "")),
  };
}

function writeSkillFiles(dir: string, files: SkillFiles): void {
  const subDir = join(dir, SUB_CONCEPTS_DIR);
  if (files.subs.size > 0) mkdirSync(subDir, { recursive: true });
  for (const [name, text] of files.subs) writeFileSync(join(subDir, name), text);
  for (const name of listMarkdown(subDir)) if (!files.subs.has(name)) rmSync(join(subDir, name));
  writeFileSync(join(dir, "SKILL.md"), files.skill);
}

const totalBytes = (f: SkillFiles): number =>
  [...f.subs.values()].reduce((sum, text) => sum + Buffer.byteLength(text), bodyBytes(f.skill));

const sameFiles = (a: SkillFiles, b: SkillFiles): boolean =>
  a.skill === b.skill && a.subs.size === b.subs.size && [...a.subs].every(([n, text]) => b.subs.get(n) === text);

/** The frontmatter a cleanup must leave as it is: everything that identifies and stamps the skill. */
function identity(skill: string): string {
  const metadata = Object.entries(parseFrontmatterMetadata(skill))
    .filter(([k]) => k !== CLEANED_SIZE_KEY && k !== CLEANED_SUB_SIZE_KEY)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([parseFrontmatter(skill).name, metadata]);
}

/** Links to `sub-concepts/` files that do not exist, and files the SKILL.md never names. */
function brokenLinks(f: SkillFiles): Set<string> {
  const linked = new Set([...f.skill.matchAll(/sub-concepts\/([\w.-]+\.md)/g)].map((m) => m[1] as string));
  return new Set([
    ...[...linked].filter((n) => !f.subs.has(n)).map((n) => `it links to a missing sub-concepts/${n}`),
    ...[...f.subs.keys()]
      .filter((n) => !linked.has(n))
      .map((n) => `nothing in its SKILL.md links to sub-concepts/${n}`),
  ]);
}

/** Why a cleaned draft may not replace the skill, or null. Broken links the original already had are allowed. */
export function draftProblem(before: SkillFiles, after: SkillFiles): string | null {
  if (identity(before.skill) !== identity(after.skill)) return "it changed the skill's name or metadata";
  if (frontmatterDescription(before.skill) && !frontmatterDescription(after.skill)) return "it has no description";
  if (bodyBytes(after.skill) === 0) return "its SKILL.md is empty";
  const [was, is] = [totalBytes(before), totalBytes(after)];
  if (is < was * MIN_KEPT_SHARE) return `it cut ${formatKb(was)} down to ${formatKb(is)}, too much for one cleanup`;
  const old = brokenLinks(before);
  return [...brokenLinks(after)].find((l) => !old.has(l)) ?? null;
}

export function cleanupPrompt(o: { draftDir: string; original: string; parts: OversizedPart[] }): string {
  return (
    `/code-graph:cleanup-skill ${o.draftDir} unattended (started by the code-graph Stop hook; that directory is ` +
    `a copy of ${o.original}; due because ${o.parts.map(describeOversized).join(" and ")}). ` +
    `Run the skill's unattended mode: ask nothing, edit only the files of that copy, run no code-graph command, ` +
    `do not commit, end with the skill's report.`
  );
}

/** The bytes of each file, null for one that does not exist. */
function bytesOf(paths: string[]): Map<string, Buffer | null> {
  return new Map(paths.map((p) => [p, existsSync(p) ? readFileSync(p) : null]));
}

/** Puts files back as they were. Returns the ones that could not be. */
function putBack(files: Map<string, Buffer | null>): string[] {
  const stuck: string[] = [];
  for (const [path, bytes] of files) {
    try {
      if (bytes) {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
      } else rmSync(path, { force: true });
    } catch (err) {
      stuck.push(`${path} (${(err as Error).message})`);
    }
  }
  return stuck;
}

/** Cleans up the one concept skill furthest over its limit, if any is due. Never throws. */
export async function runCleanup(o: {
  config: ScribeConfig;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  cli: CliRun;
  session: CleanupSession;
  /** Whether a session's result is claude's not-logged-in refusal. */
  notLoggedIn: (r: { code: number | null; stdout: string; stderr: string }) => boolean;
  /** When the whole run must be over (epoch ms). */
  deadline: number;
  /** Concepts not to clean up in this run. */
  exclude?: string[];
}): Promise<CleanupResult> {
  const { config, stateDir } = o;
  const root = config.configRoot;
  const { due: found, snapshot } = await dueCleanups(config, stateDir, o.env);
  const due = found.filter((c) => !o.exclude?.includes(c.concept));
  const target = due[0];
  if (!target || !snapshot) return { status: "none", summary: "", lines: [], exitCode: null };

  const id = target.concept;
  const dir = dirname(target.skillPath);
  const stagingDir = join(stateDir, CLEANUP_STAGING_DIR);
  const draftDir = join(stagingDir, id);
  const shown = (p: string) => relative(root, p).replace(/\\/g, "/");
  const heading = [
    "## Skill cleanup",
    "",
    `- due: ${id}, because ${target.parts.map(describeOversized).join(" and ")}`,
  ];
  const waiting = due.slice(1).map((c) => c.concept);
  if (waiting.length > 0) heading.push(`- also due, one per run: ${waiting.join(", ")}`);
  let output: string[] = [];
  let exitCode: number | null = null;

  /** `again: true` leaves the skill due at the next run: the cause was not the skill or its draft. */
  const failed = (why: string, how: { again?: boolean; commit?: CommitOutcome } = {}): CleanupResult => {
    if (!how.again) noteFailure(stateDir, id, why, Date.now());
    return {
      status: "failed",
      concept: id,
      summary: `The cleanup of the ${id} skill did not finish: ${why}. The skill is unchanged.`,
      lines: [
        ...heading,
        `- not done: ${why}; the skill is unchanged`,
        ...(existsSync(draftDir) ? [`- the draft is in ${shown(draftDir)} until the next cleanup`] : []),
        ...(how.again ? [] : [`- tried again in ${RETRY_AFTER_MS / (60 * MINUTE_MS)} hours at the earliest`]),
        ...output,
      ],
      exitCode,
      ...(how.commit ? { commit: how.commit } : {}),
    };
  };

  const timeoutMs = Math.min(MAX_SESSION_MS, o.deadline - Date.now() - INSTALL_RESERVE_MS);
  if (timeoutMs < MIN_SESSION_MS) {
    const line = "- not started: too little of the run's time was left; a later run takes it";
    return { status: "none", summary: "", lines: [...heading, line], exitCode };
  }

  /** What to put back when a step after the install fails; set before the first write. */
  let undo: Map<string, Buffer | null> | null = null;
  const undone = (why: string, commit?: CommitOutcome): CleanupResult => {
    const stuck = undo ? putBack(undo) : [];
    const result = failed(why, commit ? { commit } : {});
    if (stuck.length === 0) return result;
    const note = `could not be put back: ${stuck.join(", ")}`;
    return {
      ...result,
      summary: `The cleanup of the ${id} skill failed (${why}), and some of its files ${note}. Check git diff.`,
      lines: [...result.lines, `- ${note}`],
    };
  };

  try {
    const before = readSkillFiles(dir);
    removeTree(stagingDir);
    mkdirSync(draftDir, { recursive: true });
    writeSkillFiles(draftDir, before);
    const session = await o.session({
      prompt: cleanupPrompt({ draftDir, original: shown(dir), parts: target.parts }),
      stagingDir,
      timeoutMs,
    });
    exitCode = session.code;
    if (o.notLoggedIn(session)) {
      removeTree(stagingDir);
      const usage = usageLine("cleanup session usage", parseClaudeOutput(session.stdout).usage);
      return { status: "not-logged-in", concept: id, summary: "", lines: [usage], exitCode };
    }
    const said = parseClaudeOutput(session.stdout);
    // The usage line belongs to the list above the session's own report, so it leads `output`.
    output = [
      usageLine("cleanup session usage", said.usage),
      "",
      "### Cleanup session report",
      "",
      said.text || "(no output)",
    ];
    if (session.code !== 0) {
      if (session.stderr.trim()) output.push("", ...session.stderr.trim().split("\n").slice(-10));
      return failed(`claude ${session.code === null ? "did not start or was stopped" : `exited ${session.code}`}`);
    }
    if (!sameFiles(before, readSkillFiles(dir))) {
      return failed("the skill was edited while the session ran", { again: true });
    }
    if (!existsSync(join(draftDir, "SKILL.md"))) return failed("the draft has no SKILL.md");
    const after = readSkillFiles(draftDir);
    const problem = draftProblem(before, after);
    if (problem) return failed(`the draft was refused: ${problem}`);

    // Nothing smaller: the skill stays as it is, and its size is recorded so that it is not due again at once.
    const smaller = totalBytes(after) < totalBytes(before);
    const next = smaller ? after : before;
    const sizes = smaller
      ? `${formatKb(totalBytes(before))} -> ${formatKb(totalBytes(after))}`
      : `${formatKb(totalBytes(before))}, nothing to cut`;
    const subFiles = [...new Set([...before.subs.keys(), ...next.subs.keys()])].map((n) =>
      join(dir, SUB_CONCEPTS_DIR, n)
    );
    undo = bytesOf([
      target.skillPath,
      ...subFiles,
      astWritePath(root, id),
      join(root, "scribe-output", `${id}.enriched.json`),
    ]);
    if (smaller) writeSkillFiles(dir, next);
    writeFileSync(target.skillPath, planCleanedSize(target.skillPath).content);

    const dbPath = dbPathFor(config);
    if (existsSync(dbPath)) {
      for (const args of [
        ["extract", id],
        ["apply", id, "--approve-unambiguous-renames"],
      ]) {
        const r = await o.cli(args);
        if (r.code === 0) continue;
        const said = r.stderr.trim().split("\n").at(-1);
        return undone(
          `the graph refresh failed (${args[0]} exited ${r.code ?? "abnormally"}${said ? `: ${said}` : ""})`
        );
      }
    }

    const commit = await commitRun({
      snapshot,
      config,
      concepts: [id],
      finished: { ids: [id], config: false },
      extraFiles: subFiles,
      subject: `${CLEANUP_SUBJECT} (${id} ${sizes})`,
      ignoreFiles: [stateDir, join(root, "scribe-output")].map((d) => join(d, STATE_IGNORE_FILE)),
      dbName: basename(dbPath),
      summary: [`Due because ${target.parts.map(describeOversized).join(" and ")}.`],
      env: o.env,
    });
    if (!("sha" in commit)) return undone(`it could not be committed because ${commit.reason}`, commit);

    noteFailure(stateDir, id, null, Date.now());
    try {
      removeTree(stagingDir);
    } catch {
      // the cleanup is committed; the next one resets the directory
    }
    return {
      status: smaller ? "cleaned" : "unchanged",
      concept: id,
      summary: smaller
        ? `Cleaned up ${id}: ${sizes} (undo: git revert ${commit.sha}).`
        : `Reviewed ${id} for a cleanup and left it as it is: ${sizes}.`,
      lines: [
        ...heading,
        `- result: ${sizes}`,
        `- commit: ${commit.sha} ${commit.subject}${commit.trouble ? `; git reported: ${commit.trouble}` : ""}`,
        ...output,
      ],
      exitCode,
      commit,
    };
  } catch (err) {
    return undone((err as Error).message);
  }
}
