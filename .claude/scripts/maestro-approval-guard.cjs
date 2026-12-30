#!/usr/bin/env node
// PreToolUse hook (matcher: Write|Edit|MultiEdit|NotebookEdit|Bash|Monitor|REPL). `194`: the approval
// records (~/.config/maestro/approvals) and the key that signs the user's answers
// (~/.config/maestro/keys) sit outside the repository. This refuses a call that would write a record,
// read or write the key, run the recording hook or a record writer by hand, or run
// `maestro-epic.cjs approve|approval-escalate`; only the epic's manager session may write a record or
// run those subcommands, and no session may do the rest. 228: a Write/Edit/MultiEdit is judged by its
// target path only (the text inside the file is never scanned); a Bash/REPL call is judged by what it
// runs, and a file it runs through an interpreter is read at that moment and judged the same way. The
// epic CLI's own manager-session check is the second layer. It is a PERMISSION-LEVEL guard: it judges
// the call, it does not confine the process, so on the host it is not the isolation a worker
// container gives.
// Logic: apps/maestro/src/core/approval-guard.ts.
//
// Registered from the plugin's hooks.json AND from a project-local install, and, like the channel
// write guard, EXEMPT from the plugin-copy stand-down, on the host and (`406`) in a Docker worker: it only
// ever denies, so both copies running is the stricter outcome, and a mounted settings file does not prove
// that Claude Code runs the hooks it registers. An unrelated call exits before any bundle is loaded.

