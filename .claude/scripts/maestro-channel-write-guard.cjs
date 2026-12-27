#!/usr/bin/env node
// PreToolUse hook (matcher: Write|Edit|MultiEdit|NotebookEdit). Also refuses, for ANY caller, a
// write into the main checkout while the session runs its task in a git worktree (`082`; logic in
// apps/maestro/src/core/worktree-write-guard.ts). Its original job — confines the reviewer and
// refactor agents' (and, `346`, their recorded project forks') file writes to `<project>/.claude/channels/<scope>/` (the project resolved from
// any folder inside it, `190`; apps/maestro/src/core/gate-project.ts), this session's own channel
// scope (`144`, resolved here from the session, never from the agent), so they can hand a payload
// to the next agent without being able to modify code, docs or config, or another session's lanes.
// In a worktree session (`147`) the worktree check also confines EVERY caller's channel writes to
// that same own scope; outside a worktree every other agent is untouched.
//
// Registered from the plugin's hooks.json AND, since `121`, from a project-local install (a
// project can run a forked or user-tier `reviewer` with the plugin disabled, and this hook is the
// only thing confining it). EXEMPT from the plugin-copy stand-down the other dual-registered hooks
// use (`122`): standing down on the project's registration alone fails open when the project copy
// can't run (its script or lib/ missing exits 1, which Claude Code treats as non-blocking). This
// guard only ever denies, so both copies running is the stricter outcome; an older plugin copy
// denying what a newer project copy allows is acceptable for a confinement hook. `406`: exempt in a
// Docker worker too, where a mounted settings file does not prove that Claude Code runs its hooks.
// Deliberately NOT gated on maestro.json: the agents'
// frontmatter no longer carries `disallowedTools`, so this hook is the only thing standing between
// them and a write anywhere. Logic: apps/maestro/src/core/channel-write-guard.ts.
//
// Known gap: the matcher covers file-write tools only. reviewer/refactor have no `tools:` line, so
// they keep Bash, and a Bash redirect or `tee` is NOT confined. They don't normally write that way;
// a post-mortem finding one doing it is the trigger for a stronger guard.

//
// Team meetings: while this session's session.json carries a `meeting` naming this agent type as a
// participant, ANY agent type is confined to `<session dir>/meeting/` instead (see
// apps/maestro/src/core/meeting-mode.ts). Only a subagent call is in scope — the main session's
// PreToolUse payload carries no `agent_type`, so the moderator can still apply approved changes.

const path = require("path");
const {
  readStdin,
  checkChannelWrite,
  isChannelOnlyAgent,
  meetingFor,
  meetingDirFor,
  checkWorktreeWrite,
  channelScopeFromState,
  resolveSessionId,
  projectRootCandidates,
  locateSessions,
  enclosingProjectRoot,
  isInMaestroRun,
  channelRootRef,
  logChannelWriteAttempt,
  readJson,
  skillReadPaths,
  injectedSkillIds,
} = require("./lib/maestro-session.cjs");

