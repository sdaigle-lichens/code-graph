// node --test bench/mcp-skills.test.mjs : the sonnet-skills-mcp arm (ticket 107): the bench's MCP server,
// the arm's claude flags, its validity checks, its counts and its verdict against the full arm.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALLOWED_TOOLS,
  EDIT_TOOLS,
  FLAGS,
  MCP_TOOL_NAMES,
  SHAPE_SETS,
  armEnv,
  claudeArgs,
  mcpThinVerdict,
  mcpVerdict,
  parseStream,
  THIN_MARKER,
  report,
  shapeVerdict,
  validity,
} from "./lib.mjs";
import {
  LISTING_DESCRIPTION_CHARS,
  callTool,
  descriptionOf,
  handle,
  loadConcepts,
  servedThinProblems,
} from "./mcp-skills.mjs";
import { THIN_DIR, applyThinSkills, thinCopies } from "./thin-concept-skills.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SET = SHAPE_SETS[1];
const [FULL, THIN, HIDDEN, MCP, MCP_THIN] = SET.arms;
const [LIST, READ, SUB] = MCP_TOOL_NAMES;

const temp = (t) => {
  const d = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "bench-mcp-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const skillMd = (name, description, concept = true) =>
  `---\nname: ${name}\ndescription: ${description}\n${concept ? "metadata:\n  type: concept-skill\n" : ""}---\n\n# ${name} body\n`;

const fixture = (t) => {
  const ws = temp(t);
  put(ws, ".claude/skills/queue/SKILL.md", skillMd("queue", '"The queue: \\"tasks\\"."'));
  put(ws, ".claude/skills/queue/sub-concepts/epics.md", "epics text\n");
  put(ws, ".claude/skills/queue/sub-concepts/notes.txt", "not served\n");
  put(ws, ".claude/skills/land/SKILL.md", skillMd("land", '"not a concept"', false));
  put(ws, "apps/x/.claude/skills/log-view/SKILL.md", skillMd("log-view", "'it''s the log view'"));
  put(ws, "secret.md", "outside\n");
  symlinkSync(join(ws, "secret.md"), join(ws, ".claude/skills/queue/sub-concepts/link.md"));
  return ws;
};

const textOf = (r) => r.content[0].text;

test("descriptionOf: quoted, plain, continued and block descriptions", () => {
  const fm = (d) => `---\nname: a\n${d}\nmetadata:\n  type: concept-skill\n---\n`;
  assert.equal(descriptionOf(fm('description: "a \\"b\\" c"')), 'a "b" c');
  assert.equal(descriptionOf(fm("description: 'it''s'")), "it's");
  assert.equal(descriptionOf(fm("description: plain text")), "plain text");
  assert.equal(descriptionOf(fm("description: >-\n  two\n  lines")), "two lines");
  assert.equal(descriptionOf(fm("description: starts here\n  and goes on")), "starts here and goes on");
  assert.equal(descriptionOf("no frontmatter"), "");
});

test("server: handshake, tool list with the root concept list, notifications and unknown methods", (t) => {
  const ws = fixture(t);
  const ctx = { ws, concepts: loadConcepts(ws) };
  assert.deepEqual([...ctx.concepts.keys()].sort(), ["log-view", "queue"]);
  const init = handle({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, ctx);
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, "concepts");
  assert.equal(handle({ method: "notifications/initialized" }, ctx), null);
  assert.deepEqual(handle({ id: 2, method: "ping" }, ctx).result, {});
  const { tools } = handle({ id: 3, method: "tools/list" }, ctx).result;
  assert.deepEqual(
    tools.map((x) => `mcp__concepts__${x.name}`),
    MCP_TOOL_NAMES
  );
  for (const x of tools) assert.equal(x.inputSchema.type, "object", x.name);
  const about = tools[1].description;
  assert.match(about, /- queue: The queue: "tasks"\./);
  assert.ok(!/land|log-view/.test(about), "only what the listing shows: root concept skills");
  assert.equal(handle({ id: 4, method: "resources/list" }, ctx).error.code, -32601);
  assert.equal(handle({ id: 5, method: "tools/call", params: { name: "no" } }, ctx).error.code, -32602);
});

test("server: a long description is cut where the skill listing cuts it", (t) => {
  const ws = temp(t);
  put(ws, ".claude/skills/big/SKILL.md", skillMd("big", `"${"x".repeat(3000)}"`));
  const { tools } = handle({ id: 1, method: "tools/list" }, { ws, concepts: loadConcepts(ws) }).result;
  const line = tools[1].description.split("\n").find((l) => l.startsWith("- big: "));
  assert.equal(line.length, "- big: ".length + LISTING_DESCRIPTION_CHARS);
});

test("server: list, read a SKILL.md in full, read a sub-concept file", (t) => {
  const ws = fixture(t);
  const concepts = loadConcepts(ws);
  const call = (tool, args) => callTool(concepts, ws, tool, args);
  const list = textOf(call("list_concepts"));
  assert.match(list, /## log-view\nit's the log view/);
  assert.match(list, /sub-concept files: epics\.md, link\.md|sub-concept files: epics\.md\n/);
  assert.ok(!/## land/.test(list));
  const read = call("read_concept", { name: "queue" });
  assert.ok(!read.isError);
  assert.ok(textOf(read).startsWith(`Base directory for this skill: ${join(ws, ".claude/skills/queue")}\n\n---\n`));
  assert.match(textOf(read), /# queue body/);
  for (const file of ["epics.md", "sub-concepts/epics.md", "./sub-concepts/epics.md"])
    assert.equal(textOf(call("read_sub_concept", { concept: "queue", file })), "epics text\n", file);
  assert.match(textOf(call("read_concept", { name: "log-view" })), /# log-view body/);
});

test("server: nothing outside a concept skill's own files is readable", (t) => {
  const ws = fixture(t);
  const concepts = loadConcepts(ws);
  const refused = (tool, args) => {
    const r = callTool(concepts, ws, tool, args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.ok(!/outside|not served|not a concept/.test(textOf(r)), JSON.stringify(args));
  };
  for (const name of ["land", "../queue", "queue/../land", "", undefined]) refused("read_concept", { name });
  for (const file of [
    "../SKILL.md",
    "../../land/SKILL.md",
    "../../../../secret.md",
    join(ws, "secret.md"),
    "sub-concepts/../../../../secret.md",
    "link.md", // a symlink that leaves the folder
    "notes.txt",
    "",
  ])
    refused("read_sub_concept", { concept: "queue", file });
  refused("read_sub_concept", { concept: "land", file: "x.md" });
});

test("server process: answers over stdio; exits 1 on a workspace without a concept skill", (t) => {
  const script = join(here, "mcp-skills.mjs");
  const lines = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    "not json",
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "read_sub_concept", arguments: { concept: "queue", file: "epics.md" } },
    }),
  ];
  const r = spawnSync("node", [script, fixture(t)], { input: `${lines.join("\n")}\n`, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    out.map((x) => x.id),
    [1, null, 2]
  );
  assert.equal(out[1].error.code, -32700);
  assert.equal(out[2].result.content[0].text, "epics text\n");
  assert.equal(spawnSync("node", [script, temp(t)], { input: "", encoding: "utf8" }).status, 1);
  assert.equal(spawnSync("node", [script], { input: "", encoding: "utf8" }).status, 1);
});

test("claudeArgs, mcp arm: this server over --mcp-config, its tools allowed, full skills env", () => {
  const val = (a, flag) => a[a.indexOf(flag) + 1];
  const o = { model: "claude-opus-5-5", runBudget: "1", pluginDir: "/p", ws: "/w s" };
  for (const edit of [false, true]) {
    const a = claudeArgs(MCP, "q", { ...o, edit });
    const config = JSON.parse(val(a, FLAGS.mcpConfig));
    assert.deepEqual(Object.keys(config.mcpServers), ["concepts"]);
    assert.deepEqual(config.mcpServers.concepts, {
      type: "stdio",
      command: process.execPath,
      args: [join(here, "mcp-skills.mjs"), "/w s"],
      alwaysLoad: true,
    });
    assert.equal(a[a.indexOf(FLAGS.mcpConfig) + 2], FLAGS.strictMcpConfig, "a flag ends the variadic value");
    const builtin = edit ? `${ALLOWED_TOOLS},${EDIT_TOOLS}` : ALLOWED_TOOLS;
    assert.equal(val(a, FLAGS.allowedTools), [builtin, ...MCP_TOOL_NAMES].join(","));
    assert.equal(val(a, FLAGS.permissionMode), edit ? "bypassPermissions" : "dontAsk");
    if (edit) assert.equal(val(a, FLAGS.tools), builtin, "--tools names built-in tools only");
    assert.equal(val(a, FLAGS.model), "claude-sonnet-5-5");
    assert.ok(!a.includes(FLAGS.pluginDir));
  }
  assert.throws(() => claudeArgs(MCP, "q", { ...o, ws: undefined }), /needs the workspace/);
  for (const arm of [FULL, THIN, HIDDEN, "skills-full", "nograph"])
    assert.ok(!claudeArgs(arm, "q", o).includes(FLAGS.mcpConfig), arm);
  assert.deepEqual(armEnv(MCP), { CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "16000" });
  assert.deepEqual(armEnv(FULL), {});
});

const J = (...evs) => evs.map((e) => JSON.stringify(e)).join("\n") + "\n";
const init = (tools = [], { skills = [], model = "claude-sonnet-5-5" } = {}) => ({
  type: "system",
  subtype: "init",
  plugins: [],
  skills,
  slash_commands: [],
  agents: [],
  tools,
  model,
});
const use = (id, name, input) => ({
  type: "assistant",
  message: { id: `m${id}`, content: [{ type: "tool_use", id, name, input }] },
});
const res = (id, is_error = false, content = "out") => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
});
const done = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1, result: "a" };

