#!/usr/bin/env node
// Resume-target lookup for a condition-edge loop-back (`039`).
//
//   node maestro-resume-target.cjs "<agent type>"
//
// Prints the `agent_id` the orchestrator should RESUME with `SendMessage` — the id of that agent
// type's most recent completed run THIS session — or prints NOTHING (always exit 0) when there is
// none. Empty output is always safe: it means dispatch a cold `Task` instead.
//
// The index behind this is not new state: maestro-subagent-log.js already appends a
// kind:"handoff" entry to THIS SESSION'S log.jsonl on every SubagentStop that carries a real
// agent_type, keyed by that type and stamped with the agent_id that ran. This CLI is a read over
// that log, in the family of maestro-set-session-workflow.cjs and maestro-task-status.cjs — a
// small tool the orchestrator can reach from its allowed-tools frontmatter rather than being asked
// to grep a jsonl file by hand.
//
// The resolution itself — bared agent-name matching, most-recent-wins, and refusing to answer when
// the active workflow's search list resolves this type to more than one DISTINCT instance (the
// ambiguity that would make a resume attach the wrong instance's history under a shared agent
// name) — lives in agent-runs.ts / success-path.ts, shared with the desktop app via
// lib/maestro-session.cjs. This script is the thinnest possible wrapper: read the three inputs,
// call resumeTarget, print or don't.
//
// `088` adds two kinds of line AFTER the id, each `<kind>: <project-relative file>`:
//
//   deliver: .claude/channels/task-144/backend/reviewer.1.md
//       (in a worktree session, `163`, the ABSOLUTE main-checkout path: <main_root>/.claude/channels/...)
//       Resume only. In THIS session's channel scope (`144`), never another session's. A current-run file waiting in the target's lane. A resume never receives
//       SubagentStart's additionalContext, so the orchestrator names this path in its SendMessage
//       and the agent Reads it. Recorded in session.json `resume_deliveries[<agent_id>]`; the
//       resumed run's own SubagentStop retires it (maestro-subagent-log.js).
//   missing: .claude/channels/task-144/backend/reviewer.1.md (from reviewer)
//       Resume OR cold. The latest workflow handoff's route to this target expects that payload and
//       no current-run file from the sender is in the lane. Also recorded as a `missing_payload`
//       handoff issue, so `maestro-task-status.cjs handoff-issues` reports it too. A pending
//       `missing_payload` whose files are now in the lane is dropped on the next call, so a
//       payload the sender wrote after the warning isn't reported as missing.
//
// `159`: before either check, a payload this run delivered to a target run that never finished (cut
// off by a restart the session resumed from) is moved back from `.consumed/` into the lane
// (`restoreInterruptedDeliveries`), so it is a `deliver:` line, or a cold start's inline, again.
//
// So "no agent_id" means the first line is not a bare id: output empty, or starting `missing:`.
//
// Self-contained on purpose: maestro-install.js copies this file into the project's
// .claude/scripts/ so the orchestrator can run it via $CLAUDE_PROJECT_DIR.

const path = require("path");
const {
  readJson,
  readLogLines,
  readSession,
  writeSessionChange,
  ensureSessionRunId,
  resolveSessionPaths,
  resumeTarget,
  resolveSearchList,
  handoffRoutes,
  routesFrom,
  payloadRoutes,
  pendingResumeDeliveries,
  restoreInterruptedDeliveries,
  recordResumeDeliveries,
  latestWorkflowHandoff,
  expectedLoopbackPayloads,
  missingLoopbackPayload,
  fallbackDeliveries,
  dropResolvedMissingPayloads,
  channelFileMtime,
  appendHandoffIssue,
  channelScopeOf,
  channelPathFor,
  channelRootRef,
  resolveSessionId,
  readGlobalHandoff,
  roleResolver,
  roleRoots,
  resumeHandover,
  givenRound,
} = require("./lib/maestro-session.cjs");

