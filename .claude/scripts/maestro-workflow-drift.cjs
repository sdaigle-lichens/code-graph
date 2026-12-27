#!/usr/bin/env node
// Reports how far each workflow in .claude/maestro.json has drifted from the seed.
//
//   node maestro-workflow-drift.cjs [projectDir]
//
// Run by /maestro-update. maestro-install.js seeds maestro.json only when the file is absent, so a
// project never learns that a seed workflow changed in a newer plugin version, and cannot tell
// which of its own workflows were edited. This compares each project workflow with the workflow of
// the same name (case-insensitive; the project's keys are "0", "5", ... so the key is not the
// identity) in the seed `defaultV3Config` builds, and prints what differs.
//
// READ-ONLY. It writes nothing: no change to maestro.json, no re-render. Applying a change is the
// user's decision, through the Maestro app's workflow view or the `update-workflow` skill. There is
// deliberately no --apply flag: the config is the user's graph.
//
// The seed is built with `defaultV3Config` from lib/maestro-seed.cjs (generated from
// apps/maestro/src/core/seed.ts), using the project's own implementation agents and referenced
// skills, so node ids and agent names line up and the report cannot drift from what a fresh install
// would write. Positions and label offsets are layout and are ignored.
//
// Prints ONE JSON line and exits 0 under every input, like maestro-stale-refs.cjs:
//   { "checked": true, "summary": "...", "workflows": [{ "name", "verdict", ..., "offers": [...] }], "report": ["..."], "apply": "..." }
//   { "checked": false, "summary": "...", "workflows": [], "report": [], "apply": "" }
// `verdict` is identical | differs | missing-in-project | project-only. `report` is the human text,
// one line per workflow plus the detail of those that differ, ending with how to apply.
// A project fork of a core agent (`reviewer-cold` from `reviewer`, `346`) counts as that core agent,
// by its `agent-forks.json` record (`forkTemplateOf`, lib/maestro-session.cjs), never as a builder.
// `offers` lists the seed routes the project's workflow lacks: scribe -> test (`227`) and, per builder,
// builder -> test, scribe -> builder and builder -> reviewer (`239`); empty when the workflow has them
// or lacks the steps they join. Like everything here it is information.

const fs = require("fs");
const path = require("path");
const { defaultV3Config, SCRIBE_TEST_FOLLOWUP_LABEL, builderFollowupRoutes } = require("./lib/maestro-seed.cjs");

const CORE_AGENTS = new Set(["test", "reviewer", "refactor", "scribe"]);

/**
 * `346`: is this agent a core agent, or a project fork of one? A renamed fork (`reviewer-cold`, forked
 * from `reviewer`) keeps its template's role, read from its `agent-forks.json` record by the same
 * `forkTemplateOf` the channel write guard uses. A fork with no record is judged by its own name. A
 * lib without the helper (older runtime) falls back to the name alone.
 */
function coreAgentTest(projectDir) {
  const roleOfAgent = agentRole(projectDir);
  return (name) => typeof name === "string" && CORE_AGENTS.has(roleOfAgent(name));
}

/**
 * `350`: the role an agent plays: its template's bare name for a renamed fork, read from the fork
 * records of `projectDir` AND its main checkout (a worker worktree has no `agent-forks.json` of its
 * own), else its own bare name. A lib without the helpers (older runtime) falls back to the name.
 */
function agentRole(projectDir) {
  const bareOf = (name) => (name.includes(":") ? name.slice(name.lastIndexOf(":") + 1) : name);
  let lib = null;
  try {
    lib = require("./lib/maestro-session.cjs");
  } catch {
    lib = null;
  }
  if (!lib || typeof lib.roleResolver !== "function" || typeof lib.roleRoots !== "function") {
    return (name) => (typeof name === "string" ? bareOf(name) : "");
  }
  let resolve;
  try {
    resolve = lib.roleResolver(lib.roleRoots(projectDir, null));
  } catch {
    return (name) => (typeof name === "string" ? bareOf(name) : "");
  }
  return (name) => {
    if (typeof name !== "string") return "";
    try {
      return resolve(name) || bareOf(name);
    } catch {
      return bareOf(name);
    }
  };
}
const APPLY =
  "To apply a change, open the workflow in the Maestro app, or run the update-workflow skill with the change you want. Nothing here was changed.";

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const strs = (v) => arr(v).filter((s) => typeof s === "string" && s.trim() !== "");
const norm = (name) =>
  String(name ?? "")
    .trim()
    .toLowerCase();

