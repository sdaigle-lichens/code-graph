// The `code-graph skills` command group — layer 1, the concept-skill index.
//
// The deterministic half of the concept-skill flows: finding the skills, the version arithmetic,
// rewriting the frontmatter markers, and the repo-level `skills` block of scribe.config.json. It
// runs in any repo — no graph, no TypeScript, no node_modules — so this module and everything it
// imports must never load `node:sqlite`, `typescript` or `ts-morph`. That keeps `skills *` working
// on any supported Node and keeps the experimental-sqlite warning out of `!` skill injections.
//
// Every command takes `--root <dir>`; see `resolveProjectRoot` for the fallback order.

import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Command } from "commander";
import {
  discoverConceptSkills,
  findConceptSkill,
  isWriteBlocked,
  nextVersion,
  planStamp,
  resolveSkillPath,
  type MetadataPlan,
  type StampPlan,
} from "./concept-skills.js";
import { describeOversized, planCleanedSize } from "./skill-size.js";
import { formatUnextracted } from "../scribe/unextracted.js";
import {
  blindStampWarning,
  type BlindStampWarning,
  checkConceptSkills,
  MAX_DESCRIPTION_LENGTH,
  conceptSkillsStatus,
  findConceptStatus,
  headSha,
  isCommitSha,
  mappedFiles,
  summarizeStatus,
  trackedByGit,
} from "./report.js";
import {
  INSTALL_MODE_FILE,
  readExcludeBlock,
  readInstallMode,
  removeExcludeBlock,
  writeInstallMode,
} from "../install-mode.js";
import { refreshLocalExclude } from "./local-install.js";
import {
  configPath,
  discoverProjectAgents,
  readAgentsList,
  readConceptSkillsState,
  resolveProjectRoot,
  checkoutOf,
  writeAgentsList,
  writeConceptSkillsState,
} from "./state.js";

/** `skills stamp <skill>...`: a stamp was computed but its SKILL.md write was blocked (read-only or
 *  sandboxed filesystem); the lines to apply by hand were printed (every blocked skill's, in a batch). */
export const EXIT_STAMP_NOT_WRITTEN = 9;

/** `skills stamp`: no commit to record (HEAD unreadable without `--sha`, or a `--sha` that names no commit);
 *  nothing was written, in every stamp form (one skill, several, the repo-level record). */
export const EXIT_STAMP_NO_COMMIT = 16;

/**
 * The commit a stamp records: `--sha` when given, else HEAD. Exits `EXIT_STAMP_NO_COMMIT` with one line when it
 * names no commit of the repository, so a blank or unknown `last-update` is never written.
 */
function stampCommit(projectRoot: string, sha: string | undefined): string {
  const commit = sha ?? headSha(projectRoot);
  if (commit && isCommitSha(projectRoot, commit)) return commit;
  const what =
    sha === undefined
      ? `git could not resolve HEAD in ${projectRoot}; pass --sha <commit> to record a commit of this repository`
      : `git could not resolve --sha "${sha}" to a commit in ${projectRoot}; pass --sha <commit> naming a commit of this repository`;
  process.stderr.write(`code-graph skills: nothing stamped: ${what}\n`);
  process.exit(EXIT_STAMP_NO_COMMIT);
}

/** Cap on files listed per concept in the text status view. */
const MAX_LISTED_FILES = 10;

interface RootOpts {
  root?: string;
}

function out(line: string): void {
  process.stdout.write(line + "\n");
}

function json(value: unknown): void {
  out(JSON.stringify(value));
}

function die(msg: string): never {
  process.stderr.write(`code-graph skills: ${msg}\n`);
  process.exit(1);
}

interface StampOpts extends RootOpts {
  bump?: string;
  sha?: string;
  print?: boolean;
  json?: boolean;
  reviewed?: boolean;
  inWorktree?: boolean;
}

const MAIN_STAMPS = "linked worktree: the main checkout stamps after the merge; --in-worktree stamps here";

/**
 * The marked skill `target` names by id, directory or SKILL.md path; null when none. A directory name need
 * not be the skill's frontmatter `name`, so a name that matches no marked skill is resolved to its SKILL.md first.
 */
async function findMarkedSkill(projectRoot: string, target: string): ReturnType<typeof findConceptSkill> {
  const direct = await findConceptSkill(projectRoot, target);
  if (direct) return direct;
  const path = await resolveSkillPath(projectRoot, target);
  return path ? findConceptSkill(projectRoot, path) : null;
}

