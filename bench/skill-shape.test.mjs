// node --test bench/skill-shape.test.mjs : the skills-hidden and skills-thin arms (ticket 104).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ARMS,
  MODEL_ARMS,
  SHAPE_ARMS,
  THIN_MARKER,
  THINNED_SKILLS,
  baseArm,
  modelFor,
  parseStream,
  planRuns,
  report,
  selectCases,
  setupArm,
  shapeSection,
  shapeVerdict,
  validity,
} from "./lib.mjs";
import { SETTINGS_LOCAL, conceptNames, hideConceptSkills } from "./hide-concept-skills.mjs";
import {
  MARKER_FILE,
  THIN_DIR,
  applyThinSkills,
  missingSections,
  relink,
  sectionsOf,
  thinCopies,
  thinProblems,
} from "./thin-concept-skills.mjs";
import { resolveMaestroDir } from "./maestro-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const PIN = "3814a30";

const temp = (t) => {
  const d = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "bench-shape-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const read = (root, path) => readFileSync(join(root, path), "utf8");
const skillMd = (name, { concept = true, body = "# x\n" } = {}) =>
  `---\nname: ${name}\ndescription: "d"\n${concept ? "metadata:\n  type: concept-skill\n" : ""}---\n\n${body}`;

const J = (...evs) => evs.map((e) => JSON.stringify(e)).join("\n") + "\n";
const init = (skills = [], slash_commands = []) => ({
  type: "system",
  subtype: "init",
  plugins: [],
  skills,
  slash_commands,
  agents: [],
});
const use = (id, name, input) => ({
  type: "assistant",
  message: { id: `m${id}`, content: [{ type: "tool_use", id, name, input }] },
});
const res = (id, is_error = false) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content: "out", is_error }] },
});
const done = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.1, result: "a" };

test("shape arms: listed, on Haiku, each with its own base arm and setup", () => {
  assert.deepEqual(Object.keys(SHAPE_ARMS), ["skills-full", "skills-thin", "skills-hidden"]);
  for (const a of Object.keys(SHAPE_ARMS)) {
    assert.ok(ARMS.includes(a), a);
    assert.ok(!(a in MODEL_ARMS), a);
    assert.equal(modelFor(a, "claude-opus-5-5"), "claude-haiku-5-5");
  }
  assert.deepEqual(Object.keys(SHAPE_ARMS).map(baseArm), ["skills", "thin", "hidden"]);
  assert.deepEqual(Object.keys(SHAPE_ARMS).map(setupArm), ["nograph", "thin", "hidden"]);
});

test("set 104: three cases, each with a skills list that covers a thinned skill, 72 runs at n=8", () => {
  const all = JSON.parse(read(here, "cases.json")).cases;
  const set = selectCases(all, { set: "104" });
  assert.deepEqual(set.map((c) => c.id).sort(), [
    "d2-scribe-spawn-cap",
    "s2-concept-uninstall-purge",
    "t3-test-session-sweep",
  ]);
  for (const c of set) {
    assert.ok(
      c.skills.some((s) => THINNED_SKILLS.includes(s)),
      `${c.id}: ${c.skills.join(", ")}`
    );
    assert.match(c.setup, /\{ARM\}/, c.id);
    assert.ok(c.setup.includes(PIN), c.id);
  }
  assert.equal(planRuns(set, { arms: Object.keys(SHAPE_ARMS), graphCases: [], runs: 8 }).length, 72);
});

