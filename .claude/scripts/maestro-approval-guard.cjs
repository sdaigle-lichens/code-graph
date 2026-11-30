#!/usr/bin/env node
// PreToolUse hook (matcher: Write|Edit|MultiEdit|NotebookEdit|Bash|Monitor). `194`: the approval
// records (~/.config/maestro/approvals) and the key that signs the user's answers
// (~/.config/maestro/keys) sit outside the repository. This refuses a call that would write a record,
// read or write the key, run the recording hook or a record writer by hand, or run
// `maestro-epic.cjs approve|approval-escalate`; only the epic's manager session may write a record or
// run those subcommands, and no session may do the rest. It is a PERMISSION-LEVEL guard: it judges
// the call, it does not confine the process, so on the host it is not the isolation a worker
// container gives.
// Logic: apps/maestro/src/core/approval-guard.ts.
//
// Registered from the plugin's hooks.json AND from a project-local install, and, like the channel
// write guard, EXEMPT from the plugin-copy stand-down: it only ever denies, so both copies running
// is the stricter outcome. An unrelated call exits before any bundle is loaded.

const os = require("os");
const path = require("path");

const FILE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const SHELL_TOOLS = ["Bash", "Monitor"];

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

// Cheap pre-filter. A file path is always judged (a symlink can lead anywhere); a command only when,
// with its quoting removed, it mentions Maestro or the overridden approvals directory.
function mayConcern(p) {
  if (FILE_TOOLS.includes(p.tool_name)) return true;
  if (!SHELL_TOOLS.includes(p.tool_name)) return false;
  const command = String(p.tool_input?.command ?? "");
  const override = (process.env.MAESTRO_APPROVALS_DIR || "").trim();
  return command.replace(/\\\n|[\\'"]/g, "").includes("maestro") || (!!override && command.includes(override));
}

// A session whose stored name is the recorded manager of one of the project's epics.
function isManagerSession(p, epics) {
  const lib = require("./lib/maestro-session.cjs");
  const id = lib.resolveSessionId(p);
  if (!id) return false;
  const candidates = lib.projectRootCandidates([p.cwd, process.env.CLAUDE_PROJECT_DIR]);
  const names = candidates.map((c) => lib.storedSessionName(path.join(c, ".claude"), id)?.name).filter(Boolean);
  if (!names.length) return false;
  return candidates.some((c) =>
    epics.listEpics(c).some((slug) => names.includes(epics.readEpicState(c, slug)?.manager?.name))
  );
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}") || {};
  } catch {
    process.exit(0);
  }
  if (!mayConcern(p)) process.exit(0);

  let reason = null;
  try {
    const epics = require("./lib/maestro-epic.cjs");
    const home = os.homedir();
    const hit = epics.approvalGuardHit(p.tool_name, p.tool_input, p.cwd || process.cwd(), {
      home,
      approvals: epics.approvalsDir(home),
      keys: epics.keysDir(home),
    });
    if (hit && (hit === "key" || hit === "recorder" || !isManagerSession(p, epics)))
      reason = epics.approvalGuardReason(hit);
  } catch (err) {
    // Fail closed only for a call that visibly names the records or the key.
    if (/\.config[\\/]+maestro[\\/]+(approvals|keys)/.test(JSON.stringify(p.tool_input ?? {})))
      reason = `Maestro approval guard: the check failed (${err && err.message}). /maestro-update refreshes the scripts.`;
  }

  if (reason) {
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
  process.exit(0);
})();
