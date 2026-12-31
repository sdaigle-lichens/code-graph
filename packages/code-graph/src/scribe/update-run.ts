// The unattended update-concept-skills run: who may start one, when, and the detached runner that
// carries it out. The refresh-skills Stop/SubagentStop hook calls `maybeStartUpdate` after its own
// SKILL.md refresh; a session (the Maestro scribe subagent) calls `claimUpdateRun` through
// `refresh-skills --claim-update` before it runs the flow itself, and `finishUpdateRun` after.
//
// One run at a time, at most one start per interval: both paths go through `claimUpdateRun`, which
// takes the refresh-skills lock (`LOCK_FILE`, next to graph.db), reads the state file
// (`UPDATE_STATE_FILE`, same directory) and refuses while a run is unfinished or started within the
// minimum interval. A hook-started run keeps the lock: the detached runner heartbeats it (a lock older
// than HOOK_TIMEOUT_SECONDS is otherwise taken over) and releases it when `claude -p` exits. A session
// claim releases the lock at once (nothing would heartbeat it); its unfinished state blocks the hook.
//
// Nothing here loads the store, ts-morph or typescript: the hook must stay a no-op on a Node without
// node:sqlite and in a repo with no tsconfig (update-concept-skills works there too).

import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { dbPathFor, tryLoadConfig } from "../config.js";
import { pendingRenamesSection } from "./pending-renames.js";
import { isWriteBlocked } from "../skills/concept-skills.js";
import { checkoutOf } from "../skills/state.js";
import { refreshLocalExclude } from "../skills/local-install.js";
import { LOCAL_NO_COMMIT_REASON, readInstallMode } from "../install-mode.js";
import type { JustifyingCommit } from "../skills/report.js";
import {
  type CliRun,
  type InstallResult,
  type RefusedWrite,
  installStaged,
  nodeCli,
  removeStaging,
  resetStaging,
  SANDBOXED_RUNNER,
  snapshotBaselines,
  type StagedBaselines,
  writeStagedBaselines,
  stagingDirFor,
  toFinishSection,
  rollbackDeclarations,
  declarationOwnership,
  rollbackNotes,
  type UnfinishedConcept,
} from "./update-staging.js";
import {
  AUTO_COMMIT_ENV,
  CLEANUP_SUBJECT,
  COMMIT_SUBJECT,
  commitRun,
  restoreFailedArtifacts,
  captureArtifacts,
  type RunArtifacts,
  changedDuringRun,
  REFRESH_SUBJECT,
  snapshotBeforeRun,
  type CommitOutcome,
  type RunSnapshot,
} from "./update-commit.js";
import { ensureStateIgnore, STATE_IGNORE_FILE, untrackTrackedCommand } from "./state-ignore.js";
import { count, type HookItem, renderHookMessage } from "./hook-message.js";
import { takeLoginNotice, takeSettingsNotice, takeUndeclaredNotice, takeUntrackNotice } from "./hook-notice.js";
import { type CleanupResult, type CleanupSession, dueCleanups, runCleanup } from "./update-cleanup.js";
import { AST_STAGING_ENV } from "./ast-path.js";
import { UNATTENDED_ROOT_ENV } from "./unattended-guard.js";
import {
  adoptLock,
  HOOK_TIMEOUT_SECONDS,
  LOCK_FILE,
  lockHeldReason,
  parseLock,
  releaseLock,
  takeLock,
} from "./skill-refresh.js";
import { parseClaudeOutput, usageLine } from "./claude-output.js";

/** Run state next to graph.db: the last claimed run (start, who, concepts, finish). */
export const UPDATE_STATE_FILE = ".update-skills.json";
/** HEAD at the last check that found no concept behind it; spares the git scan until HEAD moves. */
export const UPDATE_HEAD_FILE = ".update-skills.head";
/** The hook-started run's report (`claude -p` output), next to graph.db (gitignored scribe-output/). */
export const UPDATE_REPORT_FILE = "update-skills-report.md";

/** Minimum minutes before a hook-started run (token cost cap); `--update-interval` or the env var override it. */
export const DEFAULT_UPDATE_INTERVAL_MINUTES = 240;
/** The same for a session's own claim (`--claim-update`): a person asked for that run. */
export const DEFAULT_CLAIM_INTERVAL_MINUTES = 60;
/** An unfinished run older than this is treated as dead (killed, crashed, or a session that never finished). */
export const MAX_UPDATE_RUN_MINUTES = 120;
/** How often the detached runner refreshes the lock's mtime (well under HOOK_TIMEOUT_SECONDS). */
const HEARTBEAT_MS = 30_000;

/** Set in the runner's environment: a stop inside the unattended run never starts another one. */
export const UNATTENDED_ENV = "CODE_GRAPH_UNATTENDED";
/** `0`, `false`, `off` or `no` turn the hook trigger off. */
export const AUTO_UPDATE_ENV = "CODE_GRAPH_AUTO_UPDATE";
/** Overrides DEFAULT_UPDATE_INTERVAL_MINUTES. */
export const INTERVAL_ENV = "CODE_GRAPH_UPDATE_INTERVAL_MINUTES";
/** Optional `--model` for the headless run (the user's default model otherwise). */
export const MODEL_ENV = "CODE_GRAPH_UPDATE_MODEL";

/** Optional `--plugin-dir` for the headless run: a local plugin checkout instead of the installed plugin. */
export const PLUGIN_DIR_ENV = "CODE_GRAPH_UPDATE_PLUGIN_DIR";

/**
 * Read-only git the headless run may call directly. No `git diff|log|show`: they take `--output=<file>`,
 * which writes any file, and a prefix rule cannot refuse it. The session reads history through the
 * bundled CLI instead (`code-graph git diff|log|show`, `read-only-git.ts`, which refuses `--output`).
 * The four kept here reject `--output` (git exits 129 or 1, nothing written).
 */
export const READ_ONLY_GIT = [
  "Bash(git status:*)",
  "Bash(git rev-parse:*)",
  "Bash(git rev-list:*)",
  "Bash(git ls-files:*)",
];

/** The real path of `p` (symlinks resolved), or `p` itself when it cannot be resolved. */
function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** The headless run's permission mode: anything the allowlist does not approve is denied, never asked. */
export const UNATTENDED_PERMISSION_MODE = "dontAsk";

/** Both spellings of an absolute path (as given, and real path when it differs: macOS `/private/tmp`). */
function bothPaths(p: string): string[] {
  return [...new Set([realPath(p), p].filter(Boolean))];
}

/** A word that needs no quoting in a shell command. */
const PLAIN_WORD = /^[A-Za-z0-9_./:@+,=-]+$/;
/** Characters a shell still interprets between double quotes. */
const LIVE_IN_DOUBLE_QUOTES = /["$`]/;

/** `p` as one shell word: bare when possible, else double-quoted, else single-quoted. */
function shellWord(p: string): string {
  if (PLAIN_WORD.test(p)) return p;
  if (!LIVE_IN_DOUBLE_QUOTES.test(p)) return `"${p}"`;
  return `'${p.replace(/'/g, `'\\''`)}'`;
}

/** The ways one path may be typed: as `shellWord` gives it, and double-quoted when that is safe. */
function spellings(p: string): string[] {
  return [...new Set([shellWord(p), ...(LIVE_IN_DOUBLE_QUOTES.test(p) ? [] : [`"${p}"`])])];
}

/**
 * The `node` a shell started in `cwd` with `env` would run: the first executable file of that name on
 * PATH (an empty or relative entry is taken from `cwd`), or null. No shell and no `which`.
 */
export function nodeOnPath(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string | null {
  const windows = process.platform === "win32";
  const path = env.PATH ?? (windows ? env.Path : undefined);
  if (!path) return null;
  const names = windows ? ["node.exe", "node", "node.cmd"] : ["node"];
  for (const dir of path.split(delimiter)) {
    for (const name of names) {
      const candidate = resolve(cwd, dir, name);
      try {
        if (!statSync(candidate).isFile()) continue;
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // missing or not executable: a shell goes on to the next entry
      }
    }
  }
  return null;
}

/** Where the command will be typed: the environment and directory whose PATH decides how Node is named. */
export type CommandContext = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** The Node binary the command must run (defaults to this process's). */
  node?: string;
};

/**
 * The one code-graph command the headless run is told to type, and the one the report and
 * `--install-staged` print: Node and the real path of the CLI script the runner runs from. Node is the
 * plain word `node` when the `node` on PATH is the same binary as this process's (real paths compared),
 * since a PreToolUse hook may refuse a program named by an absolute path outside the project; else the
 * absolute path of this process's binary. `unattendedAllowedTools` allows either text as a prefix.
 */
export function unattendedCommand(cliScript: string, context: CommandContext = {}): string {
  return `${nodeWord(context).word} ${shellWord(realPath(resolve(cliScript)))}`;
}

/** How `unattendedCommand` names Node in `context`, and why (the report header says both). */
export function nodeWord(context: CommandContext = {}): { word: string; why: string } {
  const node = context.node ?? process.execPath;
  const found = nodeOnPath(context.env, context.cwd);
  if (found !== null && realPath(found) === realPath(node)) {
    return { word: "node", why: `plain node: node on PATH (${found}) is the runner's binary` };
  }
  const reason =
    found === null
      ? "no node on PATH"
      : `node on PATH is a different binary: ${found} is not the runner's ${realPath(node)}`;
  return { word: shellWord(node), why: `absolute path: ${reason}` };
}

