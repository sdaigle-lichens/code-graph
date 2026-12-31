#!/usr/bin/env node
// Sets the active workflow name in THIS session's state file,
// <cwd>/.claude/maestro_sessions/<session_id>/session.json (`064`).
// Called by the Maestro orchestrator at the start of each workflow execution:
//   node maestro-set-session-workflow.cjs "<workflow name>" [--task <NNN-file.md>]
//
// If no name is given, auto-resolves to the first configured workflow, else "default".
// When `--task <filename>` is passed (the run was invoked to complete a specific
// task-queue file), the bare filename is recorded as `active_task` so the
// orchestrator can mark exactly that task done at the end of the success path
// without re-deriving the filename from the original prompt — the fragile step
// that otherwise gets dropped once the real work is finished.
//
// Creates the session file if absent; preserves every other existing key
// (generated_instances, etc.).
//
// `064`: which session this writes for is resolved from the CLAUDE_CODE_SESSION_ID environment
// variable — this CLI runs with no stdin — so a second concurrent session in the same project can
// no longer overwrite the first's active workflow, which used to make the first session's next
// SubagentStart inject the SECOND workflow's skills. With no id resolvable it reports that plainly
// and exits 0: the orchestrator must not be stopped over it, and writing to a project-wide file is
// precisely the bug being removed.
//
// `348`: a named workflow the config does not define is refused (exit 1, nothing written), and the
// session's plan is recorded here from the workflow's success path (`planForWorkflow`): kept when the
// same workflow is recorded again (a re-run of this command mid-session), rebuilt, and said so, on a
// real switch to another workflow. A config with no such workflow (or none at all) records no plan.
//
// Self-contained on purpose: maestro-install.js copies this file into the
// project's .claude/scripts/ so the orchestrator agent can run it via $CLAUDE_PROJECT_DIR. The one
// thing it does NOT re-implement is session resolution — that comes from lib/maestro-session.cjs,
// which the same installer copies alongside it, so every caller resolves a session identically.

const fs = require("fs");
const path = require("path");
const {
  ensureSessionPaths,
  closeMeeting,
  closeOwnerRuns,
  channelScopeFromState,
  retireScope,
  resolveSessionId,
  planOf,
  planForWorkflow,
  renderPlan,
  highestLaneRound,
  readSessionStrict,
  writeSessionChange,
} = require("./lib/maestro-session.cjs");

// Parse args: the first non-flag positional is the workflow name; `--task <f>`
// (or `--task=<f>`) carries the optional task filename.
function parseArgs(argv) {
  let workflowName = null;
  let task = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--task") {
      task = argv[++i] ?? null;
    } else if (a.startsWith("--task=")) {
      task = a.slice("--task=".length);
    } else if (!a.startsWith("--") && workflowName === null) {
      workflowName = a;
    }
  }
  return { workflowName, task };
}

const { workflowName, task } = parseArgs(process.argv.slice(2));
const activeTask = task ? path.basename(task) : null; // tolerate a path; key on the bare filename
const projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const claudeDir = path.join(projectDir, ".claude");
const maestroJsonPath = path.join(claudeDir, "maestro.json");

function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(maestroJsonPath, "utf8"));
    return cfg && cfg.version === 3 ? cfg : null;
  } catch {
    return null;
  }
}

function resolveWorkflowName(name) {
  if (name) return name;
  try {
    const cfg = JSON.parse(fs.readFileSync(maestroJsonPath, "utf8"));
    const workflows = cfg.workflows ?? [];
    return (workflows[0] && workflows[0].name) || "default";
  } catch {
    // maestro.json absent or unreadable
    return "default";
  }
}

