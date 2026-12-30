#!/usr/bin/env node
// The readiness check: can this project orchestrate right now, and if not, which ONE command
// fixes it? Run by the maestro-step0 hook when the orchestrator skill is invoked — which is what
// `checkRuntime(projectDir)` is for. It is ALSO a CLI, for a human debugging a project by hand and
// for /maestro-install's own reporting; the orchestrator skill no longer runs it, or mentions it.
//
// It answers with two fields the caller reads and nothing else: `action`, one of three values,
// and `instruction`, the sentence to obey.
//
//   continue  — nothing to do; get on with the workflow.
//   install   — the project's Maestro config is missing or unusable. Run /maestro-install.
//   update    — the config is fine but what was rendered or copied from it is behind.
//               Run /maestro-update.
//
// Both exist so SKILL.md carries no branch table at all. There are more states here than
// behaviours, and the collapse belongs in code: prose that re-derives it is re-read at the top of
// every single orchestration, costs tokens on every run including the healthy one, and getting it
// subtly wrong either blocks a healthy project or lets a broken one run. The wording travels with
// the logic instead, so the two can never disagree. `reason` and the raw fields below it are for a
// human debugging why, and for `install` to quote back at the user.
//
// The name says "runtime" because that is what this checks, in the sense the `updating-maestro`
// skill uses the word: the project-local COPY of everything the plugin ships — scripts, the
// rendered orchestrator skill, and the maestro.json they read. Not just a version string.
//
// WHAT IT LOOKS AT, in order, because the cheapest and most fundamental failures come first:
//
//   1. .claude/maestro.json exists and is v3.       → else `install`
//   2. It actually configures workflows.            → else `install`
//   3. The orchestrator skill is on disk.           → else `install`
//   4. Every runtime script the skill INVOKES by     → else `update`
//      $CLAUDE_PROJECT_DIR path is copied beside
//      this one.
//   5. Its <!-- Maestro:HANDOFFS --> table matches   → else `update`
//      what maestro.json renders to TODAY.
//   6. maestro.json's stamped `runtimeVersion`      → else `update`
//      is not OLDER than the plugin the marketplace
//      last pulled (`087`: semantic compare; a newer
//      project continues with a `notice` instead).
//
// Check 4 exists for one script in particular. `maestro-step1-gates.cjs` is named by the
// orchestrator's Step 1 as an INJECTED command (!`node …`), and an injected command that exits
// non-zero aborts the whole skill invocation — so on a project whose runtime predates that file,
// `/maestro` does not degrade, it fails outright, before the model sees a word of the body. This
// check is what is supposed to say "run /maestro-update" first. It is a presence test only: the
// script itself never fails, it only ever prints a line (see its header).
//
// Check 5 is the one nothing else catches. The orchestrator routes work by reading that table; a
// hand-edited maestro.json whose table was never re-rendered sends work down a path that is not
// the configured one, silently and forever. `handoffTable()` is imported from the renderer rather
// than reimplemented so the comparison can never drift from what a re-render would produce.
//
// Check 6 is the original purpose, and the reason it needs installed_plugins.json: a bare terminal
// session has no access to the app's checkout of plugins/maestro (it may not even be on this
// machine), so it can't read a plugin.json the way apps/maestro/src/core/install.ts's
// shippedRuntimeVersion() does. What it CAN read is the same thing the app's pluginHooksActive
// check reads: ~/.claude/plugins/installed_plugins.json, which names the version and installPath
// of whatever the marketplace last pulled — the version that would actually apply if the runtime
// were refreshed right now.
//
// Check 6 alone degrades to `continue` (with ok:false) when it cannot be answered: an unreadable
// installed_plugins.json, or the maestro plugin not installed via a marketplace on this machine at
// all (a project-local-only setup, or the app-only delivery path, has nothing here to compare
// against — that project's runtime is refreshed by the app instead). Checks 1–5 need nothing
// outside the project, so they always have an answer.
//
// Never throws, never writes anything — it only ANSWERS.

const fs = require("fs");
const path = require("path");

// Loaded defensively: both live in the same .claude/scripts/ the installer copies this file into,
// so a failure here means that copy is INCOMPLETE — a project installed before one of them joined
// the file list. That is a real answer ("run /maestro-update"), not a crash, and the orchestrator
// must never get a stack trace where it expects one line of JSON.
let handoffTable = null;
let extractRegion = null;
try {
  ({ handoffTable } = require("./maestro-render-orchestrator.cjs"));
  ({ extractRegion } = require("./lib/maestro-skill-regions.cjs"));
} catch {
  /* reported as `update` once the project checks below have had their say */
}