/** The targets that already carry a stamp. One that cannot be resolved is left to the planner's own error. */
async function alreadyStamped(projectRoot: string, targets: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (const target of targets) {
    try {
      // Resolved as the planner resolves it.
      const skill = await findMarkedSkill(projectRoot, target);
      if (skill?.lastUpdate) found.add(target);
    } catch {
      // ambiguous or unreadable: the planner reports it
    }
  }
  return found;
}

/** Says, in one line, what a linked worktree leaves for the main checkout to stamp. */
function reportNotStamped(skipped: string[], asJson: boolean | undefined, others: boolean): void {
  const line = `not stamped: ${skipped.join(", ")} (${MAIN_STAMPS})`;
  // With other skills stamped in the same call, stdout stays their output alone.
  if (others) process.stderr.write(`code-graph skills: ${line}\n`);
  else if (asJson) json({ written: false, skipped, reason: MAIN_STAMPS });
  else out(line);
}

/** One skill's stamp, computed but not yet written. */
interface PlannedStamp {
  skillPath: string;
  version: string;
  plan: StampPlan;
  warning: BlindStampWarning | null;
  /** The SKILL.md is not tracked by git, so the blind-stamp check could not run. */
  untracked: boolean;
}

/** Resolves `target` and computes its stamp; throws (with the message `die` would print) when it can't. */
async function planSkillStamp(
  projectRoot: string,
  target: string,
  opts: { bump?: string; lastUpdate: string; reviewed?: boolean }
): Promise<PlannedStamp> {
  const skill = await findMarkedSkill(projectRoot, target);
  // An unmarked skill has no version to bump — marking it IS the initial stamp.
  const version = nextVersion(skill?.version, opts.bump ?? (skill ? null : "initial"));
  if (!version) throw new Error("stamp needs --bump minor|major|initial");
  // A skill not marked YET is the create flow's normal case: fall back to a whole-tree lookup.
  const skillPath = skill ? skill.skillPath : await resolveSkillPath(projectRoot, target);
  if (!skillPath) throw new Error(`no skill "${target}" found under ${projectRoot}`);
  const plan = planStamp(skillPath, { version, lastUpdate: opts.lastUpdate });
  // A blind stamp (mapped files changed, SKILL.md untouched) is warned about, never refused.
  const warning = skill && !opts.reviewed ? blindStampWarning(projectRoot, skill) : null;
  const untracked = trackedByGit(projectRoot, skillPath) === false;
  return { skillPath, version, plan, warning, untracked };
}

/** The SKILL.md has no git history (a local install): what that check cannot tell, said plainly. */
export const UNTRACKED_NOTE =
  "SKILL.md is not tracked by git, so whether it changed with the mapped files cannot be told " +
  "(the stamp-without-review check did not run); the commit window over the code is unaffected";

function printUntrackedNote(skillPath: string): void {
  process.stderr.write(`code-graph skills: note: ${relative(process.cwd(), skillPath)}: ${UNTRACKED_NOTE}\n`);
}

function printBlindStampWarning(skillPath: string, warning: BlindStampWarning): void {
  const shown = warning.files.slice(0, MAX_LISTED_FILES * 2);
  process.stderr.write(
    `code-graph skills: warning: ${warning.files.length} mapped file(s) changed since the last stamp but ` +
      `${relative(process.cwd(), skillPath)} did not (committed or uncommitted). Compare them with the SKILL.md, ` +
      `then pass --reviewed if it still holds:\n${shown.map((f) => `  ${f}\n`).join("")}` +
      (shown.length < warning.files.length ? `  +${warning.files.length - shown.length} more\n` : "")
  );
}

/** The instruction printed above a blocked stamp's lines: whole metadata block vs the two marker lines. */
function applyByHandHeading(plan: StampPlan): string {
  return plan.lines === plan.metadata
    ? "replace the metadata block (or add it to the frontmatter) with exactly:"
    : "set exactly these lines in its metadata block:";
}

/** Writes the stamp when it changes the file; true when written. Lets the write error through. */
function writeStamp(skillPath: string, plan: StampPlan): boolean {
  if (!plan.changed) return false;
  writeFileSync(skillPath, plan.content);
  return true;
}