/** The Bash rules for the CLI: this Node binary or `node`, times each spelling of each path of the script. */
function cliRules(cliScript: string): string[] {
  if (!cliScript) return [];
  return [shellWord(process.execPath), "node"].flatMap((node) =>
    bothPaths(resolve(cliScript)).flatMap((p) => spellings(p).map((word) => `Bash(${node} ${word}:*)`))
  );
}

/**
 * Tools the headless run may use without a prompt (`--allowedTools`, under `--permission-mode dontAsk`:
 * everything else is denied). Bash is limited to the bundled CLI the runner runs from and read-only git.
 * A Bash rule matches the command text as typed, so the quoted form `node "<path>"` the skill gives
 * fails a `node <path>` rule. A `${CLAUDE_PLUGIN_ROOT}` that points at another script (another version
 * directory) is a second, inferred cause of denials, not an observed one. The prompt therefore names
 * `unattendedCommand`, and the rules cover it plus the plain `node` and double-quoted spellings of the
 * same script (its real path, and the path as given when it differs); a variable or another script's
 * path stays refused. No bare `node` rule, so no `node -e`. File edits are limited to
 * `writable.stagingDir` (the staged SKILL.md files, the manifest, enrichment partials) and the
 * project's `scribe.config.json` (a concept the run adds), as absolute `Edit(//...)` rules, which also
 * cover the Write tool. Without `writable` no file may be edited; without its `configRoot` (a cleanup
 * session) the config may not.
 */
export function unattendedAllowedTools(
  cliScript: string,
  writable?: { stagingDir: string; configRoot?: string }
): string[] {
  // An absolute path starts with "/", so "/" + path is the documented `//` absolute form.
  const editRules = writable
    ? [
        ...bothPaths(writable.stagingDir).map((d) => `Edit(/${d}/**)`),
        ...(writable.configRoot
          ? bothPaths(join(writable.configRoot, "scribe.config.json")).map((f) => `Edit(/${f})`)
          : []),
      ]
    : [];
  return [
    "Read",
    ...editRules,
    "Glob",
    "Grep",
    "Skill",
    "Agent",
    "TaskCreate",
    "TaskUpdate",
    ...cliRules(cliScript),
    ...READ_ONLY_GIT,
  ];
}

/** The model line for reports and the hook message: CODE_GRAPH_UPDATE_MODEL, else the claude CLI default. */
export function updateModelLabel(env: NodeJS.ProcessEnv = process.env): string {
  const m = env[MODEL_ENV];
  return m ? `${m} (${MODEL_ENV})` : `the claude CLI's default model (set ${MODEL_ENV} to choose one, e.g. haiku)`;
}

/** How to turn the trigger off, quoted in the hook message, the report and docs/usage.md. */
export const AUTO_UPDATE_OFF_HINT = `${AUTO_UPDATE_ENV}=0 turns the trigger off`;

/** How to turn only the skill cleanups off. */
export const CLEANUP_OFF_HINT = `"skills": { "cleanup": false } in scribe.config.json turns cleanups off`;

export type UpdateState = {
  startedAt: number;
  by: "hook" | "session";
  /** Concepts the run was started for; `[]` = whatever the flow finds behind HEAD. */
  concepts: string[];
  finishedAt?: number;
  exitCode?: number | null;
  /** Hook runs: every in-scope concept was installed and stamped, and the repo-level record advanced. */
  complete?: boolean;
  /**
   * Hook runs: why the run failed in the runner (an error it or the install raised, or its report or state
   * it could not write; a refused write reads `<code> on <path>`: the hook runner was sandboxed).
   */
  refused?: string;
  /** Hook runs: the sha of the commit the runner made of the run's files. */
  commit?: string;
  /** Hook runs: why the run's result was left uncommitted. */
  uncommitted?: string;
  /** The hook has told a session that this (hook-started) run finished. */
  announced?: boolean;
  /** Hook runs: the run was skipped, not incomplete: `claude -p` reported that it is not logged in. */
  skipped?: "not-logged-in";
  /** Hook runs: no concept was behind HEAD, the run only cleans up one skill (`cleanup-run.ts`). */
  cleanupOnly?: true;
  /** Hook runs: what the run's skill cleanup did, one sentence for the hook's message. */
  cleanup?: string;
  /** Hook runs: that cleanup failed (its concept is tried again after a day). */
  cleanupFailed?: true;
};

/** The hook's one line for a skipped run: the cause and the three fixes. */
export const NOT_LOGGED_IN_LINE =
  `The skill update was skipped because claude is not logged in; nothing was changed. ` +
  `Log in, run claude setup-token for a container, or set ${AUTO_UPDATE_ENV}=0.`;

/**
 * Whether a finished `claude -p` is the not-logged-in refusal: a failed exit whose short answer (the text of
 * its result object, or plain output) says so. The output is only matched, never stored or printed, so a
 * token can not leak through this check. A long answer is a session that did work, not the refusal.
 */
export function claudeNotLoggedIn(r: { code: number | null; stdout: string; stderr: string }): boolean {
  if (r.code === null || r.code === 0) return false;
  const text = `${parseClaudeOutput(r.stdout).text}\n${r.stderr}`;
  return text.length <= 500 && /not logged in/i.test(text);
}

export type ClaimResult = { claimed: true; token: string; state: UpdateState } | { claimed: false; reason: string };

/** What the detached runner needs; handed to the injectable spawner. */
export type UpdateLaunch = {
  root: string;
  stateDir: string;
  lockToken: string;
  concepts: string[];
  cliScript: string;
  /** Start `runCleanupOnly` instead of the update run. */
  cleanupOnly?: true;
};

export type UpdateTrigger = {
  started: boolean;
  /** The started run only cleans up a skill (`concepts[0]`). */
  cleanupOnly?: true;
  /** Concept skills scribe.config.json does not declare: no run ever updates them. Each is told once. */
  undeclared?: { id: string; path: string }[];
  /** A local install (task 092): the started run commits nothing. */
  local?: true;
  /** Why nothing started (silent for the hook). */
  reason?: string;
  concepts: string[];
  /** Relative to the project root. */
  reportPath?: string;
  /** A hook-started run that finished since the last stop, announced once. */
  finished?: { exitCode: number | null; reportPath: string; concepts?: string[] } & Pick<
    UpdateState,
    "complete" | "commit" | "uncommitted" | "cleanup" | "cleanupFailed" | "cleanupOnly"
  >;
  /** No message named the settings of background runs here yet: this one does. */
  firstRun?: true;
  /** A hook-started run that was skipped (claude not logged in), told once per HEAD. */
  skipped?: "not-logged-in";
  /** Git tracks state files: the command (and where to run it) that untracks them. Told once per HEAD. */
  untrack?: { command: string; root: string };
};