test("planRuns: the shape arms rotate by run and case, so no arm always pays the cold cache write", () => {
  const cases = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const arms = Object.keys(SHAPE_ARMS);
  const plan = planRuns(cases, { arms, runs: 8 });
  const order = (id, n) => plan.filter((p) => p.case === id && p.run === n).map((p) => p.arm.slice("skills-".length));
  assert.deepEqual(order("a", 1), ["full", "thin", "hidden"]);
  assert.deepEqual(order("b", 1), ["thin", "hidden", "full"]);
  assert.deepEqual(order("c", 1), ["hidden", "full", "thin"]);
  assert.deepEqual(order("a", 2), ["thin", "hidden", "full"]);
  const firsts = plan.filter((_, i) => i % 3 === 0).map((p) => p.arm);
  for (const arm of arms) {
    assert.equal(firsts.filter((a) => a === arm).length, 8, `${arm} first in 8 of 24 slots`);
    for (const c of cases) assert.equal(plan.filter((p) => p.arm === arm && p.case === c.id).length, 8);
  }
  const two = planRuns(cases.slice(0, 1), { arms: ["skills-full", "skills-thin"], runs: 2 });
  assert.deepEqual(
    two.map((p) => p.arm),
    ["skills-full", "skills-thin", "skills-thin", "skills-full"]
  );
  const mixed = planRuns(cases.slice(0, 2), { arms: ["nograph", "skills-full", "skills-thin"], runs: 1 });
  assert.deepEqual(
    mixed.map((p) => p.arm),
    ["nograph", "skills-full", "skills-thin", "nograph", "skills-thin", "skills-full"],
    "other arms keep their place"
  );
});

// --- hidden ---

const hiddenFixture = (t) => {
  const ws = temp(t);
  put(ws, ".claude/skills/task-queue/SKILL.md", skillMd("task-queue"));
  put(ws, ".claude/skills/task-queue/sub-concepts/epics.md", "epics\n");
  put(ws, ".claude/skills/land/SKILL.md", skillMd("land", { concept: false }));
  put(ws, "apps/x/.claude/skills/log-view/SKILL.md", skillMd("log-view"));
  return ws;
};

test("hide: every concept skill is turned off, every skill file stays byte-identical", (t) => {
  const ws = hiddenFixture(t);
  put(ws, SETTINGS_LOCAL, JSON.stringify({ env: { A: "1" }, skillOverrides: { other: "off" } }));
  const files = [
    ".claude/skills/task-queue/SKILL.md",
    ".claude/skills/task-queue/sub-concepts/epics.md",
    ".claude/skills/land/SKILL.md",
    "apps/x/.claude/skills/log-view/SKILL.md",
  ];
  const before = files.map((f) => read(ws, f));
  const r = hideConceptSkills(ws);
  assert.deepEqual(
    files.map((f) => read(ws, f)),
    before
  );
  assert.deepEqual(r.hidden.map((s) => s.name).sort(), ["log-view", "task-queue"]);
  assert.deepEqual(
    r.kept.map((s) => s.name),
    ["land"]
  );
  const settings = JSON.parse(read(ws, SETTINGS_LOCAL));
  assert.deepEqual(settings.env, { A: "1" });
  assert.deepEqual(settings.skillOverrides, {
    other: "off",
    "task-queue": "off",
    "log-view": "off",
    "apps/x:log-view": "off",
  });
  assert.deepEqual(conceptNames(ws).sort(), ["apps/x:log-view", "log-view", "task-queue"]);
});

test("hide CLI: exit 2 on no directory or a git work tree, 1 with no concept skill, 0 otherwise", (t) => {
  const script = join(here, "hide-concept-skills.mjs");
  const run = (...a) => spawnSync("node", [script, ...a], { encoding: "utf8" });
  assert.equal(run().status, 2);
  assert.equal(run(join(temp(t), "missing")).status, 2);
  const none = temp(t);
  assert.equal(run(none).status, 1);
  assert.ok(!existsSync(join(none, SETTINGS_LOCAL)));
  const inside = run(repo);
  assert.equal(inside.status, 2);
  assert.match(inside.stderr, /git work tree/);
  const ws = hiddenFixture(t);
  assert.equal(run(ws).status, 0);
  assert.ok(existsSync(join(ws, SETTINGS_LOCAL)));
});

test("validity, hidden arm: a listed concept skill or a successful Skill load invalidates", () => {
  const check = (...evs) => {
    const m = parseStream(J(...evs, done));
    m.conceptSkills = ["task-queue", "log-view"];
    return validity("skills-hidden", m, ["task-queue"]);
  };
  assert.deepEqual(check(init(["land"])), []);
  assert.ok(check(init(["task-queue"])).some((p) => /hidden arm.*task-queue/.test(p)));
  assert.ok(check(init([], ["log-view"])).some((p) => /hidden arm.*log-view/.test(p)));
  const load = use("1", "Skill", { skill: "task-queue" });
  assert.ok(check(init(), load, res("1")).some((p) => /Skill tool loaded.*task-queue/.test(p)));
  // A refused call is the hiding working; reading the file is what the arm allows.
  assert.deepEqual(check(init(), load, res("1", true)), []);
  const file = use("2", "Read", { file_path: "/w/.claude/skills/task-queue/SKILL.md" });
  assert.deepEqual(check(init(), file, res("2")), []);
});

