// `code-graph refresh-skills`: re-run extract + apply for every concept whose SKILL.md changed since
// its last apply. The plugin's Stop / SubagentStop hook runs it with `--hook`, so the "a written
// SKILL.md is followed by extract + apply" rule no longer depends on an agent remembering it.
//
// Detection is a hash compare: the SKILL.md on disk (`readConceptSkill`, the same bytes and hash
// `extract` writes) against the store's `docs/<concept>::skill` `body_hash`. Concepts that were never
// applied are left alone (a first ingest is `add-concept`'s job, not a stop hook's).
//
// Each concept runs as child processes of this same CLI (`extract <c>`, then `apply <c>
// --defer-renames`): extract and apply print to stdout and `process.exit`, which must not reach the
// hook's own stdout (Claude Code parses it as JSON) or end the run early. A rename candidate makes
// apply write nothing and exit `EXIT_RENAMES_DEFERRED`; the concept is reported, never applied.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, linkSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import { basename, dirname, join, resolve } from "node:path";
import { dbPathFor, tryLoadConfig, type ScribeConfig } from "../config.js";
import { checkoutOf } from "../skills/state.js";
import { readConceptSkill } from "./ast-output.js";
import { EXIT_RENAMES_DEFERRED } from "./exit-codes.js";
import { count, type HookItem, renderHookMessage } from "./hook-message.js";
import { takeRenameNotice } from "./hook-notice.js";
import { removeTempFilesOf } from "./atomic-write.js";
import { astWritePath } from "./ast-path.js";
import { emptyMemo, inputsKey, readMemo, storedKey, writeMemo, type RefreshMemo } from "./refresh-memo.js";
import { ensureStateIgnore } from "./state-ignore.js";

// Defined in ./exit-codes.ts (shared with apply, which must not import this hook module); re-exported.
export { EXIT_RENAMES_DEFERRED };

/**
 * The plugin hook's timeout (plugin/hooks/hooks.json `timeout`, seconds). A lock older than this
 * belongs to a run Claude Code has already killed, so it is taken over.
 */
export const HOOK_TIMEOUT_SECONDS = 120;

/** The per-store lock, next to graph.db; shared with the update-concept-skills trigger (`update-run.ts`). */
export const LOCK_FILE = ".refresh-skills.lock";

/** What kind of run holds the lock. */
export type LockKind = "hook refresh" | "manual refresh" | "unattended update runner" | "session claim";

/** What the lock file records beside its ownership token. */
export type LockHolder = {
  kind: LockKind;
  /** `[]` = none named (for an update run: every concept behind HEAD). */
  concepts: string[];
  /** ISO 8601. */
  startedAt: string;
  pid: number;
};

export type ChangedSkill = { concept: string; skillPath: string };

export type RefreshOutcome =
  | { concept: string; status: "refreshed" }
  | {
      concept: string;
      status: "deferred";
      detail: string;
      /** The hook did not redo the work: nothing it depends on changed since the stop that deferred it. */
      reused?: true;
    }
  /** The hook ran out of time: the child was stopped (`step`) or never started. Retried at a later stop. */
  | { concept: string; status: "unfinished"; step?: "extract" | "apply"; detail: string }
  | { concept: string; status: "failed"; step: "extract" | "apply"; detail: string };

export type RefreshReport = {
  /** Why nothing ran; absent when detection ran (even if it found nothing). */
  skipped?: string;
  changed: string[];
  results: RefreshOutcome[];
  ms: number;
};

/** Why a refresh cannot run here, or null. Every reason is a silent no-op for the hook. */
export function refreshSkipReason(config: ScribeConfig | null): string | null {
  if (!config) return "no scribe.config.json";
  if (Object.keys(config.concepts).length === 0) return "no concepts configured";
  if (!config.tsconfig || !existsSync(resolve(config.configRoot, config.tsconfig))) return "no tsconfig";
  if (!isBuiltin("node:sqlite")) return "node:sqlite unavailable";
  return null;
}