export type TriggerDeps = {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Minutes; else INTERVAL_ENV, else DEFAULT_UPDATE_INTERVAL_MINUTES (the hook's default). */
  intervalMinutes?: number;
  cliScript?: string;
  /** Concepts whose skill is behind HEAD (defaults to `conceptsBehindHead`). */
  behind?: (root: string) => Promise<string[]>;
  /** HEAD sha, "" outside git (defaults to `git rev-parse HEAD`). */
  head?: (root: string) => Promise<string>;
  /** Whether a `claude` CLI can be started (defaults to a PATH lookup). */
  claudeAvailable?: () => boolean;
  /** Starts the run; the default spawns the detached runner. Must not block. */
  spawn?: (launch: UpdateLaunch) => void;
  /**
   * False when nobody can act on this stop (`noticesAllowed`, `hook-notice.ts`): tracked state files are
   * then neither named nor recorded as told. Defaults to true.
   */
  noticesAllowed?: boolean;
};

/** Where the lock, state and report live: the directory of graph.db (honours `dbPath`). */
export function updateStateDir(root: string): string | null {
  const config = tryLoadConfig(root);
  return config ? dirname(dbPathFor(config)) : null;
}

export function readUpdateState(stateDir: string): UpdateState | null {
  try {
    const s = JSON.parse(readFileSync(join(stateDir, UPDATE_STATE_FILE), "utf-8")) as UpdateState;
    return typeof s.startedAt === "number" ? s : null;
  } catch {
    return null;
  }
}

function writeUpdateState(stateDir: string, state: UpdateState): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, UPDATE_STATE_FILE), JSON.stringify(state, null, 2) + "\n");
}

/**
 * Interval in ms: explicit minutes, else the env var, else the default of whoever claims (`by`). A bad value
 * falls back to that default.
 */
export function intervalMs(
  minutes: number | undefined,
  env: NodeJS.ProcessEnv = process.env,
  by: UpdateState["by"] = "hook"
): number {
  const raw = minutes ?? (env[INTERVAL_ENV] !== undefined ? Number(env[INTERVAL_ENV]) : undefined);
  const fallback = by === "hook" ? DEFAULT_UPDATE_INTERVAL_MINUTES : DEFAULT_CLAIM_INTERVAL_MINUTES;
  const m = raw !== undefined && Number.isFinite(raw) && raw >= 0 ? raw : fallback;
  return m * 60_000;
}

/** Why a new run may not start given the last one, or null. */
export function updateBusy(state: UpdateState | null, now: number, interval: number): string | null {
  if (!state) return null;
  const at = new Date(state.startedAt).toISOString();
  if (state.finishedAt === undefined && now - state.startedAt < MAX_UPDATE_RUN_MINUTES * 60_000) {
    return `an update run started at ${at} (${state.by}) has not finished`;
  }
  if (now - state.startedAt < interval) {
    return `an update run started at ${at} (${state.by}), within the ${Math.round(interval / 60_000)}-minute minimum interval`;
  }
  return null;
}

/** A lock `takeLock` would refuse (younger than the hook timeout); a cheap check before the git scan. */
function lockIsFresh(lockPath: string): boolean {
  try {
    return Date.now() - statSync(lockPath).mtimeMs < HOOK_TIMEOUT_SECONDS * 1000;
  } catch {
    return false;
  }
}

/**
 * Claims the next update run. Takes the refresh-skills lock (refuses while anyone holds it), refuses
 * while the last run is unfinished or started within `interval`, else records the new run. With
 * `keepLock` the lock stays held and its token is returned for the runner to heartbeat and release.
 */
export function claimUpdateRun(
  stateDir: string,
  o: {
    by: UpdateState["by"];
    concepts: string[];
    now: number;
    interval: number;
    keepLock: boolean;
    cleanupOnly?: true;
  }
): ClaimResult {
  mkdirSync(stateDir, { recursive: true });
  ensureStateIgnore(stateDir);
  const lockPath = join(stateDir, LOCK_FILE);
  const kind = o.by === "hook" ? "unattended update runner" : "session claim";
  const token = takeLock(lockPath, { kind, concepts: o.concepts });
  if (!token) return { claimed: false, reason: lockHeldReason(lockPath) };
  try {
    const busy = updateBusy(readUpdateState(stateDir), o.now, o.interval);
    if (busy) {
      releaseLock(lockPath, token);
      return { claimed: false, reason: busy };
    }
    const state: UpdateState = {
      startedAt: o.now,
      by: o.by,
      concepts: o.concepts,
      ...(o.cleanupOnly ? { cleanupOnly: true as const } : {}),
    };
    writeUpdateState(stateDir, state);
    if (!o.keepLock) releaseLock(lockPath, token);
    return { claimed: true, token, state };
  } catch (err) {
    releaseLock(lockPath, token);
    throw err;
  }
}

/** Marks the current run finished (the interval still counts from its start). No-op without an unfinished run. */
export function finishUpdateRun(
  stateDir: string,
  exitCode: number | null,
  now: number = Date.now(),
  complete?: boolean,
  refused?: string,
  commit?: CommitOutcome,
  skipped?: UpdateState["skipped"],
  cleanup?: Pick<CleanupResult, "status" | "summary">
): boolean {
  const state = readUpdateState(stateDir);
  if (!state || state.finishedAt !== undefined) return false;
  writeUpdateState(stateDir, {
    ...state,
    finishedAt: now,
    exitCode,
    ...(skipped ? { skipped } : {}),
    ...(complete !== undefined ? { complete } : {}),
    ...(refused ? { refused } : {}),
    ...(cleanup?.summary ? { cleanup: cleanup.summary } : {}),
    ...(cleanup?.status === "failed" ? { cleanupFailed: true as const } : {}),
    ...(commit ? ("sha" in commit ? { commit: commit.sha } : { uncommitted: commit.reason }) : {}),
  });
  return true;
}

/** Where state files can be: next to graph.db, and `scribe-output/` (removals keep files there). */
function stateDirs(configRoot: string, stateDir: string): [string, string] {
  return [stateDir, join(configRoot, "scribe-output")];
}

/** The report's line naming the command that untracks state files and `.ast.json`, or none. The runner never runs it. */
function untrackReportLines(configRoot: string, stateDir: string, dbName?: string): string[] {
  const command = untrackTrackedCommand(configRoot, configRoot, stateDirs(configRoot, stateDir), dbName);
  return command
    ? [
        `- git tracks files code-graph keeps out of git (state files, .ast.json cache); to untrack them, run in ${configRoot}: \`${command}\``,
      ]
    : [];
}

/** `pendingRenamesSection`, or a section saying why it could not be built: a report is never lost to it. */
function pendingRenamesLines(stateDir: string, configRoot: string, command?: string): string[] {
  try {
    return pendingRenamesSection(stateDir, configRoot, command);
  } catch (err) {
    const why = (err as Error).message.replace(/\s+/g, " ");
    return ["## Ambiguous renames left for a person", "", `The section could not be built: ${why}`];
  }
}

const LINKED_STAMPS_NOTE =
  "linked worktree: already stamped concept skills and the repo-level record are left for the main checkout, which stamps after the merge";

/**
 * `refresh-skills --finish-update` (a session's run): marks it finished and, when it was unfinished,
 * writes `UPDATE_REPORT_FILE` with the ambiguous renames still left for a person, so a session run
 * lists them like a hook run. Returns whether a run was finished and those lines (also for stdout), and
 * in a linked worktree the line saying which stamps stay with the main checkout.
 */
export function finishSessionRun(
  root: string,
  now: number = Date.now()
): { finished: boolean; pending: string[]; note?: string } {
  const config = tryLoadConfig(root);
  if (!config) return { finished: false, pending: [] };
  const stateDir = dirname(dbPathFor(config));
  const state = readUpdateState(stateDir);
  const note = checkoutOf(config.configRoot)?.linked ? LINKED_STAMPS_NOTE : undefined;
  const said = note ? { note } : {};
  // Only a session's own claim: a stray --finish-update must not end a hook run that the runner still
  // holds, nor overwrite the report the runner will write.
  if (state?.by !== "session" || !finishUpdateRun(stateDir, 0, now)) return { finished: false, pending: [], ...said };
  const pending = pendingRenamesLines(stateDir, config.configRoot);
  const lines = [
    `# update-concept-skills (session run)`,
    ``,
    `- finished: ${new Date(now).toISOString()}`,
    `- concepts: ${state.concepts.join(", ") || "(all)"}`,
    `- the session's own report holds the details; changes are left uncommitted (a session's own run never commits): review with git diff`,
    ...(note ? [`- ${note}`] : []),
    ...untrackReportLines(config.configRoot, stateDir, basename(dbPathFor(config))),
    ...(pending.length > 0 ? ["", ...pending] : []),
  ];
  writeFileSync(join(stateDir, UPDATE_REPORT_FILE), lines.join("\n") + "\n");
  return { finished: true, pending, ...said };
}

async function defaultSelfStamp(root: string, concepts: string[]): Promise<Map<string, JustifyingCommit[]>> {
  const { selfStampable } = await import("../skills/report.js");
  return selfStampable(root, concepts);
}

