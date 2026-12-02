// The hook-started update run cannot write concept skills itself: inside a headless `claude -p` the
// sandbox (and Claude Code's own protection of `.claude/`) refuses writes under the project's
// `.claude/skills`, whatever the permission mode. So the session writes each revised or created
// SKILL.md to a staging directory next to graph.db and lists every in-scope concept in a manifest;
// after `claude` exits, the detached runner (a plain node process, outside that sandbox) installs the
// staged files, stamps them, re-applies their docs and advances the repo-level record only when every
// concept succeeded. Anything less is reported as an incomplete run and the record is left alone, so
// a stale concept stays visibly stale.
//
// No store, ts-morph or typescript here: the store work runs through the bundled CLI as a child process.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ScribeConfig } from "../config.js";
import { removeTree } from "../remove-tree.js";
import {
  findConceptSkill,
  isWriteBlocked,
  resolveConceptSkillPath,
  resolveSkillPath,
} from "../skills/concept-skills.js";
import { BASELINE_FILE } from "./state-ignore.js";

/** Next to graph.db; reset before each hook-started run. */
export const STAGING_DIR = "update-staging";
export const STAGING_MANIFEST = "manifest.json";

export type StagedAction = "revised" | "created" | "stamp-only" | "untouched" | "failed";
export type StagedConcept = { id: string; action: StagedAction; reason?: string };