/** Concepts whose SKILL.md differs from the body last applied to the store at `dbPath`. */
export async function changedSkillConcepts(config: ScribeConfig, dbPath: string): Promise<ChangedSkill[]> {
  const { getStore } = await import("./db.js");
  const { assertStoreNotNewer } = await import("./bootstrap.js");
  const store = getStore(dbPath);
  assertStoreNotNewer(store, dbPath); // throws NewerStoreError: the CLI exits 3, the hook reports it
  return changedSkillsIn(config, store);
}

/**
 * The comparison itself, on an already open store (read-only is enough): shared by `changedSkillConcepts`
 * and `scripts/ensure-store.mjs`, which loads it from dist/ so eval's store check uses refresh-skills' rule.
 */
export async function changedSkillsIn(config: ScribeConfig, store: DatabaseSync): Promise<ChangedSkill[]> {
  const { docKey, getRecord } = await import("./rows.js");
  const { isConceptApplied } = await import("./enrich.js"); // lazy: enrich.ts loads the store stack
  const changed: ChangedSkill[] = [];
  for (const concept of Object.keys(config.concepts)) {
    let skill;
    try {
      skill = await readConceptSkill(config, concept);
    } catch {
      continue; // declared skill path that does not exist: `extract` reports it, not a stop hook
    }
    if (!skill) continue;
    // Only a concept already applied (`isConceptApplied`, the one definition shared with drift, apply
    // and the enrich roll-up): a first ingest is `add-concept`'s job. A skill added after the first
    // apply has no doc row yet, so it counts as changed.
    if (!isConceptApplied(store, concept)) continue;
    const doc = getRecord<{ body_hash?: string }>(store, "docs", docKey(concept));
    if (!doc || doc.body_hash !== skill.contentHash) changed.push({ concept, skillPath: skill.path });
  }
  return changed;
}

function lockAge(path: string): number {
  return Date.now() - statSync(path).mtimeMs;
}

/**
 * The ownership token and holder in a lock file's content: one JSON object `{ token, kind, concepts,
 * startedAt, pid }`. Content that is not that is a lock written by an older version, whose whole content
 * is the token (`<pid>-<random>`) and which records no holder.
 */
export function parseLock(content: string): { token: string; holder: LockHolder | null } {
  try {
    const { token, ...holder } = JSON.parse(content) as LockHolder & { token?: unknown };
    if (typeof token === "string" && typeof holder.kind === "string" && Array.isArray(holder.concepts)) {
      return { token, holder };
    }
  } catch {
    // an older version's bare token
  }
  return { token: content, holder: null };
}

/** Who holds the lock at `lockPath`. Never throws. */
function describeLockHolder(lockPath: string): string {
  let content: string;
  try {
    content = readFileSync(lockPath, "utf-8");
  } catch {
    return "holder unknown: the lock file could not be read";
  }
  const { token, holder } = parseLock(content);
  if (!holder) {
    const pid = /^(\d+)(-|\s*$)/.exec(token)?.[1];
    return `held by ${pid ? `pid ${pid}` : "an unknown process"}, a lock with no recorded kind or concepts (older code-graph)`;
  }
  const concepts = holder.concepts.length > 0 ? `, concepts: ${holder.concepts.join(", ")}` : "";
  return `held by ${holder.kind}, pid ${holder.pid}, started ${holder.startedAt}${concepts}`;
}

/** The one message for a lock someone else holds, naming the holder. */
export function lockHeldReason(lockPath: string): string {
  return `another refresh-skills or update run holds the lock (${describeLockHolder(lockPath)})`;
}

/**
 * Records this process as the holder's pid when `token` owns the lock: the detached update runner takes
 * over a lock the hook process claimed for it. A lock with no holder, or another's, is left as it is.
 */
export function adoptLock(lockPath: string, token: string): void {
  try {
    const lock = parseLock(readFileSync(lockPath, "utf-8"));
    if (lock.token !== token || !lock.holder) return;
    replaceLock(lockPath, token, JSON.stringify({ token, ...lock.holder, pid: process.pid }));
  } catch {
    // lock gone or unwritable: it keeps the claiming process's pid
  }
}