/**
 * Concept keys with a commit since their skill's `last-update` that `skills status` counts (countable windows
 * only; a commit that updated the SKILL.md is not one), leaving out those that only code-graph's own commits
 * put behind. A marked skill whose `last-update` is empty or names no commit (malformed, unknown to git) is
 * behind too, but only where HEAD resolves: outside git, or for a concept with no marked skill, nothing is.
 */
export async function conceptsBehindHead(root: string): Promise<string[]> {
  const { behindOnlyBySubject, conceptSkillsStatus } = await import("../skills/report.js");
  const report = await conceptSkillsStatus(root);
  const badStamp = (c: (typeof report.concepts)[number]) =>
    report.head !== "" && c.skill !== null && (c.lastUpdate === "" || c.unknownFreshness === true);
  const behind = report.concepts
    .filter((c) => c.concept !== null && ((c.commitsSince ?? 0) > 0 || badStamp(c)))
    .map((c) => c.concept as string);
  const own = await behindOnlyBySubject(root, behind, [COMMIT_SUBJECT, REFRESH_SUBJECT, CLEANUP_SUBJECT]);
  return behind.filter((c) => !own.has(c));
}

async function gitHead(root: string): Promise<string> {
  const { headSha } = await import("../skills/report.js");
  return headSha(root);
}

/** True when an executable named `name` is on PATH. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const exts = process.platform === "win32" ? ["", ".cmd", ".exe"] : [""];
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) if (existsSync(join(dir, name + ext))) return true;
  }
  return false;
}

/** Variables of the terminal multiplexer herdr; it links a pane to a Claude session through them. */
const HERDR_ENV_PREFIX = "HERDR_";

/**
 * A copy of `env` without any variable whose name starts with `HERDR_` (prefix match, no list of names).
 * Unattended sessions must not inherit them: herdr links the terminal's pane to the session that reports
 * these variables, and an update session hijacked the manager's pane link. `env` itself is not modified.
 */
export function withoutHerdrEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith(HERDR_ENV_PREFIX)));
}

/** The default spawner: the runner (`refresh-skills --run-update`) as a detached process the hook never waits on. */
export function spawnDetachedRunner(launch: UpdateLaunch): void {
  const args = [
    ...process.execArgv,
    launch.cliScript,
    "--root",
    launch.root,
    "refresh-skills",
    "--run-update",
    launch.lockToken,
    ...(launch.concepts.length > 0 ? ["--concepts", launch.concepts.join(",")] : []),
    ...(launch.cleanupOnly ? ["--cleanup-only"] : []),
  ];
  const child = spawn(process.execPath, args, {
    cwd: launch.root,
    detached: true,
    stdio: "ignore",
    env: { ...withoutHerdrEnv(process.env), [UNATTENDED_ENV]: "1", [UNATTENDED_ROOT_ENV]: launch.root },
  });
  child.on("error", () => {}); // the runner records its own failure; a spawn error must not reach the hook
  child.unref();
}

/** Tells a later stop, once, that a hook-started run finished (taken under the lock; skipped when it is held). */
function takeFinishedAnnouncement(
  stateDir: string,
  root: string,
  allowed: boolean,
  dbName: string
): { finished?: UpdateTrigger["finished"]; skipped?: UpdateTrigger["skipped"] } {
  const state = readUpdateState(stateDir);
  if (!state || state.by !== "hook" || state.finishedAt === undefined || state.announced) return {};
  // A skipped run is told once per HEAD, and only to a stop a person can answer (that stop is not spent otherwise).
  if (state.skipped && !allowed) return {};
  const lockPath = join(stateDir, LOCK_FILE);
  const token = takeLock(lockPath, { kind: "hook refresh", concepts: [] });
  if (!token) return {};
  try {
    const fresh = readUpdateState(stateDir);
    if (!fresh || fresh.startedAt !== state.startedAt || fresh.announced) return {};
    writeUpdateState(stateDir, { ...fresh, announced: true });
    if (fresh.skipped) return takeLoginNotice(allowed, root, stateDir, dbName) ? { skipped: fresh.skipped } : {};
    return {
      finished: {
        exitCode: fresh.exitCode ?? null,
        reportPath: relative(root, join(stateDir, UPDATE_REPORT_FILE)),
        ...(fresh.complete !== undefined ? { complete: fresh.complete } : {}),
        ...(fresh.commit ? { commit: fresh.commit } : {}),
        ...(fresh.uncommitted ? { uncommitted: fresh.uncommitted } : {}),
        ...(fresh.concepts.length > 0 ? { concepts: fresh.concepts } : {}),
        ...(fresh.cleanup ? { cleanup: fresh.cleanup } : {}),
        ...(fresh.cleanupFailed ? { cleanupFailed: true as const } : {}),
        ...(fresh.cleanupOnly ? { cleanupOnly: true as const } : {}),
      },
    };
  } finally {
    releaseLock(lockPath, token);
  }
}

/** `undeclaredSkills`, or [] when the skills cannot be read: neither the hook nor a report is lost to it. */
async function undeclaredIn(root: string): Promise<{ id: string; path: string }[]> {
  try {
    const { undeclaredSkills } = await import("../skills/report.js");
    return await undeclaredSkills(root);
  } catch {
    return [];
  }
}

/** The report's line naming the concept skills scribe.config.json does not declare, or none. */
export async function undeclaredReportLines(root: string): Promise<string[]> {
  const skills = await undeclaredIn(root);
  return skills.length > 0
    ? [`- never updated or cleaned up (not declared in scribe.config.json): ${skills.map((s) => s.path).join(", ")}`]
    : [];
}

/**
 * The hook trigger. When some concept skill is behind HEAD, or none is but one is due for a cleanup, no
 * run is unfinished or within the interval, the lock is free and a `claude` CLI exists, claims a run
 * (keeping the lock) and hands it to `deps.spawn`. Never throws for an expected condition; every refusal is a `reason`.
 */
export async function maybeStartUpdate(cwd: string, deps: TriggerDeps = {}): Promise<UpdateTrigger> {
  const env = deps.env ?? process.env;
  const now = (deps.now ?? Date.now)();
  const none = (reason: string, extra: Partial<UpdateTrigger> = {}): UpdateTrigger => ({
    started: false,
    reason,
    concepts: [],
    ...extra,
  });

  if (env[UNATTENDED_ENV]) return none("inside an unattended update run");
  // A linked worktree's own scribe step owns its branch's concept skills; main catches up after the merge.
  if (checkoutOf(cwd)?.linked) return none("a linked git worktree");
  if (/^(0|false|off|no)$/i.test(env[AUTO_UPDATE_ENV] ?? "")) return none(`disabled by ${AUTO_UPDATE_ENV}`);
  const config = tryLoadConfig(cwd);
  if (!config) return none("no scribe.config.json");
  if (Object.keys(config.concepts).length === 0) return none("no concepts configured");
  const root = config.configRoot;
  const stateDir = dirname(dbPathFor(config));
  const { finished, skipped } = existsSync(stateDir)
    ? takeFinishedAnnouncement(stateDir, root, deps.noticesAllowed ?? true, basename(dbPathFor(config)))
    : {};
  const command = takeUntrackNotice(
    deps.noticesAllowed ?? true,
    root,
    stateDir,
    stateDirs(root, stateDir),
    basename(dbPathFor(config))
  );
  const undeclared =
    (deps.noticesAllowed ?? true)
      ? takeUndeclaredNotice(await undeclaredIn(root), stateDir, basename(dbPathFor(config)))
      : [];
  const extra = {
    ...(finished ? { finished } : {}),
    ...(skipped ? { skipped } : {}),
    ...(undeclared.length > 0 ? { undeclared } : {}),
    ...(command ? { untrack: { command, root } } : {}),
  };

  const interval = intervalMs(deps.intervalMinutes, env);
  const busy = updateBusy(readUpdateState(stateDir), now, interval);
  if (busy) return none(busy, extra);
  if (lockIsFresh(join(stateDir, LOCK_FILE))) {
    return none(lockHeldReason(join(stateDir, LOCK_FILE)), extra);
  }

  const head = await (deps.head ?? gitHead)(root);
  if (!head) return none("not a git repository", extra);
  const headFile = join(stateDir, UPDATE_HEAD_FILE);
  const knownCurrent = existsSync(headFile) && readFileSync(headFile, "utf-8").trim() === head;
  let concepts = knownCurrent ? [] : await (deps.behind ?? conceptsBehindHead)(root);
  let mode: { cleanupOnly?: true } = {};
  if (concepts.length === 0) {
    if (!knownCurrent && existsSync(stateDir)) {
      ensureStateIgnore(stateDir);
      writeFileSync(headFile, head + "\n");
    }
    // Nothing to update: a skill that has grown too long is cleaned up instead, one per run.
    const next = (await dueCleanups(config, stateDir, env, now)).due[0];
    if (!next) return none("no concept behind HEAD", extra);
    concepts = [next.concept];
    mode = { cleanupOnly: true };
  }
  if (!(deps.claudeAvailable ?? (() => onPath("claude", env)))()) return none("no claude CLI on PATH", extra);

  const claim = claimUpdateRun(stateDir, { by: "hook", concepts, now, interval, keepLock: true, ...mode });
  if (!claim.claimed) return none(claim.reason, extra);
  // Before the runner starts, which snapshots the checkout: nothing is written here after that.
  const firstRun = takeSettingsNotice(deps.noticesAllowed ?? true, stateDir, basename(dbPathFor(config)));
  try {
    (deps.spawn ?? spawnDetachedRunner)({
      root,
      stateDir,
      lockToken: claim.token,
      concepts,
      cliScript: deps.cliScript ?? process.argv[1] ?? "",
      ...mode,
    });
  } catch (err) {
    finishUpdateRun(stateDir, null, now);
    releaseLock(join(stateDir, LOCK_FILE), claim.token);
    return none(`could not start the update run: ${(err as Error).message}`, extra);
  }
  return {
    started: true,
    ...mode,
    concepts,
    reportPath: relative(root, join(stateDir, UPDATE_REPORT_FILE)),
    ...(readInstallMode(root) === "local" ? { local: true as const } : {}),
    ...(firstRun ? { firstRun: true as const } : {}),
    ...extra,
  };
}