function workflowList(cfg) {
  const ws = cfg.workflows;
  const list = Array.isArray(ws)
    ? ws
    : isObject(ws)
      ? Object.entries(ws).map(([key, w]) => ({ ...w, __key: key }))
      : [];
  return list.filter((w) => isObject(w) && typeof w.name === "string");
}

/** The implementation agents the project's own workflows name, so the seed's node ids line up. */
function implAgentsOf(cfg, workflows, isCore = (name) => CORE_AGENTS.has(name)) {
  const instanceAgent = new Map(
    arr(cfg.workflow_instances)
      .filter(isObject)
      .map((i) => [i.name, i.agent ?? i.name])
  );
  const fromWorkflow = (w) => {
    const out = [];
    for (const n of arr(w?.nodes)) {
      if (!isObject(n) || n.type !== "agent") continue;
      const name = n.instance ?? n.id;
      const agent = instanceAgent.get(name) ?? name;
      if (typeof name === "string" && !isCore(name) && !isCore(agent) && !out.includes(name)) out.push(name);
    }
    return out;
  };
  const byName = (n) => workflows.find((w) => norm(w.name) === n);
  for (const w of [byName("default"), byName("tdd"), byName("tests"), ...workflows]) {
    const found = fromWorkflow(w);
    if (found.length > 0) return found;
  }
  return ["backend"];
}

function buildSeed(projectDir, cfg, workflows, isCore = coreAgentTest(projectDir)) {
  const skillMap = {};
  for (const i of arr(cfg.workflow_instances)) {
    if (isObject(i) && typeof i.name === "string") skillMap[i.name] = strs(i.referenced_skills);
  }
  // Whether the seed has a design-check skill node depends on whether a skill is visible when the
  // install runs (seedSkillsFor), which says nothing about the workflow's shape. So the seed takes
  // the skill from the project's own skill node (Refactor's): a fresh install is never flagged for
  // having, or not having, that node, whatever the skill's visibility is now.
  let designCheck;
  for (const w of workflows) {
    if (norm(w.name) !== "refactor") continue;
    const node = arr(w.nodes).find((n) => isObject(n) && n.type === "skill" && typeof n.skill === "string" && n.skill);
    if (node) designCheck = node.skill;
  }
  return defaultV3Config(implAgentsOf(cfg, workflows, isCore), skillMap, designCheck ? { designCheck } : {});
}

function nodeLabel(id, cfgs) {
  for (const cfg of cfgs) {
    const node = arr(cfg.__nodes).find((n) => n.id === id);
    if (!node) continue;
    if (node.type === "agent") {
      const inst = arr(cfg.workflow_instances).find((i) => isObject(i) && i.name === (node.instance ?? node.id));
      const agent = inst?.agent ?? node.instance ?? node.id;
      return agent === id ? id : `${id} (agent ${agent})`;
    }
    if (node.type === "skill") return `skill ${node.skill ?? id}`;
    return `${node.type} ${id}`;
  }
  return id;
}

function nodeSkills(cfg, node) {
  if (node.type === "skill") return { loaded: [], referenced: [] };
  const inst = arr(cfg.workflow_instances).find((i) => isObject(i) && i.name === (node.instance ?? node.id));
  return { loaded: strs(inst?.loaded_skills), referenced: strs(inst?.referenced_skills) };
}

const edgeKey = (e) => `${e.from}\u0000${e.to}\u0000${e.kind ?? "success"}\u0000${e.label ?? ""}`;
const slotKey = (e) => `${e.from}\u0000${e.kind ?? "success"}\u0000${e.label ?? ""}`;

/**
 * A skill node is identified by its `skill`, not its node id: the same skill can sit under a
 * namespaced id in the seed and a short one in the project. Rename such nodes (and the edges that
 * touch them) to `skill:<skill>` on both sides before comparing.
 */