// Runtime scripts the orchestrator skill invokes BY PATH, so a project that lacks one cannot run
// the step that names it. `maestro-step1-gates.cjs` and `maestro-step4-gate.cjs` (`046`) are the
// sharp cases: both are injected with !`node …`, and a non-zero exit there aborts the invocation
// outright — every !`command` in the body expands before the model sees any of it, so a project
// missing either script fails on EVERY /maestro invocation, not just one that reaches Step 4.
const SKILL_INVOKED_SCRIPTS = [
  "maestro-step1-gates.cjs",
  "maestro-end-skills.cjs",
  "maestro-step4-gate.cjs",
  "maestro-set-session-workflow.cjs",
  "maestro-task-status.cjs",
];

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

// The one sentence the caller acts on, written here rather than in SKILL.md. There is exactly
// one per action and every answer goes through this map, so no call site can word it differently,
// and the skill needs no branch table to re-derive from — it just does what `instruction` says.
//
// These are addressed to the MODEL. `install` has a second, user-facing wording in
// maestro-step0.js, because on that path the hook blocks the invocation outright and the sentence
// is read by a person rather than obeyed by an agent.
const INSTRUCTIONS = {
  continue: "Nothing to do. Carry on with the workflow, and say nothing about this check.",
  update: "Run /maestro-update first, then say in one line what it changed and carry on.",
  install:
    "Stop and end your turn. Tell the user Maestro is not ready for this project, quoting `reason`, and ask them to run /maestro-install. Do not improvise a workflow.",
};

// `392`: the container marker the launcher sets for a Docker worker (`WORKER_RUNTIME_ENV` in
// worker-runtime.ts). Inside one, Claude Code runs with its sandbox off, the settings file is
// read-only and this plugin's paths are the container's own, so the runtime is the host's to refresh:
// the container's text never names /maestro-update, and a host step is the host user's `!` line
// naming the main checkout, which the container mounts at the host's own path.
// `407`: self-contained on purpose: the copy of isContainerWorker's reading (docker-worker.ts: trimmed, any case)
// that the other scripts reach through `containerRefreshAdvice` when their own bundle is missing or out of date, so
// it must work with no lib at all. shell-names-407.test.ts holds it to the same answers as the bundles.
function inContainer(env) {
  return (
    Boolean(env) &&
    String(env.MAESTRO_WORKER_RUNTIME || "")
      .trim()
      .toLowerCase() === "docker"
  );
}

// A word the shell reads as one argument.
function shellWord(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

// `392`: the main checkout of `startDir` (a linked worktree's common dir's parent, or the checkout itself
// when its `.git` is a folder), as `{ main }`, or `{ why }` when it cannot be resolved. Fails closed: a
// broken `.git` file, a missing `commondir`, a common dir with no `.git` folder, or a main that is the
// worktree itself (or inside it) is a refusal, never a fallback to the worktree's own (container) path.
function resolveMainCheckout(startDir) {
  let checkout = null;
  for (let d = path.resolve(startDir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".git"))) {
      checkout = d;
      break;
    }
    if (path.dirname(d) === d) break;
  }
  if (!checkout) return { why: `${startDir} is not inside a git checkout` };
  try {
    const dotGit = path.join(checkout, ".git");
    const st = fs.lstatSync(dotGit);
    if (st.isDirectory()) return { main: fs.realpathSync(checkout) };
    if (!st.isFile()) return { why: `${dotGit} is neither a file nor a folder` };
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, "utf8"));
    if (!m) return { why: `${dotGit} names no gitdir` };
    const adminDir = path.resolve(checkout, m[1].trim());
    const common = path.resolve(adminDir, fs.readFileSync(path.join(adminDir, "commondir"), "utf8").trim());
    const main = fs.realpathSync(path.dirname(common));
    if (!fs.lstatSync(path.join(main, ".git")).isDirectory()) return { why: `${main} holds no .git folder` };
    const own = fs.realpathSync(checkout);
    if (main === own || main.startsWith(own + path.sep)) return { why: `${dotGit} points back into the worktree` };
    return { main };
  } catch (err) {
    return { why: `the main checkout of ${checkout} cannot be resolved (${err && err.message})` };
  }
}