/** What the hook tells of a finished run. */
function finishedItems(run: NonNullable<UpdateTrigger["finished"]>): HookItem[] {
  const items: HookItem[] = [];
  const { commit, uncommitted, concepts = [], exitCode, reportPath: report } = run;
  const failed = run.complete === false || (run.complete === undefined && exitCode !== 0);
  if (!run.cleanupOnly) {
    const saved = commit
      ? `Committed as ${commit}.`
      : uncommitted === LOCAL_NO_COMMIT_REASON
        ? `Nothing was committed because ${uncommitted}.`
        : `Left uncommitted${uncommitted ? ` because ${uncommitted}` : ""}; review with git diff.`;
    items.push(
      failed
        ? {
            section: "needs-you",
            text:
              `The skill update is incomplete (claude exit ${exitCode ?? "unknown"}). ` +
              `The report lists what is left under "To finish". ${saved}`,
            report,
          }
        : {
            section: "done",
            text:
              (concepts.length > 0
                ? `Updated ${count(concepts.length, "skill")}: ${concepts.join(", ")}.`
                : `The skill update finished.`) + ` ${saved}`,
            report,
          }
    );
  }
  if (run.cleanup || run.cleanupOnly) {
    const cleanupFailed = run.cleanupFailed || (run.cleanupOnly && failed);
    items.push({
      section: cleanupFailed ? "not-finished" : "done",
      text: run.cleanup ?? (cleanupFailed ? "The skill cleanup failed." : "The skill cleanup had nothing left to do."),
      report,
    });
  }
  return items;
}

/** What the hook tells of a run it just started; the settings only the first time, since runs use tokens. */
function startedItem(t: UpdateTrigger, env: NodeJS.ProcessEnv): HookItem {
  const names = t.concepts.join(", ");
  const local = t.local ? " (local install, nothing will be committed)" : "";
  return {
    section: "running",
    text: t.cleanupOnly
      ? `Cleaning up the ${names} skill, which has grown too long.`
      : `Updating ${count(t.concepts.length, "skill")} whose code changed: ${names}${local}.`,
    ...(t.firstRun
      ? {
          notes: [
            `Background runs use tokens. Model: ${updateModelLabel(env)}.`,
            `To turn them off: ${AUTO_UPDATE_OFF_HINT}; ${CLEANUP_OFF_HINT}.`,
            ...(t.local ? [] : [`Each run commits its own files; ${AUTO_COMMIT_ENV}=0 leaves them uncommitted.`]),
          ],
        }
      : {}),
    report: `${t.reportPath} (written when the run ends)`,
  };
}

/** What the hook tells of the trigger; [] when there is nothing to say (a refusal is silent). */
export function updateItems(t: UpdateTrigger, env: NodeJS.ProcessEnv = process.env): HookItem[] {
  const items = t.finished ? finishedItems(t.finished) : [];
  if (t.skipped) items.push({ section: "needs-you", text: NOT_LOGGED_IN_LINE });
  if (t.started) items.push(startedItem(t, env));
  for (const { id } of t.undeclared ?? []) {
    items.push({
      section: "needs-you",
      text: `${id} is not in scribe.config.json, so it is never updated. Add it, or ignore this if it is on purpose:`,
      command: `/code-graph:add-concept ${id}`,
    });
  }
  if (t.untrack) {
    items.push({
      section: "needs-you",
      text: `Git tracks files code-graph keeps out of git (its state files or the rebuildable .ast.json cache). To untrack them (they stay on disk), run in ${t.untrack.root}:`,
      command: t.untrack.command,
    });
  }
  return items;
}

/** `updateItems` as a message of its own, or null. */
export const updateHookMessage = (t: UpdateTrigger, env: NodeJS.ProcessEnv = process.env): string | null =>
  renderHookMessage(updateItems(t, env));

/** Prompt marker for a run the runner already claimed (the skill keys on it, never on an env var). */
export const CLAIMED_BY_RUNNER = "claimed: by the runner; do not run --claim-update or --finish-update";

/**
 * The headless run's prompt: the plugin skill, in unattended mode, for the concepts the hook found.
 * Everything the session must know is in it (scope, staging dir, that the run is already claimed):
 * the allowlist gives it no way to read the environment.
 */
export function unattendedPrompt(
  concepts: string[],
  stagingDir?: string,
  cliScript?: string,
  context?: CommandContext
): string {
  const scope = concepts.length > 0 ? `concepts behind HEAD: ${concepts.join(", ")}` : "every concept behind HEAD";
  const staging = stagingDir ? `; staging: ${stagingDir}` : "";
  const cmd = cliScript ? unattendedCommand(cliScript, context) : null;
  return (
    `/code-graph:update-concept-skills unattended (started by the code-graph Stop hook; ${scope}${staging}; ` +
    `${cmd ? `command: ${cmd} ; ` : ""}${CLAIMED_BY_RUNNER}). ` +
    `Run the skill's unattended mode: ask nothing, do not commit, end with the skill's report.` +
    (cmd
      ? ` Wherever a skill says cg or runs code-graph.cjs, type exactly this and then the arguments: ${cmd}\n` +
        `Any other spelling of that command is denied. Give every subagent the same rule.`
      : "")
  );
}

export type ClaudeRun = (
  args: string[],
  o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
) => Promise<{
  code: number | null;
  stdout: string;
  stderr: string;
  /** No process was started (the spawn failed), as opposed to one that ended without an exit code. */
  notStarted?: boolean;
}>;

/** Runs `claude` with `args`, collecting its output; a missing CLI resolves with code null and the error. */
const runClaude: ClaudeRun = (args, o) =>
  new Promise((resolveRun) => {
    let stdout = "";
    let stderr = "";
    const child = spawn("claude", args, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), o.timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolveRun({ code: null, stdout, stderr: stderr + String(err.message), notStarted: child.pid === undefined });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolveRun({ code, stdout, stderr });
    });
  });

/**
 * The runner's failure line for an error it could not report in the report file: a refused write
 * (EPERM, EROFS, EACCES) names its path and says the hook runner was sandboxed.
 */
export function refusedText(err: unknown, fallbackPath: string): string {
  const e = err as NodeJS.ErrnoException;
  if (isWriteBlocked(err)) {
    return `${e.code ?? "EPERM"} on ${e.path ?? fallbackPath}: the hook runner was sandboxed (or the tree is read-only)`;
  }
  return e?.message ?? String(err);
}

