// What an incomplete unattended run puts back, and what it must leave alone (task 095): only the concepts the run
// can be shown to own are undeclared, removed files and entries come back byte for byte, and the copies it keeps
// survive the next run. Also the hook's commit: made under the refresh lock, and not started without time for it.
// Real git repositories, stores and CLI processes; only the claude process is injected.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tryLoadConfig } from "../config.js";
import {
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  CONCEPTS,
  git,
  makeBase,
  readRel,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { commitHelpers, REVISED, session } from "./update-commit-fixture.js";
import { commitRefresh, HOOK_BUDGET_MS, snapshotBeforeRefresh } from "./update-commit.js";
import { HOOK_TIMEOUT_SECONDS } from "./skill-refresh.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status, trackScribeOutput } = commitHelpers(() => root);

const MINE = { globs: ["src/mine/**/*.ts"], skill: ".claude/skills/mine/SKILL.md" };
const ENRICHMENT = '{ "concept": "x", "vertices": [], "edges": [] }\n';

type Config = { concepts: Record<string, unknown> };
const config = () => JSON.parse(readRel(root, "scribe.config.json")) as Config;

function editConcepts(edit: (concepts: Record<string, unknown>) => void): void {
  const next = config();
  edit(next.concepts);
  writeRel(root, "scribe.config.json", JSON.stringify(next, null, 2) + "\n");
}

/** The copies a run kept aside whose name ends in `suffix`, as their texts. */
function keptAside(suffix: string): string[] {
  const dir = path.join(root, "scribe-output", "deleted");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(suffix))
    .map((f) => fs.readFileSync(path.join(dir, f), "utf8"));
}

