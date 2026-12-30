// The one gate for the hook's notices meant for a person: the deferred-rename question and the command that
// untracks state files. Each is shown at most once per HEAD, and never to a stop nobody can answer: a
// SubagentStop, a subagent, or a non-interactive session. A suppressed stop records nothing, so the next
// stop that can answer is still told.
//
// Node builtins only: the hook path loads this.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ensureStateIgnore,
  gitText,
  LOGIN_NOTICE_FILE,
  RENAME_NOTICE_FILE,
  SETTINGS_NOTICE_FILE,
  UNDECLARED_NOTICE_FILE,
  UNTRACK_NOTICE_FILE,
  untrackTrackedCommand,
} from "./state-ignore.js";
import { isUnattended } from "./unattended-guard.js";

/**
 * Whether the stop described by the hook's stdin payload (and environment) has a person to tell. No:
 * a SubagentStop, a payload with an `agent_id` (present only inside a subagent; `agent_type` alone also
 * marks a `--agent` session, so it does not count), `permission_mode: "dontAsk"`, an unattended update
 * run, `CLAUDE_CODE_SESSION_ATTENDED=0`, or an Agent SDK entry point (`claude -p` is `sdk-cli`). The two
 * `CLAUDE_CODE_*` variables are set by Claude Code but not documented: absent, they mark nothing.
 */
export function noticesAllowed(stdin: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (isUnattended(env) || env.CLAUDE_CODE_SESSION_ATTENDED === "0") return false;
  if (env.CLAUDE_CODE_ENTRYPOINT?.startsWith("sdk-")) return false;
  let payload: { hook_event_name?: unknown; agent_id?: unknown; permission_mode?: unknown } | null;
  try {
    payload = JSON.parse(stdin) as typeof payload;
  } catch {
    return true; // no payload: nothing marks the session
  }
  if (payload?.hook_event_name === "SubagentStop" || payload?.permission_mode === "dontAsk") return false;
  return !(typeof payload?.agent_id === "string" && payload.agent_id);
}

/**
 * True the first time it is asked at the current HEAD of `root`, which it records in `record` in
 * `stateDir`. False when this HEAD was already told, or when the record cannot be written (the notice
 * would otherwise be repeated at every stop). Outside git, or before the first commit, the HEAD is
 * `unborn`.
 */
function takeOncePerHead(root: string, stateDir: string, record: string, dbName?: string): boolean {
  const head = gitText(root, ["rev-parse", "-q", "--verify", "HEAD"])?.trim() || "unborn";
  const path = join(stateDir, record);
  try {
    if (readFileSync(path, "utf-8").trim() === head) return false;
  } catch {
    // not recorded yet
  }
  try {
    mkdirSync(stateDir, { recursive: true });
    ensureStateIgnore(stateDir, dbName);
    writeFileSync(path, head + "\n");
  } catch {
    return false;
  }
  return true;
}

/** Whether this stop may ask the rename question (and, if so, records that this HEAD was asked). */
export function takeRenameNotice(allowed: boolean, root: string, stateDir: string, dbName?: string): boolean {
  return allowed && takeOncePerHead(root, stateDir, RENAME_NOTICE_FILE, dbName);
}

/** Whether this stop may say that the unattended update was skipped for a claude that is not logged in. */
export function takeLoginNotice(allowed: boolean, root: string, stateDir: string, dbName?: string): boolean {
  return allowed && takeOncePerHead(root, stateDir, LOGIN_NOTICE_FILE, dbName);
}

/** Whether this message names the settings of background runs: once per project, to a person. */
export function takeSettingsNotice(allowed: boolean, stateDir: string, dbName?: string): boolean {
  if (!allowed) return false;
  try {
    ensureStateIgnore(stateDir, dbName);
    writeFileSync(join(stateDir, SETTINGS_NOTICE_FILE), "told\n", { flag: "wx" });
    return true;
  } catch {
    return false; // told before, or not recorded: it would be repeated at every run
  }
}

/**
 * `skills` (the concept skills scribe.config.json does not declare) when one of them was never named to a
 * person, else []. Recorded by path, not by HEAD: a skill left undeclared on purpose is named once.
 */
export function takeUndeclaredNotice(
  skills: { id: string; path: string }[],
  stateDir: string,
  dbName?: string
): { id: string; path: string }[] {
  const file = join(stateDir, UNDECLARED_NOTICE_FILE);
  let told: string[] = [];
  try {
    told = readFileSync(file, "utf-8").split("\n").filter(Boolean);
  } catch {
    // nothing named yet
  }
  if (skills.every((s) => told.includes(s.path))) return [];
  try {
    mkdirSync(stateDir, { recursive: true });
    ensureStateIgnore(stateDir, dbName);
    writeFileSync(file, skills.map((s) => s.path + "\n").join(""));
  } catch {
    return []; // not recorded: it would be repeated at every stop
  }
  return skills;
}

/**
 * `untrackTrackedCommand` for the hook (state files and `.ast.json`), behind the same gate; null when nothing is tracked or the notice is not
 * due (the run's report still names the command).
 */
export function takeUntrackNotice(
  allowed: boolean,
  root: string,
  stateDir: string,
  dirs: string[],
  dbName?: string
): string | null {
  if (!allowed) return null;
  const command = untrackTrackedCommand(root, root, dirs, dbName);
  return command && takeOncePerHead(root, stateDir, UNTRACK_NOTICE_FILE, dbName) ? command : null;
}
