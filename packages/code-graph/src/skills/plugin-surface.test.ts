import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../plugin");

/** Characters of name + description every session pays for, summed over what the model can start. */
const LISTING_BUDGET = 1_800;
const UPDATE_SKILL_MAX_BYTES = 21_000;

type Entry = { name: string; description: string; userOnly: boolean };

function frontmatter(file: string): Map<string, string> {
  const block = /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(file, "utf8"))?.[1] ?? "";
  const fields = new Map<string, string>();
  for (const line of block.split("\n")) {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.replace(/^"(.*)"$/, "$1"));
  }
  return fields;
}

function markdownIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(dir, f));
}

/** Every file under `dir`, recursively (not only Markdown). */
function filesUnder(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => path.join(dir, f))
    .filter((f) => fs.statSync(f).isFile());
}

function entriesOf(root: string): Entry[] {
  const skills = path.join(root, "skills");
  const files = fs
    .readdirSync(skills)
    .map((d) => path.join(skills, d, "SKILL.md"))
    .filter((f) => fs.existsSync(f))
    .map((file) => ({ file, name: path.basename(path.dirname(file)) }));
  for (const file of markdownIn(path.join(root, "commands"))) files.push({ file, name: path.basename(file, ".md") });
  return files.map(({ file, name }) => {
    const fm = frontmatter(file);
    return {
      name: fm.get("name") ?? name,
      description: fm.get("description") ?? "",
      userOnly: fm.get("disable-model-invocation") === "true",
    };
  });
}

/** CLI subcommands and other hyphenated words that follow "run" and are not skills. */
const NOT_SKILLS = new Set(["refresh-skills", "delete-concept", "agents-set"]);

const VERB =
  "(?:re-?run|run|runs|invoke|load|use|offer|call|start|route to|routes to|hand off to|hand it to|goes to|point at|points at)";
const NAME = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";

/** What in `text` tells Claude to run a plugin skill that does not exist or that only the user can start. */
function badReferences(text: string, entries: Entry[], agents: string[] = []): string[] {
  const flat = text.replace(/\*\*/g, "").replace(/\s+/g, " ");
  const byName = new Map(entries.map((e) => [e.name, e]));
  const problems = new Set<string>();
  const check = (name: string, at: number, mustExist: boolean) => {
    const entry = byName.get(name);
    if (!entry) {
      if (mustExist && !agents.includes(name)) problems.add(`${name}: no such plugin skill`);
      return;
    }
    // Same sentence, just before the name: "tell the user to run `x`", "the user-run `x` skill".
    const lead = flat
      .slice(Math.max(0, at - 90), at)
      .split(/[.;] /)
      .at(-1)!;
    if (entry.userOnly && !/\buser\b/i.test(lead)) problems.add(`${name}: only the user can start it`);
  };

  const word = (re: string) => new RegExp(re, "gi");
  for (const m of flat.matchAll(word(`(?<![\\w@/-])\`?/?code-graph:(${NAME})`))) {
    // The bare namespace also names agents; a mention in prose is only checked for existence.
    if (!byName.has(m[1]!) && !agents.includes(m[1]!)) problems.add(`${m[1]}: no such plugin skill`);
  }
  // "point at `x` step 7" names a passage of x to follow, not x to start.
  const started = `\\b${VERB} (?:the |its |a )?\`(/?)(?:code-graph:)?(${NAME})(?: [^\`]*)?\`(?! step \\d)`;
  for (const m of flat.matchAll(word(started))) {
    const [whole, slash, name] = m as unknown as [string, string, string];
    // `/reload-plugins` is Claude Code's own; `extract` or `apply x` is a CLI command.
    const bareKebab = !slash && name.includes("-") && whole.endsWith(`${name}\``);
    check(name, m.index, bareKebab && !NOT_SKILLS.has(name));
  }
  for (const m of flat.matchAll(word(`\`/?(?:code-graph:)?(${NAME})\` (?:sub-?)?skill(?!s? (?:file|block))\\b`))) {
    check(m[1]!, m.index, true);
  }
  return [...problems];
}

function agentsOf(root: string): string[] {
  return markdownIn(path.join(root, "agents")).map((f) => path.basename(f, ".md"));
}