const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const FILE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
const SHELL_TOOLS = ["Bash", "Monitor", "REPL"];
const INTERPRETER_RUN =
  /\b(?:node|nodejs|bun|deno|tsx|ts-node|sh|bash|zsh|dash|ksh|mksh|lksh|oksh|pdksh|ash|yash|posh|fish|source|python[\d.]*|ruby|perl|php|eval|env)\b|(?:^|[;&|(\s])\.\s/;
// `407`: the shells are the shared set's (shell-names.ts); this literal stays here because an unrelated call exits
// before any bundle loads. shell-names-407.test.ts fails when a shell of the set is missing from it.
// `316`: `eval` runs its words as shell text, and `env -S'<line>'` splits a line glued to its flag.
// `316`: a program word the shell expands (`/bin/ba?h run.sh`, `{bash,run.sh}`) names no interpreter as written.
const EXPANDED_PROGRAM = /(?:^|[;&|(]\s*)[^\s;&|()]*[*?[{]/;
// `316`: a program word held in a variable (`$X run.sh`), and a `$'...'` or `$"..."` word the shell decodes
// (`$'\x62ash' run.sh`): what they name is not in the text as written.
const DOLLAR_PROGRAM = /(?:^|[;&|(]\s*)\$/;
const DECODED_WORD = /\$['"]/;

// `392`: in a Docker worker, the host's refresh step in place of /maestro-update, which cannot run there;
// null on the host, which keeps its own text.
function containerRefreshAdvice(dir) {
  // `407`: maestro-check-runtime.cjs reads the marker (its self-contained copy of isContainerWorker), so this
  // works with this script's own bundle missing; it answers null on the host.
  try {
    return require("./maestro-check-runtime.cjs").containerRefreshAdvice(
      dir || process.env.CLAUDE_PROJECT_DIR || process.cwd()
    );
  } catch {
    return null;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

// Cheap pre-filter. A file path is always judged (a symlink can lead anywhere); a Code Mode snippet is
// always judged (it can build any path); a command only when, with its quoting removed, it mentions
// Maestro or the overridden approvals directory, may run `git commit` / `git merge` (`187`), or runs a
// file through an interpreter (`228`: the file's own text is then read and judged, and it need not
// name Maestro in the command line).
function mayConcern(p) {
  if (FILE_TOOLS.includes(p.tool_name)) return true;
  if (!SHELL_TOOLS.includes(p.tool_name)) return false;
  // Code Mode's REPL carries a JavaScript snippet as `code`, judged like a command's text.
  if (p.tool_name === "REPL") return typeof p.tool_input?.code === "string";
  const command = String(p.tool_input?.command ?? "").replace(/\\\n|[\\'"`]/g, "");
  const override = (process.env.MAESTRO_APPROVALS_DIR || "").trim();
  return (
    command.includes("maestro") ||
    (!!override && command.includes(override)) ||
    (command.includes("git") && /commit|merge|\$/.test(command)) ||
    INTERPRETER_RUN.test(command) ||
    EXPANDED_PROGRAM.test(command) ||
    DOLLAR_PROGRAM.test(command) ||
    DECODED_WORD.test(String(p.tool_input?.command ?? ""))
  );
}

function gitRead(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

// `187`: `git commit` and `git merge` are the landing stops. For a worker whose approval is settled by a
// record (the manager judges, or the user answers in the manager session) the call is refused until the
// record for that stop and commit exists: the same lookup `maestro-epic.cjs approval-check` makes. Where
// the user approves in this conversation (`ask-here`, or no epic) no record exists to check, so the
// call is left to the skill's own order. Returns { deny: text } | { ask: text } | null.
// `297`: one merge is judged as a commit stop: a Docker worker (`315`: or a host worker), in its merge turn,
// bringing the handed default-branch commit into its own task branch (the rule is `judgeHandedMerge`; this supplies facts).
function landingVerdict(p, epics) {
  const stops = epics.landingStops(p.tool_name, p.tool_input);
  if (!stops.length) return null;
  const lib = require("./lib/maestro-session.cjs");
  const id = lib.resolveSessionId(p);
  if (!id) return null;
  const candidates = lib.projectRootCandidates([p.cwd, process.env.CLAUDE_PROJECT_DIR]);
  const { sessions } = lib.locateSessions(candidates, id);
  const messages = [];
  for (const s of sessions) {
    if (!lib.isInMaestroRun(s.state) || typeof s.state.active_task !== "string" || !s.state.active_task) continue;
    const task = s.state.active_task;
    const root = s.root;
    const container = epics.isContainerWorker();
    // `289`: the main checkout's config, never the worktree's (the worker can write that one). A worktree
    // whose main cannot be confirmed is refused: reading no config would turn the gate off.
    const gateCfg = lib.gateProjectConfig(root);
    if ("refused" in gateCfg) {
      messages.push(gateCfg.refused);
      continue;
    }
    const cfg = gateCfg.config;
    const { route, epic } = epics.approvalRouteForTask(root, task, cfg, container);
    if (!epic || route === "ask-here") continue;
    // Only a call whose single landing stop is a merge can be that one merge. With a lib bundle older than
    // this hook (a partial refresh) there is no exception: the merge stop stays.
    const handed =
      stops.length === 1 && stops[0] === "merge" && typeof epics.judgeHandedMerge === "function"
        ? epics.judgeHandedMerge({
            toolName: p.tool_name,
            toolInput: p.tool_input,
            root,
            task,
            containerWorker: container,
            // `315`: a host worker takes the same merge turn. An older bundle without the check gives false.
            hostWorker:
              !container && typeof epics.isHostTaskWorker === "function" && epics.isHostTaskWorker(root, task),
            turn: epics.mergeTurnOf(root, epic),
            staleView: !!epics.staleEpicStateMessage(root, epic),
            git: gitRead,
          })
        : null;
    for (const stop of handed ? [handed.stop] : stops) {
      const commit = epics.stopCommitFor(root, task, container, gitRead, stop);
      const check = epics.findApproval(
        epics.approvalsDir(os.homedir()),
        { project: epics.projectKeyFor(root), epic, task, stop },
        commit,
        {
          userOnly: route !== "manager-judges",
          noCommitBecause: commit ? undefined : epics.noStopCommitReason(root, task, container),
        }
      );
      if (check.ok) continue;
      if (!handed || !handed.relaunch) messages.push(epics.approvalGuidance(check, task, stop, route));
      if (handed && handed.hint) messages.push(handed.hint);
    }
  }
  if (!messages.length) return null;
  // `427`: a refused Code Mode snippet names tools.Write, tools.Edit and the test-file route. An older lib
  // bundle without the note adds nothing.
  const note = typeof epics.landingRefusalNote === "function" ? epics.landingRefusalNote(p.tool_name) : "";
  if (note) messages.push(note);
  return { deny: `Maestro landing gate: ${messages.join(" ")}` };
}

// `235`: every manager scope, the epics and the task scopes; an older lib without task scopes lists epics only.
function managerScopes(epics, root) {
  return typeof epics.listManagerScopes === "function" ? epics.listManagerScopes(root) : epics.listEpics(root);
}

// A session whose stored name is the recorded manager of one of the project's epics or (`235`) task scopes.
function isManagerSession(p, epics) {
  const lib = require("./lib/maestro-session.cjs");
  const id = lib.resolveSessionId(p);
  if (!id) return false;
  const candidates = lib.projectRootCandidates([p.cwd, process.env.CLAUDE_PROJECT_DIR]);
  const names = candidates.map((c) => lib.storedSessionName(path.join(c, ".claude"), id)?.name).filter(Boolean);
  if (!names.length) return false;
  return candidates.some((c) =>
    managerScopes(epics, c).some((slug) => names.includes(epics.readEpicState(c, slug)?.manager?.name))
  );
}

// `241`: for a refused approve / approval-escalate, the renamed-manager hint: the epic the call's --task
// names (every epic when it cannot tell), the recorded managers, and this session's stored name.
function renamedHint(p, epics) {
  try {
    const lib = require("./lib/maestro-session.cjs");
    const id = lib.resolveSessionId(p);
    if (!id) return "";
    const candidates = lib.projectRootCandidates([p.cwd, process.env.CLAUDE_PROJECT_DIR]);
    const stored = candidates.map((c) => ({ c, name: lib.storedSessionName(path.join(c, ".claude"), id)?.name }));
    const own = stored.find((s) => s.name);
    if (!own) return "";
    const text = String(p.tool_input?.command ?? p.tool_input?.code ?? "");
    const task = /--task[=\s]+["']?([^\s"']+)/.exec(text)?.[1];
    const root = own.c;
    const slugs = managerScopes(epics, root);
    const named = task ? epics.epicOfTask(root, path.basename(task)) : null;
    const list = (named ? [named] : slugs).map((slug) => {
      const s = epics.readEpicState(root, slug);
      return { slug, manager: s?.manager?.name ?? null, workers: (s?.workers ?? []).map((w) => w.name) };
    });
    return epics.renamedManagerHint(own.name, list);
  } catch {
    return "";
  }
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
  let askReason = null;
  let epics = null;
  try {
    epics = require("./lib/maestro-epic.cjs");
    const home = os.homedir();
    const hit = epics.approvalGuardHit(p.tool_name, p.tool_input, p.cwd || process.cwd(), {
      home,
      approvals: epics.approvalsDir(home),
      keys: epics.keysDir(home),
    });
    if (hit && (hit === "key" || hit === "recorder" || hit === "dynamic" || !isManagerSession(p, epics))) {
      // 237: inside a container, a refusal from the text checks says which protection check failed.
      const note = epics.isContainerWorker()
        ? epics.textChecksNote(p.tool_name, { home, approvals: epics.approvalsDir(home), keys: epics.keysDir(home) })
        : "";
      reason = epics.approvalGuardReason(
        hit,
        [note, hit === "command" ? renamedHint(p, epics) : ""].filter(Boolean).join(" "),
        // 260: a script judged by its text is named in the refusal, with the check that failed.
        typeof epics.lastScriptRefusal === "function" ? epics.lastScriptRefusal() : null
      );
    }
  } catch (err) {
    // Fail closed only for a call that visibly names the records or the key.
    if (/\.config[\\/]+maestro[\\/]+(approvals|keys)/.test(JSON.stringify(p.tool_input ?? {})))
      reason = `Maestro approval guard: the check failed (${err && err.message}). ${
        containerRefreshAdvice(p.cwd) || "/maestro-update refreshes the scripts."
      }`;
  }

  // `200`: the epic bundle did not load (a stale or partial copy), so the landing gate cannot run. A
  // `git commit` or `git merge` is then asked about, never allowed: a gate that cannot check must not open.
  if (
    !reason &&
    !epics &&
    SHELL_TOOLS.includes(p.tool_name) &&
    /\bgit\b[\s\S]*\b(commit|merge)\b/.test(JSON.stringify(p.tool_input ?? {}))
  ) {
    askReason =
      "Maestro landing gate: the approval library could not be loaded, so this landing stop was not checked. " +
      `Confirm only if the user approved it. ${containerRefreshAdvice(p.cwd) || "/maestro-update refreshes the scripts."}`;
  }

  if (!reason && epics) {
    try {
      const landing = landingVerdict(p, epics);
      if (landing) reason = landing.deny;
    } catch (err) {
      // It could not be told whether this is an unapproved landing: ask rather than guess.
      if (/\bgit\b/.test(JSON.stringify(p.tool_input ?? {})))
        askReason = `Maestro landing gate: could not check the approval record (${err && err.message}). Confirm only if the user approved this stop.`;
    }
  }

  if (reason || askReason) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: reason ? "deny" : "ask",
          permissionDecisionReason: reason || askReason,
        },
      })
    );
  }
  process.exit(0);
})();