test("validity, mcp arm: server tools listed, no concept skill, Sonnet, no refused call", () => {
  const tools = ["Bash", "Read", ...MCP_TOOL_NAMES];
  const check = (arm, evs, opts = {}) => {
    const m = parseStream(J(...evs, done));
    m.conceptSkills = ["queue"];
    return validity(arm, m, ["queue"], opts);
  };
  assert.deepEqual(check(MCP, [init(tools)]), []);
  assert.deepEqual(
    check(MCP, [init([...`${ALLOWED_TOOLS},${EDIT_TOOLS}`.split(","), ...MCP_TOOL_NAMES])], { edit: true }),
    []
  );
  assert.ok(check(MCP, [init(["Bash"])]).some((p) => p.includes(`server tool(s) in the mcp arm: ${LIST}`)));
  assert.ok(check(MCP, [init([LIST, READ])]).some((p) => p.endsWith(SUB)));
  assert.ok(check(MCP, [init(tools, { skills: ["queue"] })]).some((p) => /concept skill.*mcp arm: queue/.test(p)));
  assert.ok(check(MCP, [init(tools, { model: "claude-haiku-5-5" })]).some((p) => /init model is/.test(p)));
  const load = [init(tools), use("1", "Skill", { skill: "queue" }), res("1")];
  assert.ok(check(MCP, load).some((p) => /Skill tool loaded concept skill\(s\) in the mcp arm/.test(p)));
  assert.ok(check(FULL, [init(tools, { skills: ["queue"] })]).some((p) => /outside the mcp arm/.test(p)));
  const denied = [
    init(tools),
    use("1", READ, { name: "queue" }),
    res("1", true, `Permission to use ${READ} has been denied.`),
  ];
  assert.ok(check(MCP, denied).some((p) => /server tool refused/.test(p)));
  const missing = [
    init(tools),
    use("1", SUB, { concept: "queue", file: "permissions.md" }),
    res("1", true, "no such sub-concept file of queue: permissions.md"),
  ];
  assert.deepEqual(check(MCP, missing), [], "a wrong file name is the model's miss");
});

