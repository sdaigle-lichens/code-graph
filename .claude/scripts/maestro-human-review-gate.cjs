#!/usr/bin/env node
// PreToolUse hook (matcher: AskUserQuestion|SendMessage). At a human review step the orchestrator
// must have written that round's review file (`<task>.review.md`, `<task>.review-<n>.md` after a
// loop-back) before it asks for approval; this denies the question until it exists, so the summary
// is structural rather than something the agent can skip. At a manager review step (`132`) the same
// file is the direction brief: the question (escalation, fallback) AND a SendMessage to the active
// task's epic manager (the review request) are denied until it exists.
// Logic: apps/maestro/src/core/human-review-gate.ts.
//
// `190`: the project is resolved from any folder inside the checkout or the task worktree
// (apps/maestro/src/core/gate-project.ts), never assumed to be the payload's `cwd`. Allows
// everything that is clearly outside a stop: no session state, a session that recorded no workflow,
// task or plan, a current step that is not a review stop. When it cannot tell whether a stop applies
// (unreadable state, a dangling worktree pointer, a run with no plan or no active task, an unknown
// epic manager, disagreeing states, its own failure inside a Maestro project) it ASKS the user.
//
// `177`: with `manager_approval` on in maestro.json, a CONTAINERIZED worker (MAESTRO_WORKER_RUNTIME
// docker) never asks the user at a human review: the question is denied, and the denial says whether
// a manager approval record (read from the read-only approvals mount) covers this task, stop and
// commit. Host workers are untouched. The same script is also registered on PostToolUse
// (AskUserQuestion): in the epic's MANAGER session it records the user's answer to an escalation
// question (one carrying the `approval-escalation:` marker) as a `source: "user"` approval record, the
// only way such a record can be written.
//
// Registered from the plugin's hooks.json and from a project-local install; the plugin copy stands
// down when the project registers the same hook (hook-arbitration.ts).

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

// Required inside the hook's own try (below), so a missing or stale bundle asks rather than exits 1,
// which Claude Code treats as non-blocking.
let lib;

// The epic bundle is optional (an older install lacks it): every use below tolerates null.
function epicsLib() {
  try {
    return require("./lib/maestro-epic.cjs");
  } catch {
    return null;
  }
}