function badReferencesIn(root: string): string[] {
  const entries = entriesOf(root);
  const agents = agentsOf(root);
  return ["skills", "commands", "agents"]
    .flatMap((d) => markdownIn(path.join(root, d)))
    .flatMap((file) =>
      badReferences(fs.readFileSync(file, "utf8"), entries, agents).map((p) => `${path.relative(root, file)}: ${p}`)
    );
}

const read = (rel: string) => fs.readFileSync(path.join(PLUGIN, rel), "utf8");

/** Name + description characters of every entry the model can start (user-only entries are not listed). */
function listingCharacters(entries: Entry[]): { total: number; sizes: { name: string; chars: number }[] } {
  const sizes = entries
    .filter((e) => !e.userOnly)
    .map((e) => ({ name: e.name, chars: e.name.length + e.description.length }));
  return { total: sizes.reduce((n, s) => n + s.chars, 0), sizes };
}

describe("the plugin's always-on listing", () => {
  it(`name + description of everything the model can start stays within ${LISTING_BUDGET} characters`, () => {
    const all = entriesOf(PLUGIN);
    for (const e of all.filter((x) => !x.userOnly)) assert.ok(e.description, `${e.name} has a description`);
    const { total, sizes } = listingCharacters(all);
    assert.ok(
      total <= LISTING_BUDGET,
      `the listing is ${total} characters: ${sizes.map((s) => `${s.name} ${s.chars}`).join(", ")}`
    );
  });

  it("the budget check fails above the budget, skips user-only entries, and passes exactly at it (in-test samples)", () => {
    const over: Entry[] = [{ name: "big", description: "x".repeat(LISTING_BUDGET), userOnly: false }];
    assert.ok(listingCharacters(over).total > LISTING_BUDGET, "a listing over the budget is caught");
    const userOnly: Entry[] = [{ name: "graph", description: "x".repeat(LISTING_BUDGET), userOnly: true }];
    assert.equal(listingCharacters(userOnly).total, 0, "a user-only entry is not counted");
    const atLimit: Entry[] = [{ name: "a", description: "x".repeat(LISTING_BUDGET - 1), userOnly: false }];
    assert.equal(listingCharacters(atLimit).total, LISTING_BUDGET, "exactly at the budget passes");
  });

  it("an unquoted description with a colon and a space would be invalid YAML", () => {
    for (const file of [...markdownIn(path.join(PLUGIN, "skills")), ...markdownIn(path.join(PLUGIN, "commands"))]) {
      const line = /^---\n[\s\S]*?^(description: .*)$/m.exec(fs.readFileSync(file, "utf8"))?.[1];
      if (line && !line.startsWith('description: "')) assert.doesNotMatch(line.slice(13), /: /, file);
    }
  });
});