// The main checkout of `startDir`, or null when `resolveMainCheckout` refuses.
function mainCheckoutOf(startDir) {
  return resolveMainCheckout(startDir).main || null;
}

// How this process may write `p`: null when it can, else the error code (`EROFS`: a read-only mount).
function writeProbe(p) {
  try {
    fs.accessSync(p, fs.constants.W_OK);
    return null;
  } catch (err) {
    return (err && err.code) || "unknown";
  }
}

// `392`: the main checkout's own copy of `name` (`<main>/.claude/scripts/<name>`) for a `!` line the host
// user runs, as `{ script }`, or `{ why }`. The main checkout comes from the worker-writable `.git` file, so it
// is trusted by effect, not by name: the script must exist, stay inside `main` once symlinks are resolved, lie
// outside the container's HOME, and it and every folder from it up to `main` must sit on a read-only mount
// (`EROFS`), as the real main checkout does in a Docker worker. An unprivileged worker cannot make one; it can
// chmod its own folders, so any other result (`EACCES` included) refuses. `probe` is a seam for tests.
function trustedHostScript(main, name, env, probe = writeProbe) {
  const home = env && env.HOME ? path.resolve(env.HOME) : null;
  if (home && (main === home || main.startsWith(home + path.sep)))
    return { why: `${main} is inside this container's home` };
  let script;
  try {
    script = fs.realpathSync(path.join(main, ".claude", "scripts", name));
  } catch {
    return { why: `${main} holds no copy of ${name}` };
  }
  if (!script.startsWith(main + path.sep)) return { why: `${main}'s copy of ${name} resolves outside it` };
  for (let p = script; ; p = path.dirname(p)) {
    if (probe(p) !== "EROFS") return { why: `${p} is not on a read-only mount, so its ${name} cannot be trusted` };
    if (p === main || path.dirname(p) === p) break;
  }
  return { script };
}

// The host user's `!` line that checks the project's runtime on the host, or null when the main checkout
// cannot be resolved or its copy of this script cannot be trusted (`trustedHostScript`).
function hostCheckLine(projectDir, env, probe) {
  const r = resolveMainCheckout(projectDir);
  if (!r.main) return null;
  const s = trustedHostScript(r.main, "maestro-check-runtime.cjs", env, probe);
  if (!s.script) return null;
  return `! node ${shellWord(s.script)} ${shellWord(r.main)}`;
}

/**
 * The instructions for `projectDir` under `env`: `INSTRUCTIONS` on the host, the container's own
 * text in a Docker worker (`392`).
 */
function hostStepFor(projectDir, env, probe) {
  const line = hostCheckLine(projectDir, env, probe);
  return line
    ? `hand the user this line to run on the host, which says what the host must do: \`${line}\``
    : `tell the user the project's runtime is checked and refreshed from a host session in ${mainCheckoutOf(projectDir) || "the project's main checkout"}`;
}

/**
 * `392`: the sentence a script prints in a Docker worker in place of "/maestro-update refreshes the
 * scripts" (or "run /maestro-update"); null on the host, where the caller keeps its own text.
 */
function containerRefreshAdvice(projectDir, env = process.env, probe) {
  if (!inContainer(env)) return null;
  return (
    "This is a Docker worker: the project's runtime is refreshed on the host, never in this container; " +
    `${hostStepFor(projectDir, env, probe)}.`
  );
}

function instructionsFor(projectDir, env = process.env, probe) {
  if (!inContainer(env)) return INSTRUCTIONS;
  const hostStep = hostStepFor(projectDir, env, probe);
  return {
    continue: INSTRUCTIONS.continue,
    update:
      "This is a Docker worker: the project's runtime is refreshed on the host, never in this container (its settings are read-only and its plugin paths are the container's). " +
      `Do not try to refresh it here. Carry on with the workflow, and in one line ${hostStep}.`,
    install:
      "Stop and end your turn. Tell the user Maestro is not ready for this project, quoting `reason`. " +
      `It is set up on the host, never in this container: ${hostStep}. Do not improvise a workflow.`,
  };
}

/**
 * The whole answer for `projectDir`: `{ action, instruction, ... }`. Never throws.
 *
 * Written as one function with early returns rather than as top-level script flow so the hook can
 * `require()` it — the alternative was spawning this file and parsing its stdout from a hook that
 * already runs inside node.
 */