function realOf(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

// The active task's epic manager. `name: null` with `unknown: false` means there is none (no task,
// no epic, no manager recorded) and leaves SendMessage ungated; `unknown: true` means it could not
// be found out (unreadable tracker or epic state, no epic bundle).
function managerOf(root, state) {
  const none = { name: null, unknown: false };
  const unknown = { name: null, unknown: true };
  try {
    if (!state || typeof state.active_task !== "string" || !state.active_task) return none;
    const tracker = path.join(lib.mainCheckoutRoot(root), ".claude", "maestro-tasks", "status.json");
    if (fs.existsSync(tracker)) JSON.parse(fs.readFileSync(tracker, "utf8"));
    else return none;
    const epics = epicsLib();
    if (!epics) return unknown;
    const slug = epics.epicOfTask(root, state.active_task);
    if (!slug) return none;
    const epic = epics.readEpicState(root, slug);
    return epic ? { name: epic.manager?.name ?? null, unknown: false } : unknown;
  } catch {
    return unknown;
  }
}

function projectConfig(root) {
  return lib.readJson(path.join(root, ".claude", "maestro.json"));
}

// `189`: manager approval applies only to a containerized worker, whose view of the main checkout's
// HEAD can be stale: the commit under review is its task worktree's, never the main checkout's.
function taskHeadCommit(root, task) {
  try {
    const worktree = lib.worktreePathFor(lib.mainCheckoutRoot(root), task);
    if (!worktree || !fs.existsSync(worktree)) return null;
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: worktree,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

// `177`: the gate's view of manager approval for this worker, or null when it does not apply.
function managerApprovalFor(root, state) {
  try {
    const epics = epicsLib();
    if (!epics || !state || typeof state.active_task !== "string" || !state.active_task) return null;
    const task = state.active_task;
    // `181`: the value recorded for THIS worker at launch decides, not the live maestro.json.
    if (!epics.managerApprovalForTask(root, task, projectConfig(root), epics.isContainerWorker())) return null;
    const epic = epics.epicOfTask(root, task);
    if (!epic) return null;
    const verdict = epics.findApproval(
      epics.approvalsDir(os.homedir()),
      { project: epics.projectKeyFor(root), epic, task, stop: "human review" },
      taskHeadCommit(root, task)
    );
    return { active: true, message: epics.approvalGuidance(verdict, task, "human review") };
  } catch {
    return null;
  }
}

// `177`: PostToolUse on AskUserQuestion in the epic's manager session: record the user's answer.
function recordEscalationAnswer(p, startDirs) {
  try {
    const epics = epicsLib();
    if (!epics) return;
    const answer = epics.parseEscalationAnswer(p.tool_input, p.tool_response);
    if (!answer) return;
    const candidates = lib.projectRootCandidates(startDirs);
    const root = candidates.find((c) => epics.epicOfTask(c, answer.task));
    if (!root) return;
    const epic = epics.epicOfTask(root, answer.task);
    // Only the epic's own manager session may record: its stored name must be the recorded manager.
    const manager = epics.readEpicState(root, epic)?.manager?.name ?? null;
    const isManager = candidates.some(
      (c) => lib.storedSessionName(path.join(c, ".claude"), p.session_id || null)?.name === manager
    );
    if (!manager || !isManager) return;
    if (!epics.managerApprovalForTask(root, answer.task, projectConfig(root), true)) return;
    epics.recordUserAnswer(epics.approvalsDir(os.homedir()), { project: epics.projectKeyFor(root), epic, answer });
  } catch {
    // Recording is best effort; an unrecorded answer leaves the stop waiting, never approved.
  }
}

// The verdict for one session state. The review file may sit in the tasks directory of the checkout
// the session is in, of the checkout holding its state, or of the main checkout.
function judge(p, session) {
  const { root, state } = session;
  const mainRoot =
    typeof state.worktree?.main_root === "string" && state.worktree.main_root
      ? state.worktree.main_root
      : lib.mainCheckoutRoot(root);
  const here = typeof p.cwd === "string" && p.cwd ? lib.checkoutRootOf(p.cwd) : null;
  // The checkout the session is in, when it belongs to this project (not a submodule or another repo).
  const sameProject = here && realOf(lib.mainCheckoutRoot(here)) === realOf(lib.mainCheckoutRoot(root));
  const home = sameProject ? here : root;
  const tasksDirOf = (dir) => path.join(dir, ".claude", "maestro-tasks");
  const manager = p.tool_name === "SendMessage" ? managerOf(home, state) : { name: null, unknown: false };
  return lib.checkHumanReview({
    tasksDir: tasksDirOf(home),
    otherTasksDirs: [tasksDirOf(root), tasksDirOf(mainRoot)],
    toolName: p.tool_name,
    toolInput: p.tool_input,
    managerName: manager.name,
    managerUnknown: manager.unknown,
    state,
    exists: (file) => fs.existsSync(file),
    managerApproval: p.tool_name === "AskUserQuestion" ? managerApprovalFor(home, state) : null,
  });
}

const kindOf = (v) => (v.allow ? "allow" : v.ask ? "ask" : "deny");

function cannotTell(why) {
  return { allow: false, ask: true, reason: lib.cannotTellReason(why) };
}

function reviewVerdict(p, startDirs) {
  const candidates = lib.projectRootCandidates(startDirs);
  const id = lib.resolveSessionId(p);
  if (!id) return lib.hasMaestroProject(candidates) ? cannotTell("no session id") : { allow: true };
  const { sessions, unreadable } = lib.locateSessions(candidates, id);
  const verdicts = sessions.filter((s) => lib.isInMaestroRun(s.state)).map((s) => judge(p, s));
  const kinds = new Set(verdicts.map(kindOf));
  const allDeny = kinds.size === 1 && kinds.has("deny");
  if (unreadable.length && !allDeny) return cannotTell(`unreadable session file ${unreadable.join(", ")}`);
  if (kinds.size > 1) return cannotTell(`this session has disagreeing states under ${sessions.map((s) => s.root)}`);
  return verdicts[0] ?? { allow: true };
}

// Used when the gate itself failed, so it must not depend on the bundle.
function inMaestroProject(dirs) {
  return dirs.some((start) => {
    if (typeof start !== "string" || !start) return false;
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, ".claude", "maestro.json"))) return true;
      if (path.dirname(dir) === dir) return false;
    }
  });
}

function emit(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    })
  );
}

// Read before the bundle is required, so a failure still knows the payload's folder and event.
function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}") || {};
    lib = require("./lib/maestro-session.cjs");
    if (p.tool_name !== "AskUserQuestion" && p.tool_name !== "SendMessage") process.exit(0);
    const startDirs = [p.cwd, process.env.CLAUDE_PROJECT_DIR];
    if (lib.projectOwnsHook(__filename, p.cwd || process.env.CLAUDE_PROJECT_DIR || "", p.hook_event_name))
      process.exit(0);
    if (p.hook_event_name === "PostToolUse") {
      if (p.tool_name === "AskUserQuestion") recordEscalationAnswer(p, startDirs);
      process.exit(0);
    }
    const verdict = reviewVerdict(p, startDirs);
    if (!verdict.allow) emit(verdict.ask ? "ask" : "deny", verdict.reason);
  } catch (err) {
    if (p.hook_event_name !== "PostToolUse" && inMaestroProject([p.cwd, process.env.CLAUDE_PROJECT_DIR]))
      emit(
        "ask",
        `Maestro review gate: the check failed (${err && err.message}), so it cannot tell whether a review stop ` +
          "applies. Approve only if this does not skip a human or manager review; /maestro-update refreshes the scripts."
      );
  }
  process.exit(0);
})();
