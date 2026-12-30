#!/usr/bin/env node
// Names Maestro sessions deterministically (`113`) so cross-session messages survive a restart.
//
// Manager and worker sessions address each other by session NAME, and the epic and task claims
// record those names. An auto-generated name changes on restart; this hook gives every Maestro
// session `maestro-<id8>` (worker) or `maestro-mgr-<id8>` (manager), derived from the session id
// that `claude --resume` keeps, and applies it with the hook output field `sessionTitle` (the same
// effect as /rename). The logic is lib/maestro-session.cjs's session-name module
// (apps/maestro/src/core/session-name.ts); this script only routes the five registrations to it:
//
//   UserPromptExpansion (the `maestro` / `maestro-manager` commands)  the user typed the skill
//   PreToolUse (matcher Skill, filtered to those two skills)            the model invoked it
//       Both only RECORD the name (first entrance wins): neither event accepts `sessionTitle`.
//   UserPromptSubmit   applies the recorded name once. Also records the entrance itself when the
//                      prompt starts with `/maestro` or `/maestro-manager`, because this event fires
//                      before that prompt's UserPromptExpansion.
//   SessionStart       re-applies the recorded name on every start/resume, re-deriving it from the
//                      claim or epic that recorded it when the session directory was swept.
//
// A custom title the user set (`--name`, `/rename`) is respected and recorded instead. The project
// is resolved by sessionProjectDir (the session's cwd may be a subfolder or another checkout). No
// session id, no `.claude/maestro.json`, or any failure at all: no output, exit 0.
//
// `394`: on SessionStart and UserPromptSubmit it also gives herdr a recorded manager's resume command
// with the channel flag (lib/maestro-epic.cjs's manager-herdr-resume module decides; nothing unless
// `manager_channels` is on and the session is a recorded manager in a herdr pane). The two herdr calls
// run in a detached child of this script (`--herdr-resume`), so neither a start nor a prompt waits on
// them; the child ends after at most two calls of HERDR_RESUME_CALL_TIMEOUT_MS each.
//
// `446`: on SessionStart (startup, resume or clear; never compact) a recorded manager also gets one line of
// `additionalContext` telling it to call watch_epic for its epic (lib/maestro-epic.cjs's
// manager-watch-reminder module decides). Text only; any failure leaves the start as it was.

const path = require("path");
const {
  readStdin,
  pluginCopyStandsDown,
  resolveSessionId,
  entranceRoleFor,
  promptEntranceRole,
  noteEntrance,
  titleFor,
  sessionProjectDir,
} = require("./lib/maestro-session.cjs");

/** The child mode: run the two herdr calls and record the outcome. Never reads stdin; exit 0. */
function runHerdrResumeChild(arg) {
  try {
    const job = JSON.parse(arg);
    const { spawnSync } = require("child_process");
    const epic = require("./lib/maestro-epic.cjs");
    const run = (args) =>
      spawnSync("herdr", args, { stdio: "ignore", timeout: epic.HERDR_RESUME_CALL_TIMEOUT_MS, shell: false });
    const result = epic.runHerdrResumeCalls(job.calls, run);
    epic.finishHerdrResumeAttempt(job.recordPath, job.sessionId, job.pane, result);
  } catch {
    // The next moment retries within the bound.
  }
  process.exit(0);
}

/** Plans one attempt and starts the detached child for it. Never throws, never waits. */
function startHerdrResume(projectDir, sessionId, event) {
  if (!process.env.HERDR_PANE_ID) return;
  try {
    const epic = require("./lib/maestro-epic.cjs");
    if (typeof epic.planManagerHerdrResume !== "function") return;
    const plan = epic.planManagerHerdrResume({ projectDir, sessionId, event, env: process.env });
    if (!plan.send || !epic.claimHerdrResumeAttempt(plan)) return;
    const job = JSON.stringify({ calls: plan.calls, recordPath: plan.recordPath, sessionId, pane: plan.record.pane });
    const { spawn } = require("child_process");
    const child = spawn(process.execPath, [__filename, "--herdr-resume", job], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // An older install without the bundle, or any failure: the session goes on.
  }
}

/** The SessionStart reminder to call watch_epic, or null. Never throws; compact and fork never load the bundle. */
function managerReminder(projectDir, p) {
  if (!["startup", "resume", "clear"].includes(p.source)) return null;
  try {
    const epic = require("./lib/maestro-epic.cjs");
    if (typeof epic.managerWatchReminder !== "function") return null;
    const text = epic.managerWatchReminder({ projectDir, payload: p, env: process.env });
    return typeof text === "string" && text ? text : null;
  } catch {
    return null;
  }
}

if (process.argv[2] === "--herdr-resume") runHerdrResumeChild(process.argv[3] || "{}");

/** The entrance this payload is, or null: `worker` for /maestro, `manager` for /maestro-manager. */
function entranceOf(p) {
  if (p.hook_event_name === "UserPromptExpansion") return entranceRoleFor(p.command_name);
  if (p.hook_event_name === "PreToolUse") {
    if ((p.tool_name || "") !== "Skill") return null;
    const input = p.tool_input || {};
    return entranceRoleFor(input.skill || input.name || input.skill_name);
  }
  if (p.hook_event_name === "UserPromptSubmit") return promptEntranceRole(p.prompt);
  return null;
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}");
  } catch {
    process.exit(0);
  }
  if (!p || typeof p !== "object") process.exit(0);

  const event = p.hook_event_name;
  if (!["UserPromptExpansion", "PreToolUse", "UserPromptSubmit", "SessionStart"].includes(event)) process.exit(0);

  // PreToolUse fires on every Skill call: bail before touching the disk for any other skill.
  const role = entranceOf(p);
  if ((event === "UserPromptExpansion" || event === "PreToolUse") && !role) process.exit(0);

  const cwd = p.cwd || process.env.CLAUDE_PROJECT_DIR || "";
  if (!cwd) process.exit(0);

  const sessionId = resolveSessionId(p);
  if (!sessionId) process.exit(0);

  let title = null;
  let reminder = null;
  try {
    const projectDir = sessionProjectDir(cwd, sessionId, process.env.CLAUDE_PROJECT_DIR);
    if (!projectDir) process.exit(0);
    // The plugin's copy stands down when a project copy of this hook runs for this payload; the
    // project copy never does, even when the record sits in another checkout than its own.
    const where = { cwd, recordDir: projectDir, projectDirEnv: process.env.CLAUDE_PROJECT_DIR };
    if (pluginCopyStandsDown(__filename, where, event)) process.exit(0);
    const claudeDir = path.join(projectDir, ".claude");
    if (role) noteEntrance(claudeDir, sessionId, role);
    if (event === "UserPromptSubmit" || event === "SessionStart") {
      title = titleFor(claudeDir, p);
      startHerdrResume(projectDir, sessionId, event);
    }
    if (event === "SessionStart") reminder = managerReminder(projectDir, p);
  } catch {
    process.exit(0);
  }

  if (title || reminder) {
    const out = { hookEventName: event };
    if (title) out.sessionTitle = title;
    if (reminder) out.additionalContext = reminder;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));
  }
  process.exit(0);
})().catch(() => process.exit(0));