/** Keeps the runner's lock fresh until the returned function is called. */
export function startHeartbeat(lockPath: string, lockToken: string): () => void {
  const heartbeat = setInterval(() => {
    try {
      if (parseLock(readFileSync(lockPath, "utf-8")).token === lockToken) {
        const t = new Date();
        utimesSync(lockPath, t, t);
      }
    } catch {
      // lock gone or replaced: nothing to keep alive
    }
  }, HEARTBEAT_MS);
  return () => clearInterval(heartbeat);
}

/** The flags of every headless session, after its prompt. */
function sessionFlags(env: NodeJS.ProcessEnv, allowedTools: string[]): string[] {
  return [
    "--permission-mode",
    UNATTENDED_PERMISSION_MODE,
    // One result object with the session's text, tokens, cost and model (`claude-output.ts`).
    "--output-format",
    "json",
    ...(env[MODEL_ENV] ? ["--model", env[MODEL_ENV] as string] : []),
    ...(env[PLUGIN_DIR_ENV] ? ["--plugin-dir", env[PLUGIN_DIR_ENV] as string] : []),
    "--allowedTools",
    ...allowedTools,
  ];
}

/**
 * The run's skill cleanup (`runCleanup`) with a real headless session, which gets no code-graph command and
 * may edit only the staged copy. `exclude`: concepts that must keep their SKILL.md as it is.
 */
export function cleanupStep(o: {
  root: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
  cliScript: string;
  claude?: ClaudeRun | undefined;
  cli?: CliRun | undefined;
  exclude?: string[];
}): Promise<CleanupResult> {
  const config = tryLoadConfig(o.root);
  if (!config) return Promise.resolve({ status: "none", summary: "", lines: [], exitCode: null });
  const env = { ...o.env, [UNATTENDED_ENV]: "1", [UNATTENDED_ROOT_ENV]: config.configRoot };
  const session: CleanupSession = async ({ prompt, stagingDir, timeoutMs }) => {
    const args = ["-p", prompt, ...sessionFlags(env, unattendedAllowedTools("", { stagingDir }))];
    try {
      return await (o.claude ?? runClaude)(args, { cwd: o.root, env, timeoutMs });
    } catch (err) {
      return { code: null, stdout: "", stderr: (err as Error).message };
    }
  };
  return runCleanup({
    config,
    stateDir: o.stateDir,
    env,
    cli: o.cli ?? nodeCli(o.cliScript, config.configRoot),
    session,
    notLoggedIn: claudeNotLoggedIn,
    deadline: (readUpdateState(o.stateDir)?.startedAt ?? Date.now()) + MAX_UPDATE_RUN_MINUTES * 60_000,
    exclude: o.exclude ?? [],
  });
}

/**
 * The self-stamp of a run with no behind concept (the cleanup-only run): stamps the covered concepts whose
 * SKILL.md moved with the code, refreshes their graph and commits that by itself, as the update run does.
 * Null when there is nothing to stamp: then nothing is written, the repo-level record included.
 */
export async function selfStampStep(o: {
  root: string;
  env: NodeJS.ProcessEnv;
  cliScript: string;
  cli?: CliRun | undefined;
}): Promise<{ lines: string[]; complete: boolean; unfinished: string[]; commit?: CommitOutcome } | null> {
  const config = tryLoadConfig(o.root);
  if (!config) return null;
  const { configRoot } = config;
  const found = await defaultSelfStamp(o.root, Object.keys(config.concepts ?? {})).catch(() => null);
  if (!found || found.size === 0) return null;
  const env = { ...o.env, [UNATTENDED_ENV]: "1", [UNATTENDED_ROOT_ENV]: configRoot };
  const dbPath = dbPathFor(config);
  const stateDir = dirname(dbPath);
  const stagingDir = stagingDirFor(stateDir);
  const command = unattendedCommand(o.cliScript, { env: o.env, cwd: o.root });
  const snapshot = await snapshotBeforeRun(config, o.env);
  const artifacts = captureArtifacts(config);
  const configBefore = readFileSync(join(configRoot, "scribe.config.json"), "utf-8");
  const install = await installStaged({
    config,
    stagingDir,
    dbPath,
    inScope: [],
    cli: o.cli ?? nodeCli(o.cliScript, configRoot),
    baselines: {},
    command,
    selfStamped: [...found].map(([id, commits]) => ({ id, commits })),
    noSession: true,
    keepStaging: true,
  });
  const unfinished = (install.unfinished ?? []).map((u) => u.id);
  const lines = [...install.lines];
  await refreshLocalExclude(configRoot);
  const dropped = await restoreFailedArtifacts({ before: artifacts, snapshot, configRoot, failed: unfinished, env });
  lines.push(...dropped.map((n) => `- ${n}`));
  const owned = declarationOwnership(configRoot, configBefore, install.finished ?? [], install.complete);
  const output = join(configRoot, "scribe-output");
  if (existsSync(output)) ensureStateIgnore(output);
  const commit = await commitRun({
    snapshot,
    config: tryLoadConfig(o.root),
    concepts: [...found.keys()],
    finished: { ids: (install.finished ?? []).filter((id) => !owned.concerned.includes(id)), config: owned.commit },
    ignoreFiles: [stateDir, output].map((dir) => join(dir, STATE_IGNORE_FILE)),
    dbName: basename(dbPath),
    summary: install.lines,
    env,
  });
  lines.push(
    readInstallMode(configRoot) === "local"
      ? `- local install: nothing was committed because ${LOCAL_NO_COMMIT_REASON}; the files stay on disk, excluded from git`
      : "sha" in commit
        ? `- commit: ${commit.sha} ${commit.subject} (${commit.files.length} file(s))` +
          (commit.trouble ? `; git reported: ${commit.trouble}` : "")
        : `- changes are left uncommitted (review with git diff) because ${commit.reason}`
  );
  if (!install.complete) {
    const toFinish = await toFinishSection({
      config,
      configRoot,
      stagingDir,
      stagedByThisRun: false,
      graph: existsSync(dbPath),
      command,
      unfinished: install.unfinished ?? [],
    });
    lines.push("", ...toFinish);
  }
  return { lines, complete: install.complete, unfinished, commit };
}

/**
 * The detached runner (`refresh-skills --run-update <token>`): heartbeats the lock it was handed, runs
 * `claude -p` on the update-concept-skills skill, writes the report, marks the run finished and
 * releases the lock. A complete run's files are committed (`update-commit.ts`). Returns the claude exit
 * code (null when it could not start).
 */
