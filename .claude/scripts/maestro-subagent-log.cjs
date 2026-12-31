#!/usr/bin/env node
// SubagentStart / SubagentStop hook — appends communication entries to the same per-session
// log.jsonl as maestro-session-log.js (PreToolUse): <cwd>/.claude/maestro_sessions/<id>/log.jsonl.
//
// SubagentStart  → dispatch entry:  who was called, with the full spawning message.
// SubagentStop   → handoff entry:   the agent's outcome, parsed from its HANDOFF: line,
//                                   with the full final message for debugging; then (`036`)
//                                   stamps every unstamped `.claude/channels/<scope>/*/<this agent>.*`
//                                   file this agent just wrote with the run's own id — in this
//                                   session's own channel scope only (`144`) — see
//                                   apps/maestro/src/core/handoff-channels.ts.
//
// Both are no-ops when maestro.json is absent (Maestro not configured for this project).
// Entries use kind:"dispatch"/"handoff" so the reader can distinguish them from
// the plain tool-call entries written by maestro-session-log.js.
// Append-only to the same file so parallel subagents don't race.
//
// TEAM MEETINGS: for an agent type listed as a participant of this session's active meeting
// (apps/maestro/src/core/meeting-mode.ts), both entries carry `meeting: true` — which keeps the run
// out of `agentRunsFromLog` (no later loop-back resumes a meeting turn) and lets the post-mortem
// digest label it — and SubagentStop skips the `078` transcript recovery and the channel stamping:
// a meeting turn has no HANDOFF to recover, and anything it left in a lane must not be delivered
// into a workflow step as this run's payload.
//
// OWNER RUNS (`081`): an agent type listed in session.json's `owner_runs` (set between a closed
// meeting and the last approved change being applied) gets the same treatment under `owner_run: true`:
// never a resume target, no recovery, no stamping. Unlike a meeting turn it is not write-confined.

const fs = require("fs");
const path = require("path");
const {
  readStdin,
  appendSessionLog,
  readJson,
  readSession,
  resolveSearchList,
  collectAgentSkills,
  bareAgentName,
  projectOwnsHook,
  ensureSessionRunId,
  writeStamp,
  meetingLeftovers,
  ensureSessionPaths,
  awaitHandback,
  meetingFor,
  judgeReport,
  isRunSettled,
  runKey,
  runStartedAt,
  agentRunStartedAt,
  isInterimStop,
  recordInterimStop,
  clearInterimStop,
  noteDispatch,
  runProfile,
  updateSessionState,
  writeSessionChange,
  ownerRunFor,
  ownerRunLeftovers,
  readLogLines,
  retireResumeDeliveries,
  parseGapsHandled,
  acknowledgeGaps,
  channelScopeOf,
  resolveSessionId,
  hookProjectDir,
  appendHandoffIssue,
  readGlobalHandoff,
  clearHandbackRefusal,
  refusedHandbackIds,
  roleResolver,
  roleRoots,
  awaitLoadedSkills,
  lastHandoffLabel,
} = require("./lib/maestro-session.cjs");

// How long to wait for the agent's hand-back to be flushed to its transcript. MAESTRO_HANDBACK_WAIT_MS
// (a number of milliseconds, 0 for one read) overrides it so a test suite does not pay the real
// wait on every interim stop; unset or not a number keeps awaitHandback's own default.
function handbackWaitMs() {
  const raw = process.env.MAESTRO_HANDBACK_WAIT_MS;
  if (raw === undefined || raw.trim() === "" || !Number.isFinite(Number(raw))) return undefined;
  return Math.max(0, Number(raw));
}

// Resolve the loaded/referenced skills the SubagentStart hook would offer this
// agent, so the dispatch entry records what was on the table. /session-log diffs
// this against the handoff entry's `loaded_skills` (`425`) to surface silent omissions.
// Uses the same resolveSearchList + collectAgentSkills as maestro-inject-agent-context.js,
// so the logged set can't drift from the injected one. Returns null on any miss.
function offeredSkills(claudeDir, agentType, sessionStatePath) {
  if (!agentType) return null;
  const cfg = readJson(path.join(claudeDir, "maestro.json"));
  if (!cfg || cfg.version !== 3) return null;
  const session = readSession(sessionStatePath);
  const { searchList } = resolveSearchList(cfg, session);
  const { loaded, referenced, matchedInstances } = collectAgentSkills(
    searchList,
    cfg.workflow_instances || [],
    agentType
  );
  if (matchedInstances.length === 0) return null;
  return { loaded, referenced };
}