describe("a concept added by someone else while the run is going", () => {
  for (const [name, code] of [
    ["the session fails", 1],
    ["a concept is left to finish", 0],
  ] as const) {
    it(`stays declared, with its files, and the config is not committed (${name})`, async () => {
      trackScribeOutput();
      const before = head();

      const r = await runOnce(
        session((s) => {
          editConcepts((c) => (c.mine = MINE));
          writeRel(root, "scribe-output/mine.enriched.json", ENRICHMENT);
          writeManifest(s, [{ id: "alpha", action: "failed" }]);
        }, code)
      );

      assert.deepEqual(config().concepts.mine, MINE, r.report);
      assert.equal(readRel(root, "scribe-output/mine.enriched.json"), ENRICHMENT);
      assert.match(r.report, /scribe\.config\.json is not committed.*concept mine \(added\)/);
      assert.doesNotMatch(r.report, /created by this run/);
      if (head() !== before) assert.ok(!committedFiles().includes("scribe.config.json"), r.report);
    });
  }

  it("does not keep a finished concept from being committed", async () => {
    const r = await runOnce(
      session((s) => {
        editConcepts((c) => (c.mine = MINE));
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    assert.deepEqual(committedFiles(), [".claude/skills/alpha/SKILL.md", "scribe-output/alpha.ast.json"], r.report);
    assert.deepEqual(status(), [" M scribe.config.json"]);
  });

  it("is removed again when the run created it, while the concept someone else added stays", async () => {
    const r = await runOnce(
      session((s) => {
        editConcepts((c) => {
          c.mine = MINE;
          c.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
        });
        stageSkill(s, "gamma", REVISED);
        writeManifest(s, [{ id: "gamma", action: "created" }]);
      }, 1)
    );

    assert.deepEqual(config().concepts.mine, MINE, r.report);
    assert.ok(!("gamma" in config().concepts), r.report);
    assert.match(r.report, /gamma: .*removed from scribe\.config\.json/);
    assert.match(r.report, /scribe\.config\.json is not committed.*concept mine \(added\)/);
  });
});

describe("a concept the failed session removed", () => {
  for (const keep of [["--keep-enriched"], []]) {
    it(`comes back with its .ast.json and enrichment (delete-concept --yes ${keep.join(" ")})`, async () => {
      trackScribeOutput();
      writeRel(root, "scribe-output/alpha.enriched.json", ENRICHMENT);
      git(root, "add", "scribe-output/alpha.enriched.json");
      git(root, "commit", "-q", "-m", "alpha enrichment");
      const before = head();
      const text = readRel(root, "scribe.config.json");
      const ast = readRel(root, "scribe-output/alpha.ast.json");

      const r = await runOnce(
        session(() => {
          const deleted = cg(root, ["delete-concept", "alpha", "--yes", ...keep], cleanEnv());
          assert.equal(deleted.code, 0, deleted.stderr);
          assert.ok(!fs.existsSync(path.join(root, "scribe-output/alpha.ast.json")));
        }, 1)
      );

      assert.equal(readRel(root, "scribe.config.json"), text, r.report);
      assert.equal(readRel(root, "scribe-output/alpha.ast.json"), ast);
      assert.equal(readRel(root, "scribe-output/alpha.enriched.json"), ENRICHMENT);
      // The run may commit its own scribe-output/.gitignore, and nothing else.
      const committed = git(root, "diff", "--name-only", before, "HEAD").split("\n").filter(Boolean);
      assert.deepEqual(
        committed.filter((f) => f !== "scribe-output/.gitignore"),
        [],
        r.report
      );
      assert.deepEqual(status(), []);
    });
  }

  it("gets its entry back in its old place, so nothing is committed for the order", async () => {
    const before = head();
    const text = readRel(root, "scribe.config.json");
    assert.deepEqual(Object.keys(config().concepts), Object.keys(CONCEPTS));

    const r = await runOnce(session(() => editConcepts((c) => delete c.alpha), 1));

    assert.equal(readRel(root, "scribe.config.json"), text, r.report);
    assert.equal(head(), before, r.report);
    assert.deepEqual(status(), []);
  });
});

describe("the copies of what a run put back", () => {
  it("survive the next run, and the report names them", async () => {
    trackScribeOutput();
    writeRel(root, "scribe-output/alpha.enriched.json", ENRICHMENT);
    git(root, "add", "scribe-output/alpha.enriched.json");
    git(root, "commit", "-q", "-m", "alpha enrichment");
    const edited = ENRICHMENT + "\n";

    const first = await runOnce(
      session(() => {
        writeRel(root, "scribe-output/alpha.enriched.json", edited);
        editConcepts((c) => (c.alpha = { ...CONCEPTS.alpha, globs: ["src/elsewhere/**"] }));
      }, 1)
    );
    assert.match(first.report, /scribe-output\/deleted\/\d+\.alpha\.enriched\.json/);
    assert.match(first.report, /scribe-output\/deleted\/\d+\.scribe\.config\.json/);
    await runOnce(session(() => {}, 1));

    assert.deepEqual(keptAside(".alpha.enriched.json"), [edited]);
    assert.match(keptAside(".scribe.config.json").join(""), /src\/elsewhere/);
    assert.deepEqual(status(), []);
  });

  it("an enrichment file staged but never committed is put back, not removed", async () => {
    trackScribeOutput();
    const file = "scribe-output/alpha.enriched.json";
    writeRel(root, file, ENRICHMENT);
    git(root, "add", file);

    const r = await runOnce(session(() => writeRel(root, file, ENRICHMENT + "\n"), 1));

    assert.equal(readRel(root, file), ENRICHMENT, r.report);
  });
});

describe("the hook's commit", () => {
  const BETA_SKILL = ".claude/skills/beta/SKILL.md";

  function betaChange(): void {
    writeRel(root, "src/beta/b.ts", "export const quiet = (label: string): string => label.toLowerCase();\n");
    writeRel(root, BETA_SKILL, readRel(root, BETA_SKILL) + "\n`quiet(label)` lower-cases a label.\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "beta: quiet, with its skill");
  }

  it("is made while the refresh lock is held", () => {
    betaChange();
    const before = head();
    const hook = path.join(root, ".git", "hooks", "pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\ntest -f scribe-output/.refresh-skills.lock\n", { mode: 0o755 });

    const r = cg(root, ["refresh-skills", "--hook"], cleanEnv({ CODE_GRAPH_AUTO_UPDATE: "0" }));

    assert.notEqual(head(), before, r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(root, "scribe-output/.refresh-skills.lock")), "released afterwards");
  });

  it("is not started when the refresh left no time for it", async () => {
    betaChange();
    const before = head();
    const snapshot = await snapshotBeforeRefresh(tryLoadConfig(root)!, ["beta"], cleanEnv());
    assert.ok(snapshot);
    assert.equal(cg(root, ["extract", "beta"]).code, 0);

    const outcome = await commitRefresh({ before: snapshot, refreshed: ["beta"], env: cleanEnv(), timeLeftMs: 1000 });

    assert.equal(head(), before);
    assert.equal(outcome.committed, undefined);
    assert.match(outcome.skipped[0]?.reason ?? "", /no time/);
  });

  it("needs 5 s left: below that it is not started, from 5 s on it is", async () => {
    betaChange();
    const before = head();
    const snapshot = await snapshotBeforeRefresh(tryLoadConfig(root)!, ["beta"], cleanEnv());
    assert.ok(snapshot);
    assert.equal(cg(root, ["extract", "beta"]).code, 0);

    const short = await commitRefresh({ before: snapshot, refreshed: ["beta"], env: cleanEnv(), timeLeftMs: 4999 });
    assert.equal(head(), before);
    assert.equal(short.committed, undefined);
    assert.match(short.skipped[0]?.reason ?? "", /no time/);

    // The uncommitted .ast.json is still there for the next attempt, so the same refresh now commits it.
    const enough = await commitRefresh({ before: snapshot, refreshed: ["beta"], env: cleanEnv(), timeLeftMs: 5000 });
    assert.ok(enough.committed, JSON.stringify(enough.skipped));
    assert.notEqual(head(), before);
  });

  it("leaves the hook's own timeout room for the commit", () => {
    assert.ok(HOOK_BUDGET_MS + 15_000 <= HOOK_TIMEOUT_SECONDS * 1000, `budget ${HOOK_BUDGET_MS} ms`);
  });
});
