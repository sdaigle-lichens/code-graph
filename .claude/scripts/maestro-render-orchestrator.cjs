#!/usr/bin/env node
// Re-renders the generated region of the project's Maestro orchestrator skill
// (.claude/skills/maestro/SKILL.md) from .claude/maestro.json:
//   - the <!-- Maestro:HANDOFFS --> list    ← workflows + derived success paths
//
//   node maestro-render-orchestrator.cjs [projectDir]
//
// Invoked by the /maestro-install and /maestro-update skills. The desktop app does the same job
// in-process via render.ts in apps/maestro/src/core, so a save there needs no shell-out.
//
// `351`: run as a CLI, it first writes, refreshes and prunes the generated agents of named workflow
// steps (`<base>--<step slug>`) through lib/maestro-generated-agents.cjs, as the app's save does, so the
// HANDOFFS list it renders names agents that exist. A project copy older than that lib skips this.

const fs = require("fs");
const path = require("path");
const { readJson, successPathSteps, duplicateAgentTypes } = require("./lib/maestro-session.cjs");
const { replaceRegion } = require("./lib/maestro-skill-regions.cjs");

// Derived success path (never stored in maestro.json) for a single workflow.
// The walk itself lives in lib/maestro-session.cjs (shared with the validation
// hook). This wrapper joins the array into the " → " display form used by the
// Maestro:HANDOFFS list.
function successPath(wf, instances) {
  return successPathSteps(wf, instances).join(" → ");
}

function handoffTable(cfg) {
  const instances = cfg.workflow_instances || [];
  const workflows = cfg.workflows || [];
  if (workflows.length === 0) {
    return "# No workflows configured yet. Run /maestro-install to set up.";
  }
  const rows = workflows.map((wf) => {
    const sp = successPath(wf, instances) || "(no steps configured)";
    return `- ${wf.name || "unnamed"}: ${sp}`;
  });
  return rows.join("\n");
}

// The skill-availability lib's `linkOnPath`; a project copy older than `289` has none, and then only the
// file itself is checked.
function linkOnPathOr(root, file) {
  try {
    return require("./lib/maestro-skill-availability.cjs").linkOnPath(root, file);
  } catch {
    return fs.lstatSync(file).isSymbolicLink() ? file : null;
  }
}

function render(projectDir) {
  const cfg = readJson(path.join(projectDir, ".claude", "maestro.json"));
  if (!cfg) return { ok: false, reason: "maestro.json not found" };
  const skillPath = path.join(projectDir, ".claude", "skills", "maestro", "SKILL.md");
  if (!fs.existsSync(skillPath)) return { ok: false, reason: "maestro/SKILL.md not found" };

  // Report before writing, never in place of writing — a config a human hand-edited (or a merge
  // conflict resolved) can carry the collision the canvas refuses to create. Refusing to render
  // over it would leave the project with a STALE orchestrator, which is worse than a rendered one
  // plus a warning. See config-validate.ts / task 041.
  const issues = duplicateAgentTypes(cfg);

  // `289`: this runs as a sandbox exclusion (`node <installed plugin>/scripts/maestro-render-orchestrator.cjs
  // <main>`), so its one write must not follow a link a sandboxed session planted on the way to the skill
  // file (or a second hard link to it). A check by path: a swap after it is the accepted `310` race.
  const link = linkOnPathOr(projectDir, skillPath);
  if (link) return { ok: false, reason: `${link} is a link; nothing was written` };
  if (fs.lstatSync(skillPath).nlink > 1)
    return { ok: false, reason: `${skillPath} has another hard link; nothing was written` };

  let text = fs.readFileSync(skillPath, "utf8");
  text = replaceRegion(text, "HANDOFFS", handoffTable(cfg));
  fs.writeFileSync(skillPath, text);
  return { ok: true, issues };
}

// The plugin's own agents/ and version, when this runs from the plugin (not from a project copy, whose
// parent directory is the project's .claude/ and has no plugin.json).
function bundledAgents() {
  try {
    const root = path.join(__dirname, "..");
    const version = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")).version;
    const agentsDir = path.join(root, "agents");
    return typeof version === "string" && fs.existsSync(agentsDir) ? { agentsDir, version } : undefined;
  } catch {
    return undefined;
  }
}

// `351`: the named-step agents, written before HANDOFFS is rendered. Problems and the config's step
// issues are printed; none of them stops the render.
async function syncGenerated(dir) {
  let lib;
  try {
    lib = require("./lib/maestro-generated-agents.cjs");
  } catch {
    return [];
  }
  const out = [];
  try {
    const plan = await lib.syncGeneratedAgents(dir, { bundled: bundledAgents() });
    out.push(...plan.problems);
    const cfg = readJson(path.join(dir, ".claude", "maestro.json"));
    if (cfg) out.push(...lib.generatedStepIssues(cfg, lib.agentFileExistsIn(dir)).map((i) => i.detail));
  } catch (e) {
    out.push(`named-step agents not generated: ${e && e.message ? e.message : e}`);
  }
  return out;
}

// Whether the project has a named step or a generated agent's record, read synchronously: a project with
// neither renders without waiting on anything, so this script stays synchronous for it.
function hasGeneratedWork(dir) {
  const cfg = readJson(path.join(dir, ".claude", "maestro.json"));
  const steps = Array.isArray(cfg && cfg.workflow_instances) ? cfg.workflow_instances : [];
  if (steps.some((i) => i && typeof i.step === "string" && i.step.trim() !== "")) return true;
  const forks = readJson(path.join(dir, ".claude", "agent-forks.json"));
  return !!forks && typeof forks === "object" && Object.values(forks).some((r) => r && r.generated);
}

if (require.main === module) {
  const dir = process.argv[2] || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (hasGeneratedWork(dir)) syncGenerated(dir).then((lines) => main(dir, lines));
  else main(dir, []);
}

function main(dir, lines) {
  for (const line of lines) process.stderr.write(`maestro-render-orchestrator: ${line}\n`);
  const r = render(dir);
  if (!r.ok) {
    process.stderr.write(`maestro-render-orchestrator: ${r.reason}\n`);
    process.exit(1);
  }
  for (const issue of r.issues) {
    process.stderr.write(`maestro-render-orchestrator: ${issue.detail}\n`);
  }
  process.stdout.write("Maestro orchestrator skill re-rendered from .claude/maestro.json\n");
}

module.exports = { render, successPath, handoffTable };