const ACTIONS: ReadonlySet<string> = new Set(["revised", "created", "stamp-only", "untouched", "failed"]);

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
    for (const e of raw.concepts as { id?: unknown; action?: unknown; reason?: unknown }[]) {
      if (typeof e?.id !== "string" || typeof e.action !== "string" || !ACTIONS.has(e.action)) return null;
      out.push({
        id: e.id,
        action: e.action as StagedAction,
        ...(typeof e.reason === "string" ? { reason: e.reason } : {}),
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

/** Per concept: the skill path (relative to the root) and its sha256, null when the file did not exist. */
type Baseline = { path: string; sha256: string | null };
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
      entries[id] = { path: e.path, sha256: e.sha256 };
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
      baselines[id] = { path: rel, sha256: hash };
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
 * Whether writing `draft` over `target` would lose a change made since `baseline` was taken: the file
 * exists and holds neither the draft nor the recorded bytes.
 */
function wouldLoseChange(target: string, draft: Buffer, baseline: Baseline): boolean {
  const current = readIfPresent(target);
  return current !== null && !current.equals(draft) && sha256(current) !== baseline.sha256;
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
};

/**
 * What is left to do for a concept an incomplete run did not finish: `revise` (no revision to trust),
 * `install` (the staged revision still has to be put in place), `stamp` (the SKILL.md is in place),
 * `reviewed` (its prose already holds or moved with the code: only the stamp is missing), `refresh` (it
 * is stamped: only extract and apply are missing).
 */
export type UnfinishedStep = "revise" | "install" | "stamp" | "reviewed" | "refresh";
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
 * the manifest. An entry for a `heldBack` concept is never installed or stamped: its draft is removed and
 * noted, which alone does not make the install incomplete.A `revised`/`created` target that changed since `baselines` was taken is not overwritten:
 * the concept is left to finish (`install`); one without an entry is installed and noted as unchecked.
 * Installs `revised`/`created` files, stamps them (`--bump minor` / `--bump initial`) and
 * the `stamp-only` ones (`--reviewed`), runs extract + apply on the installed ones when a store exists
 * (when either fails, each installed SKILL.md is restored as it was, stamp included), then advances the repo-level record (`skills stamp --bump minor`) only when nothing failed. The
 * staging directory is removed on success and kept otherwise.
 */
export async function installStaged(o: {
  config: ScribeConfig;
  stagingDir: string;
  dbPath: string;
  inScope: string[];
  /** Concepts the trigger left out for another worktree's branch: a manifest entry for one is skipped, its draft dropped. */
  heldBack?: string[];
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
  // The bytes each installed SKILL.md had before the install (null: it did not exist), restored when the
  // graph refresh fails, so no concept whose extract or apply failed keeps a fresh stamp.
  const before = new Map<string, { rel: string; bytes: Buffer | null }>();
  for (const e of entries) {
    if (o.heldBack?.includes(e.id)) {
      notes.push(`${e.id} held back: staged draft not installed`);
      try {
        rmSync(join(o.stagingDir, e.id), { recursive: true, force: true });
      } catch (err) {
        notes.push(`${e.id}: its staged draft could not be removed: ${(err as Error).message}`);
      }
      continue;
    }
    const why = e.reason ? `: ${e.reason}` : "";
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
    const staged = join(o.stagingDir, e.id, "SKILL.md");
    if (!existsSync(staged)) {
      failConcept(e.id, "revise", `${e.action} in the manifest but no staged ${e.id}/SKILL.md`);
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
    try {
      const dest = join(root, rel);
      const baseline = baselineFor(o.baselines, e.id, rel);
      if (!baseline) {
        notes.push(
          `${e.id}: stale-draft check skipped: no record of ${rel} for ${e.id}; ` +
            `whether it changed during the run is unknown`
        );
      } else if (wouldLoseChange(dest, readFileSync(staged), baseline)) {
        failConcept(
          e.id,
          "install",
          `${rel} was edited during the run (it differs from the record taken for the draft): not overwritten; ` +
            `compare it with the staged draft and carry over by hand what is still missing`
        );
        continue;
      }
      const prior = existsSync(dest) ? readFileSync(dest) : null;
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(staged, dest);
      before.set(e.id, { rel, bytes: prior });
    } catch (err) {
      if (isWriteBlocked(err)) refused.push({ code: err.code ?? "EPERM", path: join(root, rel) });
      failConcept(e.id, "install", `could not write ${rel}: ${(err as Error).message}`);
      continue;
    }
    (e.action === "created" ? created : revised).push(e.id);
    notes.push(`${e.id}: ${e.action}, installed ${rel}`);
  }
  // Concepts the runner stamps itself: remember each SKILL.md's bytes so a failed graph refresh puts it back.
  const selfIds: string[] = [];
  const selfLines: string[] = [];
  // A stamp-only concept's SKILL.md changes only by its stamp, but its committed .ast.json holds the SKILL.md
  // body and hash: it is extracted and applied after the stamp like every other stamped concept (task 091).
  const stampOnlyIds: string[] = [];
  for (const id of stampOnly) {
    const concept = o.config.concepts[id];
    const rel = concept ? await resolveConceptSkillPath(root, id, concept.skill, o.config.skillsDir) : null;
    if (!rel) continue; // the stamp itself reports it
    try {
      before.set(id, { rel, bytes: readFileSync(join(root, rel)) });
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
      before.set(s.id, { rel, bytes: readFileSync(join(root, rel)) });
    } catch (err) {
      failConcept(s.id, "reviewed", `could not read ${rel}: ${(err as Error).message}`);
      continue;
    }
    selfIds.push(s.id);
    selfLines.push(`- ${s.id}: ${s.commits.length} commit(s) touched its files and its SKILL.md`);
    for (const c of s.commits) selfLines.push(`  - ${c.sha} ${c.subject}`);
  }

  const restored = new Set<string>();
  const restoreInstalled = (id: string) => {
    const prior = before.get(id);
    if (!prior || restored.has(id)) return;
    restored.add(id);
    const dest = join(root, prior.rel);
    try {
      if (prior.bytes) writeFileSync(dest, prior.bytes);
      else rmSync(dest, { force: true });
      notes.push(
        `${id}: ${prior.rel} restored, not stamped (the graph refresh failed; the revision is kept in staging)`
      );
    } catch (err) {
      if (isWriteBlocked(err)) refused.push({ code: err.code ?? "EPERM", path: dest });
      problems.push(`${id}: could not restore ${prior.rel} after the failed graph refresh: ${(err as Error).message}`);
    }
  };
  /** Whether a SKILL.md differs from the bytes remembered before the run touched it. */
  const changedSinceInstall = (id: string) => {
    const prior = before.get(id);
    if (!prior?.bytes) return false;
    try {
      return !readFileSync(join(root, prior.rel)).equals(prior.bytes);
    } catch {
      return false;
    }
  };
  const step = async (label: string, args: string[]) => {
    const r = await o.cli(args);
    if (r.code === 0) return true;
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
  // Every concept stamped above, extracted after its stamp so its .ast.json matches the stamped SKILL.md.
  const installed = [...revised, ...created, ...stampOnlyIds, ...selfIds];
  if (installed.length > 0 && existsSync(o.dbPath)) {
    const refreshed =
      (await step(`extract ${installed.join(" ")}`, ["extract", ...installed])) &&
      (await step(`apply ${installed.join(" ")}`, ["apply", ...installed, "--approve-unambiguous-renames"]));
    // The stamp goes in before extract so the store ingests the stamped SKILL.md. When the refresh fails,
    // each installed SKILL.md is put back as it was (the revision stays in the kept staging directory).
    if (!refreshed) {
      for (const id of installed) {
        restoreInstalled(id);
        unfinished.delete(id); // the restore changed what is left: this reason replaces a stamp failure
        // A self-stamped SKILL.md that could not be put back keeps its stamp. (A revision is copied over
        // from staging again, which replaces any stamp.)
        const self = selfIds.includes(id) || stampOnlyIds.includes(id);
        const kept = self && changedSinceInstall(id);
        leave(id, kept ? "refresh" : self ? "reviewed" : "install", "the graph refresh (extract, apply) failed");
      }
    }
  }

  const complete =
    problems.length === 0 && (await step("skills stamp --bump minor", ["skills", "stamp", "--bump", "minor"]));
  if (complete) {
    try {
      removeStaging(o.stagingDir);
    } catch (err) {
      // Everything is installed and stamped: a leftover directory (reset by the next run) fails nothing.
      notes.push(`the staging directory could not be removed: ${(err as Error).message}`);
    }
  } else if (o.configBefore) {
    // A failed run leaves the config as it found it: a concept it created is undeclared, its SKILL.md put back.
    const known = new Set(o.configBefore.concepts);
    const undeclare = created.filter((id) => !known.has(id));
    for (const id of undeclare) restoreInstalled(id);
    /** The restore changed what is left for each of them: it replaces any earlier reason. */
    const leaveCreated = (why: string) => {
      for (const id of undeclare) {
        unfinished.delete(id);
        leave(id, "install", why);
      }
    };
    if (undeclare.length > 0) {
      const path = join(root, "scribe.config.json");
      try {
        const cur = JSON.parse(readFileSync(path, "utf-8")) as { concepts?: Record<string, unknown> };
        for (const id of undeclare) delete cur.concepts?.[id];
        const original = JSON.parse(o.configBefore.text) as unknown;
        // Byte-identical to the pre-run file when removing the concepts gives back the same JSON.
        const text =
          JSON.stringify(cur) === JSON.stringify(original) ? o.configBefore.text : `${JSON.stringify(cur, null, 2)}\n`;
        writeFileSync(path, text);
        leaveCreated("created by this run, then removed from scribe.config.json because the run failed");
        notes.push(
          `${undeclare.join(", ")}: removed from scribe.config.json (the run failed; the revision is kept in staging)`
        );
      } catch (err) {
        if (isWriteBlocked(err)) refused.push({ code: err.code ?? "EPERM", path });
        leaveCreated("created by this run; its SKILL.md was put back, but scribe.config.json could not be rolled back");
        problems.push(`could not roll back scribe.config.json: ${(err as Error).message}`);
      }
    }
  }
  const lines = [
    "## Installed by the runner",
    "",
    complete
      ? "- status: complete; the repo-level record was advanced"
      : "- status: **incomplete**; the repo-level record was not advanced, and the staging directory was kept",
    ...notes.map((n) => `- ${n}`),
    ...problems.map((p) => `- failed: ${p}`),
    ...refused.map((r) => `- refused: ${r.code} on ${r.path}`),
    ...(refused.length > 0 ? [`- ${SANDBOXED_RUNNER}`] : []),
    ...(selfLines.length > 0
      ? [
          "",
          "## Stamped without a session",
          "",
          "The SKILL.md moved with the code in every commit below.",
          ...selfLines,
        ]
      : []),
  ];
  return {
    complete,
    lines,
    concepts: [...revised, ...created, ...stampOnly, ...selfIds],
    ...(refused.length > 0 ? { refused } : {}),
    ...(complete ? {} : { unfinished: [...unfinished.values()] }),
  };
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
 * `refresh-skills --install-staged <id>`: writes the concept's staged draft to its SKILL.md and names the
 * stamp, extract and apply to run next. When the write is refused (EROFS, EPERM or EACCES: a sandboxed
 * session), or with `print`, nothing is written and the lines say to install the file with the Write tool.
 * Throws when the concept is not declared, has no staged draft or no SKILL.md path, the SKILL.md changed
 * since the draft was staged (also with `print`; the message ends with the same commands, to run after a
 * merge by hand), or the write fails another way. Without a usable record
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
  const staged = join(o.stagingDir, o.id, "SKILL.md");
  if (!existsSync(staged)) throw new Error(`no staged draft for ${o.id}: ${staged} does not exist`);
  const rel = await resolveConceptSkillPath(root, o.id, concept.skill, o.config.skillsDir);
  if (!rel) throw new Error(`no SKILL.md path for ${o.id} (declare concepts.${o.id}.skill)`);
  const target = resolve(root, rel);
  const content = readFileSync(staged);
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
  if (baseline && wouldLoseChange(target, content, baseline)) {
    throw new Error(
      [
        `${target} changed since the draft for ${o.id} was staged: not installing ${staged} over it ` +
          `(compare the two and carry over by hand what is still missing)`,
        ...next,
      ].join("\n")
    );
  }
  const byHand = (head: string, reason: string): string[] => [
    `${head}: ${target}`,
    `reason: ${reason}`,
    `staged file: ${staged}`,
    ...skipped,
    `install it with the Write tool: write the whole content of the staged file, unchanged, to ${target}`,
    ...next,
  ];
  if (o.print) return { status: "printed", lines: byHand("not installed", "--print: nothing is written") };

  let madeDir: string | undefined;
  try {
    madeDir = mkdirSync(dirname(target), { recursive: true });
    // Not copyFileSync: it removes the destination when it fails after opening it.
    writeFileSync(target, content);
  } catch (err) {
    if (madeDir) rmSync(madeDir, { recursive: true, force: true });
    if (!isWriteBlocked(err)) throw err;
    return { status: "refused", lines: byHand("not installed", (err as Error).message) };
  }
  // From here the installed bytes are the baseline: once stamped or edited, a rerun is refused.
  const unrecorded = writeStagedBaselines(o.stagingDir, {
    ...record.entries,
    [o.id]: { path: rel, sha256: sha256(content) },
  });
  const notRecorded = unrecorded ? [`a rerun cannot be checked: the record was not written (${unrecorded})`] : [];
  return {
    status: "installed",
    lines: [`installed: ${target}`, `staged file: ${staged}`, ...skipped, ...notRecorded, ...next],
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
    const file = join(o.stagingDir, u.id, "SKILL.md");
    const staged = o.stagedByThisRun && existsSync(file) ? relative(o.configRoot, file) : null;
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
          `(it writes the staged file to the skill path; ${refusedNote}), then ${then("initial")}`
        : `\`/code-graph:add-concept ${u.id}\``;
    } else if (u.step === "refresh") {
      finish = `it is already stamped (do not stamp it again): ${refresh.join(", then ")}`;
    } else if (u.step === "reviewed") {
      finish = `compare with ${cmd(`skills status ${u.id}`)}, then ${then("minor --reviewed")}`;
    } else if (u.step === "stamp") {
      finish = then(bump);
    } else if (u.step === "install" && staged) {
      finish =
        `fix the failure. If ${target} holds what it did before the run, or the staged file: run ${install} ` +
        `(it writes the staged file to ${target}; ${refusedNote}), then ${then(bump)}. ` +
        `Else (it changed, and ${install} refuses it): carry over by hand into ${target} what is still ` +
        `missing from the staged file, then ${then(bump)}; ${STAMP_BLOCKED}`;
    } else {
      finish =
        `\`/code-graph:update-single-concept-skill ${u.id}\`` +
        `${staged ? " (give it the staged file as its draft)" : ""}; it stamps` +
        `${o.graph ? ", extracts and applies" : ""} itself` +
        (staged
          ? `. Only if the staged file is complete as it is: run ${install} (it writes it to ${target}; ` +
            `${refusedNote}), then ${then(bump)}`
          : "");
    }
    lines.push(`- ${u.id}: ${u.why}`, `  - staged file: ${staged ? `\`${staged}\`` : "none"}`, `  - finish: ${finish}`);
  }
  lines.push("", `Once nothing is left, advance the repo-level record: ${cmd("skills stamp --bump minor")}`);
  return lines;
}