try {
  const resolvedName = resolveWorkflowName(workflowName);
  const cfg = readConfig();
  const workflows = cfg && Array.isArray(cfg.workflows) ? cfg.workflows : [];
  const workflow = workflows.find((w) => w && w.name === resolvedName) || null;
  // `348`: a typo'd name used to be recorded as is, leaving every hook on a guessed workflow.
  if (workflowName && workflows.length && !workflow) {
    process.stderr.write(
      `maestro-set-session-workflow: no workflow named "${workflowName}" in .claude/maestro.json — workflows are: ${workflows
        .map((w) => `"${w.name}"`)
        .join(", ")}. Nothing was recorded.\n`
    );
    process.exit(1);
  }

  // Reported plainly rather than thrown: exit 0 so the orchestrator carries on, and say why the
  // workflow was not recorded, so a subagent later missing its injected skills has a stated cause
  // rather than looking like the hook failing.
  // `451`: Step 2 is the live session's own explicit act, so it makes the folder even for a session the app's sweep
  // deleted (a hook firing late never does, `ensureSessionPaths`).
  const sess = ensureSessionPaths(claudeDir, undefined, undefined, { revive: true });
  if (!sess) {
    process.stdout.write(
      `Maestro session: resolved workflow "${resolvedName}", but no Claude Code session id is ` +
        "available, so it was not recorded — subagents will fall back to the default workflow's skills.\n"
    );
    process.exit(0);
  }
  const sessionPath = sess.state;

  // `451`: a missing file starts fresh; one that is there but does not parse stops here, non-zero, with nothing
  // written (`SessionStateUnreadableError`, reported by the catch below): its workflow, task and plan can't be
  // trusted, and replacing it would lose them.
  const session = readSessionStrict(sessionPath) || {};

  // Preserve every existing key (generated_instances, active_task from a prior
  // call, etc.) and only override what this invocation sets.
  const updated = {
    ...session,
    workflow: resolvedName,
    generated_instances: session.generated_instances ?? [],
  };
  // Only touch active_task when a task was passed, so re-running this mid-session
  // to switch workflows doesn't silently forget the task being completed. `144`: active_task also
  // sets this session's channel scope (`task-<NNN>`) from here on — recorded before any dispatch.
  if (activeTask) updated.active_task = activeTask;
  // `348`: the plan comes from the workflow's success path. The same workflow again keeps the plan
  // (and its progress); a real switch rebuilds it.
  let planNote = "";
  if (workflow) {
    const prior = planOf(session);
    const priorWorkflow = prior ? prior.workflow || session.workflow : null;
    if (prior && priorWorkflow === resolvedName) {
      planNote = `Maestro plan: kept (workflow "${resolvedName}" unchanged).\n`;
    } else {
      updated.plan = planForWorkflow(workflow, cfg.workflow_instances || [], new Date().toISOString());
      // `361` (F12): number this plan's channel rounds above every file already in the scope's lanes
      // (and `.consumed/`), so a later round never overwrites an earlier one's name. The review round
      // reads `loopbacks` only and is unchanged.
      if (typeof highestLaneRound === "function") {
        try {
          const base = highestLaneRound(projectDir, channelScopeFromState(updated, resolveSessionId()));
          if (base > 0) updated.plan.round_base = base;
        } catch {
          // Best-effort: no base numbers from round 1, as before.
        }
      }
      planNote =
        (prior
          ? `Maestro plan: REBUILT for workflow "${resolvedName}" (it was for "${priorWorkflow || "unknown"}"; its progress is dropped).\n`
          : `Maestro plan: recorded ${updated.plan.steps.length} step(s) from workflow "${resolvedName}".\n`) +
        `${renderPlan(updated.plan)}\n`;
    }
  }
  // The meeting / owner runs being closed ran BEFORE this call, so their leftovers sit in the
  // scope the session had until now.
  const priorScope = channelScopeFromState(session, resolveSessionId());
  // Starting a workflow ends any team meeting in this session: a meeting participant's runs skip
  // HANDOFF routing and channel delivery, which a workflow step must never do. The one writer that
  // deliberately removes a key (see apps/maestro/src/core/meeting-mode.ts). `closeMeeting` also
  // records the participants' unstamped lane files as `meeting_leftovers`, so the sender's next
  // workflow SubagentStop never stamps one as its own payload — the same close `end` performs.
  const { state: meetingClosed, ended: endedMeeting } = closeMeeting(updated, projectDir, priorScope);
  // Likewise an owner-run marker (`081`): a workflow step must never be treated as an owner run.
  const { state: closed } = closeOwnerRuns(meetingClosed, projectDir, priorScope);

  // `451`: only what this call changed, onto a fresh read under the session's lock (a unique temp name each write).
  writeSessionChange(sessionPath, session, closed);

  // `147`: a switch to another task leaves the previous scope's lanes behind — retire them now
  // (never a scope another live session still owns), not at the 14-day age-out.
  try {
    const sid = resolveSessionId();
    if (priorScope !== channelScopeFromState(closed, sid)) retireScope(projectDir, priorScope, sid);
  } catch {
    // Best-effort: the age-out still reaches them.
  }

  const taskNote = activeTask ? `, active task "${activeTask}"` : "";
  process.stdout.write(`Maestro session: active workflow set to "${resolvedName}"${taskNote}\n`);
  if (planNote) process.stdout.write(planNote);
  if (endedMeeting) process.stdout.write("Maestro session: the team meeting that was in progress has been ended.\n");
  process.exit(0);
} catch (err) {
  process.stderr.write(`maestro-set-session-workflow: ${err.message}\n`);
  process.exit(1);
}