/**
 * `skills stamp a b c`: every target is resolved and planned first (any failure there exits 1 with
 * nothing written), then each is written in turn. A blocked write (EPERM/EROFS/EACCES) does not stop
 * the rest; every blocked skill's lines come back together, and the exit code is 9 when any was
 * blocked (1 when another write error happened, 0 with --print).
 */
export async function stampBatch(
  projectRoot: string,
  targets: string[],
  opts: StampOpts & { lastUpdate: string },
  /** The file write; injectable so a test can raise an error that is not a sandbox block. */
  write: (skillPath: string, plan: StampPlan) => boolean = writeStamp
): Promise<void> {
  const { lastUpdate } = opts;
  const planned: PlannedStamp[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    try {
      const p = await planSkillStamp(projectRoot, target, { bump: opts.bump, lastUpdate, reviewed: opts.reviewed });
      if (seen.has(p.skillPath)) continue;
      seen.add(p.skillPath);
      planned.push(p);
    } catch (err) {
      errors.push(`${target}: ${(err as Error).message}`);
    }
  }
  if (errors.length > 0) {
    die(
      `nothing stamped, ${errors.length} of ${targets.length} skill(s) failed:\n${errors.map((e) => `  ${e}`).join("\n")}`
    );
  }

  const stamped: Array<{
    path: string;
    version: string;
    lastUpdate: string;
    written: boolean;
    warning?: BlindStampWarning;
  }> = [];
  const blocked: Array<{
    path: string;
    version: string;
    lastUpdate: string;
    reason: string;
    heading: string;
    lines: string[];
    warning?: BlindStampWarning;
  }> = [];
  const failed: Array<{ path: string; error: string }> = [];
  for (const { skillPath, version, plan, warning, untracked } of planned) {
    if (warning) printBlindStampWarning(skillPath, warning);
    else if (untracked && !opts.reviewed) printUntrackedNote(skillPath);
    const warn = warning ? { warning } : {};
    const block = (reason: string) =>
      blocked.push({
        path: skillPath,
        version,
        lastUpdate,
        reason,
        heading: applyByHandHeading(plan),
        lines: plan.lines,
        ...warn,
      });
    if (opts.print) {
      block("--print: write skipped");
      continue;
    }
    try {
      stamped.push({ path: skillPath, version, lastUpdate, written: write(skillPath, plan), ...warn });
    } catch (err) {
      if (isWriteBlocked(err)) block(err.message);
      else failed.push({ path: skillPath, error: (err as Error).message });
    }
  }

  await refreshLocalExclude(projectRoot);
  if (opts.json) json({ stamped, blocked, failed });
  else {
    for (const s of stamped) out(`stamped ${s.path}  v${s.version}  ${s.written ? "written" : "unchanged"}`);
    if (blocked.length > 0) {
      out(`${blocked.length} stamp(s) computed, not written; apply these lines by hand with Edit:`);
      for (const b of blocked) {
        out("");
        out(`not written: ${b.path}`);
        out(`reason: ${b.reason}`);
        out(b.heading);
        for (const l of b.lines) out(l);
      }
    }
  }
  for (const f of failed) process.stderr.write(`code-graph skills: ${f.path}: ${f.error}\n`);
  if (failed.length > 0) process.exit(1);
  if (blocked.length > 0 && !opts.print) process.exit(EXIT_STAMP_NOT_WRITTEN);
}

