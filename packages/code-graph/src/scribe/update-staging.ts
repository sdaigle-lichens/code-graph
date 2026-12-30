// The hook-started update run cannot write concept skills itself: inside a headless `claude -p` the
// sandbox (and Claude Code's own protection of `.claude/`) refuses writes under the project's
// `.claude/skills`, whatever the permission mode. So the session writes each revised or created
// SKILL.md and `sub-concepts/*.md` to a staging directory next to graph.db and lists every in-scope concept in a manifest;
// after `claude` exits, the detached runner (a plain node process, outside that sandbox) installs the
// staged files, stamps them, re-applies their docs and advances the repo-level record only when every
// concept succeeded. Anything less is reported as an incomplete run and the record is left alone, so
// a stale concept stays visibly stale.
//
// No store, ts-morph or typescript here: the store work runs through the bundled CLI as a child process.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import type { ScribeConfig } from "../config.js";
import { removeTree } from "../remove-tree.js";
import {
  findConceptSkill,
  isWriteBlocked,
  resolveConceptSkillPath,
  resolveSkillPath,
  SUB_CONCEPTS_DIR,
} from "../skills/concept-skills.js";
import { BASELINE_FILE, keepAsideCopy } from "./state-ignore.js";
import { astWritePath } from "./ast-path.js";
import { newLinkProblems, readSubFiles, subFilesIn } from "./staged-skill.js";

/** Next to graph.db; reset before each hook-started run. */
export const STAGING_DIR = "update-staging";
export const STAGING_MANIFEST = "manifest.json";

export type StagedAction = "revised" | "created" | "stamp-only" | "untouched" | "failed";
export type StagedConcept = {
  id: string;
  action: StagedAction;
  reason?: string;
  /** `sub-concepts/` file names the session found obsolete: reported for a person to remove, never deleted. */
  obsolete?: string[];
};

const ACTIONS: ReadonlySet<string> = new Set(["revised", "created", "stamp-only", "untouched", "failed"]);