export async function runUpdate(
  root: string,
  lockToken: string,
  concepts: string[],
  o: {
    claude?: ClaudeRun;
    env?: NodeJS.ProcessEnv;
    cliScript?: string;
    cli?: CliRun;
    /** Which of `concepts` already moved their SKILL.md with the code (defaults to `selfStampable`). */
    selfStamp?: (root: string, concepts: string[]) => Promise<Map<string, JustifyingCommit[]>>;
  } = {}
): Promise<number | null> {
  const originalConcepts = concepts;
  const config = tryLoadConfig(root);
  const configRoot = config?.configRoot ?? root;
  const stateDir = config ? dirname(dbPathFor(config)) : join(root, "scribe-output");
  const cliScript = o.cliScript ?? process.argv[1] ?? "";
  const lockPath = join(stateDir, LOCK_FILE);
  const stagingDir = stagingDirFor(stateDir);
  // Concepts whose SKILL.md moved with the code are stamped by the runner itself, without a session.
  let selfStamped: { id: string; commits: JustifyingCommit[] }[] = [];
  let noSession = false;
  let stagedByThisRun = false;
  let env: NodeJS.ProcessEnv = o.env ?? process.env;
  // One command text for the prompt and the report, from the PATH the session is started with.
  const commandContext: CommandContext = { env, cwd: root };
  const command = unattendedCommand(cliScript, commandContext);
  const commandForm = nodeWord(commandContext).why;
  /** Why the stale-draft record could not be written, when it could not. */
  let unrecorded: string | null = null;
  /** The record as the runner holds it: written from here, never rebuilt from the file the run left. */
  let baselines: StagedBaselines = {};
  let result: Awaited<ReturnType<ClaudeRun>> = { code: null, stdout: "", stderr: "" };
  let install: InstallResult = { complete: false, lines: [] };
  let runFailure: string | null = null;
  /** Set when `claude -p` reported it is not logged in: the run is a skip, neither complete nor incomplete. */
  let skipped: UpdateState["skipped"];
  /** What the run may write and what was uncommitted before it; taken before anything is written. */
  let snapshot: RunSnapshot = { blocked: "the run ended before it recorded the state of the tree" };
  /** Every concept the run was for or wrote to: their files are the ones it may commit. */
  const runConcepts = new Set<string>(concepts);
  let committed: CommitOutcome = { reason: "the run failed" };
  /** The `sub-concepts/` files the install wrote for finished concepts: committed by name. */
  let subFiles: string[] = [];
  /** The run's result, decided here only: the report, the state file and any later step ask this. */
  const isComplete = (): boolean => install.complete && !runFailure;
  /** Every concept of the run, left to finish: for the ends where the install never ran. */
  const allUnfinished = (why: string): UnfinishedConcept[] => [
    ...concepts
      .filter((id) => !selfStamped.some((s) => s.id === id))
      .map((id) => ({ id, why, step: "revise" as const })),
    ...selfStamped.map(({ id }) => ({ id, why, step: "reviewed" as const })),
  ];
  const notInstalled = (why: string): InstallResult => ({
    complete: false,
    lines: ["## Installed by the runner", "", `- status: **incomplete**; ${why}`],
    unfinished: allUnfinished(why),
  });
  /** The config rollback for a session whose staged files were not installed. */
  const rolledBack = (result: InstallResult, before?: { text: string }, whole?: boolean): InstallResult => {
    if (!before) return result;
    const failed = (result.unfinished ?? []).map((u) => u.id);
    const back = rollbackDeclarations({
      root: configRoot,
      stagingDir,
      before: before.text,
      failed,
      finished: [],
      session: stagedByThisRun,
      ...(whole ? { whole } : {}),
    });
    const why = "created by this run, then removed from scribe.config.json because it was not finished";
    return {
      ...result,
      lines: [
        ...result.lines,
        ...(back.error ? [`- failed: could not roll back scribe.config.json: ${back.error.message}`] : []),
        ...rollbackNotes(back).map((n) => `- ${n}`),
      ],
      unfinished: [
        ...(result.unfinished ?? []),
        ...back.undeclared.filter((id) => !failed.includes(id)).map((id) => ({ id, why, step: "revise" as const })),
      ],
      ...(back.error ? { configStuck: true } : {}),
      finished: [],
    };
  };
  /** Each concept's generated files before the session, to put back for one it does not finish. */
  let artifacts: RunArtifacts = { declared: new Set(), files: null };
  let configBefore: { text: string; concepts: string[] } | undefined;
  adoptLock(lockPath, lockToken);
  const stopHeartbeat = startHeartbeat(lockPath, lockToken);
  let cleanup: CleanupResult | null = null;
  // Everything that can fail is inside this try: whatever throws, the run is finished and the lock released.
  try {
    try {
      // Before anything is written: the commit afterwards must know what was already uncommitted.
      snapshot = await snapshotBeforeRun(config, env);
      artifacts = captureArtifacts(config);
      ensureStateIgnore(stateDir, config ? basename(dbPathFor(config)) : undefined);
      try {
        const scope = concepts.length > 0 ? concepts : await conceptsBehindHead(root);
        for (const id of scope) runConcepts.add(id);
        // A concept whose commits all updated its skill is not behind, so it is never in `scope`: every
        // started run stamps those too (their recorded commit is older than the covered ones).
        const declared = Object.keys(config?.concepts ?? {});
        const found = await (o.selfStamp ?? defaultSelfStamp)(root, [...new Set([...scope, ...declared])]);
        selfStamped = [...found].map(([id, commits]) => ({ id, commits }));
        for (const id of found.keys()) runConcepts.add(id);
        if (selfStamped.length > 0) concepts = scope.filter((c) => !found.has(c));
      } catch {
        selfStamped = []; // the check is an optimisation: any failure sends everything to the session
      }
      noSession = selfStamped.length > 0 && concepts.length === 0;
      // A runner that cannot even reset its staging dir is sandboxed (or on a read-only tree): claude is
      // not started (no tokens spent on a run whose files could not be installed).
      let refusedStaging: RefusedWrite | null = null;
      try {
        const text = readFileSync(join(configRoot, "scribe.config.json"), "utf-8");
        configBefore = { text, concepts: Object.keys(config?.concepts ?? {}) };
      } catch {
        // no readable config: nothing to roll back to
      }
      try {
        if (!noSession) {
          resetStaging(stagingDir);
          stagedByThisRun = true;
        }
      } catch (err) {
        if (isWriteBlocked(err)) refusedStaging = { code: err.code ?? "EPERM", path: stagingDir };
        // any other failure shows up below as a missing manifest
      }
      // What the drafts will be written against, for `--install-staged` to refuse a stale one. Taken before
      // the session, so a SKILL.md edited while it runs counts as changed and a killed run keeps a record.
      if (stagedByThisRun && config) {
        baselines = await snapshotBaselines(config);
        unrecorded = writeStagedBaselines(stagingDir, baselines);
      }
      env = { ...env, [UNATTENDED_ENV]: "1", [UNATTENDED_ROOT_ENV]: configRoot };
      if (refusedStaging) {
        result = {
          code: null,
          stdout: "",
          stderr: `${refusedStaging.code}: could not reset ${refusedStaging.path}`,
          notStarted: true,
        };
      } else if (noSession) {
        result = { code: 0, stdout: "", stderr: "" };
      } else {
        const args = [
          "-p",
          unattendedPrompt(concepts, stagingDir, cliScript, commandContext),
          ...sessionFlags(env, unattendedAllowedTools(cliScript, { stagingDir, configRoot })),
        ];
        try {
          // The session's extracts go to staging, so the checkout's .ast.json files stay as committed meanwhile.
          result = await (o.claude ?? runClaude)(args, {
            cwd: root,
            env: { ...env, [AST_STAGING_ENV]: join(stagingDir, ".ast") },
            timeoutMs: MAX_UPDATE_RUN_MINUTES * 60_000,
          });
        } catch (err) {
          result = { code: null, stdout: "", stderr: (err as Error).message, notStarted: true };
        }
      }
      // claude is not logged in: a skip. Nothing is installed, stamped or committed, and the state ends clean.
      if (claudeNotLoggedIn(result)) {
        skipped = "not-logged-in";
        try {
          removeStaging(stagingDir);
        } catch {
          // an unremovable staging dir is reset by the next run
        }
        stagedByThisRun = false;
      }
      // Before anything is installed, the record is written again from memory, so one deleted or rewritten
      // while the session ran is not trusted. Only a concept the run's config did not declare is added, and
      // only to the file, for a later `--install-staged`: its bytes are read after the session, so the
      // install below holds no record for it. A declared one without an entry (unread, or its skill path
      // moved) stays unchecked.
      if (stagedByThisRun) {
        const after = config ? tryLoadConfig(root) : null;
        const added =
          config && after ? await snapshotBaselines(after, (id) => !Object.hasOwn(config.concepts, id)) : {};
        unrecorded = writeStagedBaselines(stagingDir, { ...baselines, ...added });
      }
      // Install what the session staged (still holding the lock: the heartbeat runs until the end).
      let installConfig: ReturnType<typeof tryLoadConfig> = null;
      if (skipped) {
        install = {
          complete: false,
          lines: [
            "## Skipped",
            "",
            `- claude is not logged in, so nothing was staged, installed, stamped or committed; log in, run \`claude setup-token\` for a container, or set ${AUTO_UPDATE_ENV}=0`,
          ],
        };
      } else if (refusedStaging) {
        install = {
          complete: false,
          refused: [refusedStaging],
          unfinished: allUnfinished("claude was not started: the runner could not write its staging directory"),
          lines: [
            "## Installed by the runner",
            "",
            `- status: **incomplete**; claude was not started: the runner could not write its staging directory`,
            `- refused: ${refusedStaging.code} on ${refusedStaging.path}`,
            `- ${SANDBOXED_RUNNER}`,
          ],
        };
      } else if (result.code !== 0) {
        install = rolledBack(
          notInstalled(
            `claude did not exit 0, so nothing staged was installed (kept in ${relative(configRoot, stagingDir)})`
          ),
          configBefore
        );
      } else if (!(installConfig = tryLoadConfig(root))) {
        // Reloaded after the session: a concept it added to scribe.config.json must be known to the install.
        install = rolledBack(
          notInstalled("scribe.config.json is missing or invalid after the session"),
          configBefore,
          true
        );
      } else {
        install = await installStaged({
          config: installConfig,
          stagingDir,
          dbPath: dbPathFor(installConfig),
          inScope: concepts,
          cli: o.cli ?? nodeCli(cliScript, configRoot),
          baselines,
          command,
          ...(configBefore ? { configBefore } : {}),
          ...(selfStamped.length > 0 ? { selfStamped } : {}),
          ...(noSession ? { noSession } : {}),
        });
        for (const id of install.concepts ?? []) runConcepts.add(id);
        subFiles = install.extraFiles ?? [];
      }
    } catch (err) {
      // Anything the runner or the install raised: the run still ends INCOMPLETE, with a report.
      runFailure = refusedText(err, stateDir);
      install = notInstalled(runFailure);
    }
    // A local install: new concept skills and runner files are excluded, never tracked or committed.
    await refreshLocalExclude(configRoot);
    // An incomplete run commits the concepts it finished; a skipped or crashed one commits nothing.
    if (!skipped && !runFailure) {
      const failed = (install.unfinished ?? []).map((u) => u.id);
      const dropped = await restoreFailedArtifacts({ before: artifacts, snapshot, configRoot, failed, env });
      install = { ...install, lines: [...install.lines, ...dropped.map((n) => `- ${n}`)] };
      const after = tryLoadConfig(root);
      // An unattended removal keeps the enriched file under scribe-output/, wherever graph.db is.
      const output = join(configRoot, "scribe-output");
      if (existsSync(output)) ensureStateIgnore(output);
      // An incomplete run commits only what its finished concepts own; the rest is left and named.
      // A complete run follows the same rule (task 097): its files by name, never a concept folder, and
      // scribe.config.json only when every difference is its own (its repo-level record included).
      let finished: { ids: string[]; config: boolean } | undefined;
      {
        const ids = install.finished ?? [];
        const owned = configBefore ? declarationOwnership(configRoot, configBefore.text, ids, install.complete) : null;
        finished = {
          ids: ids.filter((id) => !owned?.concerned.includes(id)),
          config: owned?.commit ?? false,
        };
        if (owned && !owned.commit) {
          const also = owned.concerned.length > 0 ? `, nor is ${owned.concerned.join(", ")}` : "";
          const note = `scribe.config.json is not committed${also}: it holds changes no finished concept owns (${owned.unowned.join(", ")})`;
          install = { ...install, lines: [...install.lines, `- ${note}`] };
        }
      }
      committed = install.configStuck
        ? { reason: "scribe.config.json still declares a concept that was not finished" }
        : await commitRun({
            snapshot,
            config: after,
            concepts: [...runConcepts],
            finished,
            extraFiles: subFiles,
            ignoreFiles: [stateDir, output].map((dir) => join(dir, STATE_IGNORE_FILE)),
            dbName: after ? basename(dbPathFor(after)) : "graph.db",
            summary: install.lines,
            env,
          });
      {
        const left = await changedDuringRun(snapshot, env);
        install = { ...install, lines: [...install.lines, ...left.map((n) => `- ${n}`)] };
      }
      // After the update's own commit, so the cleanup is a commit of its own. A concept left unfinished keeps
      // its SKILL.md: its staged draft was written against it.
      if (result.code === 0) {
        cleanup = await cleanupStep({ root, stateDir, env, cliScript, claude: o.claude, cli: o.cli, exclude: failed });
      }
    }
    const session = parseClaudeOutput(result.stdout);
    /** Whether a `claude` session was started: a refused staging directory and an all-self-stamped run start none. */
    const startedSession = !noSession && !result.notStarted;
    const lines = [
      `# update-concept-skills (unattended)`,
      ``,
      `- started by: the code-graph Stop/SubagentStop hook`,
      `- finished: ${new Date().toISOString()}`,
      `- concepts behind HEAD: ${originalConcepts.join(", ") || "(all)"}`,
      `- model: ${updateModelLabel(env)}`,
      `- permissions: ${UNATTENDED_PERMISSION_MODE}; file edits only under ${relative(configRoot, stagingDir)}/ and scribe.config.json; git diff|log|show only through \`${command} git\`, which refuses --output`,
      `- code-graph command: ${command}`,
      `- code-graph command form: ${commandForm}`,
      ...(unrecorded
        ? [
            `- stale-draft check: no record of the SKILL.md files was written (${unrecorded}); refresh-skills --install-staged skips the check for this run's drafts`,
          ]
        : []),
      `- trigger: ${AUTO_UPDATE_OFF_HINT}; until then, a stop with a concept behind HEAD may start a token-spending run (at most one per interval)`,
      `- claude exit: ${noSession ? "not started (every concept was stamped without a session)" : (result.code ?? (startedSession ? "none (stopped before it ended)" : "did not start"))}`,
      `- result: ${skipped ? "SKIPPED (claude is not logged in; nothing was changed)" : isComplete() ? "complete" : 'INCOMPLETE (see "Installed by the runner" and "To finish")'}`,
      ...(startedSession ? [usageLine("update session usage", session.usage)] : []),
      ...(install.refused && install.refused.length > 0
        ? [
            `- sandboxed: the hook runner was sandboxed; writes refused: ${install.refused
              .map((r) => `${r.code} on ${r.path}`)
              .join(", ")}`,
          ]
        : []),
      ...(skipped
        ? []
        : [
            readInstallMode(configRoot) === "local"
              ? `- local install: nothing was committed because ${LOCAL_NO_COMMIT_REASON}; the files stay on disk, excluded from git`
              : "sha" in committed
                ? `- commit: ${committed.sha} ${committed.subject} (${committed.files.length} file(s))` +
                  (committed.trouble ? `; git reported: ${committed.trouble}` : "")
                : `- changes are left uncommitted (review with git diff) because ${committed.reason}`,
          ]),
      ...untrackReportLines(configRoot, stateDir, config ? basename(dbPathFor(config)) : undefined),
      ...(await undeclaredReportLines(configRoot)),
      ``,
      ...install.lines,
      ``,
      ...(noSession || skipped ? [] : [`## Session report`, ``, session.text || "(no output)"]),
    ];
    if (!skipped && result.code !== 0 && result.stderr.trim()) {
      lines.push("", "## stderr (last lines)", "", ...result.stderr.trim().split("\n").slice(-20));
    }
    if (cleanup && cleanup.lines.length > 0) lines.push("", ...cleanup.lines);
    const reportPath = join(stateDir, UPDATE_REPORT_FILE);
    try {
      const pending = pendingRenamesLines(stateDir, configRoot, command);
      if (pending.length > 0) lines.push("", ...pending);
      // Last in the report: what a person still has to do.
      if (!isComplete() && !skipped) {
        try {
          const current = tryLoadConfig(root);
          const toFinish = await toFinishSection({
            config: current,
            configRoot,
            stagingDir,
            stagedByThisRun,
            graph: current !== null && existsSync(dbPathFor(current)),
            command,
            unfinished: install.unfinished ?? [],
          });
          lines.push("", ...toFinish);
        } catch (err) {
          // The rest of the report is worth more than this section: write it without.
          const why = (err as Error).message.replace(/\s+/g, " ");
          lines.push("", "## To finish", "", `The section could not be built: ${why}`);
        }
      }
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(reportPath, lines.join("\n") + "\n");
    } catch (err) {
      const reportFailure = refusedText(err, reportPath);
      runFailure = runFailure ? `${runFailure}; ${reportFailure}` : reportFailure;
    }
  } catch (err) {
    const failure = refusedText(err, stateDir);
    runFailure = runFailure ? `${runFailure}; ${failure}` : failure;
  } finally {
    stopHeartbeat();
    try {
      finishUpdateRun(
        stateDir,
        result.code,
        Date.now(),
        skipped && !runFailure ? undefined : isComplete(),
        runFailure ?? undefined,
        skipped ? undefined : committed,
        skipped,
        cleanup ?? undefined
      );
    } catch (err) {
      const stateFailure = refusedText(err, join(stateDir, UPDATE_STATE_FILE));
      runFailure = runFailure ? `${runFailure}; ${stateFailure}` : stateFailure;
    }
    if (runFailure) process.stderr.write(`code-graph refresh-skills --run-update: INCOMPLETE; ${runFailure}\n`);
    try {
      releaseLock(lockPath, lockToken);
    } catch {
      // a lock in a read-only directory cannot be removed (nor taken over: takeLock's rename fails there
      // too); it stays until the directory is writable again. The 2 h dead-run rule frees only the state.
    }
  }
  return result.code;
}
