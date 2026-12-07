// An incomplete unattended run (task 095) commits the concepts it finished and leaves nothing of the others in
// the project: their drafts stay in staging. Real git repositories, stores and CLI processes; only the claude
// process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  assertDist,
  buildBehindProject,
  CONCEPTS,
  git,
  makeBase,
  readRel,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, REVISED, RUN_FILES, session } from "./update-commit-fixture.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status, trackScribeOutput, assertUncommitted } = commitHelpers(() => root);

const GAMMA_PATH = ".claude/skills/gamma/SKILL.md";
const GAMMA = { globs: ["src/gamma/**/*.ts"], skill: GAMMA_PATH };
const GAMMA_SKILL = "---\nname: gamma\ndescription: Gamma.\n---\n\n# gamma\n\nDoubles a number.\n";

type Config = { concepts: Record<string, unknown>; skills?: unknown };
const config = () => JSON.parse(readRel(root, "scribe.config.json")) as Config;

/** Edits scribe.config.json as the session does. */
function editConcepts(edit: (concepts: Record<string, unknown>) => void): void {
  const next = config();
  edit(next.concepts);
  writeRel(root, "scribe.config.json", JSON.stringify(next, null, 2) + "\n");
}

/** The text of the copy the run kept aside whose name ends in `suffix`. */
function keptAside(suffix: string): string {
  const dir = path.join(root, "scribe-output", "deleted");
  const file = fs.readdirSync(dir).find((f) => f.endsWith(suffix));
  assert.ok(file, `no copy *${suffix} in ${dir}`);
  return fs.readFileSync(path.join(dir, file), "utf8");
}

describe("an incomplete run", () => {
  it("commits the finished concept and leaves nothing of the failed one", async () => {
    const record = config().skills;
    const beta = readRel(root, ".claude/skills/beta/SKILL.md");
    let staging = "";

    const r = await runOnce(
      session((s) => {
        staging = s;
        stageSkill(s, "alpha", REVISED);
        stageSkill(s, "beta", beta + "\nA draft that could not be finished.\n");
        editConcepts((c) => (c.beta = { ...CONCEPTS.beta, globs: ["src/elsewhere/**"] }));
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    assert.equal(r.state.complete, false, r.report);
    assert.equal(r.state.commit, head().slice(0, 12), r.report);
    assert.deepEqual(committedFiles(), [ALPHA_PATH, "scribe-output/alpha.ast.json"]);
    assert.deepEqual(status(), []);
    assert.equal(readRel(root, ".claude/skills/beta/SKILL.md"), beta);
    assert.deepEqual(config().skills, record, "the repo-level record is not advanced");
    assert.match(r.report.slice(r.report.indexOf("## To finish")), /- beta: /);
    assert.ok(fs.existsSync(path.join(staging, "beta", "SKILL.md")), "the draft stays in staging");
    assert.match(keptAside(".scribe.config.json"), /src\/elsewhere/);
  });

  it("commits a finished new concept with its declaration, without an unfinished new one", async () => {
    writeRel(root, "src/gamma/g.ts", "export const double = (n: number) => n * 2;\n");
    git(root, "add", "src/gamma");
    git(root, "commit", "-q", "-m", "add gamma code");

    const r = await runOnce(
      session((s) => {
        stageSkill(s, "gamma", GAMMA_SKILL);
        editConcepts((c) => {
          c.gamma = GAMMA;
          c.delta = { globs: ["src/delta/**"], skill: ".claude/skills/delta/SKILL.md" };
        });
        writeManifest(s, [
          { id: "alpha", action: "failed" },
          { id: "gamma", action: "created" },
          { id: "delta", action: "failed" },
        ]);
      })
    );

    assert.equal(r.state.complete, false, r.report);
    assert.ok(committedFiles().includes(GAMMA_PATH), r.report);
    assert.ok(committedFiles().includes("scribe.config.json"), r.report);
    assert.deepEqual(Object.keys(config().concepts).sort(), ["alpha", "beta", "gamma"]);
    assert.deepEqual(
      status().filter((l) => !l.endsWith(".ast.json")),
      []
    );
  });

  it("a concept whose extract fails does not take a finished one with it", async () => {
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        stageSkill(s, "gamma", GAMMA_SKILL);
        editConcepts((c) => (c.gamma = GAMMA)); // no src/gamma file: its extract fails
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "gamma", action: "created" },
        ]);
      })
    );

    assert.equal(r.state.complete, false, r.report);
    assert.deepEqual(committedFiles(), [ALPHA_PATH, "scribe-output/alpha.ast.json"]);
    assert.deepEqual(status(), []);
    assert.deepEqual(Object.keys(config().concepts).sort(), ["alpha", "beta"]);
    assert.match(r.report.slice(r.report.indexOf("## To finish")), /- gamma: /);
  });

  it("a session that fails leaves the config and the tree as they were", async () => {
    const before = head();
    const text = readRel(root, "scribe.config.json");

    const r = await runOnce(
      session((s) => {
        stageSkill(s, "gamma", GAMMA_SKILL);
        editConcepts((c) => (c.gamma = GAMMA));
      }, 1)
    );

    assertUncommitted(r, before, /nothing to commit/);
    assert.equal(readRel(root, "scribe.config.json"), text);
    assert.deepEqual(status(), []);
    assert.match(r.report.slice(r.report.indexOf("## To finish")), /- gamma: /);
  });

  it("a session that leaves the config unreadable has it put back", async () => {
    const text = readRel(root, "scribe.config.json");

    const r = await runOnce(session(() => writeRel(root, "scribe.config.json", "{ not json")));

    assert.equal(r.state.complete, false, r.report);
    assert.equal(readRel(root, "scribe.config.json"), text);
    assert.deepEqual(status(), []);
  });

  it("puts back a tracked enrichment file of a failed concept", async () => {
    trackScribeOutput();
    const file = "scribe-output/beta.enriched.json";
    const original = '{ "concept": "beta", "vertices": [], "edges": [] }\n';
    writeRel(root, file, original);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "beta enrichment");
    const r = await runOnce(
      session((s) => {
        writeRel(root, file, original + "\n");
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    assert.equal(readRel(root, file), original, r.report);
    assert.equal(keptAside(".beta.enriched.json"), original + "\n");
    assert.ok(!committedFiles().includes(file));
    assert.ok(!status().some((l) => l.endsWith(file)), status().join("\n"));
  });

  it("still commits nothing with CODE_GRAPH_AUTO_COMMIT=0", async () => {
    const before = head();
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      }),
      { CODE_GRAPH_AUTO_COMMIT: "0" }
    );
    assertUncommitted(r, before, /CODE_GRAPH_AUTO_COMMIT=0/);
    assert.deepEqual(
      status(),
      RUN_FILES.slice(0, 2).map((f) => ` M ${f}`)
    );
  });
});