test("parseStream: server calls, the files the server returned and the direct skill-file read calls", () => {
  const m = parseStream(
    J(
      init(),
      use("1", LIST, {}),
      res("1"),
      use("2", READ, { name: "queue" }),
      res("2"),
      use("3", SUB, { concept: "queue", file: "sub-concepts/epics.md" }),
      res("3"),
      use("4", READ, { name: "nope" }),
      res("4", true),
      use("5", "Read", { file_path: "/w/.claude/skills/queue/SKILL.md" }),
      res("5"),
      use("6", "Bash", { command: "cat .claude/skills/queue/SKILL.md" }),
      res("6"),
      done
    )
  );
  assert.deepEqual(m.mcpCalls, ["list_concepts", "read_concept", "read_sub_concept", "read_concept"]);
  assert.deepEqual(m.mcpReads, ["queue/SKILL.md", "queue/sub-concepts/epics.md"]);
  assert.equal(m.skillReadCalls, 2);
  assert.deepEqual(m.skillFiles, ["queue/SKILL.md"]);
});

// --- the verdict against full ---

const POINTS = { s2: 9, d2: 8, t3: 6 };
const cell = (id, arm, { runs = 8, called = runs, lost = 0, cost = 0.1, cacheCreate = 1000 } = {}) =>
  Array.from({ length: runs }, (_, i) => ({
    case: id,
    arm,
    run: i + 1,
    status: "valid",
    problems: [],
    sc: { hits: POINTS[id] - (i < lost ? 1 : 0), of: POINTS[id] },
    m: {
      ...parseStream(J(init(), done)),
      cost,
      cacheCreate,
      skillLoads: arm === FULL || arm === THIN ? ["installing-maestro"] : [],
      mcpCalls: arm === MCP && i < called ? ["read_concept"] : [],
    },
  }));