function canonical(wf) {
  const rename = new Map();
  const nodes = arr(wf.nodes)
    .filter(isObject)
    .map((n) => {
      if (n.type !== "skill" || typeof n.skill !== "string" || !n.skill) return n;
      const id = `skill:${n.skill}`;
      rename.set(n.id, id);
      return { ...n, id };
    });
  const edges = arr(wf.edges)
    .filter(isObject)
    .map((e) => ({ ...e, from: rename.get(e.from) ?? e.from, to: rename.get(e.to) ?? e.to }));
  return { ...wf, nodes, edges };
}

function compare(name, seedCfg, seedRaw, projCfg, projRaw) {
  const seedWf = canonical(seedRaw);
  const projWf = canonical(projRaw);
  const view = (cfg, wf) => ({ ...cfg, __nodes: arr(wf.nodes).filter(isObject) });
  const sCfg = view(seedCfg, seedWf);
  const pCfg = view(projCfg, projWf);
  const label = (id) => nodeLabel(id, [pCfg, sCfg]);

  const sNodes = new Map(sCfg.__nodes.map((n) => [n.id, n]));
  const pNodes = new Map(pCfg.__nodes.map((n) => [n.id, n]));
  const nodesAdded = [...pNodes.keys()].filter((id) => !sNodes.has(id)).map(label);
  const nodesRemoved = [...sNodes.keys()].filter((id) => !pNodes.has(id)).map((id) => nodeLabel(id, [sCfg, pCfg]));

  // Edges: exact matches cancel; a leftover pair sharing source, kind and label is a retarget.
  const sEdges = arr(seedWf.edges).filter(isObject);
  const pEdges = arr(projWf.edges).filter(isObject);
  const sKeys = new Set(sEdges.map(edgeKey));
  const pKeys = new Set(pEdges.map(edgeKey));
  const sLeft = sEdges.filter((e) => !pKeys.has(edgeKey(e)));
  const pLeft = pEdges.filter((e) => !sKeys.has(edgeKey(e)));
  const describe = (e, cfgs) => {
    const arrow = `${nodeLabel(e.from, cfgs)} -> ${nodeLabel(e.to, cfgs)}`;
    return e.kind === "condition" || e.label ? `${arrow} [${e.label ?? "condition"}]` : arrow;
  };
  const retargeted = [];
  const sRest = [...sLeft];
  const pRest = [];
  for (const pe of pLeft) {
    const i = sRest.findIndex((se) => slotKey(se) === slotKey(pe));
    if (i === -1) {
      pRest.push(pe);
      continue;
    }
    const [se] = sRest.splice(i, 1);
    const tail = pe.label ? ` [${pe.label}]` : "";
    retargeted.push(
      `${nodeLabel(pe.from, [pCfg, sCfg])}: ${nodeLabel(se.to, [sCfg, pCfg])} -> ${nodeLabel(pe.to, [pCfg, sCfg])}${tail}`
    );
  }
  const edgesAdded = pRest.map((e) => describe(e, [pCfg, sCfg]));
  const edgesRemoved = sRest.map((e) => describe(e, [sCfg, pCfg]));

  // Skills: only nodes both sides have. The seed's referenced skills are taken from the project, so
  // they cannot differ; loaded skills and a skill node's skill id are what a user changed by hand.
  const skills = [];
  for (const [id, sn] of sNodes) {
    const pn = pNodes.get(id);
    if (!pn) continue;
    const s = nodeSkills(sCfg, sn);
    const p = nodeSkills(pCfg, pn);
    for (const kind of ["loaded", "referenced"]) {
      const added = p[kind].filter((x) => !s[kind].includes(x));
      const removed = s[kind].filter((x) => !p[kind].includes(x));
      if (added.length || removed.length) {
        skills.push({ node: label(id), kind, added, removed });
      }
    }
    if (sn.type === "skill" && pn.type === "skill" && sn.skill !== pn.skill) {
      skills.push({
        node: label(id),
        kind: "skill",
        added: [pn.skill].filter(Boolean),
        removed: [sn.skill].filter(Boolean),
      });
    }
  }

  const differs =
    nodesAdded.length +
      nodesRemoved.length +
      edgesAdded.length +
      edgesRemoved.length +
      retargeted.length +
      skills.length >
    0;
  return {
    name,
    verdict: differs ? "differs" : "identical",
    nodes: { added: nodesAdded, removed: nodesRemoved },
    edges: { added: edgesAdded, removed: edgesRemoved, retargeted },
    skills,
  };
}

