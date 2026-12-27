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
// commit. `194`: with `approvals_in_manager` on and a manager recorded, any worker's question is
// denied the same way (the user answers it in the manager session), and a recorded user answer
// refuses a second prompt. Both cover commit and merge prompts too, read from the question itself.
// The same script is also registered on PostToolUse (AskUserQuestion): in the epic's MANAGER session
// it records the user's answer to an escalation question (one carrying the `approval-escalation:`
// marker) as a signed `source: "user"` approval record, the only way such a record can be written.
// A marked question that already carries `answers` is refused.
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
// `392`: in a Docker worker, the host's refresh step in place of /maestro-update, which cannot run there;
// null on the host, which keeps its own text.
function containerRefreshAdvice(dir) {
  // `407`: maestro-check-runtime.cjs reads the marker (its self-contained copy of isContainerWorker), so this
  // works with this script's own bundle missing; it answers null on the host.
  try {
    return require("./maestro-check-runtime.cjs").containerRefreshAdvice(
      dir || process.env.CLAUDE_PROJECT_DIR || process.cwd()
    );
  } catch {
    return null;
  }
}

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

function gitRead(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// `177`, `194`: how this worker's `stop` is settled, or null when the question may be asked here.
// `manager-judges` and `ask-manager` never ask in this pane; `ask-here` refuses only a second
// prompt, when the user's recorded answer already approves the stop at this commit.
function approvalFor(root, state, stop) {
  try {
    const epics = epicsLib();
    if (!epics || !state || typeof state.active_task !== "string" || !state.active_task) return null;
    const task = state.active_task;
    const container = epics.isContainerWorker();
    // `181`: the values recorded for THIS worker at launch decide, not the live maestro.json.
    // `289`: the main checkout's config, never a task worktree's (the worker it gates can write that one). A
    // worktree whose main cannot be confirmed is refused here (the stop is not asked), never treated as unset.
    const gateCfg = lib.gateProjectConfig(root);
    if ("refused" in gateCfg) return { route: "refused", message: gateCfg.refused };
    const { route, epic } = epics.approvalRouteForTask(root, task, gateCfg.config, container);
    if (!epic) return null;
    const commit = epics.stopCommitFor(root, task, container, gitRead, stop);
    const check = epics.findApproval(
      epics.approvalsDir(os.homedir()),
      { project: epics.projectKeyFor(root), epic, task, stop },
      commit,
      {
        userOnly: route !== "manager-judges",
        noCommitBecause: commit ? undefined : epics.noStopCommitReason(root, task, container),
      }
    );
    if (route === "ask-here" && !check.ok) return null;
    return { route, message: epics.approvalGuidance(check, task, stop, route) };
  } catch {
    return null;
  }
}

// The gate's inputs for an AskUserQuestion: the review stop the plan is at, else the commit or merge
// prompt the question reads as.
function approvalInputs(p, root, state) {
  if (p.tool_name !== "AskUserQuestion") return {};
  if (lib.currentReviewStop(state.plan)) {
    const found = approvalFor(root, state, "human review");
    if (!found) return {};
    return found.route === "manager-judges"
      ? { managerApproval: { active: true, message: found.message } }
      : { userApproval: { message: found.message } };
  }
  const stop = epicsLib()?.classifyApprovalPrompt?.(p.tool_input);
  const found = stop ? approvalFor(root, state, stop) : null;
  return found ? { promptApproval: { stop, message: found.message } } : {};
}

// Is this session the recorded manager of the epic `task` belongs to? Null when it is not; else the
// project root and the epic. Its stored session name must be the manager's.
function managerSessionFor(p, startDirs, task) {
  const epics = epicsLib();
  if (!epics) return null;
  const candidates = lib.projectRootCandidates(startDirs);
  const root = candidates.find((c) => epics.epicOfTask(c, task));
  if (!root) return null;
  const epic = epics.epicOfTask(root, task);
  const manager = epics.readEpicState(root, epic)?.manager?.name ?? null;
  const isManager = candidates.some(
    (c) => lib.storedSessionName(path.join(c, ".claude"), p.session_id || null)?.name === manager
  );
  return manager && isManager ? { root, epic } : null;
}

// Is this the epic manager asking the user a marked escalation question?
function isManagerEscalation(p, startDirs) {
  try {
    const answer = epicsLib()?.parseEscalationAnswer(p.tool_input, undefined);
    return !!answer && !!managerSessionFor(p, startDirs, answer.task);
  } catch {
    return false;
  }
}

// `177`: PostToolUse on AskUserQuestion in the epic's manager session: record the user's answer.
// `219`: what the manager session is told. null means the question was not an escalation question,
// so there is nothing to say. Every other outcome, recorded or not, is stated: `ok: false` says why
// nothing was recorded, and `ok: true` is returned only after the written record passed the same
// check the worker's approval-check runs.
function describeResponse(r) {
  if (r === undefined || r === null) return "no tool_response";
  if (typeof r === "string") return `a text response (${JSON.stringify(r.slice(0, 120))})`;
  return `a ${Array.isArray(r) ? "list" : "object"} response${
    r && typeof r === "object" && !Array.isArray(r) ? ` with keys ${Object.keys(r).join(", ") || "(none)"}` : ""
  }`;
}

function recordOneEscalationAnswer(p, startDirs, answer) {
  const fail = (why) => ({ ok: false, text: why });
  try {
    const epics = epicsLib();
    if (!epics) return fail("the epic bundle (lib/maestro-epic.cjs) is missing or stale in this install");
    if (!answer.decision)
      return fail(
        `the answer was not read as a clear Approve or Reject (saw ${JSON.stringify(answer.answer.slice(0, 160))}, from ${describeResponse(p.tool_response)})`
      );
    const found = managerSessionFor(p, startDirs, answer.task);
    if (!found)
      return fail(
        `this session is not the recorded manager of the epic that holds ${answer.task} (or that task is in no epic), and only the manager session records the answer`
      );
    const { root, epic } = found;
    const dir = epics.approvalsDir(os.homedir());
    const project = epics.projectKeyFor(root);
    const result = epics.recordUserAnswer(dir, {
      project,
      epic,
      answer,
      keysDir: epics.keysDir(os.homedir()),
    });
    if (!result.ok) return fail(result.message);
    const check = epics.findApproval(dir, { project, epic, task: answer.task, stop: answer.stop }, result.commit, {
      userOnly: true,
    });
    // A signed Reject is a recorded answer: findApproval reports it as code "rejected", not ok.
    if (!check.ok && check.code !== "rejected")
      return fail(`the record was written but the worker's check would not accept it (${check.reason})`);
    return {
      ok: true,
      text:
        // `338`: a neutral prefix with the decision right after it: a rejection never reads as accepted.
        `RECORDED (${check.ok ? "approved" : "rejected"}): Recorded the user's ${answer.decision} answer for ${answer.task}, stop "${answer.stop}", commit ${result.commit}, ` +
        // `338`: this line is the check the manager used to re-run: it tells the worker on it directly.
        (check.ok
          ? "and the worker's approval-check accepts it. Tell the worker an answer is recorded now; no approval-check is needed first."
          : "and the worker's approval-check reads it as rejected. Tell the worker it was rejected, with the user's reason, now; no approval-check is needed first."),
    };
  } catch (err) {
    return fail(`recording failed: ${err && err.message}`);
  }
}

// `221`: one question call can carry several marked questions (two stops escalated together). Each
// marked question's answer is recorded on its own; the result is one outcome per question.
function recordEscalationAnswers(p, startDirs) {
  if (!JSON.stringify(p.tool_input ?? "").includes("approval-escalation:")) return [];
  try {
    const epics = epicsLib();
    if (!epics)
      return [{ ok: false, text: "the epic bundle (lib/maestro-epic.cjs) is missing or stale in this install" }];
    const answers = epics.parseEscalationAnswers(p.tool_input, p.tool_response);
    if (!answers.length) return [{ ok: false, text: "the question's approval-escalation marker could not be read" }];
    return answers.map((answer) => recordOneEscalationAnswer(p, startDirs, answer));
  } catch (err) {
    return [{ ok: false, text: `recording failed: ${err && err.message}` }];
  }
}

// The PostToolUse output for the recording outcomes: context for the manager, and a visible warning
// for the user when something was not recorded.
function emitRecording(outcomes) {
  if (!outcomes.length) return;
  const failed = outcomes.filter((o) => !o.ok);
  const outcome = { ok: failed.length === 0, text: outcomes.map((o) => o.text).join(" ") };
  const text = outcome.ok
    ? outcome.text
    : `Maestro: the user's answer to the approval escalation question was NOT recorded: ${outcome.text}. ` +
      "The worker's approval-check will still print NOT APPROVED. Tell the user, do not tell the worker an answer is recorded, " +
      "and offer the fallback: the user answers in the worker's pane (the worker runs approval-request --unreachable).";
  process.stdout.write(
    JSON.stringify({
      ...(outcome.ok ? {} : { systemMessage: text }),
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text },
    })
  );
}