const plan = (mcp = {}, byCase = {}) =>
  Object.keys(POINTS).flatMap((id) => [
    ...cell(id, FULL),
    ...cell(id, THIN, { cost: 0.08 }),
    ...cell(id, MCP, { ...mcp, ...byCase[id] }),
  ]);

test("mcpVerdict: cost-led with a pass-rate floor against full", () => {
  const good = mcpVerdict(plan({ cost: 0.08 }), SET);
  assert.equal(good.counted, 3);
  assert.equal(good.verdict, "worth building");
  assert.equal(good.costRatio.toFixed(2), "0.80");
  const same = mcpVerdict(plan(), SET);
  assert.deepEqual([same.verdict, same.failed], ["not worth building", "saving"]);
  const lost = mcpVerdict(plan({ cost: 0.05, lost: 8 }), SET);
  assert.deepEqual([lost.verdict, lost.failed], ["not worth building", "pass rate"]);
  assert.equal(mcpVerdict(plan({ cost: 0.1, cacheCreate: 700 }), SET).verdict, "worth building");
  assert.equal(shapeVerdict(plan(), SET).verdict, "worth building", "thin is judged apart from mcp");
  assert.equal(mcpVerdict(cell("s2", FULL), SET), null, "no mcp rows, no mcp verdict");
  assert.equal(mcpVerdict(plan(), SHAPE_SETS[0]), null, "ticket 104 has no mcp arm");
});

test("mcpVerdict: a case where fewer than half of the valid mcp runs call a server tool is left out", () => {
  const half = mcpVerdict(plan({ cost: 0.08 }, { s2: { called: 4 } }), SET);
  assert.equal(half.counted, 3, "exactly half is enough");
  const one = mcpVerdict(plan({ cost: 0.08 }, { s2: { called: 3 } }), SET);
  assert.equal(one.counted, 2);
  assert.equal(one.max, 112);
  assert.match(one.cases.find((c) => c.case === "s2").why, /called in 3 of 8 sonnet-skills-mcp runs/);
  const two = mcpVerdict(plan({ called: 0 }, { s2: { called: 8 } }), SET);
  assert.equal(two.verdict, "inconclusive");
  const few = mcpVerdict(plan({}, { s2: { runs: 5 }, d2: { runs: 5 } }), SET);
  assert.equal(few.verdict, "inconclusive");
});

