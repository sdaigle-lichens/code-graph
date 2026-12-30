// An unattended run that revises or adds `sub-concepts/*.md` files (task 113): install, stamp, commit,
// the edited-during-the-run refusal, restore on a failed apply, the link check, the obsolete list, and
// `refresh-skills --install-staged` of a whole staged set. Real git, the built CLI; only claude is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { newLinkProblems } from "./staged-skill.js";
import { type ClaudeRun, claimUpdateRun, runUpdate, UPDATE_REPORT_FILE } from "./update-run.js";
import { type CliRun, nodeCli, stagingDirFor } from "./update-staging.js";
import {
  ALPHA_SKILL,
  DIST,
  buildBehindProject,
  cg,
  cleanEnv,
  git,
  makeBase,
  readRel,
  stagingFromPrompt,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

const DIR = ".claude/skills/alpha";
const OLD = `${DIR}/sub-concepts/old.md`;
const NEW = `${DIR}/sub-concepts/new.md`;
/** A skill that links its sub-concept, one it has lost, and another skill's. */
const LINKED =
  "\nSee [old](sub-concepts/old.md), [gone](sub-concepts/gone.md) and [other](../beta/sub-concepts/x.md).\n";

let base: string;
let root: string;
let staging: string;

beforeEach(() => {
  base = makeBase("cg-subs-");
  root = buildBehindProject(base);
  staging = stagingDirFor(path.join(root, "scribe-output"));
  fs.appendFileSync(path.join(root, DIR, "SKILL.md"), LINKED);
  writeRel(root, OLD, "# old\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "alpha: a sub-concept");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const stageSub = (s: string, name: string, text: string) => writeRel(s, `alpha/sub-concepts/${name}`, text);
const revisedSkill = (extra = "") => readRel(root, `${DIR}/SKILL.md`) + `\nRevised.${extra}\n`;

async function runOnce(write: (staging: string) => void, cli?: CliRun) {
  const stateDir = path.join(root, "scribe-output");
  const claim = claimUpdateRun(stateDir, {
    by: "hook",
    concepts: ["alpha"],
    now: Date.now(),
    interval: 0,
    keepLock: true,
  });
  assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
  const claude: ClaudeRun = async (args) => {
    write(stagingFromPrompt(args[args.indexOf("-p") + 1] as string));
    return { code: 0, stdout: "session output", stderr: "" };
  };
  await runUpdate(root, claim.token, ["alpha"], {
    claude,
    env: cleanEnv(),
    cliScript: DIST,
    ...(cli ? { cli } : {}),
  });
  return readRel(root, `scribe-output/${UPDATE_REPORT_FILE}`);
}

const committed = () => git(root, "log", "-1", "--name-only", "--format=%s");

/** The body_md of the concept's skill document in the project's graph store, read through its own handle. */
function storedSkillDoc(project: string, concept: string): string | undefined {
  const db = new DatabaseSync(path.join(project, "scribe-output", "graph.db"), { readOnly: true });
  try {
    const row = db.prepare("SELECT doc FROM docs WHERE key = ?").get(`${concept}::skill`) as
      { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as { body_md?: string }).body_md : undefined;
  } finally {
    db.close();
  }
}

describe("an update run with sub-concept files", () => {
  it("installs, stamps and commits a revised and a new one, and lists an obsolete one without deleting it", async () => {
    const report = await runOnce((s) => {
      stageSkill(s, "alpha", revisedSkill(" See [new](sub-concepts/new.md)."));
      stageSub(s, "new.md", "# new\n");
      fs.writeFileSync(
        path.join(s, "manifest.json"),
        JSON.stringify({ concepts: [{ id: "alpha", action: "revised", obsolete: ["old.md"] }] })
      );
    });
    assert.match(report, /^- result: complete$/m, report);
    assert.equal(readRel(root, NEW), "# new\n");
    assert.match(readRel(root, `${DIR}/SKILL.md`), /version: "?1\.1/);
    assert.match(committed(), /sub-concepts\/new\.md/);
    assert.match(report, /## Obsolete sub-concepts/);
    assert.equal(readRel(root, OLD), "# old\n");
  });

  it("the graph store then holds the installed, stamped SKILL.md text of the concept's skill document", async () => {
    const report = await runOnce((s) => {
      stageSkill(s, "alpha", revisedSkill(" See [new](sub-concepts/new.md)."));
      stageSub(s, "new.md", "# new\n");
      writeManifest(s, [{ id: "alpha", action: "revised" }]);
    });
    assert.match(report, /^- result: complete$/m, report);
    const installed = readRel(root, `${DIR}/SKILL.md`);
    assert.match(installed, /version: "?1\.1/);
    assert.match(installed, /Revised\./);
    // The store keeps the concept's SKILL.md only (its body_md is the whole file); sub-concepts are not indexed.
    assert.equal(storedSkillDoc(root, "alpha"), installed);
  });

  it("revises a concept through its sub-concepts alone", async () => {
    const report = await runOnce((s) => {
      stageSub(s, "old.md", "# old, revised\n");
      writeManifest(s, [{ id: "alpha", action: "revised" }]);
    });
    assert.match(report, /^- result: complete$/m, report);
    assert.equal(readRel(root, OLD), "# old, revised\n");
    assert.match(readRel(root, `${DIR}/SKILL.md`), /version: "?1\.1/);
    assert.match(committed(), /sub-concepts\/old\.md/);
  });

  it("does not overwrite a sub-concept edited during the run, and names it under To finish", async () => {
    const report = await runOnce((s) => {
      stageSub(s, "old.md", "# old, revised\n");
      writeManifest(s, [{ id: "alpha", action: "revised" }]);
      writeRel(root, OLD, "# edited by someone\n");
    });
    assert.match(report, /^- result: INCOMPLETE/m);
    assert.match(report.slice(report.indexOf("## To finish")), /sub-concepts\/old\.md/);
    assert.equal(readRel(root, OLD), "# edited by someone\n");
  });

  it("puts every installed file back when apply fails", async () => {
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const real = nodeCli(DIST, root);
    const report = await runOnce(
      (s) => {
        stageSkill(s, "alpha", revisedSkill(" See [new](sub-concepts/new.md)."));
        stageSub(s, "new.md", "# new\n");
        stageSub(s, "old.md", "# old, revised\n");
        writeManifest(s, [{ id: "alpha", action: "revised" }]);
      },
      async (args) => (args[0] === "apply" ? { code: 1, stdout: "", stderr: "apply refused" } : real(args))
    );
    assert.match(report, /^- result: INCOMPLETE/m);
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
    assert.equal(readRel(root, OLD), "# old\n");
    assert.equal(fs.existsSync(path.join(root, NEW)), false);
  });

  it("puts every installed file back when extract fails, and the report says INCOMPLETE", async () => {
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const real = nodeCli(DIST, root);
    const report = await runOnce(
      (s) => {
        stageSkill(s, "alpha", revisedSkill(" See [new](sub-concepts/new.md)."));
        stageSub(s, "new.md", "# new\n");
        stageSub(s, "old.md", "# old, revised\n");
        writeManifest(s, [{ id: "alpha", action: "revised" }]);
      },
      async (args) => (args[0] === "extract" ? { code: 1, stdout: "", stderr: "extract refused" } : real(args))
    );
    assert.match(report, /^- result: INCOMPLETE/m);
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
    assert.equal(readRel(root, OLD), "# old\n");
    assert.equal(fs.existsSync(path.join(root, NEW)), false);
  });

  for (const [what, write] of [
    [
      "adds a link to a missing sub-concept",
      (s: string) => stageSkill(s, "alpha", revisedSkill(" sub-concepts/no.md")),
    ],
    ["adds a file nothing links to", (s: string) => stageSub(s, "new.md", "# new\n")],
  ] as const) {
    it(`refuses a staged set that ${what}, with the reason in the report`, async () => {
      const skill = readRel(root, `${DIR}/SKILL.md`);
      const report = await runOnce((s) => {
        write(s);
        writeManifest(s, [{ id: "alpha", action: "revised" }]);
      });
      assert.match(report, /the staged set was refused: /);
      assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
      assert.equal(fs.existsSync(path.join(root, NEW)), false);
    });
  }
});

describe("a sub-concept link written as ../sub-concepts/", () => {
  it("counts as the skill's own from inside sub-concepts/", () => {
    const before = { skill: "", subs: new Map([["a.md", ""]]) };
    const after = {
      skill: "sub-concepts/a.md",
      subs: new Map([
        ["a.md", "[b](../sub-concepts/b.md) ../sub-concepts/no.md"],
        ["b.md", ""],
      ]),
    };
    assert.deepEqual(newLinkProblems(before, after, "alpha"), ["it links to a missing sub-concepts/no.md"]);
  });
});

describe("refresh-skills --install-staged with sub-concept files", () => {
  const install = () => cg(root, ["refresh-skills", "--install-staged", "alpha"], cleanEnv());

  it("installs a whole staged set", () => {
    stageSkill(staging, "alpha", ALPHA_SKILL + "\nSee sub-concepts/old.md and sub-concepts/new.md.\n");
    stageSub(staging, "new.md", "# new\n");
    // No record of what the targets held when staged: the stale check is skipped and says so.
    const r = install();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(readRel(root, NEW), "# new\n");
    assert.match(readRel(root, `${DIR}/SKILL.md`), /sub-concepts\/new\.md/);
  });

  it("installs a set with sub-concepts only", () => {
    stageSub(staging, "old.md", "# old, revised\n");
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const r = install();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(readRel(root, OLD), "# old, revised\n");
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
  });

  it("refuses a sub-concepts-only set when SKILL.md changed since it was staged", async () => {
    await runOnce((st) => {
      stageSub(st, "old.md", "# old, revised\n");
      writeManifest(st, [{ id: "alpha", action: "revised" }]);
      fs.appendFileSync(path.join(root, DIR, "SKILL.md"), "\nEdited by someone.\n");
    });
    const r = install();
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /SKILL\.md changed since the draft/);
    assert.equal(readRel(root, OLD), "# old\n");
  });

  it("refuses the set when a target changed since it was staged, writing nothing", async () => {
    // A run that leaves its draft (the target is edited during the session) records what was there before.
    await runOnce((s) => {
      stageSkill(s, "alpha", revisedSkill(" See [new](sub-concepts/new.md)."));
      stageSub(s, "new.md", "# new\n");
      stageSub(s, "old.md", "# old, revised\n");
      writeManifest(s, [{ id: "alpha", action: "revised" }]);
      writeRel(root, OLD, "# edited by someone\n");
    });
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const r = install();
    assert.equal(r.code, 1, r.stdout);
    assert.equal(readRel(root, OLD), "# edited by someone\n");
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
    assert.equal(fs.existsSync(path.join(root, NEW)), false);
  });

  it("a rerun right after a successful install changes nothing and exits 0", () => {
    stageSkill(staging, "alpha", ALPHA_SKILL + "\nSee sub-concepts/new.md.\n");
    stageSub(staging, "new.md", "# new\n");
    assert.equal(install().code, 0);
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const r = install();
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
    assert.equal(readRel(root, NEW), "# new\n");
  });

  it("a rerun after the install and a stamp is refused, naming the changed target, writing nothing", () => {
    stageSkill(staging, "alpha", ALPHA_SKILL + "\nSee sub-concepts/new.md.\n");
    stageSub(staging, "new.md", "# new\n");
    assert.equal(install().code, 0);
    const stamp = cg(root, ["skills", "stamp", "alpha", "--bump", "minor", "--reviewed"], cleanEnv());
    assert.equal(stamp.code, 0, stamp.stdout + stamp.stderr);
    const skill = readRel(root, `${DIR}/SKILL.md`);
    const r = install();
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /changed since the draft/);
    assert.equal(readRel(root, `${DIR}/SKILL.md`), skill);
    assert.equal(readRel(root, NEW), "# new\n");
  });
});