function checkRuntime(projectDir, env = process.env) {
  const result = checkRuntimeCore(projectDir, env);
  if (result.action !== "install") {
    const line = secretScanNoticeFor(projectDir, env);
    if (line) result.secretScanNotice = line;
  }
  return result;
}

/**
 * `432`: one line, never a block, when `secret_scan` is on in maestro.json but this clone has no copy of the scan
 * in its git hooks folder (lib/maestro-skill-availability.cjs's secretScanNotice). Null in a Docker worker, outside
 * git, when the lib is missing, and on any error.
 */
function secretScanNoticeFor(projectDir, env) {
  try {
    const config = readJsonSafe(path.join(projectDir, ".claude", "maestro.json"));
    if (!config || config.secret_scan !== true) return null;
    return require("./lib/maestro-skill-availability.cjs").secretScanNotice(projectDir, config, env);
  } catch {
    return null;
  }
}

function checkRuntimeCore(projectDir, env = process.env) {
  const instructions = instructionsFor(projectDir, env);
  const answer = (value) => {
    const { action, ...rest } = value;
    return { action, instruction: instructions[action], ...rest };
  };

  // --- 1. the config exists -----------------------------------------------------------------
  const config = readJsonSafe(path.join(projectDir, ".claude", "maestro.json"));
  if (!config || config.version !== 3) {
    return answer({
      action: "install",
      ok: true,
      reason: "no .claude/maestro.json — Maestro is not configured for this project",
    });
  }

  // --- 2. it configures something ------------------------------------------------------------
  // A seeded config always has both. Empty means a partial install, or a hand-edit that emptied it;
  // either way the handoff table below renders to its placeholder and the orchestrator has no path
  // to follow, so it must say so rather than improvise one.
  const workflows = Array.isArray(config.workflows) ? config.workflows : [];
  const instances = Array.isArray(config.workflow_instances) ? config.workflow_instances : [];
  if (workflows.length === 0 || instances.length === 0) {
    return answer({ action: "install", ok: true, reason: "maestro.json configures no workflows" });
  }

  // --- 3, 4 & 5. the rendered orchestrator matches the config, and its scripts are all here ---
  const skillPath = path.join(projectDir, ".claude", "skills", "maestro", "SKILL.md");
  if (!fs.existsSync(skillPath)) {
    return answer({ action: "install", ok: true, reason: "the orchestrator skill is not installed" });
  }

  // Scripts the SKILL names by $CLAUDE_PROJECT_DIR path. Missing means the project's copied
  // runtime predates them, which for the injected one is fatal rather than degrading — see the
  // header. Same family of answer as the `require` failure below: an incomplete copy, fixed by
  // /maestro-update.
  const missingScript = SKILL_INVOKED_SCRIPTS.find(
    (name) => !fs.existsSync(path.join(projectDir, ".claude", "scripts", name))
  );
  if (missingScript) {
    return answer({
      action: "update",
      ok: true,
      reason: `the project's copied runtime is missing .claude/scripts/${missingScript}`,
    });
  }

  if (!handoffTable || !extractRegion) {
    return answer({ action: "update", ok: true, reason: "the project's copied runtime scripts are incomplete" });
  }

  let renderedHandoffs = null;
  try {
    renderedHandoffs = extractRegion(fs.readFileSync(skillPath, "utf8"), "HANDOFFS");
  } catch {
    renderedHandoffs = null;
  }
  const expectedHandoffs = handoffTable(config);
  if (renderedHandoffs === null || renderedHandoffs.trim() !== expectedHandoffs.trim()) {
    return answer({
      action: "update",
      ok: true,
      reason:
        renderedHandoffs === null
          ? "the orchestrator skill has no Maestro:HANDOFFS region to render into"
          : "the handoff table no longer matches maestro.json",
    });
  }

  // --- 5. the copied runtime is the version the plugin ships ---------------------------------
  const installedPluginsPath = path.join(process.env.HOME || "", ".claude", "plugins", "installed_plugins.json");
  const installedPlugins = readJsonSafe(installedPluginsPath);
  const entries = installedPlugins && installedPlugins.plugins ? installedPlugins.plugins : {};

  // Keys are "<pluginName>@<marketplace>". Prefer an install scoped to THIS project over a global
  // one, mirroring apps/maestro/src/core/install.ts's pluginHooksActive — but any match is enough to
  // answer the question, since every install of the plugin ships the same runtime files.
  let match = null;
  for (const [key, installs] of Object.entries(entries)) {
    const pluginName = key.includes("@") ? key.slice(0, key.lastIndexOf("@")) : key;
    if (pluginName !== "maestro" || !Array.isArray(installs)) continue;
    for (const install of installs) {
      if (!install || !install.installPath || !install.version) continue;
      const scoped = install.projectPath && path.resolve(install.projectPath) === path.resolve(projectDir);
      if (!match || scoped) match = install;
    }
  }

  if (!match) {
    return answer({
      action: "continue",
      ok: false,
      stale: false,
      reason: "maestro plugin not installed on this machine — cannot compare runtime versions",
    });
  }

  // `087`: compared semantically, not for equality. A project stamped NEWER than the plugin (its
  // runtime came from a newer app or plugin checkout) is not behind: /maestro-update would
  // DOWNGRADE it. That case continues, with a notice telling the user to update the plugin.
  // Unstamped or unparseable versions keep the old answer: any difference means `update`.
  const { verdict, stale } = versionVerdict(config.runtimeVersion, match.version);
  const pluginBehind = verdict === "newer";
  return answer({
    action: stale ? "update" : "continue",
    ok: true,
    stale,
    ...(pluginBehind
      ? { pluginBehind: true, notice: pluginBehindNotice(config.runtimeVersion, match.version, env) }
      : {}),
    reason: stale
      ? `project runtime ${config.runtimeVersion || "(unstamped)"} is behind plugin ${match.version}`
      : pluginBehind
        ? `project runtime ${config.runtimeVersion} is newer than the installed plugin ${match.version}`
        : undefined,
    installedVersion: config.runtimeVersion || null,
    runtimeVersion: match.version,
    pluginRoot: match.installPath,
  });
}