// --- thin ---

test("validity, thin arm: the marker must be listed there and nowhere else", () => {
  const skills = ["task-queue"];
  const full = parseStream(J(init(skills), done));
  const thin = parseStream(J(init(skills, [THIN_MARKER]), done));
  assert.deepEqual(validity("skills-full", full, skills), []);
  assert.deepEqual(validity("skills-thin", thin, skills), []);
  assert.ok(validity("skills-thin", full, skills).some((p) => /full skills/.test(p)));
  assert.ok(validity("skills-full", thin, skills).some((p) => /outside the thin arm/.test(p)));
});

test("parseStream: skillLoads keeps successful Skill calls, skillFiles the skill files opened", () => {
  const m = parseStream(
    J(
      init(),
      use("1", "Skill", { skill: "/installing-maestro" }),
      res("1"),
      use("2", "Skill", { skill: "task-queue" }),
      res("2", true),
      use("3", "Read", { file_path: "/w/.claude/skills/installing-maestro/sub-concepts/traps.md" }),
      res("3"),
      use("4", "Bash", { command: "cat .claude/skills/task-queue/SKILL.md .claude/skills/task-queue/SKILL.md" }),
      res("4"),
      use("5", "Grep", { path: ".claude/skills/updating-maestro/SKILL.md", pattern: "x" }),
      res("5"),
      use("6", "Read", { file_path: "/w/.claude/skills/no-such/SKILL.md" }),
      res("6", true),
      done
    )
  );
  assert.deepEqual(m.skillCalls, ["installing-maestro", "task-queue"]);
  assert.deepEqual(m.skillLoads, ["installing-maestro"]);
  assert.deepEqual(m.skillFiles, [
    "installing-maestro/sub-concepts/traps.md",
    "task-queue/SKILL.md",
    "updating-maestro/SKILL.md",
  ]);
});

const ORIGINAL = skillMd("demo", {
  body: "# Demo\n\nintro\n\n## One\n\n```sh\n## not a heading\n```\n\n## Two\n\ntwo\n",
});
const thinFixture = (t, files) => {
  const ws = temp(t);
  const dir = temp(t);
  put(ws, ".claude/skills/demo/SKILL.md", ORIGINAL);
  for (const [p, text] of Object.entries(files)) put(dir, `demo/${p}`, text);
  return { ws, dir };
};
const MAP = skillMd("demo", { body: "# Demo\n\nintro\n\n## Map\n\nsee sub-concepts/a.md\n" });
const MOVED = "## One\n\n```sh\n## not a heading\n```\n\n## Two\n\ntwo\n";

test("sectionsOf: preamble and each ## section, a heading inside a code fence does not split", () => {
  assert.deepEqual(sectionsOf(ORIGINAL), [
    "# Demo\n\nintro",
    "## One\n\n```sh\n## not a heading\n```",
    "## Two\n\ntwo",
  ]);
  assert.deepEqual(missingSections(ORIGINAL, { "SKILL.md": MAP, "sub-concepts/a.md": MOVED }), []);
  assert.deepEqual(missingSections(ORIGINAL, { "SKILL.md": MAP }).length, 2);
});

test("missingSections: a moved section may differ only by the relinked targets", () => {
  const section = "## L\n\n[a](sub-concepts/a.md) [b](../../../apps/b.md) `../c` (sub-concepts/d.md)";
  const moved = "## L\n\n[a](a.md) [b](../../../../apps/b.md) `../c` (sub-concepts/d.md)";
  assert.equal(relink(section), moved);
  const original = skillMd("demo", { body: section });
  const lost = (files) => missingSections(original, files).length;
  assert.equal(lost({ "sub-concepts/x.md": moved }), 0);
  assert.equal(lost({ "sub-concepts/x.md": section }), 1, "links left broken in a moved file");
  assert.equal(lost({ "sub-concepts/x.md": moved.replace("`../c`", "`../../c`") }), 1, "other text changed");
  assert.equal(lost({ "SKILL.md": section }), 0);
  assert.equal(lost({ "SKILL.md": moved }), 1, "SKILL.md keeps its own targets");
});

