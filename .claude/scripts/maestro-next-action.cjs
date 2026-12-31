#!/usr/bin/env node
// UserPromptSubmit hook (`348`): after each hand-back, the orchestrator's next action comes from code.
//
// A subagent's report reaches the orchestrator as a prompt: an `<agent-message from="<id>">` delivery,
// or a `<task-notification>` carrying `<task-id><id></task-id>` when a background agent ends. For each
// report of an agent of the recorded workflow (its type read from the log's `dispatch` entry for that
// id), with a planned `@` step or not (`401`: one with none routes from where the plan stands, and a
// target with no plan step is kept in the plan's `off_plan_target`), this hook judges the hand-back (`judgeReport`, the same judge as the
// SubagentStop hook), settles that agent RUN once (`settleHandback`: marks the step, applies a
// loop-back reset, or records the problem), and prints one line as context:
//
//   NEXT: Task @test                       NEXT: SendMessage <id> (resume @backend) — deliver: <file>
//   NEXT: Skill /x — then plan-step ...    STOP: manager review (round 1) — ...
//   RUN: <command> — then take the edge it names ...
//   WAIT: @x still running ...            ASK: 1 handoff problem(s) ...
//   NO PLAN: run maestro-task-status.cjs plan "..."
//
// The hand-back is read from the prompt text. When that text looks cut (an unclosed envelope or a
// truncation marker), the agent's own transcript is read instead; with no HANDOFF line found either
// way, nothing is printed and nothing is settled (the stop hook and `next` still see the run).
// Prints nothing for: a prompt with no report, an id with no `dispatch` entry (no agent type), an
// agent outside the recorded workflow, a run already settled. Never marks a review stop or a skill step.
// The SubagentStop hook (maestro-subagent-log.js) runs in no fixed order with this one: whichever is
// second sees the run in session.json `settled_runs` and does not write it again.
//
// Fails open: any error prints nothing (exit 0). Self-contained on purpose: maestro-install.js copies
// this file into a project's .claude/scripts/ as `.cjs`, beside lib/maestro-session.cjs.

const fs = require("fs");
const path = require("path");
const {
  readStdin,
  readJson,
  readSession,
  writeSessionChange,
  readLogLines,
  resolveSessionPaths,
  resolveSessionId,
  channelScopeOf,
  hookProjectDir,
  projectOwnsHook,
  readGlobalHandoff,
  lastHandoffLabel,
  landedHandback,
  runProfile,
  runStartedAt,
  agentRunStartedAt,
  refusedHandbackIds,
  judgeReport,
  parseReportEnvelopes,
  dispatchedAgentType,
  settleHandback,
  nextAction,
} = require("./lib/maestro-session.cjs");

// The agent's own transcript: <dir>/<session>.jsonl -> <dir>/<session>/subagents/agent-<id>.jsonl.
function agentTranscriptPath(mainTranscript, agentId) {
  if (typeof mainTranscript !== "string" || !mainTranscript) return null;
  const dir = path.dirname(mainTranscript);
  return path.join(dir, path.basename(mainTranscript, ".jsonl"), "subagents", `agent-${agentId}.jsonl`);
}

function readText(file) {
  if (!file) return null;
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}");
  } catch {
    process.exit(0);
  }
  try {
    const payloadCwd = p.cwd || process.env.CLAUDE_PROJECT_DIR || "";
    if (!payloadCwd) process.exit(0);
    if (projectOwnsHook(__filename, payloadCwd, p.hook_event_name)) process.exit(0);
    const envelopes = parseReportEnvelopes(p.prompt);
    if (!envelopes.length) process.exit(0);
    const cwd = hookProjectDir(payloadCwd, process.env.CLAUDE_PROJECT_DIR);
    if (!cwd) process.exit(0);
    const claudeDir = path.join(cwd, ".claude");
    const raw = readJson(path.join(claudeDir, "maestro.json"));
    if (!raw) process.exit(0);
    const cfg = raw.version === 3 ? raw : null;
    const sess = resolveSessionPaths(claudeDir, p);
    if (!sess) process.exit(0);
    const lines = readLogLines(sess.log);
    const scope = channelScopeOf(cwd, resolveSessionId(p));
    const before = readSession(sess.state);
    let state = before;
    const settledAgents = [];
    const notes = [];
    let reporter = null;
    let settledAny = false;
    let noPlan = false;
    for (const env of envelopes) {
      const agentType = dispatchedAgentType(lines, env.agentId);
      if (!agentType) continue;
      const runStart = runStartedAt(lines, env.agentId);
      const refusedIds = refusedHandbackIds(state.handback_refusals, env.agentId);
      const transcriptFile = agentTranscriptPath(p.transcript_path, env.agentId);
      let message = null;
      if (!env.cut) {
        if (lastHandoffLabel(env.text) !== null) message = env.text;
      } else {
        const text = readText(transcriptFile);
        const landed = text ? landedHandback(text, runStart, refusedIds) : null;
        if (landed && landed.message && lastHandoffLabel(landed.message) !== null) message = landed.message;
      }
      if (!message) continue;
      const transcript = readText(transcriptFile);
      let reverifyOnly = false;
      if (transcript) {
        const prof = runProfile(transcript, runStart, refusedIds);
        reverifyOnly = prof.resumed && !prof.wroteFiles;
      }
      const issue = judgeReport({
        message,
        agentType,
        cfg,
        state,
        cwd,
        scope,
        since: agentRunStartedAt(lines, env.agentId),
        reverifyOnly,
        readGlobal: readGlobalHandoff,
        agentId: env.agentId,
      });
      const r = settleHandback({
        cfg,
        state,
        agentId: env.agentId,
        agentType,
        runStart,
        message,
        issue,
        nowIso: new Date().toISOString(),
      });
      if (!r.settled) {
        if (r.reason === "no_plan") noPlan = true;
        continue;
      }
      state = r.state;
      settledAgents.push(env.agentId);
      settledAny = true;
      reporter = env.agentId;
      if (r.note) notes.push(r.note);
    }
    if (!settledAny && !noPlan) process.exit(0);
    const act = nextAction({
      projectDir: cwd,
      cfg,
      state,
      lines,
      scope,
      runId: typeof state.run_id === "string" ? state.run_id : null,
      reporterId: reporter,
      readGlobal: readGlobalHandoff,
    });
    // Re-read just before writing: the stop hook may have written this file meanwhile, for this agent or
    // another (two parallel agents). Only what this hook changed is applied onto that fresh read, under the
    // session's lock (`451`); an unreadable file is left as it is (throws, caught below: fail open).
    if (settledAny) writeSessionChange(sess.state, before, act.state, settledAgents);
    const context = `${notes.length ? `Maestro: ${notes.join(" ")}\n` : ""}${act.line}`;
    process.stdout.write(
      JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } }) + "\n"
    );
  } catch {
    // Fail open: the orchestrator still has `maestro-task-status.cjs next`.
  }
  process.exit(0);
})();