test("report: both 107 verdicts and the mcp arm's server calls and direct reads", () => {
  const rows = plan({ cost: 0.08 });
  const direct = rows.find((r) => r.arm === MCP);
  Object.assign(direct.m, { skillReadCalls: 2, skillFiles: ["installing-maestro/SKILL.md"] });
  const md = report(rows, { model: "m", spent: 1, budget: 18 });
  assert.match(md, /## Ticket 107 verdict \(decision rule in docs\/evals\.md\)/);
  assert.match(md, /## Ticket 107 MCP verdict \(decision rule in docs\/evals\.md\)/);
  assert.match(md, /\| sonnet-skills-full points \| sonnet-skills-mcp points \| max \(8 runs\) \| mcp under full \|/);
  assert.match(md, /- Pass rate: mcp keeps it: \*\*yes\*\*/);
  assert.match(md, /## MCP arm: server calls and direct skill-file reads \(107\)/);
  assert.match(
    md,
    /\| s2 \| sonnet-skills-mcp \| 1 \| yes \| 1 \| read_concept 1 \| - \| 2 \| installing-maestro\/SKILL\.md \|/
  );
  assert.match(
    md,
    /Valid runs: 24; with a server call: 24; server calls: 24; direct skill-file read calls: 2 \(in 1 runs\)\./
  );
  const none = report(cell("s2", FULL), { model: "m", spent: 1, budget: 18 });
  assert.ok(!/MCP arm|MCP verdict/.test(none));
});

// --- amendment 1: the thin copies over the server, concept names only ---

test("server --names-only: the tool description names the root concepts and describes none", (t) => {
  const ws = fixture(t);
  const script = join(here, "mcp-skills.mjs");
  const input = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`;
  const about = (args) => {
    const r = spawnSync("node", [script, ws, ...args], { input, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout).result.tools[1].description;
  };
  const names = about(["--names-only"]);
  assert.match(names, /Concepts of this project:\n- queue$/);
  assert.ok(!names.includes("The queue"));
  assert.match(about([]), /- queue: The queue: "tasks"\./);
  assert.equal(spawnSync("node", [script, ws, "--name-only"], { input, encoding: "utf8" }).status, 1);
});

test("servedThinProblems: the server must return the stored thin copies, byte for byte", (t) => {
  const ws = temp(t);
  const copies = thinCopies(THIN_DIR);
  for (const c of copies) {
    const front = /^---\n[\s\S]*?\n---\n/.exec(c.files["SKILL.md"])[0];
    // A stand-in original holding the sections the copy keeps, as the pinned skill would.
    put(ws, `.claude/skills/${c.name}/SKILL.md`, front);
  }
  assert.ok(
    servedThinProblems(ws).some((p) => p.includes("installing-maestro/SKILL.md")),
    "the full text"
  );
  applyThinSkills(ws);
  assert.deepEqual(servedThinProblems(ws), []);
  const [first] = copies;
  const sub = Object.keys(first.files).find((p) => p !== "SKILL.md");
  put(ws, `.claude/skills/${first.name}/${sub}`, "changed\n");
  assert.deepEqual(servedThinProblems(ws), [
    `mcp-thin arm: the server does not serve the stored thin copy of ${first.name}/${sub}`,
  ]);
});

test("claudeArgs, mcp-thin arm: the same server with --names-only, and no description-length env", () => {
  const o = { model: "m", runBudget: "1", pluginDir: "/p", ws: "/w" };
  const argsOf = (arm) => {
    const a = claudeArgs(arm, "q", o);
    return JSON.parse(a[a.indexOf(FLAGS.mcpConfig) + 1]).mcpServers.concepts.args;
  };
  assert.deepEqual(argsOf(MCP_THIN), [join(here, "mcp-skills.mjs"), "/w", "--names-only"]);
  assert.deepEqual(argsOf(MCP), [join(here, "mcp-skills.mjs"), "/w"]);
  const a = claudeArgs(MCP_THIN, "q", o);
  assert.equal(a[a.indexOf(FLAGS.allowedTools) + 1], [ALLOWED_TOOLS, ...MCP_TOOL_NAMES].join(","));
  assert.equal(a[a.indexOf(FLAGS.model) + 1], "claude-sonnet-5-5");
  assert.throws(() => claudeArgs(MCP_THIN, "q", { ...o, ws: undefined }), /needs the workspace/);
  assert.deepEqual(armEnv(MCP_THIN), {});
});

test("validity, mcp-thin arm: the mcp arm's checks plus the thinned workspace's marker", () => {
  const tools = ["Bash", "Read", ...MCP_TOOL_NAMES];
  const check = (evs) => {
    const m = parseStream(J(...evs, done));
    m.conceptSkills = ["queue"];
    return validity(MCP_THIN, m, ["queue"]);
  };
  const marked = (t, o = {}) => ({ ...init(t, o), slash_commands: [THIN_MARKER] });
  assert.deepEqual(check([marked(tools)]), []);
  assert.ok(check([init(tools)]).some((p) => /does not list bench-skills-thin in the mcp-thin arm/.test(p)));
  assert.ok(check([marked(["Bash"])]).some((p) => p.includes(`server tool(s) in the mcp-thin arm: ${LIST}`)));
  assert.ok(check([marked(tools, { skills: ["queue"] })]).some((p) => /concept skill.*mcp-thin arm/.test(p)));
  assert.ok(check([marked(tools, { model: "claude-haiku-5-5" })]).some((p) => /init model is/.test(p)));
  const mcp = parseStream(J(marked(tools), done));
  assert.ok(
    validity(MCP, mcp, []).some((p) => /outside the thin arm/.test(p)),
    "the full-text arm has no marker"
  );
});

test("mcpThinVerdict and report: 5 valid runs of 6, the calls leave-out, no empty thin verdict", () => {
  const rows = (o = {}, byCase = {}) =>
    Object.keys(POINTS).flatMap((id) => [
      ...cell(id, FULL, { runs: 6 }),
      ...cell(id, MCP, { runs: 6, cost: 0.08, ...o, ...byCase[id] }).map((r) => ({ ...r, arm: MCP_THIN })),
    ]);
  // cell() marks server calls for the MCP arm, so the rows are renamed after.
  const good = mcpThinVerdict(rows(), SET);
  assert.deepEqual([good.counted, good.max, good.margin, good.verdict], [3, 184, 9, "worth building"]);
  assert.equal(mcpThinVerdict(rows({}, { s2: { runs: 5 } }), SET).counted, 3);
  assert.equal(mcpThinVerdict(rows({}, { s2: { runs: 4 } }), SET).counted, 2);
  assert.equal(mcpThinVerdict(rows({}, { s2: { called: 2 } }), SET).counted, 2);
  assert.equal(mcpThinVerdict(rows({ cost: 0.1 }), SET).failed, "saving");
  assert.equal(mcpThinVerdict(cell("s2", FULL), SET), null);
  const md = report(rows(), { model: "m", spent: 1, budget: 9 });
  assert.match(md, /## Ticket 107 MCP thin verdict/);
  assert.match(md, /- Pass rate: mcp-thin keeps it: \*\*yes\*\*/);
  assert.ok(!/## Ticket 107 verdict|## Ticket 107 MCP verdict/.test(md));
  assert.match(md, /## MCP arm: server calls[\s\S]*\| s2 \| sonnet-skills-mcp-thin \| 1 \|/);
});

test("no new npm dependency: the bench server and the bench library import only node built-ins or bench files", () => {
  for (const f of ["mcp-skills.mjs", "lib.mjs", "hide-concept-skills.mjs", "strip-concept-skills.mjs"]) {
    const src = readFileSync(join(here, f), "utf8");
    const specs = [...src.matchAll(/^(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gm)].map((m) => m[1]);
    for (const s of specs) assert.ok(s.startsWith("node:") || s.startsWith("./"), `${f} imports ${s}`);
  }
  assert.equal(existsSync(join(here, "package.json")), false, "the bench has no package.json of its own");
});
