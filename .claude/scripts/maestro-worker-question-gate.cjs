#!/usr/bin/env node
// PreToolUse hook (matcher: AskUserQuestion). `250`: a worker whose approvals go to its epic manager
// (`manager_approval` recorded for its launch, MAESTRO_WORKER_RUNTIME docker, the epic and its manager
// recorded) sends every question that is not an approval to the manager, never to the user. This
// refuses such a question and names the command that asks the manager (`maestro-epic.cjs question`)
// and the one that reads the recorded answer (`answer-check`). `338`: it first files each question of the
// call for the manager itself (worker-question-filing.ts) and names the ids; only a filing failure
// falls back to the manual refusal. `342`: filed straight into the inbox under a per-question key, so a
// re-ask returns the waiting id and nothing is written to the worktree. A config refusal still denies before anything is filed.
// `398`: before the claim too. A covered Docker worker's start skills run in Step 1, when its session state names
// no task (no session found, an empty state, or a workflow with no task). Then the task comes from the launcher's
// MAESTRO_WORKER_BRANCH (`workerCoverage`, worker-coverage.ts): a covered worker's question is refused and filed
// the same way; a refused config denies; a task that cannot be established (no variable, no or several matching
// task files) keeps today's behaviour and the question is allowed.
// Logic: apps/maestro/src/core/worker-question-gate.ts (`checkWorkerQuestion`) and epics.ts
// (`questionsGoToManager`).
//
// Left alone: a session outside a Maestro run, a host worker, a worker not covered by manager_approval,
// and every approval stop (a human or manager review step in the plan, a commit or merge prompt, a
// marked escalation question): the review gate owns those. Fails OPEN: any failure of this hook allows
// the question, since the review gate is what guards approvals.
//
// Registered from the plugin's hooks.json and from a project-local install; the plugin copy stands
// down when the project registers the same hook (hook-arbitration.ts).

const path = require("path");

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

function emitDeny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    })
  );
}

// `398`: a question asked before the claim. The root is the session's (when one was found) or the first
// project root candidate; the task and coverage come from workerCoverage alone.
function preClaim(p, sessions, candidates, epics) {
  const s = sessions[0];
  const root = (s && s.root) || candidates[0] || process.env.CLAUDE_PROJECT_DIR || p.cwd;
  if (!root) return;
  const coverage = epics.workerCoverage(root);
  if (coverage.kind === "refused") {
    emitDeny(`Maestro: ${coverage.reason}`);
    return;
  }
  if (coverage.kind !== "known" || !coverage.covered) return;
  const verdict = epics.checkWorkerQuestion({
    covered: true,
    task: coverage.task,
    toolInput: p.tool_input,
    plan: s && s.state ? s.state.plan : undefined,
  });
  if (verdict.allow) return;
  let reason = verdict.reason;
  try {
    reason = epics.questionGateDenial(root, coverage.task, p.tool_input, verdict.reason);
  } catch {
    // The refusal text stands.
  }
  emitDeny(reason);
}

(async () => {
  try {
    const p = JSON.parse((await readStdin()) || "{}") || {};
    if (p.tool_name !== "AskUserQuestion") process.exit(0);
    const lib = require("./lib/maestro-session.cjs");
    const epics = require("./lib/maestro-epic.cjs");
    // Only a container worker is ever covered: no need to read anything else on the host.
    if (!epics.isContainerWorker()) process.exit(0);
    const startDirs = [p.cwd, process.env.CLAUDE_PROJECT_DIR];
    if (lib.projectOwnsHook(__filename, p.cwd || process.env.CLAUDE_PROJECT_DIR || "", p.hook_event_name))
      process.exit(0);
    const id = lib.resolveSessionId(p);
    const candidates = lib.projectRootCandidates(startDirs);
    const { sessions } = id ? lib.locateSessions(candidates, id) : { sessions: [] };
    // `398`: whether a session names its task; when none does, the question was asked before the claim.
    let claimed = false;
    for (const s of sessions) {
      if (!lib.isInMaestroRun(s.state)) continue;
      const task = typeof s.state.active_task === "string" ? s.state.active_task : "";
      if (!task) continue;
      claimed = true;
      // `289`: the main checkout's config, never the worktree's (the worker can write that one). A worktree
      // whose main cannot be confirmed is refused: reading no config would let every question through.
      const gateCfg = lib.gateProjectConfig(s.root);
      if ("refused" in gateCfg) {
        emitDeny(`Maestro: ${gateCfg.refused}`);
        break;
      }
      const cfg = gateCfg.config;
      const covered = epics.questionsGoToManager(s.root, task, cfg, true);
      const verdict = epics.checkWorkerQuestion({
        covered,
        task: path.basename(task),
        toolInput: p.tool_input,
        plan: s.state.plan,
      });
      if (!verdict.allow) {
        // `338`: file each question for the manager here, so the worker only waits; a filing failure
        // keeps today's refusal, which names the manual `question` command. `342`: a re-asked question is
        // the waiting one (no duplicate), and a call filed part-way names the unfiled questions only.
        let reason = verdict.reason;
        try {
          reason = epics.questionGateDenial(s.root, task, p.tool_input, verdict.reason);
        } catch {
          // The refusal text stands.
        }
        emitDeny(reason);
        break;
      }
    }
    if (!claimed) preClaim(p, sessions, candidates, epics);
  } catch {
    // Fail open: see the header.
  }
  process.exit(0);
})();