describe("skill references in the plugin", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-surface-"));
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("no skill, reference file, command or agent tells Claude to run a missing or user-only skill", () => {
    assert.deepEqual(badReferencesIn(PLUGIN), []);
  });

  it("nothing under plugin/ names the two removed skills (in-test sample first)", () => {
    const removed = /\b(?:load|explore)-concept-skills\b/;
    assert.match("Run `load-concept-skills` first.", removed);
    const hits = filesUnder(PLUGIN).filter((f) => removed.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(
      hits.map((f) => path.relative(PLUGIN, f)),
      []
    );
  });

  const entries: Entry[] = [
    { name: "alpha-flow", description: "", userOnly: false },
    { name: "beta-flow", description: "", userOnly: true },
    { name: "solo", description: "", userOnly: false },
    { name: "chart", description: "", userOnly: true },
  ];

  for (const [text, name] of [
    ["Run the `gone-flow` skill.", "gone-flow"],
    ["Run the\n`gone-flow`\nskill.", "gone-flow"],
    ["Then run `gone-flow` for it.", "gone-flow"],
    ["**RUN** `gone-flow`.", "gone-flow"],
    ["Tell the user to run `gone-flow`.", "gone-flow"],
    ["See the `gone` skill.", "gone"],
    ["Hand it to code-graph:gone-flow.", "gone-flow"],
    ["Run the `beta-flow` skill.", "beta-flow"],
    ["The user agreed. Run `beta-flow`.", "beta-flow"],
    ["Run `/chart impact X` first.", "chart"],
    ["Invoke `/code-graph:beta-flow` now.", "beta-flow"],
  ] as const) {
    it(`reports: ${JSON.stringify(text)}`, () => {
      const found = badReferences(text, entries);
      assert.equal(found.length, 1, found.join("; "));
      assert.ok(found[0]!.startsWith(`${name}: `), found[0]);
    });
  }

  for (const text of [
    "Run the `alpha-flow` skill, then the `solo` skill.",
    "Tell the user to run `/beta-flow`.",
    "The user-run `beta-flow` skill answered it.",
    "Run `extract`, then `cg refresh-skills --hook`, or run `/reload-plugins`.",
    "Point at `beta-flow` step 7 (the user's own shell).",
    "As `beta-flow` step 2 does;`some-package` is loaded.",
  ]) {
    it(`accepts: ${JSON.stringify(text)}`, () => assert.deepEqual(badReferences(text, entries), []));
  }

  it("scans nested reference files of a plugin tree", () => {
    const refs = path.join(tmp, "skills", "alpha-flow", "references");
    fs.mkdirSync(refs, { recursive: true });
    fs.writeFileSync(path.join(tmp, "skills", "alpha-flow", "SKILL.md"), "---\nname: alpha-flow\n---\nHi.\n");
    fs.writeFileSync(path.join(refs, "more.md"), "Run the `gone-flow` skill.\n");
    assert.deepEqual(badReferencesIn(tmp), [
      `${path.join("skills", "alpha-flow", "references", "more.md")}: gone-flow: no such plugin skill`,
    ]);
  });
});