// Parse the HANDOFF: label from the agent's final message.
// Tolerates backticks, asterisks, and surrounding whitespace, e.g.:
//   HANDOFF: success
//   `HANDOFF: success`
//   **HANDOFF: tests_failed**
// Takes the LAST occurrence so a model preamble doesn't shadow the terminal line. Read through the
// shared `lastHandoffLabel`, so quotes, trailing punctuation and (`453`) a payload note after the
// label (`HANDOFF: success (payload: <path>)`) are dropped as everywhere else labels are read.
function parseHandoff(msg) {
  if (!msg || typeof msg !== "string") return { status: "unknown", label: null };
  const label = lastHandoffLabel(msg);
  if (!label) return { status: "unknown", label: null };
  const status = label.toLowerCase() === "success" ? "success" : "condition";
  return { status, label };
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}");
  } catch {
    process.exit(0);
  }

  const payloadCwd = p.cwd || process.env.CLAUDE_PROJECT_DIR || "";
  if (!payloadCwd) process.exit(0);

  // Both delivery paths can register this hook. When the project registers its own copy, THIS
  // copy — the plugin's, running from the marketplace cache — stands down, so nothing fires twice.
  // A no-op in the copy installed into the project. See src/core/hook-arbitration.ts.
  if (projectOwnsHook(__filename, payloadCwd, p.hook_event_name)) process.exit(0);

  // `202`: the payload's cwd may be any folder below the project (or a task worktree). `cwd` below
  // is the PROJECT ROOT it resolves to: the log, the channels and the stamps all live there.
  const cwd = hookProjectDir(payloadCwd, process.env.CLAUDE_PROJECT_DIR);
  if (!cwd) process.exit(0);
  const claudeDir = path.join(cwd, ".claude");

  // `064`: which session's directory does this dispatch/handoff belong in? The payload's own
  // `session_id` (a subagent's payload carries the MAIN session's id, so one workflow run is one
  // directory), else CLAUDE_CODE_SESSION_ID, else nothing — and nothing means a silent no-op,
  // because a `run_id` minted into a shared file is exactly the cross-session bleed `064` removes.
  // `451`: null for a session the app's sweep deleted: a late hook writes nothing and the folder stays gone.
  const sess = ensureSessionPaths(claudeDir, p);
  if (!sess) process.exit(0);
  // `144`: this session's channel scope. Stamping, the payload check, resume retirement and gap
  // acknowledgement below all act on this scope's lanes only.
  const scope = channelScopeOf(cwd, resolveSessionId(p));

  const event = p.hook_event_name || "";
  const agentType = p.agent_type || "";
  const agentId = p.agent_id || "";
  const lastMsg = p.last_assistant_message || null;
  // A meeting participant's run (null for everyone else, and whenever no meeting runs).
  const sessionState = readJson(sess.state);
  const inMeeting = agentType ? !!meetingFor(sessionState, agentType) : false;
  // An owner run (`081`): a post-meeting run applying an approved change, outside the workflow.
  const inOwnerRun = !inMeeting && agentType ? !!ownerRunFor(sessionState, agentType) : false;
  const meetingMark = inMeeting ? { meeting: true } : inOwnerRun ? { owner_run: true } : {};

  try {
    if (event === "SubagentStart") {
      // `160`: this agent id's pending interim stop is over (it was resumed); every other pending
      // one is marked "moved on", the orchestrator has dispatched another WORKFLOW agent since. A
      // generic helper (Explore, general-purpose), a meeting or an owner-run agent maps to no workflow
      // instance and is never the orchestrator moving on, so it only clears its own marker (if any).
      // Limit: a workflow agent started inside another agent's run cannot be told from the
      // orchestrator's own dispatch, so it counts as moving on.
      // `275`: a resume starts a new run, so the hand-back gate may refuse this agent once again.
      if (agentId) {
        try {
          // `451`: on a fresh read under the session's lock; an unreadable file is left as it is (throws, caught).
          updateSessionState(sess.state, (st) => {
            if (!st.handback_refusals || !st.handback_refusals[agentId]) return null;
            const rest = clearHandbackRefusal(st.handback_refusals, agentId);
            const next = { ...st };
            if (rest) next.handback_refusals = rest;
            else delete next.handback_refusals;
            return next;
          });
        } catch {
          // Best-effort: the mark is also keyed by the run's start, which a resume changes.
        }
      }
      if (agentType && !inMeeting && !inOwnerRun) {
        try {
          const seen = readSession(sess.state);
          if (seen.pending_interim && Object.keys(seen.pending_interim).length > 0) {
            const workflowAgent = !!offeredSkills(claudeDir, agentType, sess.state);
            updateSessionState(sess.state, (st) =>
              st.pending_interim && Object.keys(st.pending_interim).length > 0
                ? {
                    ...st,
                    pending_interim: workflowAgent
                      ? noteDispatch(st.pending_interim, agentId)
                      : clearInterimStop(st.pending_interim, agentId),
                  }
                : null
            );
          }
        } catch {
          // Best-effort.
        }
      }
      const offered = offeredSkills(claudeDir, agentType, sess.state);
      appendSessionLog(
        claudeDir,
        {
          ts: new Date().toISOString(),
          origin: "main_session",
          kind: "dispatch",
          agent: agentType,
          agent_id: agentId,
          input: lastMsg,
          ...(offered ? { offered_skills: offered } : {}),
          ...meetingMark,
          log: inMeeting ? `→ ${agentType} (meeting)` : inOwnerRun ? `→ ${agentType} (owner run)` : `→ ${agentType}`,
        },
        p
      );
    } else if (event === "SubagentStop") {
      if (!agentType) {
        // No agent_type → this SubagentStop isn't a real workflow agent handing
        // off (e.g. the /ai-tools listen-loop pausing for the user). Log it as a
        // transition boundary rather than letting it fall back to "unknown".
        appendSessionLog(
          claudeDir,
          {
            ts: new Date().toISOString(),
            origin: "transition",
            kind: "transition",
            output: lastMsg,
            log: "transition",
          },
          p
        );
      } else {
        let handoffMsg = lastMsg;
        let { status, label } = parseHandoff(handoffMsg);
        // `078`: an agent that hands back through a tool call has no HANDOFF: line in its final
        // message. Recover it from the agent's own transcript so the entry is not `unknown`. `087`:
        // that includes `SubagentHandback`, the hand-back tool current Claude Code tells every
        // subagent to end with — matching `SendMessage` alone is what flagged every agent of task
        // 084 as `missing` while each had ended `HANDOFF: success`.
        // `124`: SubagentStop fires BEFORE Claude Code has flushed the agent's final hand-back
        // tool_use to that transcript, so a single read missed it and every hand-back agent was
        // flagged `missing`. awaitHandback re-reads until the call lands (bounded).
        // `153`: this run's dispatch time, so a hand-back older than it (an earlier run's, seen
        // before the resume prompt reached the transcript) is never taken for this run's.
        let runSince = null;
        // `160`: when the WHOLE run started (first dispatch), for the payload check across resumes.
        let wholeRunSince = null;
        try {
          const logLines = readLogLines(sess.log);
          runSince = runStartedAt(logLines, agentId);
          wholeRunSince = agentRunStartedAt(logLines, agentId);
        } catch {
          runSince = null;
        }
        // `160`: a stop with no hand-back call (the agent may be waiting on background work, to be
        // resumed, or may have ended in plain text) cannot be told from a final one by the stop input,
        // so it is not judged now: logged `interim: true` with no issue, and recorded in
        // session.json's `pending_interim`. A resume clears it; `handoff-issues` promotes it to a
        // `missing` issue once nothing resumed it. Set below when the readable transcript shows no
        // hand-back call in this run (a workflow agent only).
        let interim = false;
        // `275`: the hand-back call the gate refused in this run, never read as the run's hand-back,
        // even before its denial's tool_result reaches the transcript.
        let refusedIds = [];
        try {
          refusedIds = refusedHandbackIds(readSession(sess.state).handback_refusals, agentId);
        } catch {
          refusedIds = [];
        }
        if (!inMeeting && !inOwnerRun && status === "unknown" && p.agent_transcript_path) {
          try {
            const viaSend = await awaitHandback(
              () => {
                try {
                  return fs.readFileSync(p.agent_transcript_path, "utf8");
                } catch {
                  return null;
                }
              },
              (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
              // MAESTRO_HANDBACK_WAIT_MS shortens the flush wait (the test suite sets 0); unset keeps the default.
              handbackWaitMs(),
              undefined,
              runSince,
              refusedIds
            );
            if (viaSend) {
              handoffMsg = viaSend;
              ({ status, label } = parseHandoff(viaSend));
            } else {
              // No labelled hand-back. A labelless call is a real `missing` (the final stop); no call
              // at all, in a readable transcript, is an interim stop. Unreadable: cannot tell, judge.
              const text = fs.readFileSync(p.agent_transcript_path, "utf8");
              interim = isInterimStop(text, runSince, refusedIds) && !!offeredSkills(claudeDir, agentType, sess.state);
            }
          } catch {
            // No readable transcript — keep the unknown entry.
          }
        }
        // `083`: a workflow agent whose final message has no HANDOFF line, or whose report verdict
        // is FAIL while the line says success, must not be routed by guesswork. Judge it, log it on
        // the entry, and record it in session.json where the orchestrator reads it back
        // (`maestro-task-status.cjs handoff-issues`). Only agents that map to a workflow instance
        // are judged: a generic Explore/general-purpose subagent never carries a HANDOFF line.
        let issue = null;
        if (!inMeeting && !inOwnerRun && !interim && offeredSkills(claudeDir, agentType, sess.state)) {
          // `348`: the one judge (`judgeReport`, handback-judge.ts), shared with maestro-next-action.js and
          // `maestro-task-status.cjs`: `083` label and verdict, `108` route in the recorded workflow only
          // (a `198` near-miss kept aside), `087` payload measured from the whole run (`160`), skipped for
          // a resumed run that only re-verified (`153`).
          let reverifyOnly = false;
          if (p.agent_transcript_path) {
            try {
              const prof = runProfile(fs.readFileSync(p.agent_transcript_path, "utf8"), runSince, refusedIds);
              reverifyOnly = prof.resumed && !prof.wroteFiles;
            } catch {
              // Unreadable transcript — keep checking.
            }
          }
          const cfg = readJson(path.join(claudeDir, "maestro.json"));
          issue = judgeReport({
            message: handoffMsg,
            agentType,
            cfg: cfg && cfg.version === 3 ? cfg : null,
            state: readSession(sess.state),
            cwd,
            scope,
            since: wholeRunSince,
            reverifyOnly,
            readGlobal: readGlobalHandoff,
            agentId,
          });
        }
        // `088`: a RESUMED run was handed its current-run channel files by path, in the
        // orchestrator's SendMessage (`maestro-resume-target.cjs` recorded them), because a resume
        // never receives SubagentStart's additionalContext. This run is over, so it was delivered:
        // retire exactly those files now, logged as `channel_delivery` BEFORE this run's handoff
        // entry so the session-log view attaches it to this run's card.
        // `300`: same for a cold run whose hand-off was too large to inline and was named by path
        // instead (SubagentStart recorded it under `path_deliveries`), logged `via: "path"`.
        if (!inMeeting && !inOwnerRun && agentId) {
          for (const [field, via] of [
            ["resume_deliveries", "resume"],
            ["path_deliveries", "path"],
          ]) {
            try {
              const before = readSession(sess.state);
              if (!before[field] || !before[field][agentId]) continue;
              const { session: after, retired } = retireResumeDeliveries(cwd, scope, before, agentId, agentType, field);
              // `451`: the lane moves ran outside the lock; only this run's change is written onto a fresh read.
              writeSessionChange(sess.state, before, after);
              const receiver = bareAgentName(agentType);
              for (const e of retired) {
                appendSessionLog(
                  claudeDir,
                  {
                    ts: new Date().toISOString(),
                    origin: "main_session",
                    kind: "channel_delivery",
                    sender: e.sender,
                    receiver,
                    agent_id: agentId,
                    via,
                    content: e.body.trim(),
                    log: `channel: ${e.sender} → ${receiver} (${via})`,
                  },
                  p
                );
              }
            } catch {
              // Best-effort — an unretired file is still delivered to a later cold start.
            }
          }
        }
        // `112`: a scribe's skill-gap reports stay in its lane across deliveries until it names
        // them on a `SKILL_GAPS_HANDLED:` line. Retire exactly those now (gap reports only — a
        // non-scribe agent's line, or a name that is not a gap, retires nothing), logged as a
        // `channel_delivery` with `via: "ack"`.
        // `350`: by role, so a renamed fork of scribe acknowledges the scribe lane's gap reports too
        // (`acknowledgeGaps` only ever retires gap reports in the scribe lane).
        const roleOf =
          typeof roleResolver === "function" && typeof roleRoots === "function"
            ? roleResolver(roleRoots(cwd, sessionState && sessionState.worktree))
            : (name) => bareAgentName(name);
        if (!inMeeting && !inOwnerRun && roleOf(agentType) === "scribe") {
          try {
            const names = parseGapsHandled(`${lastMsg || ""}\n${handoffMsg === lastMsg ? "" : handoffMsg || ""}`);
            const acked = names.length > 0 ? acknowledgeGaps(cwd, scope, names) : [];
            for (const e of acked) {
              appendSessionLog(
                claudeDir,
                {
                  ts: new Date().toISOString(),
                  origin: "main_session",
                  kind: "channel_delivery",
                  sender: e.sender,
                  receiver: "scribe",
                  agent_id: agentId,
                  via: "ack",
                  content: e.body.trim(),
                  log: `channel: ${e.sender} → scribe (gap acknowledged: ${e.fileName})`,
                },
                p
              );
            }
          } catch {
            // Best-effort — an unacknowledged gap is delivered again to the next scribe.
          }
        }
        // `425`: the skills this workflow agent really loaded (Skill calls, reads of an offered SKILL.md,
        // either inside a Code Mode snippet), from its own transcript, for the session-log view. An
        // unreadable or not yet complete transcript gives "unknown", never an empty list.
        let loadedSkills = null;
        const offeredNow = !inMeeting && !inOwnerRun ? offeredSkills(claudeDir, agentType, sess.state) : null;
        if (offeredNow && typeof awaitLoadedSkills === "function") {
          loadedSkills = "unknown";
          if (p.agent_transcript_path) {
            try {
              loadedSkills = await awaitLoadedSkills(
                () => {
                  try {
                    return fs.readFileSync(p.agent_transcript_path, "utf8");
                  } catch {
                    return null;
                  }
                },
                (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                [...(offeredNow.loaded || []), ...(offeredNow.referenced || [])],
                lastMsg,
                handbackWaitMs(),
                undefined,
                runSince,
                refusedIds
              );
            } catch {
              loadedSkills = "unknown";
            }
          }
        }
        // `p.transcript_path` here is `SubagentStopHookInput`'s own field — the SAME file the main
        // thread and every sibling subagent share (only `p.agent_transcript_path` is private to
        // this agent, and deriveUsage doesn't read it — see session-usage.ts's header). Treat this
        // handoff's ctx_pct as an estimate under parallel subagents, same caveat as every other kind.
        appendSessionLog(
          claudeDir,
          {
            ts: new Date().toISOString(),
            origin: agentType,
            kind: "handoff",
            agent_id: agentId,
            status,
            label,
            output: handoffMsg,
            ...(loadedSkills !== null ? { loaded_skills: loadedSkills } : {}),
            // `169`: `settles_in_log` says `handoff-issues` will log an `interim_settled` line when it
            // settles this stop, so a reader (the post-mortem digest) treats "no line yet" as pending.
            ...(interim ? { interim: true, settles_in_log: true } : {}),
            ...meetingMark,
            ...(issue
              ? {
                  handoff_issue: {
                    kind: issue.kind,
                    verdict: issue.verdict,
                    label: issue.label,
                    message: issue.message,
                    ...(issue.files ? { files: issue.files } : {}),
                    ...(issue.edge ? { edge: issue.edge } : {}),
                    ...(issue.candidates ? { candidates: issue.candidates } : {}),
                  },
                }
              : {}),
            log: inMeeting
              ? "meeting turn"
              : inOwnerRun
                ? "owner run"
                : interim
                  ? "interim stop (no hand-back yet)"
                  : (label ? `HANDOFF: ${label}` : "HANDOFF: (none)") + (issue ? ` [${issue.kind}]` : ""),
          },
          p
        );
        if (inMeeting || inOwnerRun) process.exit(0);

        // `348`: a run whose report maestro-next-action.js (or `next`) already settled is not written
        // again here: no interim marker, no issue, no message. This hook only logs it. Keyed per RUN
        // (agent id + this run's dispatch time), so a resume of the same agent id is judged afresh.
        let settledRun = false;
        try {
          settledRun = !!agentId && isRunSettled(readSession(sess.state), runKey(agentId, runSince));
        } catch {
          settledRun = false;
        }

        // `160`: an interim stop is recorded as pending (no issue yet); any other stop of this agent id
        // is a judged one, which settles whatever interim stop preceded it.
        if (agentId && !settledRun) {
          try {
            const stop = {
              ts: new Date().toISOString(),
              agent: agentType,
              agent_id: agentId,
              transcript_path: p.agent_transcript_path,
              run_since: runSince,
              cwd,
              scope,
            };
            updateSessionState(sess.state, (st) => {
              if (interim) return { ...st, pending_interim: recordInterimStop(st.pending_interim, stop) };
              if (st.pending_interim && st.pending_interim[agentId])
                return { ...st, pending_interim: clearInterimStop(st.pending_interim, agentId) };
              return null;
            });
          } catch {
            // Best-effort — the log entry above still carries `interim: true`.
          }
        }

        if (issue && !settledRun) {
          try {
            const entry = {
              ts: new Date().toISOString(),
              agent: agentType,
              agent_id: agentId,
              kind: issue.kind,
              verdict: issue.verdict,
              label: issue.label,
              message: issue.message,
              ...(issue.files ? { files: issue.files } : {}),
              ...(issue.edge ? { edge: issue.edge } : {}),
              ...(issue.candidates ? { candidates: issue.candidates } : {}),
            };
            // The stop hook can fire twice for one resumed run: appendHandoffIssue lists an issue once.
            updateSessionState(sess.state, (session) => ({
              ...session,
              handoff_issues: appendHandoffIssue(session.handoff_issues, entry),
            }));
          } catch {
            // Best-effort — the log entry above still carries the issue.
          }
          // Also visible to the person watching; the orchestrator reads it from session.json.
          process.stdout.write(
            JSON.stringify({
              systemMessage:
                issue.kind === "blocked"
                  ? `Maestro: ${agentType} is blocked on you. ${issue.message}`
                  : `Maestro: ${agentType} handoff problem (${issue.kind}). ${issue.message}`,
            }) + "\n"
          );
        }

        // `036`: stamp every unstamped channel file THIS agent just wrote, under whichever
        // receiver's lane it landed in, with the run's own id. Only the sender's own SubagentStop
        // does this — matched on the filename's sender segment against this agent's own bare
        // type — which is what keeps two parallel subagents from stamping each other's writes. A
        // file this agent was killed before writing (or never wrote) simply isn't found; a file it
        // wrote but the process died before this hook ran stays unstamped, and is treated exactly
        // like a foreign-run file by the receiving agent's SubagentStart.
        //
        // Minus a team meeting's leftovers: an unstamped file a participant left in a lane (Bash
        // writes are invisible to the write guard) is recorded in session.json when the meeting
        // ends, and stays unstamped while unchanged — the run_id lasts the whole session, so
        // otherwise this sender's next workflow run would adopt it as its own payload. No meeting
        // ever held = nothing skipped, the pre-meeting behaviour.
        //
        // `160`: not at an interim stop. The run is not over, and the stamp rewrites each file, which
        // refreshes its mtime, so a stale file left from an earlier run would then pass the payload
        // check at the final stop. The final stop stamps everything the whole run wrote.
        if (!interim) {
          try {
            const runId = ensureSessionRunId(sess.state);
            writeStamp(cwd, scope, bareAgentName(agentType), runId, {
              skip: [...meetingLeftovers(sessionState), ...ownerRunLeftovers(sessionState)],
            });
          } catch {
            // Best-effort — never fail the agent on a stamping error.
          }
        }
      }
    }
  } catch {
    // Best-effort — never fail the agent on a logging error.
  }

  process.exit(0);
})();
