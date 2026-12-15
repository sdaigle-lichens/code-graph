#!/usr/bin/env node
// SubagentStart hook for worker subagents.
// Reads <cwd>/.claude/maestro.json (v3), looks up the invoked agent type's instance
// in the active workflow, and emits as additionalContext:
//   1a. loaded_skills     — skills to load (Skill tool) before working,
//   1b. referenced_skills — skills available, loaded only if the task needs them,
//   2. the HANDOFF routing lines this agent may emit (success + condition labels), each paired
//      with the channel file to WRITE its payload to (`.claude/channels/<scope>/<receiver>/<sender>.1.md`,
//      `<scope>` this session's own — `144`, see `channelScopeOf`),
//      resolved across three tiers (.claude/handoffs/<sender>/<receiver>.md, then
//      ~/.claude/maestro-handoff-defaults.sqlite, then the seed constant that ships inside
//      lib/maestro-session.cjs) so the whole communication layer lives here rather than in
//      each agent file.
// The skills/routing block above is a no-op when maestro.json is absent, not v3, or the agent
// type is not mapped to any workflow node.
//
// `061`: a `loaded_skills`/`referenced_skills` id that resolves to a project skill OUTSIDE the
// repository root's `.claude/skills` (a monorepo skill living beside the code it documents) is one
// the Skill tool cannot find — it only indexes the root plus installed plugins. Each block below
// additionally resolves its own ids via `resolveProjectSkillPath`/`isRootSkillPath` and, for any
// that land outside the root, names the file to `Read` directly instead. A root or plugin id keeps
// today's wording verbatim; the extra note is appended only when there is something nested to
// report.
//
// A THIRD, INDEPENDENT branch (`036`) delivers whatever is waiting for this agent's BARE type in
// `.claude/channels/<scope>/<bareAgentType>/` — this session's OWN scope only (`144`: a concurrent
// session's lanes, and the legacy unscoped layout, are never read) — same-run files inlined and
// retired, everything else only mentioned; except (`112`) a stamped scribe-lane skill-gap report,
// inlined whatever its run and kept until a scribe in the same scope acknowledges it. See
// apps/maestro/src/core/handoff-channels.ts. Gated on nothing but the lane having
// files in it: a channel is a filesystem fact, not a workflow-routing one, which is what lets a
// gap reach `@scribe` on a later run even when this run's workflow never wired a route to it.
//
// A FOURTH, INDEPENDENT branch resolves this agent's "Mandatory Output Format" report (project
// override at .claude/reports/<id>.md, else the global default in
// ~/.claude/maestro-report-defaults.sqlite, else nothing) and injects it as its own
// additionalContext part. Deliberately NOT gated on matchedInstances / a resolved workflow, and
// not gated on maestro.json existing at all: a report has to reach an agent used outside
// Maestro's routing (or in a project with no maestro.json, for the global tier) exactly as the
// static `## Mandatory Output Format` section it replaced always did. See
// apps/maestro/src/core/report-resolution.ts for the same order, applied pure-side for the app's
// /agents page.
//
// `SubagentStart` fires again on a RESUME (`039` — a condition edge routing back to an agent that
// already ran this session, `SendMessage`d instead of dispatched cold). Everything above except
// the channel delivery and the warning is therefore already verbatim in the resumed agent's own
// history — re-injecting it is 500-700 tokens of exact repetition, and `loaded_skills` is worse
// than waste: it is an instruction to redo a tool call. `040` detects that case with
// `hasCompletedRun` (a `kind:"handoff"` entry already logged for this `agent_id`, in the SAME
// per-run log `039` reads) and swaps the five static blocks — loaded/referenced skills, HANDOFF
// routing, per-route protocols, and the report — for one line. The channel delivery is NOT
// skipped: a payload may have arrived in this agent's lane between its two runs, and it doesn't
// duplicate on its own (`retire()` already moved the first run's file to `.consumed/`).
// `087`: nor is the REQUIRED-payload instruction — a resume gets it again, file names but no shapes,
// because it governs the hand-back the resumed run is about to make (see `payloadRequirement`).
//
// TEAM MEETINGS: while this session's session.json carries a `meeting` that lists this agent type
// as a participant (apps/maestro/src/core/meeting-mode.ts), the run is a meeting turn, not a
// workflow step. HANDOFF routing, the per-route protocols, the report AND the channel delivery are
// all skipped — delivery would inline and retire a same-run payload meant for this agent's next
// workflow step — and the meeting notice is injected instead, on a first run and on a resume alike
// (a resumed workflow agent carries its first run's routing in its history; the notice overrides
// it). The skills blocks stay on a first run: they are what a participant reviews.
//
// TEST HINTS (`155`): an implementer (`TEST_HINT_SENDERS` in apps/maestro/src/core/handoff-routes.ts)
// with `@test` later on its success path but no edge of its own into it is told to write its
// `<sender>/test` shape to `.claude/channels/<scope>/test/<sender>.1.md` on `HANDOFF: success`. The
// channel delivery branch above then hands it to `@test` with no further routing.
//
// OWNER RUNS (`081`): an agent type listed in session.json's `owner_runs` (a closed meeting's
// approved change being applied) gets the skills and an owner-run notice, and NO routing, payload
// protocols, channel delivery or report — it is a normal agent outside the workflow. Not write-confined.
//
// SIZE (`300`): Claude Code caps a hook's additionalContext at 10,000 characters and shows only a
// 2,000-character preview of a longer one, so every block below is a tiered part and `fitContext`
// (apps/maestro/src/core/context-budget.ts) keeps the joined text under `contextBudget()` (8,500).
// Required parts (notes, warnings, HANDOFF routing, the payload file names, the scope line) always
// stay inline. The payload shapes, the report and other large blocks move, largest first, to
// `<main checkout>/.claude/channels/<scope>/.context/<agent_id>/<id>.md` (`contextDir`), each leaving a
// pointer; a same-run hand-off that still does not fit is named by its lane path, recorded in
// session.json `path_deliveries[agent_id]`, and retired by this agent's own SubagentStop (`via:"path"`).
// When everything fits the output is byte-identical to the unbudgeted join.