/**
 * Takes the per-store lock, recording `what` holds it. Returns an ownership token (`parseLock` reads it
 * back from the file) or null when a live run holds it.
 *
 * A stale lock (older than the hook timeout) is replaced in place, never moved away: moving it first left
 * `lockPath` empty for a moment, and a third racer's first create() could take that slot, so two racers
 * both returned a token. Takeovers are instead serialised through a gate file (`<lock>.takeover`, created
 * with wx): only the gate holder re-checks the age and replaces the stale file, with a rename over it (atomic),
 * so the slot is never empty while a takeover runs. Takers that lose the gate return null.
 */
export function takeLock(
  lockPath: string,
  what: Pick<LockHolder, "kind" | "concepts"> = { kind: "manual refresh", concepts: [] }
): string | null {
  const token = `${process.pid}-${randomBytes(6).toString("hex")}`;
  const content = JSON.stringify({ token, ...what, startedAt: new Date().toISOString(), pid: process.pid });
  const create = (): boolean => {
    try {
      writeFileSync(lockPath, content, { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (create()) return token;
  try {
    const age = lockAgeOrNull(lockPath);
    if (age === null) return create() ? token : null; // released between our create and our stat
    if (age < HOOK_TIMEOUT_SECONDS * 1000) return null;
    const gate = `${lockPath}.takeover`;
    if (!takeGate(gate, token)) return null; // another run is taking this stale lock over right now
    try {
      const again = lockAgeOrNull(lockPath); // re-checked under the gate: an earlier takeover may have replaced it
      if (again === null) return create() ? token : null;
      if (again < HOOK_TIMEOUT_SECONDS * 1000) return null;
      replaceLock(lockPath, token, content);
      return token;
    } finally {
      rmSync(gate, { force: true });
    }
  } catch {
    return null;
  }
}

/** The lock's age in ms, or null when the file is gone. */
function lockAgeOrNull(path: string): number | null {
  try {
    return lockAge(path);
  } catch {
    return null;
  }
}

/** Creates the takeover gate with wx. A gate a crashed taker left behind is removed once it is a full timeout old. */
function takeGate(gate: string, token: string): boolean {
  const attempt = (): boolean => {
    try {
      writeFileSync(gate, token, { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  };
  if (attempt()) return true;
  if ((lockAgeOrNull(gate) ?? 0) < HOOK_TIMEOUT_SECONDS * 1000) return false;
  rmSync(gate, { force: true });
  return attempt();
}

/** Replaces the lock's content in one rename, so the lock path never holds a half-written file. */
function replaceLock(lockPath: string, token: string, content: string): void {
  const staging = `${lockPath}.new.${token}`;
  writeFileSync(staging, content);
  try {
    renameSync(staging, lockPath);
  } catch (err) {
    rmSync(staging, { force: true });
    throw err;
  }
}

/**
 * Removes the lock only when `token` owns it. The file is first renamed to a name unique to this run
 * (so the check and the delete act on one file), read, and deleted only if it is ours; otherwise it
 * is linked back untouched.
 */
export function releaseLock(lockPath: string, token: string): void {
  const mine = `${lockPath}.release.${token}`;
  try {
    renameSync(lockPath, mine);
  } catch {
    return; // already gone
  }
  try {
    if (parseLock(readFileSync(mine, "utf-8")).token !== token) {
      try {
        linkSync(mine, lockPath);
      } catch {
        // a newer lock already holds the slot
      }
    }
  } finally {
    rmSync(mine, { force: true });
  }
}

function lastLine(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  return lines[lines.length - 1]?.trim() ?? "";
}

/** Runs this CLI with `args` in `cwd`; the same script and Node flags (tsx under tests) as the parent. */
function runCli(cliScript: string, args: string[], cwd: string, timeoutMs?: number) {
  return spawnSync(process.execPath, [...process.execArgv, cliScript, ...args], {
    cwd,
    encoding: "utf-8",
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    ...(timeoutMs === undefined ? {} : { timeout: Math.max(1, Math.floor(timeoutMs)), killSignal: "SIGKILL" as const }),
  });
}

/** The hook's time limit (task 099): when the run must end, what it keeps for what follows it, and the least worth starting. */
export type RefreshBudget = {
  /** Epoch ms by which the hook's own work, the commit step included, must be done. */
  deadlineMs: number;
  /** Kept free for the commit step after the loop. */
  reserveMs: number;
  /** A child is not started with less than this left (default 10 s: an extract rarely ends sooner). */
  minStartMs?: number;
};

const MIN_START_MS = 10_000;

/**
 * Detect changed SKILL.md files under the config found from `cwd` and refresh each concept.
 * Never throws for an expected condition: a missing config, store or tsconfig is `skipped`.
 *
 * As the hook (`kind` "hook refresh") it also: leaves a concept alone that an earlier stop deferred on a
 * rename decision while nothing its result depended on has changed (`refresh-memo.ts`; it is reported as
 * deferred again, `reused`), and works within `budget`. A manual refresh never skips and has no time limit.
 */
export async function refreshSkills(
  cwd: string,
  cliScript: string = process.argv[1] ?? "",
  kind: "hook refresh" | "manual refresh" = "manual refresh",
  /**
   * Both run under the lock: `before` the first `extract`, so the caller can record the tree as it was, and
   * `after` the last `apply` (also when one threw), so what the caller does with the result is not raced.
   */
  around?: {
    before: (config: ScribeConfig, concepts: string[]) => Promise<void>;
    after: (results: RefreshOutcome[]) => Promise<void>;
  },
  budget?: RefreshBudget
): Promise<RefreshReport> {
  const started = Date.now();
  const done = (r: Omit<RefreshReport, "ms">): RefreshReport => ({ ...r, ms: Date.now() - started });

  const config = tryLoadConfig(cwd);
  const reason = refreshSkipReason(config);
  if (reason || !config) return done({ skipped: reason ?? "no scribe.config.json", changed: [], results: [] });

  const { resolveDbPath, closeStores, getStore } = await import("./db.js");
  const dbPath = resolveDbPath(config);
  if (!existsSync(dbPath)) return done({ skipped: "no graph store", changed: [], results: [] });
  const stateDir = dirname(dbPath);
  const hook = kind === "hook refresh";

  let changed: ChangedSkill[];
  let toRun: ChangedSkill[];
  const reused: RefreshOutcome[] = [];
  const inputs = new Map<string, string>();
  const memo = hook ? readMemo(stateDir) : emptyMemo();
  try {
    changed = await changedSkillConcepts(config, dbPath);
    toRun = changed;
    if (hook && changed.length > 0) {
      toRun = [];
      for (const c of changed) {
        try {
          const key = inputsKey(config, c.concept, (await readConceptSkill(config, c.concept))?.contentHash ?? "");
          inputs.set(c.concept, key);
          const was = memo.deferred[c.concept];
          if (was && was.inputs === key && was.stored === storedKey(getStore(dbPath), config, c.concept)) {
            reused.push({ concept: c.concept, status: "deferred", detail: was.detail, reused: true });
            continue;
          }
        } catch {
          // the fingerprint cannot be taken: the refresh runs
        }
        toRun.push(c);
      }
    }
  } finally {
    closeStores(); // the children write the same store
  }
  if (hook) pruneMemo(stateDir, memo, changed);
  if (changed.length === 0) return done({ changed: [], results: [] });
  if (toRun.length === 0) return done({ changed: changed.map((c) => c.concept), results: reused });

  const lockPath = join(stateDir, LOCK_FILE);
  ensureStateIgnore(stateDir, basename(dbPath));
  const lockToken = takeLock(lockPath, { kind, concepts: toRun.map((c) => c.concept) });
  if (!lockToken) {
    return done({
      skipped: lockHeldReason(lockPath),
      changed: changed.map((c) => c.concept),
      results: [],
    });
  }

  const results: RefreshOutcome[] = [];
  try {
    await around?.before(
      config,
      toRun.map((c) => c.concept)
    );
    // The concepts that failed or ran out of time at an earlier stop go last, in the order `memo.slow` queues
    // them (indexOf is -1 for the others, so they go first), so one that uses up the time at every stop cannot
    // keep the others, queued or not, from being refreshed.
    const order = [...toRun].sort((x, y) => memo.slow.indexOf(x.concept) - memo.slow.indexOf(y.concept));
    const timeLeft = (): number => (budget ? budget.deadlineMs - Date.now() - budget.reserveMs : Infinity);
    const minStart = budget?.minStartMs ?? MIN_START_MS;
    const tempDirs = [stateDir, join(config.configRoot, "scribe-output")];
    const timedOut = (r: ReturnType<typeof runCli>, concept: string): boolean => {
      if ((r.error as NodeJS.ErrnoException | undefined)?.code !== "ETIMEDOUT") return false;
      removeTempFilesOf([...tempDirs, dirname(astWritePath(config.configRoot, concept))], r.pid);
      return true;
    };
    const slow: string[] = [];
    for (const { concept } of order) {
      if (timeLeft() < minStart) {
        results.push({ concept, status: "unfinished", detail: "no time was left in this stop" });
        continue;
      }
      const ex = runCli(cliScript, ["extract", concept], config.configRoot, budget && timeLeft());
      if (timedOut(ex, concept)) {
        slow.push(concept);
        results.push({ concept, status: "unfinished", step: "extract", detail: "stopped at the hook's time limit" });
        continue;
      }
      if (ex.status !== 0) {
        slow.push(concept); // it may have failed late: it goes to the back of the queue too
        results.push({ concept, status: "failed", step: "extract", detail: lastLine(ex.stderr || ex.stdout) });
        continue;
      }
      if (timeLeft() < 1) {
        slow.push(concept); // its extract used the time up: it goes to the back of the queue
        results.push({ concept, status: "unfinished", step: "apply", detail: "no time was left in this stop" });
        continue;
      }
      const ap = runCli(cliScript, ["apply", concept, "--defer-renames"], config.configRoot, budget && timeLeft());
      if (timedOut(ap, concept)) {
        slow.push(concept);
        results.push({ concept, status: "unfinished", step: "apply", detail: "stopped at the hook's time limit" });
      } else if (ap.status === 0) results.push({ concept, status: "refreshed" });
      else if (ap.status === EXIT_RENAMES_DEFERRED) {
        const count = /Deferred: (\d+) rename/.exec(ap.stdout)?.[1];
        results.push({
          concept,
          status: "deferred",
          detail: count ? `${count} rename candidate(s)` : "rename candidates",
        });
      } else {
        slow.push(concept);
        results.push({ concept, status: "failed", step: "apply", detail: lastLine(ap.stderr || ap.stdout) });
      }
    }
    if (hook) await rememberRun(config, dbPath, memo, changed, results, inputs, slow);
  } finally {
    try {
      await around?.after(results);
    } finally {
      releaseLock(lockPath, lockToken);
    }
  }
  return done({ changed: changed.map((c) => c.concept), results: [...reused, ...results] });
}

/** Drops what the memo holds for concepts that are no longer changed (their rename was decided). */
function pruneMemo(stateDir: string, memo: RefreshMemo, changed: ChangedSkill[]): void {
  const names = new Set(changed.map((c) => c.concept));
  const deferred = Object.keys(memo.deferred).filter((c) => !names.has(c));
  const slow = memo.slow.filter((c) => names.has(c));
  if (deferred.length === 0 && slow.length === memo.slow.length) return;
  for (const c of deferred) delete memo.deferred[c];
  memo.slow = slow;
  writeMemo(stateDir, memo);
}

/** Records what this run deferred (with its fingerprint) and which concepts failed or ran out of time. Never throws. */
async function rememberRun(
  config: ScribeConfig,
  dbPath: string,
  memo: RefreshMemo,
  changed: ChangedSkill[],
  results: RefreshOutcome[],
  inputs: Map<string, string>,
  slow: string[]
): Promise<void> {
  try {
    const { closeStores, getStore } = await import("./db.js");
    const next: RefreshMemo = emptyMemo();
    const ran = new Set(results.map((r) => r.concept));
    const names = new Set(changed.map((c) => c.concept));
    // A concept this run did not touch keeps what the memo had (reused, or not yet changed).
    for (const [concept, entry] of Object.entries(memo.deferred))
      if (!ran.has(concept) && names.has(concept)) next.deferred[concept] = entry;
    try {
      for (const r of results) {
        const key = inputs.get(r.concept);
        if (r.status === "deferred" && key) {
          next.deferred[r.concept] = {
            detail: r.detail,
            inputs: key,
            stored: storedKey(getStore(dbPath), config, r.concept),
          };
        }
      }
    } finally {
      closeStores();
    }
    // A queue: one not reached keeps its place, ahead of those that failed or ran out of time in this run; one
    // that finished (refreshed or deferred) leaves it.
    next.slow = [
      ...memo.slow.filter(
        (c) => names.has(c) && results.some((r) => r.concept === c && r.status === "unfinished" && !slow.includes(c))
      ),
      ...slow,
    ];
    writeMemo(dirname(dbPath), next);
  } catch {
    // the memo is an optimisation: the next stop runs the refresh
  }
}

/**
 * What a refresh did, for the hook's message and for `refresh-skills` run by hand; [] when nothing changed
 * or the run was skipped.
 */
export function refreshItems(report: RefreshReport): HookItem[] {
  const items: HookItem[] = [];
  const refreshed = report.results.filter((r) => r.status === "refreshed");
  if (refreshed.length > 0) {
    items.push({
      section: "done",
      text: `Skill text changed, graph refreshed for ${refreshed.map((r) => r.concept).join(", ")}.`,
    });
  }
  for (const r of report.results) {
    if (r.status === "deferred") {
      const renames = Number.parseInt(r.detail, 10);
      items.push({
        section: "needs-you",
        text:
          `The graph of ${r.concept} waits for your answer on ` +
          `${Number.isNaN(renames) ? "possible renames" : count(renames, "possible rename")}. ` +
          `Run this in a terminal (do not use --approve-drift).`,
        command: `code-graph apply ${r.concept}`,
      });
    } else if (r.status === "unfinished") {
      items.push({
        section: "not-finished",
        text:
          `The graph refresh of ${r.concept}${r.step ? ` (stopped at ${r.step})` : ""}: ${r.detail}. ` +
          `It is tried again at a later stop.`,
      });
    } else if (r.status === "failed") {
      items.push({
        section: "needs-you",
        text:
          `The graph refresh of ${r.concept} failed at ${r.step}: ` +
          `${r.detail.replace(/\.+$/, "") || "no output"}. To see the full error:`,
        command: `code-graph extract ${r.concept} && code-graph apply ${r.concept}`,
      });
    }
  }
  return items;
}

/** `refreshItems` as a message of its own (a manual `refresh-skills` prints it), or null. */
export const hookMessage = (report: RefreshReport): string | null => renderHookMessage(refreshItems(report));

/**
 * The report as this stop may show it: the deferred concepts (the rename question) stay only when the
 * session can answer (`allowed`) and the current HEAD was not asked yet. The refresh already ran.
 */
export function gateRenameNotice(report: RefreshReport, cwd: string, allowed: boolean): RefreshReport {
  if (!report.results.some((r) => r.status === "deferred")) return report;
  const config = tryLoadConfig(cwd);
  if (config) {
    const dbPath = dbPathFor(config);
    if (takeRenameNotice(allowed, config.configRoot, dirname(dbPath), basename(dbPath))) return report;
  }
  return { ...report, results: report.results.filter((r) => r.status !== "deferred") };
}

/** The hook's working directory: Claude Code's stdin payload `cwd`, else the project dir, else ours. */
export function hookCwd(stdin: string, env: NodeJS.ProcessEnv = process.env): string {
  try {
    const cwd = (JSON.parse(stdin) as { cwd?: unknown }).cwd;
    if (typeof cwd === "string" && cwd) return cwd;
  } catch {
    // not JSON (or empty): fall through
  }
  return env.CLAUDE_PROJECT_DIR || process.cwd();
}

/** True when `cwd` is inside a linked git worktree (not the main checkout, not outside a repository). */
export function inLinkedWorktree(cwd: string): boolean {
  return checkoutOf(cwd)?.linked === true;
}

/** Reads all of stdin when it is piped (Claude Code closes it after the payload); "" for a TTY. */
export function readHookStdin(): string {
  if (process.stdin.isTTY) return "";
  try {
    return readFileSync(0, "utf-8");
  } catch {
    return "";
  }
}
