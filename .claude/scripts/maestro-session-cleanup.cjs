#!/usr/bin/env node
// SessionEnd hook — the PROJECT-LOCAL cleanup, copied into <project>/.claude/scripts/ by the
// desktop app's installer (apps/maestro/src/core/install.ts).
//
// It removes ONLY THE ENDING SESSION'S state (`064`): the directory
// .claude/maestro_sessions/<session_id>/, plus the three pre-`064` flat files
// (maestro_session.json, maestro_session.log.jsonl, maestro_session_tasks.json) if an older
// runtime left them behind. A SIBLING session's directory is never touched — before `064` this
// hook deleted the one shared log out from under a concurrent session mid-run, which is half of
// what that task exists to fix. With no session id resolvable it removes nothing at all: a
// SessionEnd that cannot say which session it is has no business deleting anyone's state.
// `077`: when the payload's `reason` says the session can be resumed under the same id
// (`prompt_input_exit`, `other`, `resume`) nothing is removed — see `isResumableEnd`.
// The source of truth (.claude/maestro.json) and the orchestrator skill are kept.
//
// Then (`036`) it SWEEPS `.claude/channels/` — retiring THIS session's own scope's `.consumed/`
// outright (`144`: never another session's; the scope is resolved BEFORE the state that names its
// task is deleted) — but only on a FINAL end: on a resumable one (`159`) it is aged out like every
// other scope, since the resumed session keeps that scope and may re-deliver from it — and aging out anything past the cap in every scope and in the legacy unscoped
// layout, via `sweep()` in
// apps/maestro/src/core/handoff-channels.ts (re-exported through lib/maestro-session.cjs, so this
// script and the delivery hook cannot disagree about what "too old" means). A channel file is
// deliberately NOT flushed here the way the three ephemeral files above are: a lane the receiving
// agent hasn't been invoked yet (the routine case for an abandoned `human review` stop) still has
// to survive SessionEnd, or the whole feature loses its point.
//
// Why this exists next to maestro-session-cleanup.sh, now that both do the same thing: the .sh
// runs from the plugin, this runs from the project, and node rather than bash is what makes the
// project-local copy portable — the .sh shells out to python3 to parse the hook payload, which a
// project cannot assume is installed.
//
// `416`: before the sweep, `cleanFinishedScopes` removes every finished task's channel folder
// (delivered messages, context parts, loose files; undelivered lane files stay), whatever the
// `reason`, so a resumable end no longer leaks them. The same call as the .sh twin.
//
// Reads the hook payload on stdin; no-op when it carries no cwd.

const path = require("path");
const {
  readStdin,
  sweep,
  cleanFinishedScopes,
  channelScopeOf,
  resolveSessionId,
  endSessionState,
  recordSessionRun,
  hookProjectDir,
  enclosingProjectRoot,
} = require("./lib/maestro-session.cjs");

async function main() {
  let payload = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    return;
  }
  if (!payload.cwd) return;
  // `202`: the payload's `cwd` may be any folder below the project or a task worktree; the state,
  // the metrics and the channels all live at the project root. A checkout with no `maestro.json` of
  // its own (a task worktree of an untracked config) acts on its checkout root, never above it.
  const cwd =
    hookProjectDir(payload.cwd, process.env.CLAUDE_PROJECT_DIR) ?? enclosingProjectRoot(payload.cwd) ?? payload.cwd;
  try {
    // `080`: fold this session's finished run into the durable metrics file BEFORE its directory
    // can be removed below. Runs on every end (a resumable one too): a run id already recorded is
    // replaced, not duplicated. Best-effort — metrics must never block a session's exit.
    recordSessionRun(cwd, resolveSessionId(payload));
  } catch {
    // ignored
  }
  // `144`: the scope names the session's `active_task`, which lives in the session.json that
  // `endSessionState` may delete just below — so it is read first.
  let scope = null;
  try {
    scope = channelScopeOf(cwd, resolveSessionId(payload));
  } catch {
    scope = null;
  }
  try {
    // `064`: the payload's own `session_id` first, CLAUDE_CODE_SESSION_ID second, and nothing at
    // all when neither resolves. `removeSessionState` owns the "only mine, plus the legacy flat
    // files" rule so this hook and its bash twin cannot disagree about what SessionEnd deletes.
    endSessionState(path.join(cwd, ".claude"), resolveSessionId(payload), payload.reason);
  } catch {
    // A session file we cannot delete is not worth failing the session's exit over.
  }
  try {
    // `416`: finished tasks' folders, this ending session not counted as an owner. Its scope was read
    // above, before a final end deleted its session.json (a container cleans only that scope).
    if (typeof cleanFinishedScopes === "function")
      cleanFinishedScopes(cwd, { self: { id: resolveSessionId(payload), ending: true, scope } });
  } catch {
    // Never blocks the session's exit.
  }
  try {
    // `159`: the same `reason` — a resumable end keeps the own scope's `.consumed/` (aged out only).
    sweep(cwd, { scope, reason: payload.reason });
  } catch {
    // Same discipline as the deletions above — not worth failing the session's exit over.
  }
}

main().then(
  () => process.exit(0),
  () => process.exit(0)
);