// `compareRuntimeVersions` and `runtimeNeedsRefresh` live in the generated session lib
// (apps/maestro/src/core/runtime-version.ts, shared with the app's refreshStaleRuntime so both
// reach the same verdict). Required lazily and defensively: a copy whose lib predates them answers
// "unknown", stale on any difference — the old equality check.
function versionVerdict(projectVersion, pluginVersion) {
  try {
    const { compareRuntimeVersions, runtimeNeedsRefresh } = require("./lib/maestro-session.cjs");
    if (typeof compareRuntimeVersions === "function" && typeof runtimeNeedsRefresh === "function") {
      return {
        verdict: compareRuntimeVersions(projectVersion, pluginVersion),
        stale: runtimeNeedsRefresh(projectVersion, pluginVersion),
      };
    }
  } catch {
    /* fall through */
  }
  return { verdict: "unknown", stale: projectVersion !== pluginVersion };
}

// Addressed to the model, which relays it: the plugin is the stale half, so the fix is on the
// plugin side, and /maestro-update is exactly the wrong command.
// `392`: in a Docker worker the plugin is the image's copy, refreshed only by rebuilding the image on
// the host, and the text names no update command at all.
function pluginBehindNotice(projectVersion, pluginVersion, env = process.env) {
  if (inContainer(env)) {
    return (
      `Maestro: this project's runtime (${projectVersion}) is newer than this Docker worker's maestro plugin (${pluginVersion}). ` +
      "That plugin comes with the worker image, which is updated on the host, never in this container. " +
      "Tell the user in one line, change nothing here, and carry on with the workflow."
    );
  }
  return (
    `Maestro: this project's runtime (${projectVersion}) is newer than the installed maestro plugin (${pluginVersion}). ` +
    `Tell the user in one line that the installed plugin is older and should be updated (e.g. \`/plugin\` → update maestro). ` +
    `Do NOT run /maestro-update — it would downgrade the project. Carry on with the workflow.`
  );
}

module.exports = {
  checkRuntime,
  INSTRUCTIONS,
  instructionsFor,
  inContainer,
  hostCheckLine,
  mainCheckoutOf,
  resolveMainCheckout,
  trustedHostScript,
  containerRefreshAdvice,
};

// One line of JSON on stdout, exit 0 — the shape the skill's fallback command documents.
if (require.main === module) {
  process.stdout.write(JSON.stringify(checkRuntime(process.env.CLAUDE_PROJECT_DIR || process.cwd())) + "\n");
  process.exit(0);
}
