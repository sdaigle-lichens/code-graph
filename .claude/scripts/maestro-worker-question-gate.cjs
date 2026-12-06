#!/usr/bin/env node
// PreToolUse hook (matcher: AskUserQuestion). `250`: a worker whose approvals go to its epic manager
// (`manager_approval` recorded for its launch, MAESTRO_WORKER_RUNTIME docker, the epic and its manager
// recorded) sends every question that is not an approval to the manager, never to the user. This
// refuses such a question and names the command that asks the manager (`maestro-epic.cjs question`)
// and the one that reads the recorded answer (`answer-check`).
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
    if (!id) process.exit(0);
    const candidates = lib.projectRootCandidates(startDirs);
    const { sessions } = lib.locateSessions(candidates, id);
    for (const s of sessions) {
      if (!lib.isInMaestroRun(s.state)) continue;
      const task = typeof s.state.active_task === "string" ? s.state.active_task : "";
      if (!task) continue;
      const cfg = lib.readJson(path.join(s.root, ".claude", "maestro.json"));
      const covered = epics.questionsGoToManager(s.root, task, cfg, true);
      const verdict = epics.checkWorkerQuestion({
        covered,
        task: path.basename(task),
        toolInput: p.tool_input,
        plan: s.state.plan,
      });
      if (!verdict.allow) {
        emitDeny(verdict.reason);
        break;
      }
    }
  } catch {
    // Fail open: see the header.
  }
  process.exit(0);
})();