describe("files a skill Reads (Claude Code expands nothing in them)", () => {
  const UNATTENDED = "skills/update-concept-skills/references/unattended.md";
  const FINISH = "skills/update-concept-skills/references/finish-incomplete-run.md";
  const EXPLORE = "skills/code-architecture-design/references/explore-concepts.md";

  for (const rel of [UNATTENDED, FINISH, EXPLORE]) {
    it(`${rel} relies on no expansion`, () => {
      let text = read(rel);
      // The command rule quotes the plugin-root form to forbid it.
      if (rel === UNATTENDED) text = text.replace(/- \*\*The command [\s\S]*?(?=\n- \*\*Claim the run first)/, "");
      assert.doesNotMatch(text, /!`/);
      assert.ok(!text.includes("$ARGUMENTS"), "no $ARGUMENTS");
      assert.ok(!text.includes("CLAUDE_PLUGIN_ROOT"), "no plugin-root variable");
    });
  }

  it("SKILL.md sends an unattended run to its rules, and a normal session to the finishing steps", () => {
    const skill = read("skills/update-concept-skills/SKILL.md");
    const workflow = skill.indexOf("## Workflow");
    for (const rel of [UNATTENDED, FINISH]) {
      const at = skill.indexOf(`\${CLAUDE_PLUGIN_ROOT}/${rel}`);
      assert.ok(at > 0 && at < workflow, `${rel} is named before the workflow`);
    }
    assert.match(skill, /^## Never advance the record over a failure$/m);
    assert.ok(
      read("skills/scribe/refresh-hook.md").includes("../update-concept-skills/references/finish-incomplete-run.md")
    );
  });

  it(`update-concept-skills/SKILL.md stays within ${UPDATE_SKILL_MAX_BYTES} bytes`, () => {
    const bytes = fs.statSync(path.join(PLUGIN, "skills/update-concept-skills/SKILL.md")).size;
    assert.ok(bytes <= UPDATE_SKILL_MAX_BYTES, `${bytes} bytes`);
  });

  it("the design flows query impact and cross, never search or concept", () => {
    const check = read("skills/use-code-architecture-design-check/SKILL.md");
    const design = read("skills/code-architecture-design/SKILL.md");
    for (const text of [check, design, read(EXPLORE)]) {
      assert.doesNotMatch(text, /code-graph\.cjs" search|query concept|\bcg search/);
    }
    assert.match(check, /query impact/);
    assert.match(design, /query impact/);
    assert.match(design, /query cross/);
    assert.ok(design.includes(`\${CLAUDE_PLUGIN_ROOT}/${EXPLORE}`));
  });
});

// The update rules of task 113, pinned by the few phrases that carry each one, in the section that holds it.
describe("the update rules of the unattended run and of update-concept-skills", () => {
  const SKILL = "skills/update-concept-skills/SKILL.md";
  const UNATTENDED_RULES = "skills/update-concept-skills/references/unattended.md";

  it("a pass enriches nothing unprompted: update-concept-skills says so in its enrichment section", () => {
    const text = read(SKILL);
    const at = text.indexOf("**Enrichment is on demand only.**");
    assert.ok(at >= 0, "the enrichment section is present");
    const section = text.slice(at, text.indexOf("\n\n", at));
    assert.match(section, /enriches nothing by itself/);
    assert.match(section, /Enrich only when a person asked for it/);
    assert.match(section, /`enrich only:`/);
  });

  it("a pass enriches nothing unprompted: update-single-concept-skill says so in its step 8 enrichment section", () => {
    const text = read("skills/update-single-concept-skill/SKILL.md");
    const at = text.indexOf("**Enrichment is on demand only**,");
    assert.ok(at >= 0, "the enrichment section is present");
    const next = text.indexOf("\n## ", at);
    const section = text.slice(at, next === -1 ? undefined : next);
    assert.match(section, /enriches nothing by itself/);
    assert.match(section, /- \*\*A person asked for it\*\*/);
    assert.match(section, /- \*\*A reported gap that starts with `enrich only:`\*\*/);
  });

  it("a pass enriches nothing unprompted: the unattended rules say so in their No enrichment section", () => {
    const text = read(UNATTENDED_RULES);
    const at = text.indexOf("- **No enrichment.**");
    assert.ok(at >= 0, "the No enrichment bullet is present");
    const bullet = text.slice(at, text.indexOf("\n- **", at + 1));
    assert.match(bullet, /this run enriches nothing by itself/);
    assert.match(bullet, /Only a reported `enrich only:` gap is enriched/);
  });

  it("the hook's session runs no extract, apply or drift: the unattended rules' Skill text only bullet forbids them", () => {
    const text = read(UNATTENDED_RULES);
    const at = text.indexOf("- **Skill text only (the hook's run).**");
    assert.ok(at >= 0, "the Skill text only bullet is present");
    const bullet = text.slice(at, text.indexOf("\n- **", at + 1));
    assert.match(bullet, /Run no `cg extract`, `cg apply` or `cg drift`/);
    assert.match(bullet, /The one exception is a concept you add, when\s+writing its SKILL\.md needs the graph/);
  });

  it("the Add bullet no longer asks the hook's session for a first-time graph build", () => {
    const text = read(UNATTENDED_RULES);
    const at = text.indexOf("- **Add** a concept");
    assert.ok(at >= 0, "the Add bullet is present");
    const bullet = text.slice(at, text.indexOf("\n  - **Remove**", at));
    assert.doesNotMatch(bullet, /graph build|\bextract\b|\bapply\b/);
  });
});

describe("the skill flows' linked-worktree rules", () => {
  const FLOWS = [
    "skills/scribe/SKILL.md",
    "skills/update-concept-skills/SKILL.md",
    "skills/update-single-concept-skill/SKILL.md",
  ];

  for (const rel of FLOWS) {
    it(`${rel} has a linked-worktree section that names --in-worktree and the skipped steps`, () => {
      const text = read(rel);
      const at = text.search(/^## In a linked git worktree$/m);
      assert.ok(at >= 0, "section present");
      const section = text.slice(at, text.indexOf("\n## ", at + 1) === -1 ? undefined : text.indexOf("\n## ", at + 1));
      assert.match(section, /--in-worktree/);
      assert.match(section, /stamp/);
      assert.match(section, /extract/);
      assert.match(section, /apply/);
      assert.match(section, /created on the branch|initial stamp/);
    });
  }

  it("update-single-concept-skill: an enrich only gap runs extract and apply, and skips enrichment where .enriched.json is ignored", () => {
    const text = read("skills/update-single-concept-skill/SKILL.md");
    assert.match(text, /enrich only/);
    assert.match(text, /\.enriched\.json/);
    assert.match(text, /not done/);
    assert.match(text, /main checkout/);
  });
});