export function registerSkillsCommands(program: Command): void {
  const skills = program
    .command("skills")
    .description("concept skills: versioned SKILL.md markers and repo-level state (no graph needed)");

  const rootOption = "--root <dir>";
  const rootHelp = "project to act on (default: $CLAUDE_PROJECT_DIR, then the nearest scribe.config.json, then cwd)";

  skills
    .command("list")
    .description("every concept skill in the tree, from every nested .claude/skills")
    .option("--json", "one line of machine-readable output")
    .option(rootOption, rootHelp)
    .action(async (opts: RootOpts & { json?: boolean }) => {
      const projectRoot = resolveProjectRoot(opts.root);
      const rows = (await discoverConceptSkills(projectRoot)).map((s) => ({
        id: s.id,
        path: s.skillPath,
        version: s.version,
        lastUpdate: s.lastUpdate,
        subConcepts: s.subConcepts.length,
        agentNotes: s.agentNotes.length,
      }));
      if (opts.json) return json({ count: rows.length, skills: rows });
      if (rows.length === 0) return out("No concept skills found.");
      out(`${rows.length} concept skill(s):`);
      for (const r of rows) {
        const sha = r.lastUpdate ? r.lastUpdate.slice(0, 8) : "unstamped";
        out(`  ${r.id}  v${r.version}  @${sha}  ${r.subConcepts} sub-concept(s), ${r.agentNotes} agent note(s)`);
        out(`    ${r.path}`);
      }
    });

  skills
    .command("state")
    .description('the repo-level list record ({"present": false} when no list exists yet)')
    .option(rootOption, rootHelp)
    .action((opts: RootOpts) => {
      const state = readConceptSkillsState(resolveProjectRoot(opts.root));
      json(state ? { present: true, ...state } : { present: false });
    });

  skills
    .command("stamp [skills...]")
    .description(
      "stamp skill markers (id, directory or SKILL.md path; several in one call share --bump/--sha, and a " +
        "blocked write does not stop the rest); with no skill, stamp the repo-level `skills` block of scribe.config.json"
    )
    .option("--bump <kind>", "minor | major | initial")
    .option("--sha <sha>", "commit to record (default: HEAD); one git cannot resolve refuses the stamp (exit 16)")
    .option("--print", "compute and print the lines to set without writing the SKILL.md (exit 0)")
    .option("--json", "with a blocked write, --print or several skills: machine-readable output")
    .option(
      "--reviewed",
      "silence the blind-stamp warning: only after reading the SKILL.md against the changed mapped files"
    )
    .option(
      "--in-worktree",
      "stamp in a linked git worktree too (by default an existing stamp is left for the main checkout)"
    )
    .option(rootOption, rootHelp)
    .action(async (targetsArg: string[] | undefined, opts: StampOpts) => {
      let targets = targetsArg ?? [];
      const projectRoot = resolveProjectRoot(opts.root, process.env, "create");
      const lastUpdate = stampCommit(projectRoot, opts.sha);
      // A stamp made on a branch conflicts with the next one: in a linked worktree only a first stamp is written.
      const leaveStamps = !opts.inWorktree && !!checkoutOf(projectRoot)?.linked;

      if (targets.length === 0) {
        const current = readConceptSkillsState(projectRoot);
        if (leaveStamps && (current?.version || current?.last_update)) {
          return reportNotStamped(["the repo-level record"], opts.json, false);
        }
        // No version yet: the first stamp is `initial`. An existing one is never reset implicitly;
        // create (initial), update (minor) and deepen (major) differ, so the caller must say which.
        if (!opts.bump && current?.version) {
          die(
            `stamp needs --bump minor|major (current repo-level version is ${current.version}); ` +
              "use --bump initial to reset it to 1.0 deliberately"
          );
        }
        const version = nextVersion(current?.version, opts.bump ?? "initial");
        if (!version) die("stamp needs --bump minor|major|initial");
        let written: boolean;
        try {
          written = writeConceptSkillsState(projectRoot, { version, last_update: lastUpdate });
        } catch (err) {
          die((err as Error).message);
        }
        return json({ written, version, last_update: lastUpdate, path: configPath(projectRoot) });
      }

      if (leaveStamps) {
        const skip = await alreadyStamped(projectRoot, targets);
        if (skip.size > 0) {
          targets = targets.filter((t) => !skip.has(t));
          reportNotStamped([...skip], opts.json, targets.length > 0);
          if (targets.length === 0) return;
        }
      }

      if (targets.length > 1) return stampBatch(projectRoot, targets, { ...opts, lastUpdate });
      const target = targets[0];

      let one: PlannedStamp;
      try {
        one = await planSkillStamp(projectRoot, target, { bump: opts.bump, lastUpdate, reviewed: opts.reviewed });
      } catch (err) {
        die((err as Error).message);
      }
      const { skillPath, version, plan, warning, untracked } = one;
      if (warning) printBlindStampWarning(skillPath, warning);
      else if (untracked && !opts.reviewed) printUntrackedNote(skillPath);
      const warn = warning ? { warning } : {};
      // Reports a stamp that was computed but not written: the lines to apply by hand with Edit.
      const report = (reason: string, exitCode: number): never => {
        const blocked = { reason, lines: plan.lines };
        if (opts.json) json({ stamped: skillPath, version, lastUpdate, written: false, blocked, ...warn });
        else {
          out(`stamp computed, not written: ${skillPath}`);
          out(`reason: ${reason}`);
          out(applyByHandHeading(plan));
          for (const l of plan.lines) out(l);
        }
        process.exit(exitCode);
      };
      if (opts.print) return report("--print: write skipped", 0);
      let written = false;
      try {
        written = writeStamp(skillPath, plan);
      } catch (err) {
        if (isWriteBlocked(err)) {
          // A local install excludes the declared SKILL.md even when the stamp is blocked (the hand-applied marker follows).
          await refreshLocalExclude(projectRoot);
          return report(err.message, EXIT_STAMP_NOT_WRITTEN);
        }
        die((err as Error).message);
      }
      await refreshLocalExclude(projectRoot);
      json({ stamped: skillPath, version, lastUpdate, written, ...warn });
    });

  skills
    .command("cleaned <skill>")
    .description(
      "record a concept skill's current size as its size after a cleanup (metadata cleaned-size, cleaned-sub-size); " +
        "version and last-update are untouched"
    )
    .option(rootOption, rootHelp)
    .action(async (target: string, opts: RootOpts) => {
      const projectRoot = resolveProjectRoot(opts.root);
      const skill = await findMarkedSkill(projectRoot, target);
      if (!skill) die(`no concept skill "${target}" found under ${projectRoot}`);
      let plan: MetadataPlan;
      try {
        plan = planCleanedSize(skill.skillPath);
        if (plan.changed) writeFileSync(skill.skillPath, plan.content);
      } catch (err) {
        if (!isWriteBlocked(err)) die((err as Error).message);
        out(`size computed, not written: ${skill.skillPath}`);
        out(`reason: ${err.message}`);
        out("set exactly these lines in its metadata block:");
        for (const l of plan!.lines) out(l);
        process.exit(EXIT_STAMP_NOT_WRITTEN);
      }
      json({ recorded: skill.skillPath, written: plan.changed });
    });

  skills
    .command("check")
    .description(
      "concepts without a SKILL.md, path mismatches, unmarked skills, docs-only skills, stamps whose " +
        `last-update names no commit, and as warnings: descriptions over ${MAX_DESCRIPTION_LENGTH} characters ` +
        "and skills due for a cleanup"
    )
    .option("--json", "machine-readable output")
    .option("--strict", "exit 1 when a concept is missing its skill, has a path mismatch or a bad stamp")
    .option(rootOption, rootHelp)
    .action(async (opts: RootOpts & { json?: boolean; strict?: boolean }) => {
      const report = await checkConceptSkills(resolveProjectRoot(opts.root));
      if (opts.json) json(report);
      else {
        out(report.ok ? "concept skills: ok" : "concept skills: problems found");
        for (const m of report.missing) {
          out(`  missing   ${m.concept}${m.declared ? ` (declared ${m.declared} does not exist)` : ""}`);
        }
        for (const m of report.mismatches) {
          out(`  mismatch  ${m.concept}: declared ${m.declared}, marked skill found at ${m.found}`);
        }
        for (const u of report.unmarked) out(`  unmarked  ${u.concept}: ${u.path} has no concept-skill marker`);
        for (const b of report.badStamps) {
          const what = b.reason === "empty" ? "is empty" : "does not resolve to a commit";
          const key = b.concept === null ? "the repo-level skills.last_update" : "its last-update";
          out(`  bad-stamp ${b.concept ?? "(repo-level)"}: ${b.path}: ${key} ${what} (${b.reason})`);
        }
        for (const d of report.docsOnly) {
          out(`  docs-only ${d.id}: ${d.path} is not in scribe.config.json, so no unattended run updates or cleans it`);
        }
        for (const o of report.oversized) {
          out(`  oversized ${o.concept}: ${o.path}: ${o.parts.map(describeOversized).join("; ")} (warning)`);
        }
        for (const l of report.longDescriptions) {
          out(
            `  long-description ${l.concept}: ${l.path}: description is ${l.length} characters, ` +
              `over ${MAX_DESCRIPTION_LENGTH} (warning)`
          );
        }
      }
      if (opts.strict && !report.ok) process.exit(1);
    });

  skills
    .command("status [skill]")
    .description(
      "git freshness per concept: version, last-update, commits since last-update over its globs " +
        "that did not update its SKILL.md; " +
        "with a skill (id, directory or SKILL.md path) only that concept, naming each changed file and its commit count"
    )
    .option("--json", "machine-readable output")
    .option("--summary", "compact JSON: id, version, last-update, commits/files since, graph counts (implies --json)")
    .option(rootOption, rootHelp)
    .action(async (target: string | undefined, opts: RootOpts & { json?: boolean; summary?: boolean }) => {
      const projectRoot = resolveProjectRoot(opts.root);
      const report = await conceptSkillsStatus(projectRoot);
      let unchangedFiles: string[] | null = null;
      if (target) {
        const skillPath =
          (await findConceptSkill(projectRoot, target))?.skillPath ?? (await resolveSkillPath(projectRoot, target));
        const one = findConceptStatus(projectRoot, report, skillPath, target);
        if (!one) die(`no skill or concept "${target}" found under ${projectRoot}`);
        report.concepts = [one];
        const changed = new Set([...one.filesChanged, ...(one.filesCovered ?? [])]);
        unchangedFiles = mappedFiles(projectRoot, one.globs).filter((f) => !changed.has(f));
      }
      // Layer 1 stays graph-free: the store is only touched (lazily) when its file exists, and any
      // failure to read it leaves the git-only report untouched.
      try {
        const { existsSync } = await import("node:fs");
        const { dbPathFor, tryLoadConfig } = await import("../config.js");
        const config = tryLoadConfig(projectRoot);
        const dbFile = config ? dbPathFor(config) : null;
        if (config) {
          const { astReadPath } = await import("../scribe/ast-path.js");
          for (const c of report.concepts) {
            if (c.concept && !existsSync(astReadPath(config.configRoot, c.concept))) c.notBuilt = true;
          }
        }
        if (config && dbFile && existsSync(dbFile)) {
          const { graphFreshness } = await import("../scribe/freshness.js");
          const fresh = graphFreshness(
            projectRoot,
            report.concepts.flatMap((c) => (c.concept ? [c.concept] : []))
          );
          for (const c of report.concepts) if (c.concept && fresh?.[c.concept]) c.graph = fresh[c.concept];
        }
      } catch {
        // git-only output
      }
      if (opts.summary) return json(summarizeStatus(report));
      if (opts.json) {
        if (unchangedFiles)
          return json({ ...report, concepts: [{ ...report.concepts[0], filesUnchanged: unchangedFiles }] });
        return json(report);
      }
      if (report.list) {
        const n = report.list.unknownFreshness ? "unknown freshness" : (report.list.commitsSince ?? report.list.reason);
        out(`list v${report.list.version} @${report.list.lastUpdate.slice(0, 8)}  ${n} commit(s) since`);
      } else out("list: not created yet");
      for (const c of report.concepts) {
        const name = c.concept ?? `${c.skill} (docs-only)`;
        const v = c.version ? `v${c.version}` : "no skill";
        const since = c.unknownFreshness
          ? "unknown freshness"
          : c.commitsSince === null
            ? c.reason
            : `${c.commitsSince} commit(s), ${c.filesChanged.length} file(s)`;
        let g = c.graph ? `  graph: ${c.graph.changed} changed, ${c.graph.stale} stale` : "";
        if (c.notBuilt && c.concept)
          g = `  graph: not built (run code-graph extract ${c.concept}, then apply ${c.concept})`;
        const u = c.unextracted && (c.unextracted.files.length > 0 ? `  ${formatUnextracted(c.unextracted)}` : "");
        out(
          `  ${name}  ${v}  ${since}${g}${u ?? ""}${c.path ? `  ${relative(process.cwd(), join(projectRoot, c.path))}` : ""}`
        );
        if (c.skillUntracked) out(`    note: ${UNTRACKED_NOTE}`);
        const counts = c.filesChangedCounts ?? [];
        const show = unchangedFiles ? counts : counts.slice(0, MAX_LISTED_FILES);
        // A file edited since the last extract is listed in the unextracted section, not as plain "unchanged".
        const unextractedPaths = new Set((c.unextracted?.files ?? []).map((f) => f.path));
        const unchanged = unchangedFiles?.filter((f) => !unextractedPaths.has(f)) ?? null;
        // Only in the one-skill view: files changed by commits that also updated the SKILL.md.
        const covered = unchangedFiles ? (c.filesCovered ?? []) : [];
        if (c.lastUpdate && (show.length > 0 || covered.length > 0 || (unchanged && unchanged.length > 0))) {
          out(`    since stamp ${c.lastUpdate.slice(0, 8)} (git):`);
        }
        for (const f of show) out(`    changed  ${f.path}  (${f.commits} commit${f.commits === 1 ? "" : "s"})`);
        if (show.length < counts.length) out(`    +${counts.length - show.length} more changed file(s)`);
        for (const f of covered.slice(0, MAX_LISTED_FILES)) out(`    covered  ${f}  (changed with the SKILL.md)`);
        if (covered.length > MAX_LISTED_FILES) out(`    +${covered.length - MAX_LISTED_FILES} more covered file(s)`);
        if (unchanged) {
          for (const f of unchanged.slice(0, MAX_LISTED_FILES)) out(`    unchanged  ${f}`);
          if (unchanged.length > MAX_LISTED_FILES) {
            out(`    +${unchanged.length - MAX_LISTED_FILES} more unchanged file(s)`);
          }
        }
        const ux = c.unextracted?.files ?? [];
        if (ux.length > 0) {
          out("    unextracted (working tree vs last extract):");
          for (const f of ux.slice(0, MAX_LISTED_FILES)) out(`      ${f.kind.padEnd(7)}  ${f.path}`);
          if (ux.length > MAX_LISTED_FILES) out(`      +${ux.length - MAX_LISTED_FILES} more unextracted file(s)`);
        }
      }
    });

  skills
    .command("agents")
    .description("the agents list (JSON array) agent notes may be written for")
    .option(rootOption, rootHelp)
    .action((opts: RootOpts) => json(readAgentsList(resolveProjectRoot(opts.root))));

  skills
    .command("agents-discover")
    .description("the agents the project has: .claude/agents plus maestro.json agents_available (read-only)")
    .option(rootOption, rootHelp)
    .action((opts: RootOpts) => json(discoverProjectAgents(resolveProjectRoot(opts.root))));

  skills
    .command("agents-set [names...]")
    .description("replace the agents list in the skills block (no names empties it)")
    .option(rootOption, rootHelp)
    .action((names: string[] | undefined, opts: RootOpts) => {
      const projectRoot = resolveProjectRoot(opts.root, process.env, "create");
      let written: boolean;
      try {
        written = writeAgentsList(projectRoot, names ?? []);
      } catch (err) {
        die((err as Error).message);
      }
      json({ written, agents: readAgentsList(projectRoot) });
    });

  skills
    .command("install-mode [mode]")
    .description(
      "the recorded install mode (local | shared; shared is the default): with a mode, record it " +
        "(local also writes the .git/info/exclude lines); a local install commits nothing"
    )
    .option(rootOption, rootHelp)
    .action(async (mode: string | undefined, opts: RootOpts) => {
      const projectRoot = resolveProjectRoot(opts.root, process.env, "create");
      if (mode === undefined) return json({ mode: readInstallMode(projectRoot), record: INSTALL_MODE_FILE });
      if (mode !== "local" && mode !== "shared") die(`install mode must be local or shared, not "${mode}"`);
      try {
        writeInstallMode(projectRoot, mode);
      } catch (err) {
        die((err as Error).message);
      }
      const excluded = mode === "local" ? await refreshLocalExclude(projectRoot) : [];
      json({ mode, ...(mode === "local" ? { excluded: readExcludeBlock(projectRoot).length, added: excluded } : {}) });
    });

  skills
    .command("local-exclude")
    .description(
      "local install: add the missing code-graph lines to .git/info/exclude (default), list them (--show) " +
        "or remove them (--remove, only code-graph's own block)"
    )
    .option("--show", "list the lines without changing anything")
    .option("--remove", "remove code-graph's block from .git/info/exclude")
    .option(rootOption, rootHelp)
    .action(async (opts: RootOpts & { show?: boolean; remove?: boolean }) => {
      const projectRoot = resolveProjectRoot(opts.root);
      if (opts.show) return json({ mode: readInstallMode(projectRoot), lines: readExcludeBlock(projectRoot) });
      if (opts.remove) return json({ removed: removeExcludeBlock(projectRoot) });
      if (readInstallMode(projectRoot) !== "local")
        die("this project is not a local install (skills install-mode local)");
      json({ added: await refreshLocalExclude(projectRoot), lines: readExcludeBlock(projectRoot) });
    });
}