const fs = require("fs");
const path = require("path");
const {
  readStdin,
  readJson,
  resolveWorkflowName,
  readSession,
  writeSession,
  ensureSessionRunId,
  appendSessionLog,
  resolveSearchList,
  collectAgentSkills,
  bareAgentName,
  projectOwnsHook,
  handoffRoutes,
  routesFrom,
  payloadRoutes,
  payloadRequirement,
  testHintRoutes,
  laterSuccessSteps,
  testHintRequirement,
  readLane,
  retire,
  restoreInterruptedDeliveries,
  isGapReport,
  channelScopeOf,
  channelRelPath,
  channelPathFor,
  channelRootRef,
  resolveSessionId,
  ensureSessionPaths,
  hasCompletedRun,
  meetingFor,
  meetingNotice,
  ownerRunFor,
  ownerRunNotice,
  resolveProjectSkillPath,
  isRootSkillPath,
  readLogLines,
  readGlobalHandoff,
  fitContext,
  contextBudget,
  contextDir,
  channelAbsPath,
  recordPathDeliveries,
  dropPathDeliveries,
  CONTEXT_SEPARATOR,
} = require("./lib/maestro-session.cjs");

/** `294`: is the session's project folder the worktree itself (or inside it)? False when either is gone. */
function startedInside(projectDir, worktreePath) {
  try {
    const rel = path.relative(fs.realpathSync(worktreePath), fs.realpathSync(projectDir));
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

// ── nested-skill fallback (`061`) ───────────────────────────────────────────
//
// `skills_available` can hold ids discovered outside the repository ROOT's `.claude/skills` (a
// monorepo skill living beside the code it documents), and the Skill tool only indexes that root
// directory plus installed plugins — it answers "Unknown skill" for the rest. `loadedIds`/
// `referencedIds` below name which of a block's ids fall into that case, so the message can tell
// the agent to read the file directly instead of repeating an instruction the Skill tool can't
// act on.
function nestedSkillPaths(projectDir, ids) {
  const nested = [];
  for (const id of ids) {
    const skillPath = resolveProjectSkillPath(projectDir, id);
    if (skillPath && !isRootSkillPath(projectDir, skillPath)) {
      nested.push({ id, path: path.relative(projectDir, skillPath) });
    }
  }
  return nested;
}

function nestedSkillNote(nested) {
  const lines = nested.map((n) => `- \`${n.id}\` — read \`${n.path}\` directly.`);
  return (
    `${nested.length === 1 ? "One of these" : "Some of these"} ${nested.length === 1 ? "lives" : "live"} outside this ` +
    `project's root \`.claude/skills\`, so the Skill tool will answer "Unknown skill" for it instead of finding it:\n` +
    `${lines.join("\n")}\n\n` +
    `Reading the file gets you its content, not the Skill tool's own resource handling — for a prose-only skill with ` +
    `no bundled scripts or resources that is the whole of it, so this is not a lesser substitute here.`
  );
}

// ── handoff protocol resolution — three tiers, one shared decision ─────────

// The project tier — `.claude/handoffs/<sender>/<receiver>.md`, which install MATERIALIZES for
// every route the workflows wire (see apps/maestro/src/core/handoff-sync.ts) — is read by
// `payloadRoutes` (`087`, apps/maestro/src/core/handoff-payload.ts), the one resolver this hook
// and the SubagentStop payload check share, so they cannot disagree about which routes need one.

// The global tier: ~/.claude/maestro-handoff-defaults.sqlite, read by `readGlobalHandoff`
// (lib/maestro-session.cjs, source apps/maestro/src/core/global-handoff.ts). It requires the sqlite
// bundle lazily inside try/catch — an older `node` (< 22.5, no node:sqlite) or a missing bundle
// degrades to null, and `resolveHandoff` then falls through to the SEED, which travels inside
// lib/maestro-session.cjs and needs no sqlite at all.

// Project file -> global row -> shipped seed -> nothing: `payloadRoutes` applies `resolveHandoff`,
// the same pure function apps/maestro's own surfaces call, so the hook and the app cannot disagree
// about what an agent will be told to emit.

function collect(cfg, sessionPath, agentType) {
  const instances = cfg.workflow_instances || [];

  const session = readSession(sessionPath);

  // Scope to the active workflow when it resolves; fall back to the default
  // workflow when none is set yet, or union-and-warn on a broken active name.
  // resolveSearchList owns this logic (shared with maestro-subagent-log.js so
  // the offered-skills it logs match exactly what we inject here).
  const { searchList, warning, activeWorkflowName } = resolveSearchList(cfg, session);

  // loaded = auto-load before working; referenced = available, load only if the
  // task needs it. collectAgentSkills owns the node-walk + dedup (loaded wins).
  const {
    loaded: loadedList,
    referenced: referencedList,
    matchedInstances,
  } = collectAgentSkills(searchList, instances, agentType);

  // The route walk USED TO LIVE HERE, inline. It is `handoffRoutes()` in
  // apps/maestro/src/core/handoff-routes.ts now, reached through the generated lib, because the
  // install-time sync has to answer the same question — "which handoffs does this project have?"
  // — and two implementations is how the materialized files and the injected protocols drift.
  // Both ends come back BARE, which is the fix for a project whose instances carry namespaced
  // agents (`maestro:test`): the receiver used to be compared and pathed un-bared and resolved no
  // protocol at all, silently.
  const routes = routesFrom(handoffRoutes(searchList, instances), agentType);
  // `155`: an implementer with `@test` later on its success path but no edge of its own into it.
  const hintRoutes = routesFrom(testHintRoutes(searchList, instances), agentType);
  // Guarded: an older lib next to this script (a half-refreshed install) has no such export.
  const laterSteps = typeof laterSuccessSteps === "function" ? laterSuccessSteps(searchList, instances, agentType) : [];

  if (matchedInstances.length === 0) return null;

  // Record the generated instances in the session (best-effort). Spread the session read above
  // rather than building a bare object — `run_id` (`036`) and anything else a caller has already
  // set (e.g. `active_task`, from maestro-set-session-workflow.cjs) must survive this write, or a
  // channel file stamped earlier in the SAME run stops matching what this hook mints next.
  try {
    const generated = session.generated_instances || [];
    for (const name of matchedInstances) if (!generated.includes(name)) generated.push(name);
    // `064`: `sessionPath` is null when no session id resolved. Nothing to write back then — the
    // injection itself still happens in full, which is this hook's existing safe direction.
    if (!sessionPath) throw new Error("no session");
    writeSession(sessionPath, {
      ...session,
      workflow: activeWorkflowName || resolveWorkflowName(cfg),
      generated_instances: generated,
    });
  } catch {
    // Don't fail the hook on session write errors.
  }

  return {
    loadedSkills: loadedList,
    referencedSkills: referencedList,
    routes,
    hintRoutes,
    laterSteps,
    warning,
  };
}

// `172`: the one-line reminder a RESUMED run gets in place of the static blocks. A workflow agent
// (it has handoff routes) keeps the original line byte-for-byte. An agent on no workflow — a helper
// like Explore or plan-reviewer, or a node with no outgoing route — had no routing block on its
// first run, so its line must not mention handoff routes; it names only what it was given (skills,
// an output format), and nothing at all when it was given neither.
function resumeLine(result, hasReport) {
  if (result && result.routes.length > 0) {
    return "Resumed run — the skills, handoff routes and output format from your first run still apply.";
  }
  const given = [];
  if (result && (result.loadedSkills.length > 0 || result.referencedSkills.length > 0)) given.push("skills");
  if (hasReport) given.push("output format");
  if (given.length === 0) return null;
  const verb = given.length === 1 && given[0] === "output format" ? "still applies" : "still apply";
  return `Resumed run — the ${given.join(" and ")} from your first run ${verb}.`;
}

// ── report injection — independent of workflow matching ────────────────────

// A project override at .claude/reports/<id>.md, where <id> is whatever the project's `reports`
// slice maps this agent to (usually the agent's own name, but the schema allows any id). null
// when the project has no such mapping, or the mapped file is absent/empty.
function readProjectReportOverride(projectDir, cfg, bareAgent) {
  const entry = cfg && cfg.reports && cfg.reports[bareAgent];
  if (!entry || !entry.id) return null;
  try {
    const body = fs.readFileSync(path.join(projectDir, ".claude", "reports", `${entry.id}.md`), "utf8").trim();
    if (body) return { content: body, reportId: entry.id };
  } catch {
    // absent file — fall through
  }
  return null;
}

// The global tier: ~/.claude/maestro-report-defaults.sqlite, via the generated lib — wrapped in
// try/catch exactly like maestro-skill-tags.cjs's caller, so an older `node` on this session's
// PATH (< 22.5, no node:sqlite) degrades to "no global default" rather than failing the hook.
function readGlobalReportDefault(bareAgent) {
  try {
    const { readAgentReportDefault } = require("./lib/maestro-report-defaults.cjs");
    return readAgentReportDefault(bareAgent);
  } catch {
    return null;
  }
}

// Order: project override -> global default -> none (nothing emitted). `cfg` may be null (no
// maestro.json at all) — a project override is then impossible, but the global tier still applies,
// which is the whole reason this is a separate, unconditional branch.
function collectReportContext(cfg, projectDir, agentType) {
  const bareAgent = bareAgentName(agentType);
  const resolved = readProjectReportOverride(projectDir, cfg, bareAgent) || readGlobalReportDefault(bareAgent);
  if (!resolved) return null;
  return `Mandatory output format for the \`${agentType}\` agent:\n\n${resolved.content}`;
}

(async () => {
  let payload = {};
  try {
    payload = JSON.parse((await readStdin()) || "{}");
  } catch {
    process.exit(0);
  }

  // SubagentStart provides agent_type (the subagent's `name` frontmatter value).
  const agentType = payload && payload.agent_type ? payload.agent_type : "";
  if (!agentType) process.exit(0);

  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();

  // Both delivery paths can register this hook. When the project registers its own copy, THIS
  // copy — the plugin's, running from the marketplace cache — stands down, so nothing fires twice.
  // A no-op in the copy installed into the project. See src/core/hook-arbitration.ts.
  if (projectOwnsHook(__filename, projectDir, payload.hook_event_name)) process.exit(0);

  // May be null (absent), or present but not v3 — either way the skills/routing block below is
  // skipped, but `cfg` (even null) is still passed to the report branch, which has its own,
  // looser no-op condition (see collectReportContext's header comment).
  const cfg = readJson(path.join(projectDir, ".claude", "maestro.json"));

  // `064`: this session's own directory — payload `session_id` first (a subagent's payload carries
  // the MAIN session's id), else CLAUDE_CODE_SESSION_ID, else null. Null degrades to FULL
  // injection, never to silence: this hook is the one caller whose safe direction is to say too
  // much rather than too little, the same stance `hasCompletedRun` already takes on an unreadable
  // log. Everything downstream takes `sess && sess.<file>` and tolerates the null.
  const claudeDir = path.join(projectDir, ".claude");
  const sess = ensureSessionPaths(claudeDir, payload);
  // `144`: this session's channel scope — `task-<NNN>` once Step 2 recorded the claimed task, else
  // `session-<id8>`. Every lane read, retire and payload path below is in this scope only.
  const scope = channelScopeOf(projectDir, resolveSessionId(payload));

  // `300`: each block is a tiered part (`fitContext`); see the SIZE note in the header.
  const parts = [];
  const add = (id, text, tier, extra) => parts.push({ id, text, tier, ...(extra || {}) });
  // Side effects that depend on whether a part stayed inline (retire, log, record): run after `fitContext`.
  const afterFit = [];
  const updateSessionState = (p, fn) => writeSession(p, fn(readSession(p)));

  // `074`: this session works in a git worktree (another live session held a claim). Said first and
  // on resumed runs too — a subagent that edits the main checkout instead would defeat the worktree.
  const sessionState = sess ? readJson(sess.state) : null;
  const wt = sessionState && sessionState.worktree;
  // `163`: set in a worktree session; every channel path shown below goes through channelPathFor with it.
  // `294`: a session in a linked worktree that has no block yet reads its lanes in the main checkout too.
  let worktreeRef = channelRootRef(projectDir, wt);
  if (wt && typeof wt.path === "string" && wt.path && startedInside(projectDir, wt.path)) {
    // `294`: a session STARTED in its worktree (a host worker): its shell and project folder are the
    // worktree, so what the note below says about both would be wrong.
    const mainRoot = worktreeRef ? worktreeRef.main_root : projectDir;
    add(
      "worktree-note",
      `Git worktree: this session was started inside its task's own git worktree, ${wt.path} (branch ${wt.branch || "unknown"}).\n` +
        `- Work ONLY inside ${wt.path}. Your shell starts there, so a bare \`pnpm\` or \`git\` already runs against it. Never \`cd\` to the main checkout (${mainRoot}) or aim a command at it.\n` +
        `- Never edit files under ${mainRoot} outside its shared \`.claude/\` folders: that is another working tree, and a file-tool write there is refused.\n` +
        `- The shared \`.claude/\` state stays in the main checkout: the task queue (${mainRoot}/.claude/maestro-tasks/) and this task's handoff channels (${mainRoot}/.claude/channels/${scope}/) are read and written at those absolute paths, not inside the worktree. Write exactly the channel file your routes name, with the Write tool (it creates the folder); never mkdir it from Bash.\n` +
        `- If writing your handoff payload to a channel file under ${mainRoot}/.claude/channels/${scope}/ is denied, do not stall, retry in a loop or ask the user: include the full payload (the JSON block) in your final message, before your HANDOFF: line. The orchestrator writes the channel file for you from it.\n` +
        `- Run every command of the skill-stamping tool the scribe step uses (\`skills extract\`, \`apply\`, \`refresh-skills\`, any stamp) by passing \`--root ${wt.path}\`, so the stamp always uses this branch's skills and HEAD.\n` +
        `- Do not merge, push, or remove the worktree or branch; the user does that.`,
      "required"
    );
  } else if (wt && typeof wt.path === "string" && wt.path) {
    const mainRoot = typeof wt.main_root === "string" && wt.main_root ? wt.main_root : projectDir;
    worktreeRef = { main_root: mainRoot };
    add(
      "worktree-note",
      `Git worktree: this task runs in its own git worktree, because another Maestro session is working in the main checkout.\n` +
        `- Work ONLY inside ${wt.path} (branch ${wt.branch || "unknown"}). Use that directory as your working directory and absolute paths under it for every read, edit and command.\n` +
        `- Never edit files under ${mainRoot} outside \`.claude/\` — that is the other session's working tree.\n` +
        `- The shared \`.claude/\` state stays in the main checkout: the task queue (${mainRoot}/.claude/maestro-tasks/) and this task's handoff channels (${mainRoot}/.claude/channels/${scope}/) are read and written at those absolute paths, not inside the worktree. Write exactly the channel file your routes name, with the Write tool (it creates the folder); never mkdir it from Bash.\n` +
        `- Your shell does NOT start in the worktree; it starts in the main checkout (${mainRoot}). Aim every command at the worktree from the first one: \`pnpm --dir ${wt.path} <cmd>\`, \`git -C ${wt.path} <cmd>\`, and absolute paths under ${wt.path}. Never \`cd\` (the project's guardrails forbid it); a bare \`pnpm\` or \`git\` runs against the main checkout.\n` +
        `- If writing your handoff payload to a channel file under ${mainRoot}/.claude/channels/${scope}/ is denied, do not stall, retry in a loop or ask the user: include the full payload (the JSON block) in your final message, before your HANDOFF: line. The orchestrator writes the channel file for you from it.\n` +
        `- Run every command of the skill-stamping tool the scribe step uses (\`skills extract\`, \`apply\`, \`refresh-skills\`, any stamp) by passing \`--root ${wt.path}\`. Without it the project is \`CLAUDE_PROJECT_DIR\` or the launch folder, which is the main checkout (${mainRoot}), and the stamp edits that checkout's skills and \`scribe-output/\` and uses its HEAD instead of this branch's.\n` +
        `- Do not merge, push, or remove the worktree or branch; the user does that.`,
      "required"
    );
  }

  // `189`: a containerized worker's view of the host's files can be stale. Said to every dispatched
  // agent, resumed runs included; the orchestrator reads the same rule in its Step 2.
  if (
    String(process.env.MAESTRO_WORKER_RUNTIME || "")
      .trim()
      .toLowerCase() === "docker"
  ) {
    add(
      "docker-note",
      `Containerized worker: don't trust what you read from the main checkout about the host. A file the host replaced by rename can still show its old content here.\n` +
        `- Do not rely on the main checkout's git state (\`git status\`, \`log\`, \`HEAD\`, branch \`main\`) or on the files in its \`.claude/maestro-tasks/\`, \`status.json\` and task files included. Never hand-edit \`status.json\`.\n` +
        `- Run your own \`git\` only in your task worktree. Wherever you would name \`main\` (a diff, a log, a comparison), even from the worktree, use the commit in \`MAESTRO_WORKER_BASE\`: the host's default-branch commit when the container was launched, which does not move afterwards. If it is unset, say so instead of guessing.\n` +
        `- If a task file or a status looks outdated or contradicts your dispatch, report that to the agent that launched you.\n` +
        `- The main checkout (${projectDir}) is mounted read-only here, except its shared \`.claude/\` folders (maestro-tasks, epics, channels, maestro_sessions, maestro-metrics, logs). A write that fails with "Read-only file system" went to the main checkout: write the same relative path under your task worktree (${process.env.MAESTRO_WORKER_WORKTREE || "the sibling folder <repo>-task-NNN, named by your orchestrator"}) instead, and do not retry the main path.`,
      "required"
    );
  }

  const result = cfg && cfg.version === 3 ? collect(cfg, sess ? sess.state : null, agentType) : null;

  // Team meeting: null unless this session runs one AND lists this agent type as a participant.
  const meeting = meetingFor(sessionState, agentType);
  // Owner run (`081`): an approved change being applied after the meeting closed. Not a workflow
  // step either, but not write-confined — it gets its skills and a notice, and none of the routing,
  // payload instructions, channel delivery or output format below.
  const ownerRun = meeting ? null : ownerRunFor(sessionState, agentType);
  const offWorkflow = !!(meeting || ownerRun);

  // `040`: is THIS SubagentStart a resume? See the header comment above for why `handoff` (never
  // `dispatch`, never session.json) is the right, race-proof signal. No session directory ⇒ no
  // lines ⇒ not a resume ⇒ full injection.
  const isResume = payload.agent_id ? hasCompletedRun(readLogLines(sess ? sess.log : null), payload.agent_id) : false;

  if (result) {
    if (result.warning) {
      add("warning", `⚠️ Maestro warning: ${result.warning}`, "required");
    }
    if (!isResume && result.loadedSkills.length > 0) {
      let text =
        `Skills to load for the \`${agentType}\` agent instance (maestro.json v3, loaded_skills): ${result.loadedSkills.join(", ")}.\n\n` +
        `Load each one with the Skill tool before starting your work, then follow your agent file as written.`;
      const nested = nestedSkillPaths(projectDir, result.loadedSkills);
      if (nested.length > 0) text += `\n\n${nestedSkillNote(nested)}`;
      add("loaded-skills", text, "inline-preferred", { label: "The list of skills you must load before you work" });
    }

    if (!isResume && result.referencedSkills.length > 0) {
      let text =
        `Skills available to the \`${agentType}\` agent instance (maestro.json v3, referenced_skills): ${result.referencedSkills.join(", ")}.\n\n` +
        `Do NOT bulk-load these up front — but they exist because they document logic you would otherwise have to ` +
        `reverse-engineer from source. So before you open or edit a source file, check what each one covers (its ` +
        `description is in your skills list): if a referenced skill documents that file or the logic it implements, ` +
        `load it with the Skill tool FIRST — ` +
        `read the skill before the source, not after. Load only the ones whose logic the task actually touches and ` +
        `ignore the rest, but do not rediscover from the code what a skill already explains.`;
      const nested = nestedSkillPaths(projectDir, result.referencedSkills);
      if (nested.length > 0) text += `\n\n${nestedSkillNote(nested)}`;
      add("referenced-skills", text, "inline-preferred", { label: "The list of skills available to you" });
    }
  }

  // Replaces loaded_skills, referenced_skills, HANDOFF routing, the per-route protocols and the
  // report below — not silence. Placed before the channel delivery, which is the one block that
  // is NOT static and is never skipped.
  if (meeting) {
    add("meeting-notice", meetingNotice(meeting, agentType), "required");
  } else if (ownerRun) {
    add("owner-run-notice", ownerRunNotice(ownerRun, agentType), "required");
  } else if (isResume) {
    const line = resumeLine(result, collectReportContext(cfg, projectDir, agentType) != null);
    if (line) add("resume-line", line, "required");
  }

  if (!offWorkflow && !isResume && result && result.routes.length > 0) {
    const hasSuccess = result.routes.some((r) => r.label === "success");
    const lines = result.routes.map((r) => {
      const to = r.receiver ? ` (routes to \`${r.receiver}\`)` : "";
      return r.label === "success"
        ? `- \`HANDOFF: success\` — continue along the workflow's success path${to}.`
        : `- \`HANDOFF: ${r.label}\` — when that condition applies${to}.`;
    });
    add(
      "handoff-routing",
      `Handoff routing for the \`${agentType}\` agent. End your final message with exactly one \`HANDOFF:\` line so ` +
        `the orchestrator can route deterministically:\n${lines.join("\n")}` +
        (hasSuccess ? "" : "\n(No success path leaves this node — it only feeds back via the condition above.)") +
        // `198`: an agent that shortened a label (dropping its parenthetical) got "no route" in task 197.
        (result.routes.some((r) => r.label !== "success")
          ? "\n\nCopy the label after `HANDOFF:` exactly as listed above, in full, including any text in parentheses: " +
            "never shorten, reword or reuse a label from another workflow, agent file or template."
          : "") +
        // Which steps still run after this one: work they own (docs for @scribe) is not a defect here.
        (result.laterSteps && result.laterSteps.length
          ? `\n\nStill to run after you on this workflow's success path: ${result.laterSteps.join(" → ")}. ` +
            "Work one of those steps owns is not your failure: note it in your report, never FAIL on it."
          : "") +
        "\n\nYour report's verdict and your HANDOFF line must agree. A real defect must end with the matching condition label " +
        "when one is listed above. A report verdict of FAIL with `HANDOFF: success` is invalid, and so is ending with no " +
        "HANDOFF line at all — the orchestrator is told about both and will not treat either as success." +
        // Two kinds of failure, two outcomes: a code defect takes its condition route back to the
        // implementer; a problem only the user can fix stops the run for them.
        "\n\nIf you cannot go on because of something only the user can fix (setup or environment: a port in use, a " +
        "service that will not start, missing credentials, a dependency you cannot install), end with " +
        "`HANDOFF: blocked` and say exactly what the user must do. The run stops for them and resumes you after. " +
        "Never use it for a code defect.",
      "required"
    );
  }

  // Per-route payload protocol, resolved across the three tiers above so the communication
  // contract is owned here rather than duplicated in the agent files. Only emitted for routes
  // whose pair resolves to something — a wired route with no template anywhere (`scribe ->
  // reviewer`) is silently skipped, exactly as the install-time sync skips it.
  //
  // `036`: the payload no longer rides in the final-message JSON. Each route names the CHANNEL
  // FILE to write it to instead — `.claude/channels/<scope>/<receiver>/<sender>.1.md` — which the
  // receiving agent's own SubagentStart delivers on its next invocation. The orchestrator never
  // sees the content at all.
  //
  // `087`: the write is a REQUIRED step before the HANDOFF line (the SubagentStop hook flags a
  // route whose payload was not written this run as `missing_payload`). A RESUMED run gets the
  // requirement too, without the shapes: `040` drops the routing block above on a resume, and that
  // is how task 086's second @reviewer pass ended without writing its payload — the one
  // instruction that governs the NEW hand-back must not be static.
  if (!offWorkflow && result && result.routes.length > 0) {
    const routes = payloadRoutes(projectDir, scope, result.routes, readGlobalHandoff, worktreeRef);
    const required = payloadRequirement(routes, { withShapes: !isResume });
    // `300`: the shapes may move to a file; the head and every route's file name always stay inline.
    if (required && isResume) add("payload-files", required, "required");
    else if (required)
      add("payload-shapes", required, "spillable", {
        label: "The payload shape for each route (the JSON to write to its channel file)",
        keep: payloadRequirement(routes, {
          withShapes: false,
          tail: "The shape to write for each route is in the file named below.",
        }),
      });
  }

  // `155`: test hints for a later `@test` step that no route of this agent reaches. Same three-tier
  // resolution of the `<sender>/test` shape; on a resume, file names only, like the block above.
  if (!offWorkflow && result && result.hintRoutes.length > 0) {
    const hints = payloadRoutes(projectDir, scope, result.hintRoutes, readGlobalHandoff, worktreeRef);
    const required = testHintRequirement(hints, { withShapes: !isResume });
    if (required && isResume) add("test-hint-files", required, "required");
    else if (required)
      add("test-hint-shapes", required, "spillable", {
        label: "The test-hints shape (the JSON to write to the test-hints file)",
        keep: testHintRequirement(hints, {
          withShapes: false,
          tail: "The shape to write is in the file named below.",
        }),
      });
  }

  // ── channel delivery — independent of workflow matching ────────────────
  //
  // `036`: whatever is waiting for this agent in `.claude/channels/<scope>/<bare agentType>/`, resolved
  // for the BARE agent type exactly like the report tier below — `maestro:test` reads the `test`
  // lane, the bug `033` fixed on both ends of a route id. Same-run deliveries are inlined and
  // retired (moved to `.consumed/`, never deleted); anything else is only mentioned, never
  // inlined — see the header of handoff-channels.ts for why.
  // Skipped for a meeting participant: neither inlined nor retired, so a payload waiting for this
  // agent's next workflow step is still there when that step runs.
  if (!offWorkflow) {
    const bareAgent = bareAgentName(agentType);
    // `159`: a cold re-run after a restart the session resumed from — a payload this run delivered
    // to the cut-off run goes back into the lane, so it is inlined again below instead of lost.
    // A resume is handled by maestro-resume-target.cjs, which hands its files over by path.
    if (!isResume && sess) {
      try {
        restoreInterruptedDeliveries(
          projectDir,
          scope,
          bareAgent,
          ensureSessionRunId(sess.state),
          readLogLines(sess.log)
        );
      } catch {
        // Best-effort — never fail the hook over it; the lane is read as it is.
      }
    }
    const entries = readLane(projectDir, scope, bareAgent);
    const laneDir = channelPathFor(channelRelPath(scope, bareAgent, ""), worktreeRef);
    const fileOf = (e) => channelPathFor(channelRelPath(scope, bareAgent, e.fileName), worktreeRef);
    if (entries.length > 0) {
      // `064`: no session directory ⇒ no `run_id` to mint or compare against, so nothing matches
      // and every entry falls into `waiting` — MENTIONED rather than inlined. That is the same
      // answer a foreign-run file already gets, and the conservative one: an un-attributable
      // payload is exactly what must not be inlined verbatim.
      const runId = sess ? ensureSessionRunId(sess.state) : null;
      // `112`: a STAMPED skill-gap report in the scribe lane is inlined to every scribe whatever
      // run stamped it, and is never retired here — only the scribe's `SKILL_GAPS_HANDLED:` line
      // (its SubagentStop, maestro-subagent-log.js) or sweep's age cap removes it. An unstamped
      // one still falls through to `waiting`, mentioned like any unattributable file.
      const gaps = entries.filter((e) => e.runId != null && isGapReport(e));
      const rest = entries.filter((e) => !gaps.includes(e));
      const delivered = runId ? rest.filter((e) => e.runId === runId) : [];
      const waiting = runId ? rest.filter((e) => e.runId !== runId) : rest;
      const gapAck =
        `If you acted on a gap report, end your final message with one line naming every gap file you acted on, ` +
        `just before your \`HANDOFF:\` line, which stays last:\n` +
        `SKILL_GAPS_HANDLED: <file>, <file>, …\n` +
        `Acting on it counts even when you only enriched (no SKILL.md edit, no stamp), left a remainder to enrich, ` +
        `or found the concept has no graph. A gap file you do not name stays in your channel for the next scribe run.`;

      // `300`: the absolute lane path, so a by-path delivery resolves from any session folder.
      const absOf = (e) => channelAbsPath(projectDir, channelRelPath(scope, bareAgent, e.fileName));
      const byPathLines = (list) => list.map((e) => `- from \`${e.sender}\`: \`${absOf(e)}\``).join("\n");

      if (gaps.length > 0 && isResume) {
        const lines = gaps.map((e) => `- from \`${e.sender}\`: \`${fileOf(e)}\``);
        add(
          "gap-files",
          `Skill-gap reports in your channel — Read each file (kept until you acknowledge it):\n${lines.join("\n")}\n\n${gapAck}`,
          "required"
        );
      } else if (gaps.length > 0) {
        const blocks = gaps.map((e) => `From \`${e.sender}\` (\`${e.fileName}\`):\n\n${e.body.trim()}`);
        add(
          "gap-reports",
          `Skill-gap reports in your channel (\`${laneDir}\`) — inlined verbatim, kept until you ` +
            `acknowledge them:\n\n${blocks.join("\n\n---\n\n")}\n\n${gapAck}`,
          "inline-preferred",
          {
            // `300`: too large to inline — the kept files are named instead; they stay in the lane either way.
            replacement:
              `Skill-gap reports in your channel, too large to inline here — Read each file with the Read tool ` +
              `before you start (kept until you acknowledge it):\n${byPathLines(gaps)}\n\n${gapAck}`,
          }
        );
        afterFit.push((spilledIds) => {
          const byPath = spilledIds.has("gap-reports");
          for (const e of gaps) {
            try {
              appendSessionLog(
                claudeDir,
                {
                  ts: new Date().toISOString(),
                  origin: "main_session",
                  kind: "channel_delivery",
                  sender: e.sender,
                  receiver: bareAgent,
                  agent_id: payload.agent_id || "",
                  content: e.body.trim(),
                  ...(byPath ? { via: "path" } : {}),
                  log: `channel: ${e.sender} → ${bareAgent} (gap, kept${byPath ? ", path" : ""})`,
                },
                payload
              );
            } catch {
              // Best-effort — never fail the hook on a logging error.
            }
          }
        });
      }

      // `088`: a RESUME is never handed this hook's additionalContext (Claude Code runs the hook on
      // a SendMessage resume and drops its output — task 085's backend found its lane empty because
      // this branch had inlined the reviewer's payload into the void and retired it). So a resumed
      // run's current-run files stay in the lane: the orchestrator names them in its SendMessage
      // (`maestro-resume-target.cjs` prints them as `deliver:` lines and records them), and this
      // agent's own SubagentStop retires them (maestro-subagent-log.js). Mentioned here only in
      // case a future Claude Code does deliver resume context.
      if (isResume && delivered.length > 0) {
        const lines = delivered.map((e) => `- from \`${e.sender}\`: \`${fileOf(e)}\``);
        add(
          "delivered-files",
          `In your channel from this run — Read each file before you start (it is retired when this run ends):\n${lines.join("\n")}`,
          "required"
        );
      } else if (delivered.length > 0) {
        const blocks = delivered.map((e) => `From \`${e.sender}\` (\`${e.fileName}\`):\n\n${e.body.trim()}`);
        add(
          "delivered",
          `Delivered to your channel (\`${laneDir}\`) — inlined verbatim, nothing to re-derive:\n\n` +
            blocks.join("\n\n---\n\n"),
          "inline-preferred",
          {
            // `300`: too large to inline — the hand-off stays in its lane, named by absolute path, and
            // this agent's own SubagentStop retires it (session.json `path_deliveries`).
            replacement:
              `Delivered to your channel from this run, too large to inline here — Read each file with the ` +
              `Read tool before you start: it is your hand-off (retired when this run ends):\n${byPathLines(delivered)}`,
          }
        );
        // Retire and log only once `fitContext` has decided: an inlined hand-off is retired now, as
        // before; a by-path one stays in the lane until this agent's stop.
        afterFit.push((spilledIds) => {
          const files = delivered.map((e) => channelRelPath(scope, bareAgent, e.fileName));
          if (spilledIds.has("delivered")) {
            if (sess && payload.agent_id) {
              try {
                updateSessionState(sess.state, (s) =>
                  recordPathDeliveries(
                    s,
                    payload.agent_id,
                    delivered.map((e) => ({
                      file: channelRelPath(scope, bareAgent, e.fileName),
                      sender: e.sender,
                      run_id: e.runId,
                    }))
                  )
                );
              } catch {
                // Best-effort — the 14-day sweep still bounds a file nobody retires.
              }
            }
            return;
          }
          if (sess) {
            try {
              updateSessionState(sess.state, (s) => dropPathDeliveries(s, files));
            } catch {
              // Best-effort.
            }
          }
          for (const e of delivered) {
            retire(projectDir, scope, bareAgent, e);
            try {
              appendSessionLog(
                claudeDir,
                {
                  ts: new Date().toISOString(),
                  origin: "main_session",
                  kind: "channel_delivery",
                  sender: e.sender,
                  receiver: bareAgent,
                  agent_id: payload.agent_id || "",
                  content: e.body.trim(),
                  log: `channel: ${e.sender} → ${bareAgent}`,
                },
                payload
              );
            } catch {
              // Best-effort — never fail the hook on a logging error.
            }
          }
        });
      }

      if (waiting.length > 0) {
        const days = (ms) => `${(ms / (24 * 60 * 60 * 1000)).toFixed(1)}d`;
        const lines = waiting.map(
          (e) => `- from \`${e.sender}\`, ${days(e.ageMs)} old${e.runId ? "" : " (unstamped)"}: \`${fileOf(e)}\``
        );
        add(
          "waiting",
          `Waiting in your channel but NOT from this run (not inlined — read the file yourself if it's ` +
            `relevant to this task):\n${lines.join("\n")}`,
          "spillable",
          { label: "The list of older files waiting in your channel" }
        );
      }
    }
  }

  // Independent of everything above: fires whenever the agent type resolves to ANY report
  // (project or global), regardless of whether `result` matched a workflow instance at all. Still
  // one of the five static blocks `040` skips on a resume — it governs the NEW final message the
  // resumed agent is about to write, but that message is already in its history from the first run.
  if (!offWorkflow && !isResume) {
    const reportPart = collectReportContext(cfg, projectDir, agentType);
    if (reportPart) {
      add("report", reportPart, "spillable", { label: "Your mandatory final report format" });
      // `144`: the report's skill-gap note names `.claude/channels/<scope>/scribe/…` — this is the
      // `<scope>`, resolved here so the agent never has to work it out.
      add(
        "channel-scope",
        `Channel scope for this session: \`${scope}\`. Every channel file you write goes under ` +
          `\`${channelPathFor(`.claude/channels/${scope}/`, worktreeRef)}\` — a skill-gap report is ` +
          `\`${channelPathFor(channelRelPath(scope, "scribe", `${bareAgentName(agentType)}.1.md`), worktreeRef)}\`.`,
        "required"
      );
    }
  }

  if (parts.length === 0) process.exit(0);

  // `300`: fit under Claude Code's additionalContext cap (see the SIZE note in the header).
  const budget = contextBudget(process.env);
  let fit;
  try {
    fit = fitContext(parts, {
      budget,
      spillDir: contextDir(projectDir, scope, payload.agent_id || ""),
      separator: CONTEXT_SEPARATOR,
    });
  } catch (err) {
    // A spill directory that cannot be written: emit the whole context, as before this budget.
    process.stderr.write(`maestro: could not move context to a file (${err && err.message}); sending it whole\n`);
    fit = { text: parts.map((p) => p.text).join(CONTEXT_SEPARATOR), spilled: [], overBudget: false };
  }
  const spilledIds = new Set(fit.spilled.map((s) => s.id));
  for (const run of afterFit) run(spilledIds);
  if (fit.overBudget) {
    const msg =
      `maestro: the required parts of ${agentType}'s starting context are ${fit.text.length} chars, ` +
      `over the ${budget}-char budget; sent anyway (nothing required is dropped)`;
    process.stderr.write(`${msg}\n`);
    try {
      appendSessionLog(
        claudeDir,
        {
          ts: new Date().toISOString(),
          origin: "main_session",
          kind: "context_over_budget",
          agent_id: payload.agent_id || "",
          agent_type: agentType,
          chars: fit.text.length,
          budget,
          log: msg,
        },
        payload
      );
    } catch {
      // Best-effort — never fail the hook on a logging error.
    }
  }

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SubagentStart",
        additionalContext: fit.text,
      },
    })
  );
})();