/** Ids of the nodes the success path reaches from main-session. */
function successPath(wf) {
  const seen = new Set();
  const queue = ["main-session"];
  while (queue.length > 0) {
    const from = queue.shift();
    for (const e of arr(wf.edges)) {
      if (!isObject(e) || e.from !== from || e.kind === "condition" || seen.has(e.to)) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return seen;
}

/**
 * The seed's hand-off routes this workflow has both steps for but no condition edge between them. A
 * project is offered one whatever seed it was forked from: an older seed never had it, and a hand edit
 * may have dropped it. A workflow that already has a condition edge between the two steps (any label:
 * a reworded one is the user's own) is not offered it.
 *
 * `227`: scribe -> test, for a workflow with a scribe and a test step.
 * `239`: the three routes of each builder (`builderFollowupRoutes`, the seed's own list), for a
 * workflow with a test, a reviewer and a scribe step and a builder ON its success path. That is the
 * default and tdd shape. The seeded Tests workflow keeps its builders off the path and is offered none.
 */
function routeOffers(cfg, wf, isCore = (name) => CORE_AGENTS.has(name), roleOfAgent = (name) => name) {
  const agentOf = (n) => {
    const inst = arr(cfg.workflow_instances).find((i) => isObject(i) && i.name === (n.instance ?? n.id));
    return inst?.agent ?? n.instance ?? n.id;
  };
  const agentNodes = arr(wf.nodes).filter((n) => isObject(n) && n.type === "agent");
  const idsOf = (test) => agentNodes.filter(test).map((n) => n.id);
  const step = {};
  // `350`: a step is a role's when its agent PLAYS that role, so a renamed fork of scribe is a scribe step.
  for (const role of CORE_AGENTS) step[role] = idsOf((n) => roleOfAgent(agentOf(n)) === role);
  const has = (from, to) =>
    arr(wf.edges).some((e) => isObject(e) && e.kind === "condition" && from.includes(e.from) && to.includes(e.to));

  const offers = [];
  if (step.scribe.length > 0 && step.test.length > 0 && !has(step.scribe, step.test)) {
    offers.push({
      route: "scribe -> test",
      label: SCRIBE_TEST_FOLLOWUP_LABEL,
      text: `Offer: this workflow has a scribe and a test step but no scribe -> test condition edge. The seeds now carry one labelled "${SCRIBE_TEST_FOLLOWUP_LABEL}", so test edits the scribe cannot make are routed to @test. Add it through the update-workflow skill or the app; nothing was changed.`,
    });
  }

  if (step.test.length === 0 || step.reviewer.length === 0 || step.scribe.length === 0) return offers;
  const onPath = successPath(wf);
  const nameOf = (n) => n.instance ?? n.id;
  const builders = [
    ...new Set(agentNodes.filter((n) => onPath.has(n.id) && !isCore(agentOf(n)) && !isCore(nameOf(n))).map(nameOf)),
  ];
  for (const r of builderFollowupRoutes(builders)) {
    const ids = (end) => (builders.includes(end) ? idsOf((n) => nameOf(n) === end) : step[end]);
    if (has(ids(r.from), ids(r.to))) continue;
    offers.push({
      route: `${r.from} -> ${r.to}`,
      label: r.label,
      text: `Offer: this workflow has no ${r.from} -> ${r.to} condition edge. The seeded default and tdd workflows now carry one labelled "${r.label}", so that hand-off reaches ${r.to} instead of stopping the run. Add it through the update-workflow skill or the app; nothing was changed.`,
    });
  }
  return offers;
}

function detailLines(w) {
  const out = [];
  for (const n of w.nodes.added) out.push(`    + node ${n}`);
  for (const n of w.nodes.removed) out.push(`    - node ${n}`);
  for (const e of w.edges.added) out.push(`    + edge ${e}`);
  for (const e of w.edges.removed) out.push(`    - edge ${e}`);
  for (const e of w.edges.retargeted) out.push(`    ~ edge retargeted ${e}`);
  for (const s of w.skills) {
    const bits = [...s.added.map((x) => `+${x}`), ...s.removed.map((x) => `-${x}`)];
    out.push(`    ~ ${s.kind} skills on ${s.node}: ${bits.join(" ")}`);
  }
  return out;
}

function unchecked(reason) {
  return { checked: false, summary: `Workflow drift not checked: ${reason}.`, workflows: [], report: [], apply: "" };
}

function analyze(projectDir) {
  let cfg = null;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(projectDir, ".claude", "maestro.json"), "utf8"));
  } catch {
    return unchecked("no readable .claude/maestro.json");
  }
  if (!isObject(cfg) || cfg.version !== 3) return unchecked("maestro.json is not a version 3 config");

  const projectWfs = workflowList(cfg);
  const isCore = coreAgentTest(projectDir);
  const roleOfAgent = agentRole(projectDir);
  const seed = buildSeed(projectDir, cfg, projectWfs, isCore);
  const seedWfs = workflowList(seed);
  const seedByName = new Map(seedWfs.map((w) => [norm(w.name), w]));
  const projByName = new Map();
  for (const w of projectWfs) if (!projByName.has(norm(w.name))) projByName.set(norm(w.name), w);

  const workflows = [];
  for (const pw of projectWfs) {
    if (projByName.get(norm(pw.name)) !== pw) continue;
    const sw = seedByName.get(norm(pw.name));
    const entry = sw
      ? compare(pw.name, seed, sw, cfg, pw)
      : {
          name: pw.name,
          verdict: "project-only",
          nodes: { added: [], removed: [] },
          edges: { added: [], removed: [], retargeted: [] },
          skills: [],
        };
    entry.offers = routeOffers(cfg, pw, isCore, roleOfAgent);
    workflows.push(entry);
  }
  for (const sw of seedWfs) {
    if (!projByName.has(norm(sw.name))) {
      workflows.push({
        name: sw.name,
        verdict: "missing-in-project",
        nodes: { added: [], removed: [] },
        edges: { added: [], removed: [], retargeted: [] },
        skills: [],
      });
    }
  }

  const count = (v) => workflows.filter((w) => w.verdict === v).length;
  const differing = count("differs");
  const parts = [
    `${count("identical")} identical`,
    `${differing} differ`,
    `${count("missing-in-project")} missing in project`,
    `${count("project-only")} project-only`,
  ];
  // One phrase per offered route, in the order the routes first appear: each builder has its own label.
  const offered = new Map();
  for (const o of workflows.flatMap((w) => w.offers ?? [])) {
    const key = `${o.route} route "${o.label}"`;
    offered.set(key, (offered.get(key) ?? 0) + 1);
  }
  const base =
    differing === 0
      ? `Workflow drift: no differences from the seed (${parts.join(", ")}).`
      : `Workflow drift: ${differing} workflow${differing === 1 ? "" : "s"} differ from the seed (${parts.join(", ")}).`;
  const summary = [
    base,
    ...[...offered].map(([key, n]) => `The ${key} is available for ${n} workflow${n === 1 ? "" : "s"}.`),
  ].join(" ");

  const report = [];
  for (const w of workflows) {
    const note =
      w.verdict === "missing-in-project"
        ? " (a seed workflow this project does not have; information only)"
        : w.verdict === "project-only"
          ? " (no seed counterpart; information only)"
          : "";
    report.push(`${w.name}: ${w.verdict}${note}`);
    if (w.verdict === "differs") report.push(...detailLines(w));
    for (const o of w.offers ?? []) report.push(`    ? ${o.text}`);
  }
  report.push(APPLY);
  return { checked: true, summary, workflows, report, apply: APPLY };
}

let result;
try {
  result = analyze(path.resolve(process.argv[2] || process.env.CLAUDE_PROJECT_DIR || process.cwd()));
} catch (err) {
  result = unchecked(`unexpected error (${err && err.message ? err.message : "unknown"})`);
}
process.stdout.write(JSON.stringify(result) + "\n");
process.exit(0);