try {
  const agentType = process.argv[2] || "";
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const claudeDir = path.join(projectDir, ".claude");

  if (agentType) {
    const cfg = readJson(path.join(claudeDir, "maestro.json"));
    // `064`: THIS session's directory and no other. Resolved from CLAUDE_CODE_SESSION_ID — this CLI
    // runs with no stdin — and never widened to a scan of `maestro_sessions/`: a sibling session's
    // log can hold a completed run of the SAME agent type, and returning its `agent_id` would
    // `SendMessage` into a foreign session's agent. Printing nothing (a cold `Task`) is merely
    // slower; a wrong resume is corrupt and silent, which is the whole point of agent-runs.ts.
    const sess = resolveSessionPaths(claudeDir);
    if (cfg && cfg.version === 3 && sess) {
      const session = readSession(sess.state);
      const lines = readLogLines(sess.log);
      const id = resumeTarget(lines, cfg, session, agentType);
      const out = [];
      if (id) out.push(id);

      // `088`: what this target's lane holds from THIS run, and what the loop-back expects there.
      // Best-effort on its own: a failure here must never cost the orchestrator the id above.
      try {
        const runId = ensureSessionRunId(sess.state);
        let state = readSession(sess.state);
        // `451`: only what this run changes from `before` is written, onto a fresh read under the session's lock.
        const before = JSON.parse(JSON.stringify(state));
        let changed = false;
        // `144`: this session's own channel scope — another session's lane is never delivered.
        const scope = channelScopeOf(projectDir, resolveSessionId());
        // `294`: the main checkout, also for a session started in a worktree that has no block yet.
        const laneRoot = channelRootRef(projectDir, state.worktree);
        // `159`: a payload delivered to a run a restart cut off goes back into the lane first, so it
        // is delivered again below and never reported missing.
        restoreInterruptedDeliveries(projectDir, scope, agentType, runId, lines);
        const deliveries = pendingResumeDeliveries(projectDir, scope, agentType, runId);
        // A `missing_payload` the sender has since fixed would send the orchestrator after a file
        // that is already there: drop it before checking again.
        const pending = state.handoff_issues || [];
        // `223`: an orchestrator-written (unstamped) fallback file also resolves the warning.
        const delivered = [...deliveries, ...fallbackDeliveries(projectDir, scope, agentType)];
        // `361` (F8, F9): matched by sender and any round at least the sender's recorded one.
        const roundOf = (aid) => (typeof givenRound === "function" ? givenRound(state, aid) : null);
        const kept = dropResolvedMissingPayloads(pending, delivered, (f) => channelFileMtime(projectDir, f), roundOf);
        if (kept.length !== pending.length) {
          state = { ...state, handoff_issues: kept };
          if (kept.length === 0) delete state.handoff_issues;
          changed = true;
        }
        if (id && typeof resumeHandover === "function") {
          // `361`: per sender the newest round is a `deliver:` line, each older round a `superseded:`
          // line (by path only, retired at the agent's stop), and `write:` names the files it writes in
          // the round it is given (recorded, F9). `163`: paths are absolute main-checkout paths in a
          // worktree session; stored identity stays relative.
          const h = resumeHandover({
            projectDir,
            scope,
            cfg,
            state,
            agentType,
            agentId: id,
            runId,
            readGlobal: readGlobalHandoff,
          });
          for (const f of h.deliver) out.push(`deliver: ${f}`);
          for (const s of h.superseded) out.push(`superseded: ${s.file} (by round ${s.by})`);
          for (const f of h.write) out.push(`write: ${f}`);
          state = h.state;
          changed = true;
        } else if (id) {
          // An older lib with no `resumeHandover`: every current-run file, as before.
          for (const d of deliveries) out.push(`deliver: ${channelPathFor(d.file, laneRoot)}`);
          state = recordResumeDeliveries(state, id, deliveries);
          changed = true;
        }
        const latest = latestWorkflowHandoff(lines);
        if (latest) {
          const { searchList } = resolveSearchList(cfg, state);
          const allRoutes = routesFrom(handoffRoutes(searchList, cfg.workflow_instances || []), latest.agentType);
          // `350`: the same pair resolution as the inject and stop hooks: a renamed fork's pair falls back
          // to its template's, read from this folder's and the main checkout's fork records.
          const roleOf =
            typeof roleResolver === "function" && typeof roleRoots === "function"
              ? roleResolver(roleRoots(projectDir, state.worktree))
              : undefined;
          // `361` (F9): the sender's recorded round names the expected file and bounds what counts for it.
          const senderRound = typeof givenRound === "function" ? givenRound(state, latest.agentId) : null;
          const senderRoutes = payloadRoutes(
            projectDir,
            scope,
            allRoutes,
            readGlobalHandoff,
            laneRoot,
            roleOf,
            senderRound
          );
          // `198`: judged against the edge a near-miss label resolves to (exact labels are unchanged).
          const expected = expectedLoopbackPayloads(latest, senderRoutes, agentType, allRoutes);
          const issue = missingLoopbackPayload(latest, expected, deliveries, undefined, senderRound);
          if (issue) {
            for (const r of expected) {
              if (issue.files.includes(r.channelFile))
                out.push(`missing: ${channelPathFor(r.channelFile, laneRoot)} (from ${r.sender})`);
            }
            state = { ...state, handoff_issues: appendHandoffIssue(state.handoff_issues, issue) };
            changed = true;
          }
        }
        if (changed) writeSessionChange(sess.state, before, state);
      } catch {
        // Keep whatever was gathered; the id line is what matters most.
      }

      if (out.length > 0) process.stdout.write(out.join("\n") + "\n");
    }
  }
} catch {
  // Best-effort — empty output (spawn cold) is always the safe fallback.
}

process.exit(0);
