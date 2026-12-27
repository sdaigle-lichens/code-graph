#!/usr/bin/env node
// PreToolUse hook (matcher: Agent|Task). `351`: one agent placed at several named steps of a workflow
// gets one generated agent per step (`<base>--<step slug>`, under .claude/agents/). When the config
// names such a step but this checkout has no file for its agent (a branch saved elsewhere, a fresh
// clone before /maestro-update), dispatching it would either fail as an unknown agent or tempt a
// fallback to the base agent, which runs the step without its own agent. This refuses the call and
// says how to get the file.
//
// The decision is `agentStepDenial` in lib/maestro-generated-agents.cjs (apps/maestro/src/core/
// generated-agents.ts). It fails closed for the case it guards (guard-design rule 1): when the lib cannot
// be loaded or throws, a plain `<base>--<step>` type with no project or user agent file is refused, since
// nothing can then say it is not a step. Any other type is allowed: refusing every Agent call because
// a lib is missing would stop the whole session, and Claude Code itself still refuses an unknown agent.
// Like the other guards it only ever denies, so it calls no stand-down helper (`projectOwnsHook`):
// both copies give the same answer.

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

// The lib could not decide: refuse only a plain name of the generated shape with no agent file.
function fallbackDenial(projectRoot, toolInput) {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const type = toolInput && toolInput.subagent_type;
  if (typeof type !== "string" || !type.includes("--") || /[:\\/]/.test(type) || type.startsWith(".")) return null;
  const has = (dir) => {
    try {
      return fs.existsSync(path.join(dir, ".claude", "agents", `${type}.md`));
    } catch {
      return false;
    }
  };
  if ((projectRoot && has(projectRoot)) || has(os.homedir())) return null;
  return (
    `Maestro: the named-step check could not run (lib/maestro-generated-agents.cjs did not load), and "${type}" ` +
    `looks like a named step's generated agent with no file in this checkout. Run /maestro-update, then retry.`
  );
}

(async () => {
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}") || {};
  } catch {
    process.exit(0);
  }
  const projectRoot = process.env.CLAUDE_PROJECT_DIR || p.cwd || "";
  let reason = null;
  try {
    reason = require("./lib/maestro-generated-agents.cjs").agentStepDenial(projectRoot, p.tool_input);
  } catch {
    reason = fallbackDenial(projectRoot, p.tool_input);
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
