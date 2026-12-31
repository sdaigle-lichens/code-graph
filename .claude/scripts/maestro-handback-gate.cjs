#!/usr/bin/env node
// PreToolUse hook (matcher: SubagentHandback|SendMessage). `275`: a workflow subagent whose hand-back
// ends with a label its step cannot route, has no HANDOFF line, or pairs a FAIL verdict with
// `HANDOFF: success` is refused once, at the call, with a reason naming the label written and every
// label the step accepts. Claude Code tells the subagent its report was not delivered and shows it the
// reason, so it corrects its last line and calls again. Logic: apps/maestro/src/core/handback-gate.ts.
//
// Refused once per wrong label and run (`395`: a different wrong label after a refusal is refused again,
// and a channel file path such as `reviewer/test.3.md` every time), at most `MAX_HANDBACK_REFUSALS`
// times a run (`mayRefuseAgain`). The mark is session.json's `handback_refusals[agent_id]`, keyed by the
// run's start (`runStartedAt`, the same run boundary the stop hook uses); a resume clears it
// (maestro-subagent-log.js, SubagentStart). The same wrong label written again goes through and the stop
// hook flags it as before.
//
// Left alone: a call with no subagent (no agent_type or agent_id), a team-meeting participant, an owner
// run, an agent mapped to no instance of the ACTIVE workflow, a SendMessage with no HANDOFF line, and
// whatever the gate does not refuse (near miss, blocked, the scribe's deliberately unrouted labels).
// Fails OPEN: no recorded workflow, an unreadable config or session, a missing or broken lib bundle,
// or a mark that cannot be written all let the call through.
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
    if (p.tool_name !== "SubagentHandback" && p.tool_name !== "SendMessage") process.exit(0);
    // A call with no subagent behind it: the main session, the orchestrator's own SendMessage, a
    // worker's message to its manager. A main session started with --agent has a type but no id.
    const agentType = typeof p.agent_type === "string" ? p.agent_type : "";
    const agentId = typeof p.agent_id === "string" ? p.agent_id : "";
    if (!agentType || !agentId) process.exit(0);

    const lib = require("./lib/maestro-session.cjs");
    const payloadCwd = p.cwd || process.env.CLAUDE_PROJECT_DIR || "";
    if (!payloadCwd) process.exit(0);
    if (lib.projectOwnsHook(__filename, payloadCwd, p.hook_event_name)) process.exit(0);

    const root = lib.hookProjectDir(payloadCwd, process.env.CLAUDE_PROJECT_DIR);
    if (!root) process.exit(0);
    const claudeDir = path.join(root, ".claude");
    const sess = lib.resolveSessionPaths(claudeDir, p);
    if (!sess) process.exit(0);
    const session = lib.readJson(sess.state);
    if (!session || typeof session !== "object") process.exit(0);
    if (lib.meetingFor(session, agentType) || lib.ownerRunFor(session, agentType)) process.exit(0);

    const cfg = lib.readJson(path.join(claudeDir, "maestro.json"));
    if (!cfg || cfg.version !== 3) process.exit(0);
    const { searchList, activeWorkflowName } = lib.resolveSearchList(cfg, session);
    if (!activeWorkflowName || !searchList.length || searchList.some((w) => w.name !== activeWorkflowName))
      process.exit(0);
    const instances = cfg.workflow_instances || [];
    if (lib.collectAgentSkills(searchList, instances, agentType).matchedInstances.length === 0) process.exit(0);
    const routes = lib.routesFrom(lib.handoffRoutes(searchList, instances), agentType);

    // `350`: a renamed fork of scribe keeps scribe's deliberately unrouted labels.
    const role =
      typeof lib.roleOf === "function" && typeof lib.roleRoots === "function"
        ? lib.roleOf(lib.roleRoots(root, session.worktree), agentType)
        : undefined;
    const verdict = lib.judgeHandback({
      toolName: p.tool_name,
      toolInput: p.tool_input,
      agentType,
      routes,
      workflow: activeWorkflowName,
      ...(role ? { role } : {}),
    });
    if (!verdict.refuse) process.exit(0);

    const runSince = lib.runStartedAt(lib.readLogLines(sess.log), agentId);
    // `451`: decided and marked on a fresh read under the session's lock, so a mark another hook wrote meanwhile is
    // neither lost nor refused past. An unreadable file or a busy lock throws: no mark, no refusal (fail open).
    const refusal = {
      ts: new Date().toISOString(),
      agent: agentType,
      agent_id: agentId,
      run_since: runSince,
      ...(typeof p.tool_use_id === "string" && p.tool_use_id ? { tool_use_id: p.tool_use_id } : {}),
      label: verdict.issue.label,
      kind: verdict.issue.kind,
    };
    const marked = lib.updateSessionState(sess.state, (fresh) =>
      lib.mayRefuseAgain(fresh.handback_refusals, agentId, runSince, verdict.issue.label)
        ? { ...fresh, handback_refusals: lib.addHandbackRefusal(fresh.handback_refusals, refusal) }
        : null
    );
    if (!marked.written) process.exit(0);
    // Refuse only once the mark is written: a mark that cannot be written must never refuse twice.
    emitDeny(verdict.reason);
  } catch {
    // Fail open: see the header.
  }
  process.exit(0);
})();
