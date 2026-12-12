#!/usr/bin/env node
// PreToolUse hook (matcher: AskUserQuestion). `266`: with the project's `manager_plain_questions` on, an
// epic manager (the session whose id is an epic's recorded `manager.session_id`, so a renamed manager is
// still covered) asks the user in plain marked text, never the question menu. This refuses the menu and
// tells the manager the plain format. It covers every skill the manager runs in its own context.
// Logic: apps/maestro/src/core/manager-question-gate.ts (`checkManagerQuestion`), epics.ts
// (`epicOfManagerSession`) and config.ts (`resolveManagerPlainQuestions`).
//
// Left alone: any other session, a project with the setting off, and the approval questions the
// human-review gate owns: a question carrying the approval-escalation marker. An unmarked commit or merge
// question is an ordinary question and is refused.
// Fails OPEN: any failure of this hook, including a stale or broken lib bundle, allows the question.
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
    const startDirs = [p.cwd, process.env.CLAUDE_PROJECT_DIR];
    if (lib.projectOwnsHook(__filename, p.cwd || process.env.CLAUDE_PROJECT_DIR || "", p.hook_event_name))
      process.exit(0);
    const id = lib.resolveSessionId(p);
    if (!id) process.exit(0);
    for (const root of lib.projectRootCandidates(startDirs)) {
      const enabled = epics.resolveManagerPlainQuestions(lib.readJson(path.join(root, ".claude", "maestro.json")));
      if (!enabled) continue;
      const isManager = !!epics.epicOfManagerSession(root, id);
      const verdict = epics.checkManagerQuestion({ isManager, enabled, toolInput: p.tool_input });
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