// The verdict for one session state. The review file may sit in the tasks directory of the checkout
// the session is in, of the checkout holding its state, or of the main checkout.
function judge(p, session, managerEscalation) {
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
    managerEscalation,
    ...(managerEscalation ? {} : approvalInputs(p, home, state)),
  });
}

const kindOf = (v) => (v.allow ? "allow" : v.ask ? "ask" : "deny");

function cannotTell(why) {
  return { allow: false, ask: true, reason: lib.cannotTellReason(why) };
}

function reviewVerdict(p, startDirs) {
  const candidates = lib.projectRootCandidates(startDirs);
  // `194`: answers that come with a marked question would be recorded as the user's own.
  if (p.tool_name === "AskUserQuestion" && epicsLib()?.prefilledMarkedAnswer?.(p.tool_input))
    return {
      allow: false,
      reason:
        "An approval escalation question must reach the user unanswered: remove `answers` from the call. Only the user answers it.",
    };
  const id = lib.resolveSessionId(p);
  if (!id) return lib.hasMaestroProject(candidates) ? cannotTell("no session id") : { allow: true };
  const { sessions, unreadable } = lib.locateSessions(candidates, id);
  const managerEscalation = p.tool_name === "AskUserQuestion" && isManagerEscalation(p, startDirs);
  const verdicts = sessions.filter((s) => lib.isInMaestroRun(s.state)).map((s) => judge(p, s, managerEscalation));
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
      if (p.tool_name === "AskUserQuestion") emitRecording(recordEscalationAnswers(p, startDirs));
      process.exit(0);
    }
    const verdict = reviewVerdict(p, startDirs);
    if (!verdict.allow) emit(verdict.ask ? "ask" : "deny", verdict.reason);
  } catch (err) {
    // `219`: the recording path failed before it could run (a stale or missing bundle): say so.
    if (p.hook_event_name === "PostToolUse" && JSON.stringify(p.tool_input ?? "").includes("approval-escalation:"))
      emitRecording([
        {
          ok: false,
          text: containerRefreshAdvice(p.cwd)
            ? `the hook failed (${err && err.message}). ${containerRefreshAdvice(p.cwd)}`
            : `the hook failed (${err && err.message}); /maestro-update refreshes the scripts`,
        },
      ]);
    if (p.hook_event_name !== "PostToolUse" && inMaestroProject([p.cwd, process.env.CLAUDE_PROJECT_DIR]))
      emit(
        "ask",
        `Maestro review gate: the check failed (${err && err.message}), so it cannot tell whether a review stop ` +
          (containerRefreshAdvice(p.cwd)
            ? `applies. Approve only if this does not skip a human or manager review. ${containerRefreshAdvice(p.cwd)}`
            : "applies. Approve only if this does not skip a human or manager review; /maestro-update refreshes the scripts.")
      );
  }
  process.exit(0);
})();