function readOrNull(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** Puts a generated `.ast.json` back as it was; one that cannot be written is left, the run already failed. */
function restoreAst(path: string, bytes: Buffer | null): void {
  try {
    if (bytes) writeFileSync(path, bytes);
    else rmSync(path, { force: true });
  } catch {
    // reported by the extract or the SKILL.md restore that met the same refusal
  }
}

export function stagingDirFor(stateDir: string): string {
  return join(stateDir, STAGING_DIR);
}

/** Empties the staging directory so files from an earlier run are never installed. */
export function resetStaging(dir: string): void {
  removeStaging(dir);
  mkdirSync(dir, { recursive: true });
}

/** Removes the staging directory and the record of the SKILL.md files its drafts were written against. */
export function removeStaging(dir: string): void {
  rmSync(baselinePathFor(dir), { force: true });
  removeTree(dir);
}

/** The manifest's entries; null when it is missing or not `{ concepts: [{ id, action }] }`. */
export function readStagingManifest(dir: string): StagedConcept[] | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, STAGING_MANIFEST), "utf-8")) as { concepts?: unknown };
    if (!Array.isArray(raw.concepts)) return null;
    const out: StagedConcept[] = [];
    for (const e of raw.concepts as { id?: unknown; action?: unknown; reason?: unknown; obsolete?: unknown }[]) {
      if (typeof e?.id !== "string" || typeof e.action !== "string" || !ACTIONS.has(e.action)) return null;
      // By file name, however the session wrote the path; a malformed list drops nothing else.
      const obsolete = Array.isArray(e.obsolete)
        ? e.obsolete.filter((n): n is string => typeof n === "string").map((n) => basename(n))
        : [];
      out.push({
        id: e.id,
        action: e.action as StagedAction,
        ...(typeof e.reason === "string" ? { reason: e.reason } : {}),
        ...(obsolete.length > 0 ? { obsolete } : {}),
      });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Where the record of each SKILL.md a staged draft would replace is kept: next to the staging directory,
 * not inside it, because the headless session may edit anything in there.
 */
export function baselinePathFor(stagingDir: string): string {
  return join(dirname(stagingDir), BASELINE_FILE);
}

/**
 * Per concept: the skill path (relative to the root) and its sha256, null when the file did not exist; and
 * the sha256 of each `sub-concepts/` file that existed, by name ("" when it could not be read).
 */
type Baseline = { path: string; sha256: string | null; subs?: Record<string, string> };
export type StagedBaselines = Record<string, Baseline>;

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function readIfPresent(path: string): Buffer | null {
  try {
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** The record's well-formed entries; `why` when the file is missing or is not a JSON object. */
function readStagedBaselines(stagingDir: string): { entries: StagedBaselines; why: string | null } {
  const path = baselinePathFor(stagingDir);
  const entries: StagedBaselines = {};
  try {
    const raw = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { entries, why: `${path} is not a record` };
    for (const [id, e] of Object.entries(raw as Record<string, Partial<Baseline> | null>)) {
      if (typeof e?.path !== "string" || (typeof e.sha256 !== "string" && e.sha256 !== null)) continue;
      const subs = Object.entries(e.subs ?? {}).filter(([, hash]) => typeof hash === "string");
      entries[id] = { path: e.path, sha256: e.sha256, ...(subs.length > 0 ? { subs: Object.fromEntries(subs) } : {}) };
    }
    return { entries, why: null };
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    return { entries, why: `${path} is ${missing ? "missing" : "unreadable or not JSON"}` };
  }
}

/** Replaces whatever is at the record's path; returns why it could not, or null. Never throws. */
export function writeStagedBaselines(stagingDir: string, baselines: StagedBaselines): string | null {
  const path = baselinePathFor(stagingDir);
  try {
    rmSync(path, { recursive: true, force: true });
    writeFileSync(path, JSON.stringify(baselines, null, 2) + "\n");
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * The record's entries for the declared concepts `wanted` accepts, from the SKILL.md files as they are
 * now. A concept whose skill path cannot be resolved, or whose existing SKILL.md cannot be read, gets no
 * entry (its check is then reported as skipped). Never reads the record; never throws.
 */
export async function snapshotBaselines(
  config: ScribeConfig,
  wanted: (id: string) => boolean = () => true
): Promise<StagedBaselines> {
  const root = config.configRoot;
  const baselines: StagedBaselines = {};
  for (const [id, concept] of Object.entries(config.concepts)) {
    if (!wanted(id)) continue;
    try {
      const rel = await resolveConceptSkillPath(root, id, concept.skill, config.skillsDir);
      if (!rel) continue;
      let hash: string | null = null;
      try {
        hash = sha256(readFileSync(resolve(root, rel)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") continue;
      }
      const skillDir = dirname(resolve(root, rel));
      const subs = Object.fromEntries(
        subFilesIn(skillDir).map((name) => {
          const bytes = readIfPresent(join(skillDir, SUB_CONCEPTS_DIR, name));
          return [name, bytes ? sha256(bytes) : ""];
        })
      );
      baselines[id] = { path: rel, sha256: hash, ...(Object.keys(subs).length > 0 ? { subs } : {}) };
    } catch {
      // unresolvable: the install reports it
    }
  }
  return baselines;
}

/** The record's entry for `id`; null when there is none about the skill path `rel` (nothing to compare with). */
function baselineFor(entries: StagedBaselines, id: string, rel: string): Baseline | null {
  const entry = entries[id];
  return entry?.path === rel ? entry : null;
}

/**
 * Whether writing `draft` over `target` would lose a change made since its hash `was` was recorded (null: it
 * did not exist then): the file exists and holds neither the draft nor the recorded bytes.
 */
function wouldLoseChange(target: string, draft: Buffer, was: string | null): boolean {
  const current = readIfPresent(target);
  return current !== null && !current.equals(draft) && sha256(current) !== was;
}

/** One file of a staged set: where it is staged and where it goes (`rel` is relative to the root). */
type StagedFile = { rel: string; source: string; content: Buffer; sub: string | null };

/** The staged SKILL.md (when there is one) and `sub-concepts/*.md` of a concept whose skill path is `rel`. */
function stagedSet(stagingDir: string, id: string, rel: string): StagedFile[] {
  const dir = join(stagingDir, id);
  const file = (source: string, dest: string, sub: string | null): StagedFile => ({
    rel: dest,
    source,
    content: readFileSync(source),
    sub,
  });
  const skill = join(dir, "SKILL.md");
  return [
    ...(existsSync(skill) ? [file(skill, rel, null)] : []),
    ...subFilesIn(dir).map((name) =>
      file(join(dir, SUB_CONCEPTS_DIR, name), posix.join(posix.dirname(rel), SUB_CONCEPTS_DIR, name), name)
    ),
  ];
}

/** Whether a concept has anything staged. */
const hasStaged = (stagingDir: string, id: string): boolean =>
  existsSync(join(stagingDir, id, "SKILL.md")) || subFilesIn(join(stagingDir, id)).length > 0;

/** The recorded hash of the file a staged one would replace; null when it did not exist. */
const recordedHash = (baseline: Baseline, file: StagedFile): string | null =>
  file.sub === null ? baseline.sha256 : (baseline.subs?.[file.sub] ?? null);

/**
 * Why a staged set may not replace the skill at `target`, or null: it would empty a sub-concept file, or it
 * adds a link problem the skill did not have.
 */
function stagedSetProblem(target: string, files: StagedFile[]): { step: "revise" | "links"; why: string } | null {
  const empty = files.find((f) => f.sub !== null && f.content.toString("utf-8").trim() === "");
  if (empty) {
    return {
      step: "revise",
      why: `the staged sub-concepts/${empty.sub} is empty (an update run never deletes a sub-concept file)`,
    };
  }
  const skillDir = dirname(target);
  const before = { skill: readIfPresent(target)?.toString("utf-8") ?? "", subs: readSubFiles(skillDir) };
  const after = { skill: before.skill, subs: new Map(before.subs) };
  for (const f of files) {
    if (f.sub === null) after.skill = f.content.toString("utf-8");
    else after.subs.set(f.sub, f.content.toString("utf-8"));
  }
  const problems = newLinkProblems(before, after, basename(skillDir));
  return problems.length > 0 ? { step: "links", why: `the staged set was refused: ${problems.join("; ")}` } : null;
}

/** A file as it was before the run wrote it; null when it did not exist. */
type Prior = { rel: string; bytes: Buffer | null };

/** Puts one file back; one that already is as it was is not written. */
function putBackFile(dest: string, bytes: Buffer | null): void {
  const current = readIfPresent(dest);
  if (bytes) {
    if (!current?.equals(bytes)) writeFileSync(dest, bytes);
    return;
  }
  rmSync(dest, { force: true });
  const dir = dirname(dest);
  // A sub-concepts directory the removed file was alone in goes too.
  if (basename(dir) === SUB_CONCEPTS_DIR && existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
}

/** `text` with each bare `code-graph <subcommand>` a child CLI printed replaced by the run's `command`. */
function withCommand(text: string, command: string): string {
  return text.replace(/(?<![\w./-])code-graph(?= (?:apply|bootstrap|deps|enrich|extract|reindex)\b)/g, () => command);
}

/** Runs the bundled CLI with `args` (after `--root <root>`). */
export type CliRun = (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export function nodeCli(cliScript: string, root: string): CliRun {
  return (args) =>
    new Promise((done) => {
      let stdout = "";
      let stderr = "";
      const child = spawn(process.execPath, [cliScript, "--root", root, ...args], {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", (err) => done({ code: null, stdout, stderr: stderr + err.message }));
      child.on("close", (code) => done({ code, stdout, stderr }));
    });
}

/** A write the runner was refused (EPERM, EROFS or EACCES) and the path it was refused on. */
export type RefusedWrite = { code: string; path: string };

export type InstallResult = {
  /** Every in-scope concept succeeded and the repo-level record was advanced. */
  complete: boolean;
  /** The report section (markdown lines). */
  lines: string[];
  /** The concepts the install wrote to (installed, stamped or both). */
  concepts?: string[];
  /** Writes refused by the filesystem: the runner was sandboxed (or the tree is read-only). */
  refused?: RefusedWrite[];
  /** The concepts an incomplete run left to finish, for the report's "To finish" section. */
  unfinished?: UnfinishedConcept[];
  /** scribe.config.json still holds something of a concept left to finish: it must not be committed. */
  configStuck?: boolean;
  /** The concepts the run finished (installed, or removed by the session), which are all it may commit. */
  finished?: string[];
  /** The `sub-concepts/` files installed for finished concepts (absolute): the commit names them. */
  extraFiles?: string[];
};

/**
 * What is left to do for a concept an incomplete run did not finish: `revise` (no revision to trust),
 * `links` (the staged set adds a broken sub-concept link), `install` (the staged revision still has to be put in place), `stamp` (the SKILL.md is in place: it could
 * not be put back), `reviewed` (its prose already holds or moved with the code: only the stamp is missing), `refresh` (it
 * is stamped: only extract and apply are missing).
 */
export type UnfinishedStep = "revise" | "links" | "install" | "stamp" | "reviewed" | "refresh";
export type UnfinishedConcept = { id: string; why: string; step: UnfinishedStep };

/** The report line for a refused write. */
export const SANDBOXED_RUNNER =
  "sandboxed: the hook runner was sandboxed (a write was refused with EPERM, EROFS or EACCES), so the run is incomplete; " +
  "run the update from a terminal or a session whose writes are allowed";

const lastLine = (s: string) => s.trim().split("\n").slice(-1)[0] ?? "";

/** Node's errno message shape: `EACCES: permission denied, open '/path'` (code, then the path in quotes). */
const REFUSED_RE = /\b(EPERM|EROFS|EACCES)\b[^'\n]*'([^'\n]+)'/;

/** The first refused write named in a CLI's output, or null. */
export function refusedWriteIn(text: string): RefusedWrite | null {
  const m = REFUSED_RE.exec(text);
  return m ? { code: m[1] as string, path: m[2] as string } : null;
}

/**
 * Installs what the session staged. `inScope` are the concepts the run was started for; each must be in
 * the manifest. A `revised`/`created` concept's set is its staged SKILL.md and `sub-concepts/*.md`
 * (a revision may be sub-concepts only). A set with a target that changed since `baselines` was taken is
 * not installed: the concept is left to finish (`install`); one without an entry is installed and noted as
 * unchecked. A set that adds a broken sub-concept link is refused too. No file is ever deleted.
 * Installs `revised`/`created` sets, stamps them (`--bump minor` / `--bump initial`) and
 * the `stamp-only` ones (`--reviewed`), runs extract + apply on the installed ones when a store exists
 * (when either fails, each installed file is restored as it was, stamp included), then advances the repo-level record (`skills stamp --bump minor`) only when nothing failed. The
 * staging directory is removed on success and kept otherwise. A concept left to finish keeps nothing in
 * the project: its SKILL.md, .ast.json and scribe.config.json entry are put back, its draft stays staged.
 */
export async function installStaged(o: {
  config: ScribeConfig;
  stagingDir: string;
  dbPath: string;
  inScope: string[];
  cli: CliRun;
  /** The runner's in-memory stale-draft record (not re-read from disk, where writing it may have failed). */
  baselines: StagedBaselines;
  /** The run's code-graph command (`unattendedCommand`), named in failure details instead of `code-graph`. */
  command: string;
  /** scribe.config.json as the run found it and the concepts it declared; a concept the run created is rolled back when the run fails. */
  configBefore?: { text: string; concepts: string[] };
  /** Concepts the runner stamps itself (their SKILL.md moved with the code), with the commits that justified it. */
  selfStamped?: { id: string; commits: { sha: string; subject: string }[] }[];
  /** No session ran (every behind concept was self-stamped): no manifest is expected. */
  noSession?: boolean;
  /** Leave the staging directory alone: a run that never wrote to it keeps an earlier run's drafts. */
  keepStaging?: boolean;
}): Promise<InstallResult> {
  const root = o.config.configRoot;
  const problems: string[] = [];
  const notes: string[] = [];
  const refused: RefusedWrite[] = [];
  const unfinished = new Map<string, UnfinishedConcept>();
  /** Marks a concept as left to finish; the first reason given for it stays. */
  const leave = (id: string, step: UnfinishedStep, why: string) => {
    if (!unfinished.has(id)) unfinished.set(id, { id, step, why });
  };
  /** A problem with one concept: reported, and the concept is left to finish. */
  const failConcept = (id: string, step: UnfinishedStep, why: string) => {
    problems.push(`${id}: ${why}`);
    leave(id, step, why);
  };
  const manifest = o.noSession ? [] : readStagingManifest(o.stagingDir);
  if (!manifest) {
    const why = `no valid ${STAGING_MANIFEST} in the staging directory: nothing was installed`;
    problems.push(why);
    for (const c of o.inScope) leave(c, "revise", why);
  }
  const entries = manifest ?? [];
  const listed = new Set(entries.map((e) => e.id));
  for (const c of o.inScope) if (manifest && !listed.has(c)) failConcept(c, "revise", "missing from the manifest");

  const revised: string[] = [];
  const created: string[] = [];
  const stampOnly: string[] = [];
  // The bytes each written file had before the install (null: it did not exist), the SKILL.md first, restored
  // when the graph refresh fails, so no concept whose extract or apply failed keeps a fresh stamp.
  const before = new Map<string, Prior[]>();
  const obsolete: string[] = [];
  for (const e of entries) {
    const why = e.reason ? `: ${e.reason}` : "";
    if (e.obsolete) {
      const concept = o.config.concepts[e.id];
      const rel = concept ? await resolveConceptSkillPath(root, e.id, concept.skill, o.config.skillsDir) : null;
      const dir = posix.join(rel ? posix.dirname(rel) : e.id, SUB_CONCEPTS_DIR);
      obsolete.push(...e.obsolete.map((name) => `- ${e.id}: \`${posix.join(dir, name)}\``));
    }
    if ((e.action === "stamp-only" || e.action === "untouched") && subFilesIn(join(o.stagingDir, e.id)).length > 0) {
      failConcept(e.id, "revise", `${e.action} in the manifest, but it has staged sub-concepts files`);
      continue;
    }
    if (e.action === "failed") {
      failConcept(e.id, "revise", `the session could not revise it${why}`);
      continue;
    }
    if (e.action === "untouched") {
      notes.push(`${e.id}: untouched${why}`);
      continue;
    }
    if (e.action === "stamp-only") {
      stampOnly.push(e.id);
      notes.push(`${e.id}: stamp-only${why}`);
      continue;
    }
    if (e.action === "created" && !existsSync(join(o.stagingDir, e.id, "SKILL.md"))) {
      failConcept(e.id, "revise", `${e.action} in the manifest but no staged ${e.id}/SKILL.md`);
      continue;
    }
    if (!hasStaged(o.stagingDir, e.id)) {
      failConcept(e.id, "revise", `${e.action} in the manifest but no staged ${e.id}/SKILL.md or sub-concepts file`);
      continue;
    }
    const concept = o.config.concepts[e.id];
    if (!concept) {
      failConcept(e.id, "install", "not a concept in scribe.config.json");
      continue;
    }
    const rel = await resolveConceptSkillPath(root, e.id, concept.skill, o.config.skillsDir);
    if (!rel) {
      failConcept(e.id, "install", `no SKILL.md path (declare concepts.${e.id}.skill)`);
      continue;
    }
    const written: Prior[] = [];
    let writing = rel;
    try {
      const dest = join(root, rel);
      const files = stagedSet(o.stagingDir, e.id, rel);
      const refusal = stagedSetProblem(dest, files);
      if (refusal) {
        failConcept(e.id, refusal.step, refusal.why);
        continue;
      }
      const skillStaged = files.some((f) => f.sub === null);
      const baseline = baselineFor(o.baselines, e.id, rel);
      let edited: string[] = [];
      if (!baseline) {
        notes.push(
          `${e.id}: stale-draft check skipped: no record of ${rel} for ${e.id}; ` +
            `whether it changed during the run is unknown`
        );
      } else {
        edited = files
          .filter((f) => wouldLoseChange(join(root, f.rel), f.content, recordedHash(baseline, f)))
          .map((f) => f.rel);
        // A revision of sub-concepts alone still stamps the SKILL.md, which would take along an edit of it.
        const current = readIfPresent(dest);
        if (!skillStaged && current && sha256(current) !== baseline.sha256) edited.unshift(rel);
      }
      if (edited.length > 0) {
        const one = edited.length === 1;
        failConcept(
          e.id,
          "install",
          `${edited.join(", ")} ${one ? "was" : "were"} edited during the run (${one ? "it differs" : "they differ"} ` +
            `from the record taken for the draft): not overwritten; compare ${one ? "it" : "them"} with the staged ` +
            `draft and carry over by hand what is still missing`
        );
        continue;
      }
      const priors = files.map((f) => ({ rel: f.rel, bytes: readIfPresent(join(root, f.rel)) }));
      // The SKILL.md leads even when it is not staged: the stamp writes it, so a restore must cover it.
      if (!skillStaged) priors.unshift({ rel, bytes: readFileSync(dest) });
      for (const f of files) {
        writing = f.rel;
        const to = join(root, f.rel);
        mkdirSync(dirname(to), { recursive: true });
        written.push(priors.find((p) => p.rel === f.rel) as Prior);
        copyFileSync(f.source, to);
      }
      before.set(e.id, priors);
      (e.action === "created" ? created : revised).push(e.id);
      notes.push(`${e.id}: ${e.action}, installed ${files.map((f) => f.rel).join(", ")}`);
    } catch (err) {
      if (isWriteBlocked(err)) refused.push({ code: err.code ?? "EPERM", path: join(root, writing) });
      for (const p of written) {
        try {
          putBackFile(join(root, p.rel), p.bytes);
        } catch (stuck) {
          problems.push(`${e.id}: could not restore ${p.rel} (a write failed): ${(stuck as Error).message}`);
        }
      }
      failConcept(e.id, "install", `could not write ${writing}: ${(err as Error).message}`);
    }
  }
  // Concepts the runner stamps itself: remember each SKILL.md's bytes so a failed graph refresh puts it back.
  const selfIds: string[] = [];
  const selfLines = new Map<string, string[]>();
  // A stamp-only concept's SKILL.md changes only by its stamp, but its committed .ast.json holds the SKILL.md
  // body and hash: it is extracted and applied after the stamp like every other stamped concept (task 091).
  const stampOnlyIds: string[] = [];
  for (const id of stampOnly) {
    const concept = o.config.concepts[id];
    const rel = concept ? await resolveConceptSkillPath(root, id, concept.skill, o.config.skillsDir) : null;
    if (!rel) continue; // the stamp itself reports it
    try {
      before.set(id, [{ rel, bytes: readFileSync(join(root, rel)) }]);
      stampOnlyIds.push(id);
    } catch {
      // unreadable: the stamp fails and reports it
    }
  }
  for (const s of o.selfStamped ?? []) {
    const concept = o.config.concepts[s.id];
    const rel = concept ? await resolveConceptSkillPath(root, s.id, concept.skill, o.config.skillsDir) : null;
    if (!rel) {
      failConcept(s.id, "reviewed", "no SKILL.md path to stamp without a session");
      continue;
    }
    try {
      before.set(s.id, [{ rel, bytes: readFileSync(join(root, rel)) }]);
    } catch (err) {
      failConcept(s.id, "reviewed", `could not read ${rel}: ${(err as Error).message}`);
      continue;
    }
    selfIds.push(s.id);
    selfLines.set(s.id, [
      `- ${s.id}: ${s.commits.length} commit(s) touched its files and its SKILL.md`,
      ...s.commits.map((c) => `  - ${c.sha} ${c.subject}`),
    ]);
  }

  const restored = new Set<string>();
  const restoreInstalled = (id: string, cause = "the graph refresh failed"): boolean => {
    const priors = before.get(id);
    if (!priors || restored.has(id)) return false;
    restored.add(id);
    const back: string[] = [];
    for (const prior of priors) {
      const dest = join(root, prior.rel);
      try {
        putBackFile(dest, prior.bytes);
        back.push(prior.rel);
      } catch (err) {
        if (isWriteBlocked(err)) refused.push({ code: err.code ?? "EPERM", path: dest });
        problems.push(`${id}: could not restore ${prior.rel} (${cause}): ${(err as Error).message}`);
      }
    }
    if (back.length > 0) {
      notes.push(`${id}: ${back.join(", ")} restored, not stamped (${cause}; the revision is kept in staging)`);
    }
    return back.length === priors.length;
  };
  /** Whether a SKILL.md differs from the bytes remembered before the run touched it. */
  const changedSinceInstall = (id: string) => {
    const prior = before.get(id)?.[0];
    if (!prior?.bytes) return false;
    try {
      return !readFileSync(join(root, prior.rel)).equals(prior.bytes);
    } catch {
      return false;
    }
  };
  const step = async (label: string, args: string[]) => {
    const r = await o.cli(args);
    if (r.code === 0) {
      // The session runs no apply, so what apply could not remap reaches the report from here.
      if (args[0] === "apply") {
        for (const line of `${r.stdout}\n${r.stderr}`.split("\n")) {
          const note = /\bnote: .+$/.exec(line)?.[0];
          if (note && !notes.includes(note)) notes.push(withCommand(note, o.command));
        }
      }
      for (const m of `${r.stdout}\n${r.stderr}`.matchAll(/not stamped: (.+?) \(linked worktree:/g)) {
        for (const name of (m[1] as string).split(", ")) leftToMain.add(name);
      }
      return true;
    }
    // A refused write (stamp exit 9, or an extract/apply/stamp errno) names its path in the output.
    // SQLite reports a refused graph.db write without an errno path.
    const hit =
      refusedWriteIn(r.stderr) ??
      refusedWriteIn(r.stdout) ??
      (/readonly database|SQLITE_READONLY/i.test(r.stderr + r.stdout)
        ? { code: "SQLITE_READONLY", path: o.dbPath }
        : null);
    if (hit) refused.push(hit);
    const detail = hit
      ? `${hit.code} on ${hit.path}`
      : withCommand(lastLine(r.stderr) || lastLine(r.stdout), o.command);
    problems.push(`${label} exited ${r.code ?? "without starting"}: ${detail}`);
    return false;
  };
  // What `skills stamp` left for the main checkout: in a linked worktree it keeps an existing stamp and exits 0.
  // Only a person passes --in-worktree, so the runner reports what stayed unstamped instead.
  const leftToMain = new Set<string>();
  /** The bytes of the SKILL.md `skills stamp <id>` writes (resolved as the CLI does); null when unreadable. */
  const stampTarget = async (id: string): Promise<Buffer | null> => {
    try {
      const path = (await findConceptSkill(root, id))?.skillPath ?? (await resolveSkillPath(root, id));
      return path ? readFileSync(path) : null;
    } catch {
      return null;
    }
  };
  /**
   * One batch stamp. A batch that fails may still have stamped some of its skills: only those whose
   * SKILL.md did not change are left to finish, so no printed command bumps a version twice.
   */
  const stamp = async (ids: string[], flags: string[], left: UnfinishedStep) => {
    if (ids.length === 0) return;
    const label = `skills stamp ${ids.join(" ")}`;
    const was = await Promise.all(ids.map(stampTarget));
    if (await step(label, ["skills", "stamp", ...ids, ...flags])) return;
    for (const [i, id] of ids.entries()) {
      const prior = was[i];
      const now = await stampTarget(id);
      if (prior && now && !prior.equals(now)) continue;
      leave(id, left, `${label} failed`);
    }
  };
  await stamp(revised, ["--bump", "minor"], "stamp");
  await stamp(created, ["--bump", "initial"], "stamp");
  await stamp(stampOnly, ["--bump", "minor", "--reviewed"], "reviewed");
  await stamp(selfIds, ["--bump", "minor", "--reviewed"], "reviewed");
  // A revision that could not be stamped is not left in place: only the staged draft keeps it.
  for (const id of [...revised, ...created]) {
    const left = unfinished.get(id);
    if (left && restoreInstalled(id, "the stamp failed")) unfinished.set(id, { ...left, step: "install" });
  }
  // Every concept stamped above, extracted after its stamp so its .ast.json matches the stamped SKILL.md.
  const installed = [...revised, ...created, ...stampOnlyIds, ...selfIds].filter((id) => !unfinished.has(id));
  if (installed.length > 0 && existsSync(o.dbPath)) {
    const astBefore = new Map(installed.map((id) => [id, readOrNull(astWritePath(root, id))]));
    const refresh = async (ids: string[]) =>
      (await step(`extract ${ids.join(" ")}`, ["extract", ...ids])) &&
      (await step(`apply ${ids.join(" ")}`, ["apply", ...ids, "--approve-unambiguous-renames"]));
    let broken: string[] = [];
    if (!(await refresh(installed))) {
      // One concept can fail the batch: each is tried alone, so the others still finish.
      if (installed.length === 1) broken = installed;
      else for (const id of installed) if (!(await refresh([id]))) broken.push(id);
    }
    // The stamp goes in before extract so the store ingests the stamped SKILL.md. When the refresh fails,
    // each installed SKILL.md is put back as it was (the revision stays in the kept staging directory).
    if (broken.length > 0) {
      for (const id of broken) {
        restoreInstalled(id);
        unfinished.delete(id); // the restore changed what is left: this reason replaces a stamp failure
        // A self-stamped SKILL.md that could not be put back keeps its stamp. (A revision is copied over
        // from staging again, which replaces any stamp.)
        const self = selfIds.includes(id) || stampOnlyIds.includes(id);
        const kept = self && changedSinceInstall(id);
        // The extract described the SKILL.md just put back: its .ast.json goes back with it, not left modified.
        if (!kept) restoreAst(astWritePath(root, id), astBefore.get(id) ?? null);
        leave(id, kept ? "refresh" : self ? "reviewed" : "install", "the graph refresh (extract, apply) failed");
      }
    }
  }

  const complete =
    problems.length === 0 && (await step("skills stamp --bump minor", ["skills", "stamp", "--bump", "minor"]));
  if (complete && !o.keepStaging) {
    try {
      removeStaging(o.stagingDir);
    } catch (err) {
      // Everything is installed and stamped: a leftover directory (reset by the next run) fails nothing.
      notes.push(`the staging directory could not be removed: ${(err as Error).message}`);
    }
  }
  let configStuck = false;
  // A removal is the session's, and finished, only when its manifest names the concept and it did not fail.
  const removed = entries
    .filter((e) => e.action === "untouched" && o.configBefore?.concepts.includes(e.id))
    .map((e) => e.id)
    .filter((id) => !o.config.concepts[id]);
  const finished = [...installed, ...removed].filter((id) => !unfinished.has(id));
  if (!complete && o.configBefore) {
    const back = rollbackDeclarations({
      root,
      stagingDir: o.stagingDir,
      before: o.configBefore.text,
      failed: [...unfinished.keys()],
      finished,
      session: !o.noSession,
    });
    for (const id of back.undeclared) {
      restoreInstalled(id, "the concept is removed again");
      unfinished.delete(id); // the rollback changed what is left: this reason replaces any earlier one
      leave(
        id,
        "install",
        back.error
          ? "created by this run; its SKILL.md was put back, but scribe.config.json could not be rolled back"
          : "created by this run, then removed from scribe.config.json because it was not finished"
      );
    }
    if (back.error) {
      configStuck = true;
      if (isWriteBlocked(back.error)) {
        refused.push({ code: back.error.code ?? "EPERM", path: join(root, "scribe.config.json") });
      }
      problems.push(`could not roll back scribe.config.json: ${back.error.message}`);
    }
    notes.push(...rollbackNotes(back));
  }
  const stampedAlone = [...selfLines].filter(([id]) => !leftToMain.has(id)).flatMap(([, l]) => l);
  const lines = [
    "## Installed by the runner",
    "",
    complete
      ? leftToMain.has("the repo-level record")
        ? "- status: complete"
        : "- status: complete; the repo-level record was advanced"
      : "- status: **incomplete**; the repo-level record was not advanced, and the staging directory was kept",
    ...notes.map((n) => `- ${n}`),
    ...(leftToMain.size > 0
      ? [
          `- linked worktree: not stamped, left for the main checkout to stamp after the merge: ${[...leftToMain].join(", ")}`,
        ]
      : []),
    ...problems.map((p) => `- failed: ${p}`),
    ...refused.map((r) => `- refused: ${r.code} on ${r.path}`),
    ...(refused.length > 0 ? [`- ${SANDBOXED_RUNNER}`] : []),
    ...(obsolete.length > 0
      ? [
          "",
          "## Obsolete sub-concepts",
          "",
          "The session found these obsolete. A run deletes none: remove each, and its links, by hand if you agree.",
          ...obsolete,
        ]
      : []),
    ...(stampedAlone.length > 0
      ? [
          "",
          "## Stamped without a session",
          "",
          "The SKILL.md moved with the code in every commit below.",
          ...stampedAlone,
        ]
      : []),
  ];
  const extraFiles = finished.flatMap((id) => (before.get(id) ?? []).slice(1).map((p) => join(root, p.rel)));
  return {
    complete,
    lines,
    concepts: [...revised, ...created, ...stampOnly, ...selfIds],
    ...(extraFiles.length > 0 ? { extraFiles } : {}),
    ...(refused.length > 0 ? { refused } : {}),
    ...(complete ? { finished } : { unfinished: [...unfinished.values()], finished }),
    ...(configStuck ? { configStuck } : {}),
  };
}

export type DeclarationRollback = {
  /** Concepts the run declared and did not finish. */
  undeclared: string[];
  /** Declared concepts left to finish whose entry the run had changed or removed. */
  reverted: string[];
  /** The repo-level record had been advanced and was put back. */
  record?: boolean;
  /** The whole file was put back (it no longer loaded). */
  whole?: boolean;
  /** Where the file as the run left it was kept, relative to the root. */
  copy?: string;
  /** The file (or its copy) could not be written. */
  error?: NodeJS.ErrnoException;
};

/**
 * Whether the run's session can be shown to have added concept `id`: its manifest names it, or it staged a
 * draft or an extract for it. Anything else may be a person's `add-concept` made while the run was going.
 */
function runAdded(stagingDir: string, manifest: StagedConcept[] | null, id: string): boolean {
  return (
    (manifest?.some((e) => e.id === id) ?? false) ||
    existsSync(join(stagingDir, id)) ||
    existsSync(join(stagingDir, ".ast", `${id}.ast.json`))
  );
}

/** `now` plus the `removed` entries of `was`, each at the place it had before the run. */
function inOldOrder(
  now: Record<string, unknown>,
  was: Record<string, unknown>,
  removed: string[]
): Record<string, unknown> {
  const keys = Object.keys(now);
  const old = Object.keys(was);
  for (const id of old.filter((k) => removed.includes(k))) {
    const after = old
      .slice(0, old.indexOf(id))
      .reverse()
      .find((k) => keys.includes(k));
    keys.splice(after ? keys.indexOf(after) + 1 : 0, 0, id);
  }
  return Object.fromEntries(keys.map((k) => [k, removed.includes(k) ? was[k] : now[k]]));
}

/**
 * Takes the concepts a run did not finish out of scribe.config.json: one the run added (and did not finish)
 * is removed, a `failed` one gets its entry from `before` back, in its old place; every other change stays.
 * With `whole` the file goes back to `before`. The file as the run left it is kept aside first. Never throws.
 */
export function rollbackDeclarations(o: {
  root: string;
  stagingDir: string;
  /** scribe.config.json as the run found it. */
  before: string;
  failed: string[];
  finished: string[];
  /** A session ran, so the staging directory is this run's: without one the run added no concept. */
  session: boolean;
  whole?: boolean;
}): DeclarationRollback {
  const path = join(o.root, "scribe.config.json");
  const out: DeclarationRollback = { undeclared: [], reverted: [] };
  try {
    const left = readFileSync(path, "utf-8");
    if (left === o.before) return out;
    let text = o.before;
    if (o.whole) out.whole = true;
    else {
      const current = JSON.parse(left) as Declared;
      const original = JSON.parse(o.before) as Declared;
      const was = original.concepts ?? {};
      const now = current.concepts ?? {};
      const manifest = o.session ? readStagingManifest(o.stagingDir) : null;
      for (const id of Object.keys(now)) {
        if (Object.hasOwn(was, id) || o.finished.includes(id)) continue;
        if (o.session && runAdded(o.stagingDir, manifest, id)) {
          delete now[id];
          out.undeclared.push(id);
        }
      }
      const removed: string[] = [];
      for (const id of o.failed) {
        if (!Object.hasOwn(was, id) || JSON.stringify(now[id]) === JSON.stringify(was[id])) continue;
        if (Object.hasOwn(now, id)) now[id] = was[id];
        else removed.push(id);
        out.reverted.push(id);
      }
      out.record = putBackRecord(current, original);
      if (out.undeclared.length === 0 && out.reverted.length === 0 && !out.record) return out;
      if (current.concepts || removed.length > 0) current.concepts = inOldOrder(now, was, removed);
      // Byte-identical to the pre-run file when the rollback gives back the same JSON.
      if (JSON.stringify(current) !== JSON.stringify(original)) text = `${JSON.stringify(current, null, 2)}\n`;
    }
    out.copy = keepAsideCopy(o.root, "scribe.config.json", left);
    writeFileSync(path, text);
  } catch (err) {
    out.error = err as NodeJS.ErrnoException;
  }
  return out;
}

/** The report notes for a rollback. */
export function rollbackNotes(back: DeclarationRollback): string[] {
  if (back.error) return [];
  const kept = `the file as the run left it is in ${back.copy}`;
  return [
    ...(back.whole ? [`scribe.config.json: put back as the run found it (it no longer loaded; ${kept})`] : []),
    ...(back.undeclared.length > 0
      ? [`${back.undeclared.join(", ")}: removed from scribe.config.json (not finished; ${kept})`]
      : []),
    ...(back.reverted.length > 0
      ? [`${back.reverted.join(", ")}: its scribe.config.json entry was put back (not finished; ${kept})`]
      : []),
    ...(back.record
      ? [`scribe.config.json: the repo-level record was put back (an incomplete run does not advance it; ${kept})`]
      : []),
  ];
}

type Declared = { concepts?: Record<string, unknown>; skills?: Record<string, unknown> } & Record<string, unknown>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Gives `current` the repo-level record (`skills.version`, `skills.last_update`) of `original` again. */
function putBackRecord(current: Declared, original: Declared): boolean {
  const fields = ["version", "last_update"];
  if (fields.every((f) => same(current.skills?.[f], original.skills?.[f]))) return false;
  if (!original.skills) delete current.skills;
  else current.skills = { ...current.skills, ...Object.fromEntries(fields.map((f) => [f, original.skills?.[f]])) };
  return true;
}

export type DeclarationOwnership = {
  /** Every difference from the pre-run file belongs to a finished concept: it may be committed. */
  commit: boolean;
  /** The differences that belong to none, for the report. */
  unowned: string[];
  /** Finished concepts whose declaration is among the differences: committed only with the file. */
  concerned: string[];
};

/**
 * Whether an incomplete run may commit scribe.config.json: only when all that differs from `before` is the
 * entry of a concept in `finished`. Anything else (another concept, the order, another key) is left alone.
 */
export function declarationOwnership(
  root: string,
  before: string,
  finished: string[],
  /** A complete run advances the repo-level `skills` record itself: that difference is the run's. */
  ownSkillsRecord = false
): DeclarationOwnership {
  try {
    const text = readFileSync(join(root, "scribe.config.json"), "utf-8");
    if (text === before) return { commit: true, unowned: [], concerned: [] };
    const { concepts: now = {}, ...rest } = JSON.parse(text) as Declared;
    const { concepts: was = {}, ...restBefore } = JSON.parse(before) as Declared;
    const unowned = [...new Set([...Object.keys(restBefore), ...Object.keys(rest)])]
      .filter((k) => !(ownSkillsRecord && k === "skills") && !same(rest[k], restBefore[k]))
      .map((k) => `"${k}"`);
    const concerned: string[] = [];
    for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (same(now[id], was[id])) continue;
      if (finished.includes(id)) concerned.push(id);
      else {
        const how = !Object.hasOwn(was, id) ? "added" : !Object.hasOwn(now, id) ? "removed" : "changed";
        unowned.push(`concept ${id} (${how})`);
      }
    }
    const kept = (a: object, b: object) => Object.keys(a).filter((k) => Object.hasOwn(b, k));
    if (!same(kept(was, now), kept(now, was))) unowned.push("the order of the concepts");
    const recordMoved = ownSkillsRecord && !same(rest.skills, restBefore.skills);
    if (unowned.length === 0 && concerned.length === 0 && !recordMoved) unowned.push("its layout");
    return { commit: unowned.length === 0, unowned, concerned: unowned.length === 0 ? [] : concerned };
  } catch (err) {
    return { commit: false, unowned: [`it could not be read (${(err as Error).message})`], concerned: finished };
  }
}

/** The commands that follow an install by hand: the stamp, then extract and apply when a store exists. */
function followUps(command: string, id: string, bump: string, graph: boolean) {
  const refresh = graph ? [`${command} extract ${id}`, `${command} apply ${id}`] : [];
  return { refresh, all: [`${command} skills stamp ${id} --bump ${bump}`, ...refresh] };
}

/** Said after the follow-up commands: a blocked stamp (exit 9) prints the lines instead of writing them. */
const STAMP_BLOCKED = "if the stamp exits 9, set the lines it prints with Edit";

/**
 * The `--bump` of a concept finished by hand, as the runner stamps it: a created concept starts at 1.0
 * (`initial`). The manifest entry says whether the session created it; without one, a missing SKILL.md does.
 */
function handBump(manifest: StagedConcept[] | null, id: string, target: string | null): "initial" | "minor" {
  const entry = manifest?.find((e) => e.id === id);
  const created = entry ? entry.action === "created" : target !== null && !existsSync(target);
  return created ? "initial" : "minor";
}

export type DraftInstall = {
  /** `printed` (`--print`) and `refused` wrote nothing. */
  status: "installed" | "printed" | "refused";
  lines: string[];
};

/**
 * `refresh-skills --install-staged <id>`: writes the concept's staged set (SKILL.md, `sub-concepts/*.md`, or
 * sub-concepts alone) to its skill and names the stamp, extract and apply to run next. All of it or none. When the write is refused (EROFS, EPERM or EACCES: a sandboxed
 * session), or with `print`, nothing is written and the lines say to install each file with the Write tool.
 * Throws when the concept is not declared, has no staged draft or no SKILL.md path, the set adds a broken
 * sub-concept link, a target changed since the draft was staged (also with `print`; the message ends with
 * the same commands, to run after a merge by hand), or the write fails another way. Without a usable record
 * for the concept nothing can be compared: the lines then say the check was skipped.
 */
export async function installStagedDraft(o: {
  config: ScribeConfig;
  stagingDir: string;
  id: string;
  /** The code-graph command as typed in a terminal (`unattendedCommand`: `<node> <script>`). */
  command: string;
  /** A store exists, so finishing the concept includes extract and apply. */
  graph: boolean;
  print: boolean;
}): Promise<DraftInstall> {
  const root = o.config.configRoot;
  const concept = o.config.concepts[o.id];
  if (!concept) throw new Error(`${o.id} is not a concept in scribe.config.json: declare concepts.${o.id} first`);
  const stagedSkill = join(o.stagingDir, o.id, "SKILL.md");
  if (!hasStaged(o.stagingDir, o.id)) throw new Error(`no staged draft for ${o.id}: ${stagedSkill} does not exist`);
  const rel = await resolveConceptSkillPath(root, o.id, concept.skill, o.config.skillsDir);
  if (!rel) throw new Error(`no SKILL.md path for ${o.id} (declare concepts.${o.id}.skill)`);
  const target = resolve(root, rel);
  const files = stagedSet(o.stagingDir, o.id, rel).map((f) => ({ ...f, dest: resolve(root, f.rel) }));
  const skillStaged = files.some((f) => f.sub === null);
  if (!skillStaged && !existsSync(target)) {
    throw new Error(`no SKILL.md at ${target}: the staged sub-concepts files of ${o.id} have no skill to join`);
  }
  const refusal = stagedSetProblem(target, files);
  if (refusal) throw new Error(`not installing the draft for ${o.id}: ${refusal.why}`);
  // A target that already holds the draft loses nothing; any other change since staging would be lost.
  const record = readStagedBaselines(o.stagingDir);
  const baseline = baselineFor(record.entries, o.id, rel);
  const skipped = baseline
    ? []
    : [
        `stale-draft check skipped: ${record.why ?? `no record of ${rel} for ${o.id}`}; ` +
          `whether it changed since the draft was staged is unknown`,
      ];
  // Read before the write creates the target.
  const bump = handBump(readStagingManifest(o.stagingDir), o.id, target);
  const commands = followUps(o.command, o.id, bump, o.graph).all;
  const next = [`then run, from ${root}, each alone:`, ...commands.map((c) => `  ${c}`), STAMP_BLOCKED];
  const changed = baseline ? files.filter((f) => wouldLoseChange(f.dest, f.content, recordedHash(baseline, f))) : [];
  // As in a run: a draft of sub-concepts alone joins the SKILL.md it was written against.
  const skillChanged =
    !skillStaged &&
    !!baseline &&
    sha256(readFileSync(target)) !== baseline.sha256 &&
    files.some((f) => !readIfPresent(f.dest)?.equals(f.content));
  if (changed.length > 0 || skillChanged) {
    throw new Error(
      [
        ...(skillChanged
          ? [
              `${target} changed since the draft for ${o.id} was staged: not installing its staged sub-concepts files ` +
                `(compare the two and carry over by hand what is still missing)`,
            ]
          : []),
        ...changed.map(
          (f) =>
            `${f.dest} changed since the draft for ${o.id} was staged: not installing ${f.source} over it ` +
            `(compare the two and carry over by hand what is still missing)`
        ),
        ...next,
      ].join("\n")
    );
  }
  const byHand = (head: string, reason: string): string[] => {
    const steps = files.map((f) => [
      `staged file: ${f.source}`,
      `install it with the Write tool: write the whole content of the staged file, unchanged, to ${f.dest}`,
    ]);
    // One file keeps the note on a skipped check between its two lines.
    const body = steps.length === 1 ? [steps[0][0], ...skipped, steps[0][1]] : [...skipped, ...steps.flat()];
    return [`${head}: ${files.map((f) => f.dest).join(", ")}`, `reason: ${reason}`, ...body, ...next];
  };
  if (o.print) return { status: "printed", lines: byHand("not installed", "--print: nothing is written") };

  const written: Prior[] = [];
  const madeDirs: string[] = [];
  try {
    for (const f of files) {
      const made = mkdirSync(dirname(f.dest), { recursive: true });
      if (made) madeDirs.push(made);
      written.push({ rel: f.rel, bytes: readIfPresent(f.dest) });
      // Not copyFileSync: it removes the destination when it fails after opening it.
      writeFileSync(f.dest, f.content);
    }
  } catch (err) {
    const stuck: string[] = [];
    for (const p of written) {
      try {
        putBackFile(resolve(root, p.rel), p.bytes);
      } catch {
        stuck.push(p.rel);
      }
    }
    for (const dir of madeDirs.reverse()) rmSync(dir, { recursive: true, force: true });
    if (stuck.length > 0) {
      throw new Error(`${(err as Error).message}; could not restore ${stuck.join(", ")}: check it by hand`);
    }
    if (!isWriteBlocked(err)) throw err;
    return { status: "refused", lines: byHand("not installed", (err as Error).message) };
  }
  // From here the installed bytes are the baseline: once stamped or edited, a rerun is refused.
  const skillBytes = files.find((f) => f.sub === null)?.content;
  const subs = {
    ...baseline?.subs,
    ...Object.fromEntries(files.flatMap((f) => (f.sub === null ? [] : [[f.sub, sha256(f.content)]]))),
  };
  const current = readIfPresent(target);
  const unrecorded = writeStagedBaselines(o.stagingDir, {
    ...record.entries,
    [o.id]: {
      path: rel,
      sha256: skillBytes ? sha256(skillBytes) : baseline ? baseline.sha256 : current ? sha256(current) : null,
      ...(Object.keys(subs).length > 0 ? { subs } : {}),
    },
  });
  const notRecorded = unrecorded ? [`a rerun cannot be checked: the record was not written (${unrecorded})`] : [];
  return {
    status: "installed",
    lines: [
      ...files.flatMap((f) => [`installed: ${f.dest}`, `staged file: ${f.source}`]),
      ...skipped,
      ...notRecorded,
      ...next,
    ],
  };
}

/**
 * The last section of an incomplete run's report: for each concept left to finish, the staged file
 * (when this run staged one) and the command or skill that finishes it, then the repo-level stamp.
 */
export async function toFinishSection(o: {
  /** Null when scribe.config.json cannot be loaded. */
  config: ScribeConfig | null;
  configRoot: string;
  stagingDir: string;
  /** False when the staging directory was not reset for this run: its files belong to an earlier one. */
  stagedByThisRun: boolean;
  /** A store exists, so finishing a concept includes extract and apply. */
  graph: boolean;
  /** The code-graph command as typed in a terminal (`<node> <script>`). */
  command: string;
  unfinished: UnfinishedConcept[];
}): Promise<string[]> {
  const cmd = (args: string) => `\`${o.command} ${args}\``;
  const lines = ["## To finish", ""];
  if (o.unfinished.length > 0) {
    lines.push(
      "Run the commands from the project root, each alone. A later hook-started run empties the staging",
      "directory: finish these first, or copy the staged files elsewhere.",
      ""
    );
  } else lines.push('No single concept is left to finish: fix what "Installed by the runner" names first.');
  const manifest = o.stagedByThisRun ? readStagingManifest(o.stagingDir) : null;
  for (const u of o.unfinished) {
    const dir = join(o.stagingDir, u.id);
    const found = [join(dir, "SKILL.md"), ...subFilesIn(dir).map((n) => join(dir, SUB_CONCEPTS_DIR, n))];
    const files = o.stagedByThisRun ? found.filter((f) => existsSync(f)).map((f) => relative(o.configRoot, f)) : [];
    const staged = files.length > 0;
    const many = files.length > 1;
    const what = many ? "the staged files" : "the staged file";
    const writes = (to: string) => `it writes ${what} to ${to}${many ? " and its sub-concepts" : ""}`;
    const concept = o.config?.concepts[u.id];
    let dest: string | null = null;
    if (concept) {
      try {
        dest = await resolveConceptSkillPath(o.configRoot, u.id, concept.skill, o.config?.skillsDir);
      } catch {
        // unresolvable: the line names the config entry instead
      }
    }
    const bump = handBump(manifest, u.id, dest ? resolve(o.configRoot, dest) : null);
    const ticked = (commands: string[]) => commands.map((c) => `\`${c}\``);
    const refresh = ticked(followUps(o.command, u.id, "minor", o.graph).refresh);
    const then = (bump: string) => ticked(followUps(o.command, u.id, bump, o.graph).all).join(", then ");
    const install = cmd(`refresh-skills --install-staged ${u.id}`);
    const refusedNote = "a refused write exits 9 and says how to install it with the Write tool";
    const target = dest ? `\`${dest}\`` : `the \`concepts.${u.id}.skill\` path`;
    let finish: string;
    if (o.config && !concept) {
      // Not declared (never, or rolled back): nothing else works until scribe.config.json names it.
      finish = staged
        ? `declare \`concepts.${u.id}\` (globs, skill) in scribe.config.json, run ${install} ` +
          `(${writes("the skill path")}; ${refusedNote}), then ${then("initial")}`
        : `\`/code-graph:add-concept ${u.id}\``;
    } else if (u.step === "refresh") {
      finish = `it is already stamped (do not stamp it again): ${refresh.join(", then ")}`;
    } else if (u.step === "reviewed") {
      finish = `compare with ${cmd(`skills status ${u.id}`)}, then ${then("minor --reviewed")}`;
    } else if (u.step === "stamp") {
      finish = then(bump);
    } else if (u.step === "install" && staged) {
      finish =
        `fix the failure. If ${target} holds what it did before the run, or ${what}: run ${install} ` +
        `(${writes(target)}; ${refusedNote}), then ${then(bump)}. ` +
        `Else (it changed, and ${install} refuses it): carry over by hand into ${target} what is still ` +
        `missing from ${what}, then ${then(bump)}; ${STAMP_BLOCKED}`;
    } else {
      finish =
        `\`/code-graph:update-single-concept-skill ${u.id}\`` +
        `${staged ? ` (give it ${what} as its draft${u.step === "links" ? ", and have it fix the links" : ""})` : ""}` +
        `; it stamps${o.graph ? ", extracts and applies" : ""} itself` +
        // A set refused for its links is refused by hand too, so the command is not offered for it.
        (staged && u.step !== "links"
          ? `. Only if ${what} ${many ? "are complete as they are" : "is complete as it is"}: run ${install} ` +
            `(it writes ${many ? "them" : "it"} to ${target}${many ? " and its sub-concepts" : ""}; ${refusedNote}), ` +
            `then ${then(bump)}`
          : "");
    }
    const listed = staged ? files.map((f) => `\`${f}\``).join(", ") : "none";
    lines.push(`- ${u.id}: ${u.why}`, `  - staged ${many ? "files" : "file"}: ${listed}`, `  - finish: ${finish}`);
  }
  lines.push("", `Once nothing is left, advance the repo-level record: ${cmd("skills stamp --bump minor")}`);
  return lines;
}