test("applyThinSkills: writes the copy and the marker; thinProblems sees a change or a missing marker", (t) => {
  const { ws, dir } = thinFixture(t, { "SKILL.md": MAP, "sub-concepts/a.md": MOVED });
  assert.ok(thinProblems(ws, dir).length, "untouched workspace is not the thin arm");
  assert.deepEqual(
    applyThinSkills(ws, dir).map((s) => s.name),
    ["demo"]
  );
  assert.equal(read(ws, ".claude/skills/demo/SKILL.md"), MAP);
  assert.equal(read(ws, ".claude/skills/demo/sub-concepts/a.md"), MOVED);
  assert.match(read(ws, MARKER_FILE), /disable-model-invocation: true/);
  assert.deepEqual(thinProblems(ws, dir), []);
  rmSync(join(ws, MARKER_FILE));
  put(ws, ".claude/skills/demo/SKILL.md", ORIGINAL);
  const problems = thinProblems(ws, dir);
  assert.ok(problems.some((p) => /demo\/SKILL\.md/.test(p)));
  assert.ok(problems.some((p) => /is missing/.test(p)));
});

test("applyThinSkills refuses a copy that loses text, changes the frontmatter or overwrites a file", (t) => {
  const refuses = (files, pattern, prepare) => {
    const { ws, dir } = thinFixture(t, files);
    prepare?.(ws);
    assert.throws(() => applyThinSkills(ws, dir), pattern);
    assert.equal(read(ws, ".claude/skills/demo/SKILL.md"), ORIGINAL, "nothing written");
    assert.ok(!existsSync(join(ws, MARKER_FILE)));
  };
  refuses({ "SKILL.md": MAP, "sub-concepts/a.md": "## One\n" }, /in no thin file/);
  refuses({ "SKILL.md": MAP.replace('"d"', '"e"'), "sub-concepts/a.md": MOVED }, /frontmatter/);
  refuses({ "SKILL.md": MAP, "sub-concepts/a.md": MOVED }, /overwrite/, (ws) =>
    put(ws, ".claude/skills/demo/sub-concepts/a.md", "mine\n")
  );
});

test("stored copies: the three thinned skills, each SKILL.md at most 3000 tokens with its links present", () => {
  const copies = thinCopies();
  assert.deepEqual(
    copies.map((c) => c.name),
    [...THINNED_SKILLS].sort()
  );
  for (const c of copies) {
    const md = c.files["SKILL.md"];
    assert.ok(md.length / 4 <= 3000, `${c.name}: ${md.length / 4} tokens`);
    assert.match(md, /type: concept-skill/);
    for (const p of Object.keys(c.files).filter((p) => p !== "SKILL.md")) assert.ok(md.includes(p), `${c.name}: ${p}`);
  }
});

// --- against the pinned maestro tree (read only: git show and git archive) ---