// The file-write tools and the input key naming their target (same set the guard judges).
const WRITE_PATH_KEYS = {
  Write: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
};

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}");
  } catch {
    process.exit(0);
  }

  let verdict;
  let participant = false;
  let loggedProjectDir = "";
  // `346`: the roots whose `agent-forks.json` says whether this agent is a fork of a confined one.
  let forkRoots = [];
  try {
    // `190`: `cwd` may be any folder inside the project, so the session is looked up, never assumed
    // to live under `<cwd>/.claude`.
    const id = resolveSessionId(p);
    const sessions = p.cwd
      ? locateSessions(projectRootCandidates([p.cwd, process.env.CLAUDE_PROJECT_DIR]), id).sessions
      : [];
    const session =
      sessions.find((s) => s.state.worktree) ??
      sessions.find((s) => s.state.active_task) ??
      sessions.find((s) => isInMaestroRun(s.state)) ??
      sessions[0];
    const state = session ? session.state : null;
    const projectDir = p.cwd ? (session?.root ?? enclosingProjectRoot(p.cwd) ?? p.cwd) : "";
    loggedProjectDir = projectDir;
    const channelScope = p.cwd ? channelScopeFromState(state, id) : null;

    let meetingDir = null;
    if (p.agent_type) {
      const meeting = sessions.find((s) => meetingFor(s.state, p.agent_type));
      if (meeting) {
        participant = true;
        meetingDir = meetingDirFor(path.dirname(meeting.statePath));
      }
    }
    // A session running its task in a git worktree may not write into the main checkout (`082`).
    // Applies to every agent AND the main session. Fails open: it only ever narrows.
    let worktreeVerdict = { allow: true };
    // `163`: a worktree session's routes name the main checkout's channel directory by absolute path,
    // so a confined agent's own check accepts that base too (same scope confinement). `294`: so do those
    // of a session in a linked worktree that has no `worktree` block yet.
    let worktreeMainRoot = null;
    forkRoots = [projectDir];
    try {
      if (p.cwd) {
        worktreeMainRoot = channelRootRef(projectDir, state && state.worktree)?.main_root ?? null;
        forkRoots = [projectDir, worktreeMainRoot];
        worktreeVerdict = checkWorktreeWrite({
          cwd: p.cwd,
          toolName: p.tool_name,
          toolInput: p.tool_input,
          worktree: state && state.worktree,
          // `147`: in a worktree session EVERY caller is confined to its own channel scope.
          channelScope: state && state.worktree ? channelScope : null,
        });
      }
    } catch {
      worktreeVerdict = { allow: true };
    }
    verdict = checkChannelWrite({
      cwd: p.cwd || "",
      projectDir,
      agentType: p.agent_type,
      toolName: p.tool_name,
      toolInput: p.tool_input,
      meetingDir,
      worktreeMainRoot,
      channelScope: isChannelOnlyAgent(p.agent_type, forkRoots) ? channelScope : null,
      // `358`: names this agent's injected skills as SKILL.md paths when it refuses a Skill call. Text only.
      injectedSkills:
        typeof skillReadPaths === "function" && typeof injectedSkillIds === "function"
          ? () =>
              skillReadPaths(
                [state && state.worktree && state.worktree.path, projectDir, worktreeMainRoot],
                injectedSkillIds(readJson(path.join(projectDir, ".claude", "maestro.json")), state, p.agent_type)
              )
          : null,
    });
    if (verdict.allow) verdict = worktreeVerdict;
  } catch (err) {
    // A restricted agent or a meeting participant must fail closed; anyone else was never in scope.
    let confined = true;
    try {
      const roots = [...forkRoots, p.cwd ? enclosingProjectRoot(p.cwd) : null, process.env.CLAUDE_PROJECT_DIR];
      confined = isChannelOnlyAgent(p.agent_type, roots);
    } catch {
      // cannot tell whether it is a confined fork: stay confined
    }
    if (!participant && !confined) process.exit(0);
    verdict = { allow: false, reason: `Blocked: channel write check failed (${err && err.message}).` };
  }

  // `202`: record every attempted channel path (and every denied write) with the decision and the
  // session, in `<main checkout>/.claude/logs/channel-write-guard.jsonl`. Record only: never changes
  // the verdict, never throws.
  try {
    const key = WRITE_PATH_KEYS[p.tool_name];
    const target = key && p.tool_input ? p.tool_input[key] : null;
    if (typeof target === "string" && p.cwd) {
      logChannelWriteAttempt({
        projectDir: loggedProjectDir || (enclosingProjectRoot(p.cwd) ?? p.cwd),
        cwd: p.cwd,
        toolName: p.tool_name,
        path: target,
        agentType: p.agent_type,
        sessionId: resolveSessionId(p),
        allow: !!verdict.allow,
        reason: verdict.allow ? undefined : verdict.reason,
      });
    }
  } catch {
    // a log that cannot be written must not change what the guard decided
  }

  if (!verdict.allow) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: verdict.reason,
        },
      })
    );
  }
  process.exit(0);
})();