const maestro = (() => {
  try {
    const dir = resolveMaestroDir();
    return spawnSync("git", ["-C", dir, "cat-file", "-e", `${PIN}^{commit}`]).status === 0 ? dir : null;
  } catch {
    return null;
  }
})();
const skip = maestro ? false : `no maestro checkout holding ${PIN}`;
const show = (path) => {
  const r = spawnSync("git", ["-C", maestro, "show", `${PIN}:${path}`], { encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

test("stored copies keep every section of the pinned SKILL.md verbatim; all were over 3000 tokens", { skip }, () => {
  for (const c of thinCopies()) {
    const original = show(`.claude/skills/${c.name}/SKILL.md`);
    assert.ok(original.length / 4 > 3000, c.name);
    assert.deepEqual(missingSections(original, c.files), [], c.name);
  }
});

test("stored copies: every relative link resolves to a thin file or a file in the pinned tree", { skip }, () => {
  const pinned = new Set(
    spawnSync("git", ["-C", maestro, "ls-tree", "-r", "--name-only", PIN], { encoding: "utf8", maxBuffer: 1 << 26 })
      .stdout.trim()
      .split("\n")
  );
  let links = 0;
  for (const c of thinCopies()) {
    const root = `.claude/skills/${c.name}`;
    for (const [path, text] of Object.entries(c.files))
      for (const [, target] of text.matchAll(/\]\(([^)\s#]+)[^)]*\)/g)) {
        if (/^[a-z]+:/i.test(target)) continue;
        const to = posix.join(root, posix.dirname(path), target);
        const thin = to.startsWith(`${root}/`) && to.slice(root.length + 1) in c.files;
        assert.ok(thin || pinned.has(to), `${c.name}/${path}: ${target}`);
        links++;
      }
  }
  assert.ok(links > 40, String(links));
});

const setup = (t, arm) => {
  const ws = temp(t);
  const r = spawnSync("bash", [join(here, "maestro-setup.sh"), repo, maestro, PIN, arm], {
    cwd: ws,
    encoding: "utf8",
    timeout: 180000,
  });
  assert.equal(r.status, 0, r.stderr);
  return ws;
};
const MD = (name) => `.claude/skills/${name}/SKILL.md`;

test("maestro-setup.sh thin: the workspace holds the stored copies and the marker", { skip }, (t) => {
  const ws = setup(t, "thin");
  assert.deepEqual(thinProblems(ws), []);
  assert.ok(!existsSync(join(ws, "scribe-output")));
  assert.ok(!existsSync(join(ws, SETTINGS_LOCAL)));
  assert.equal(read(ws, MD("task-queue")), show(MD("task-queue")), "a skill with no thin copy is untouched");
});

test("maestro-setup.sh hidden: every concept skill off, its files as in the pinned tree", { skip }, (t) => {
  const ws = setup(t, "hidden");
  const off = JSON.parse(read(ws, SETTINGS_LOCAL)).skillOverrides;
  for (const name of [...THINNED_SKILLS, "task-queue"]) {
    assert.equal(off[name], "off", name);
    assert.equal(read(ws, MD(name)), show(MD(name)), name);
  }
  for (const name of conceptNames(ws)) assert.equal(off[name], "off", name);
  assert.ok(readdirSync(join(ws, ".claude/skills/task-queue/sub-concepts")).length);
  assert.ok(!existsSync(join(ws, MARKER_FILE)));
});

// --- report ---

const row = (arm, run, extra = {}, status = "valid") => ({
  case: "s2",
  arm,
  run,
  status,
  problems: [],
  sc: { hits: 3, of: 4 },
  m: { ...parseStream(J(init(), done)), ...extra },
});

test("report: the skill files column and the per-shape section over valid runs only", () => {
  const rows = [
    row("skills-full", 1, { skillLoads: ["installing-maestro"] }),
    row("skills-thin", 1, { skillFiles: ["installing-maestro/sub-concepts/traps.md"] }),
    row("skills-thin", 2, { cost: 9 }, "invalid"),
    row("skills-hidden", 1),
  ];
  const md = report(rows, { model: "m", spent: 0.3, budget: 4 });
  assert.match(md, /skills loaded \| skill files read \| score \|/);
  assert.match(md, /\| installing-maestro\/sub-concepts\/traps\.md \| 3\/4 \|/);
  const section = shapeSection(rows).join("\n");
  assert.match(section, /\| s2 \| skills-full \| 1 \| 0\.1000 \|[^\n]*\| 3\/4 \| 24\.00 \/ 32 \| 1\/1 \|/);
  assert.match(section, /\| s2 \| skills-thin \| 1 \| 0\.1000 \|[^\n]*\| 1\/1 \|/);
  assert.match(section, /\| s2 \| skills-hidden \| 1 \|[^\n]*\| 0\/1 \|/);
  assert.match(section, /Verdict: inconclusive\*\* \(0 case\(s\) counted/);
  assert.deepEqual(shapeSection([row("nograph", 1)]), []);
  assert.equal(shapeVerdict([row("nograph", 1)]), null);
});

// --- the decision rule ---

const POINTS = { s2: 9, d2: 8, t3: 6 }; // per run; 72, 64 and 48 over 8 runs

// One cell: `runs` valid runs, `lost` points missing in all of them together, the first `opened` of
// which opened a thinned skill; `invalid` adds runs that must not count.
const cell = (id, arm, { runs = 8, lost = 0, opened = runs, cost = 0.1, cacheCreate = 1000, invalid = 0 } = {}) =>
  Array.from({ length: runs + invalid }, (_, i) => ({
    case: id,
    arm,
    run: i + 1,
    status: i < runs ? "valid" : "invalid",
    problems: [],
    sc: { hits: POINTS[id] - (Math.floor(lost / runs) + (i < lost % runs ? 1 : 0)), of: POINTS[id] },
    m: {
      ...parseStream(J(init(), done)),
      cost,
      cacheCreate,
      skillLoads: i < opened ? ["installing-maestro"] : [],
    },
  }));

// The full plan: `change[case][arm]` overrides one cell; `thin` and `hidden` override all of an arm's.
const plan = ({ change = {}, thin = { cost: 0.08 }, hidden = {} } = {}) =>
  Object.keys(POINTS).flatMap((id) =>
    Object.entries({ "skills-full": {}, "skills-thin": thin, "skills-hidden": hidden }).flatMap(([arm, o]) =>
      cell(id, arm, { ...o, ...change[id]?.[arm] })
    )
  );
const lose = (byCase) =>
  Object.fromEntries(Object.entries(byCase).map(([id, lost]) => [id, { "skills-thin": { lost, cost: 0.08 } }]));

test("shapeVerdict pass: all three cases, margin 9 of 184, cheaper thin arm is worth building", () => {
  const v = shapeVerdict(plan({ change: lose({ s2: 5, d2: 4 }) }));
  assert.equal(v.counted, 3);
  assert.equal(v.max, 184);
  assert.equal(v.margin, 9);
  assert.deepEqual(Object.values(v.caseMargin), [9, 8, 6]);
  assert.equal(v.points["skills-full"], 184);
  assert.equal(v.points["skills-thin"], 175, "exactly at the margin passes");
  assert.ok(Math.abs(v.costRatio - 0.8) < 1e-9);
  assert.equal(v.keeps, true);
  assert.equal(v.verdict, "worth building");
  assert.equal(v.failed, null);
});

test("shapeVerdict fail: one point over the set margin, or one case over its own margin", () => {
  const over = shapeVerdict(plan({ change: lose({ s2: 5, d2: 5 }) }));
  assert.equal(over.keeps, false);
  assert.deepEqual(over.failedCases, []);
  assert.equal(over.verdict, "not worth building");
  assert.equal(over.failed, "pass rate");
  const oneCase = shapeVerdict(plan({ change: lose({ t3: 7 }) }));
  assert.equal(oneCase.points["skills-full"] - oneCase.points["skills-thin"], 7);
  assert.deepEqual(oneCase.failedCases, ["t3"]);
  assert.equal(oneCase.keeps, false);
});

test("shapeVerdict saving: cost at most 0.85x, or cache create at most 0.80x with cost not above", () => {
  const of = (thin) => shapeVerdict(plan({ thin }));
  assert.equal(of({ cost: 0.085 }).verdict, "worth building");
  assert.equal(of({ cost: 0.086 }).failed, "saving");
  assert.equal(of({ cost: 0.1, cacheCreate: 800 }).verdict, "worth building");
  assert.equal(of({ cost: 0.101, cacheCreate: 800 }).failed, "saving");
  assert.equal(of({ cost: 0.09, cacheCreate: 801 }).failed, "saving");
});

test("shapeVerdict excluded case: too few valid runs leaves it out of every total", () => {
  const rows = plan({ change: { ...lose({ s2: 5, d2: 5 }), t3: { "skills-thin": { runs: 5, invalid: 3 } } } });
  const v = shapeVerdict(rows);
  assert.match(v.cases.find((c) => c.case === "t3").why, /fewer than 6 valid runs in skills-thin/);
  assert.equal(v.counted, 2);
  assert.equal(v.max, 136);
  assert.equal(v.margin, 6);
  assert.equal(v.points["skills-full"], 136);
  assert.equal(v.points["skills-thin"], 126);
  assert.ok(Math.abs(v.cost["skills-full"] - 0.2) < 1e-9);
  assert.equal(v.keeps, false, "a 10-point drop over two cases");
});

test("shapeVerdict excluded case: fewer than half of the control runs opened a thinned skill", () => {
  const at = (opened) => shapeVerdict(plan({ change: { d2: { "skills-full": { opened } } } }));
  assert.equal(at(4).counted, 3, "exactly half counts");
  const v = at(3);
  assert.equal(v.counted, 2);
  assert.match(v.cases.find((c) => c.case === "d2").why, /3 of 8 skills-full runs/);
  assert.match(shapeSection(plan({ change: { d2: { "skills-full": { opened: 0 } } } })).join("\n"), /\| d2 \| no: /);
});

test("shapeVerdict inconclusive: fewer than 2 cases counted, as in a 1-run pilot", () => {
  const two = { d2: { "skills-full": { opened: 0 } }, t3: { "skills-full": { runs: 5, opened: 5 } } };
  const v = shapeVerdict(plan({ change: two }));
  assert.equal(v.counted, 1);
  assert.equal(v.verdict, "inconclusive");
  assert.equal(v.keeps, null);
  assert.match(shapeSection(plan({ change: two })).join("\n"), /Verdict: inconclusive\*\* \(1 case/);
  const pilot = Object.keys(POINTS).flatMap((id) =>
    ["skills-full", "skills-thin", "skills-hidden"].flatMap((arm) => cell(id, arm, { runs: 1 }))
  );
  assert.equal(shapeVerdict(pilot).verdict, "inconclusive");
});

test("shapeVerdict: cost and cache create are per-cell medians, so cold cache writes do not decide", () => {
  // The control pays three cold writes in every cell; a mean would call the equal thin arm cheaper.
  const cold = (rows, arm) =>
    rows.map((r) => (r.arm === arm && r.run <= 3 ? { ...r, m: { ...r.m, cost: 1, cacheCreate: 90000 } } : r));
  const v = shapeVerdict(cold(plan({ thin: { cost: 0.1 } }), "skills-full"));
  assert.deepEqual(v.cases[0].cost["skills-full"], 0.1);
  assert.deepEqual(v.cases[0].cacheCreate["skills-full"], 1000);
  assert.ok(Math.abs(v.costRatio - 1) < 1e-9);
  assert.ok(Math.abs(v.cacheRatio - 1) < 1e-9);
  assert.equal(v.failed, "saving");
  // Even count: the mean of the two middle values; invalid rows are not in the median.
  const rows = plan().map((r) => (r.arm === "skills-full" ? { ...r, m: { ...r.m, cost: r.run / 100 } } : r));
  const extra = cell("s2", "skills-full", { runs: 0, invalid: 3, cost: 9 });
  assert.ok(Math.abs(shapeVerdict([...rows, ...extra]).cases[0].cost["skills-full"] - 0.045) < 1e-9);
  assert.match(shapeSection(rows).join("\n"), /\| s2 \| skills-full \| 8 \| 0\.0450 \| 1000 \|/);
});

test("shapeVerdict: points are per-run means scaled to 8 runs, unequal valid counts compare evenly", () => {
  const v = shapeVerdict(plan({ change: { s2: { "skills-thin": { runs: 6, cost: 0.08 } } } }));
  assert.equal(v.cases[0].points["skills-thin"], 72);
  assert.equal(v.cases[0].runs["skills-thin"], 6);
  assert.ok(Math.abs(v.costRatio - 0.8) < 1e-9, "cost is per run, not a sum over runs");
});

test("shapeVerdict: skills-hidden is judged by both margins, and only with enough runs", () => {
  assert.equal(shapeVerdict(plan()).hiddenWithin, true);
  assert.equal(shapeVerdict(plan({ hidden: { lost: 8 } })).hiddenWithin, false);
  const short = shapeVerdict(plan({ hidden: { runs: 5 } }));
  assert.equal(short.hiddenWithin, null);
  assert.equal(short.verdict, "worth building", "the reference arm decides nothing");
});

test("report: the verdict is printed with its inputs", () => {
  const md = report(plan(), { model: "m", spent: 1, budget: 4 });
  assert.match(md, /## Ticket 104 verdict/);
  assert.match(md, /\| all counted \| 3 cases \| 184 \| 184 \| 184 \| 184 \| 0 \| 9 \|/);
  assert.match(md, /ratio 0\.800 \(limit 0\.85\)/);
  assert.match(md, /\*\*Verdict: worth building\*\*\./);
});
