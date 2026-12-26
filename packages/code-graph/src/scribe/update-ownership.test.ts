// An incomplete unattended run commits only what its finished concepts own (task 095): another concept, the
// repo-level record or a removal it did not finish is never committed, and what is left is named in the report.
// Also: a new concept's files go with its declaration, and a commit git made before being killed is reported as
// made. Real git repositories, stores and CLI processes; only the claude process is injected.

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
import { ALPHA_PATH, commitHelpers, REVISED, RUN_FILES, session } from "./update-commit-fixture.js";
import { commitRefresh, refreshCommitItems, snapshotBeforeRefresh } from "./update-commit.js";

let base: string;
let root: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const { runOnce, head, committedFiles, status, trackScribeOutput } = commitHelpers(() => root);

const ALPHA_FILES = [ALPHA_PATH, "scribe-output/alpha.ast.json"];
const ENRICHMENT = '{ "concept": "gamma", "vertices": [], "edges": [] }\n';
const GAMMA = { globs: ["src/gamma/**/*.ts"], skill: ".claude/skills/gamma/SKILL.md" };

type Config = { concepts: Record<string, unknown>; skills: { version: string; last_update: string } };
const config = () => JSON.parse(readRel(root, "scribe.config.json")) as Config;

function editConfig(edit: (c: Config) => void): void {
  const next = config();
  edit(next);
  writeRel(root, "scribe.config.json", JSON.stringify(next, null, 2) + "\n");
}

function must(...args: string[]): void {
  const r = cg(root, args, cleanEnv());
  assert.equal(r.code, 0, r.stderr);
}

/** What someone else, or a session going wrong, does while the run is going. */
const OUTSIDE: [string, () => void, RegExp, string[]][] = [
  [
    "a removed concept",
    () => must("delete-concept", "beta", "--yes", "--keep-enriched"),
    /concept beta \(removed\)/,
    [" M scribe.config.json", " D scribe-output/beta.ast.json"],
  ],
  [
    "an edit of another concept's globs",
    () => editConfig((c) => (c.concepts.beta = { ...CONCEPTS.beta, globs: ["src/elsewhere/**"] })),
    /concept beta \(changed\)/,
    [" M scribe.config.json"],
  ],
];

describe("what no finished concept owns", () => {
  for (const [name, change, reported, left] of OUTSIDE) {
    it(`${name} is not committed by a failed session, and is named`, async () => {
      const before = head();

      const r = await runOnce(session(change, 1));

      assert.equal(head(), before, r.report);
      assert.deepEqual(status().sort(), [...left].sort());
      assert.match(r.report, reported);
      assert.match(r.report, /changed during the run and left uncommitted: .*scribe\.config\.json/);
    });

    it(`${name} stays out of the commit of a finished concept`, async () => {
      const r = await runOnce(
        session((s) => {
          change();
          stageSkill(s, "alpha", REVISED);
          writeManifest(s, [
            { id: "alpha", action: "revised" },
            { id: "gamma", action: "failed" },
          ]);
        })
      );

      assert.deepEqual(committedFiles(), ALPHA_FILES, r.report);
      assert.deepEqual(status().sort(), [...left].sort());
      assert.match(r.report, reported);
    });
  }

  it("a file under a finished concept's sub-concepts directory that no concept declares is not committed", async () => {
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
        writeRel(root, ".claude/skills/alpha/sub-concepts/rogue/SKILL.md", "---\nname: rogue\n---\n");
      })
    );

    assert.deepEqual(committedFiles(), [ALPHA_PATH, "scribe-output/alpha.ast.json"], r.report);
    assert.ok(
      status().some((l) => l.endsWith("sub-concepts/rogue/SKILL.md")),
      status().join("\n")
    );
  });

  it("a finished concept whose own entry changed stays uncommitted while another change keeps the config back", async () => {
    const before = head();
    const r = await runOnce(
      session((s) => {
        editConfig((c) => {
          c.concepts.alpha = { ...CONCEPTS.alpha, globs: ["src/alpha/**", "src/alpha/**/*.tsx"] };
          c.concepts.mine = { globs: ["src/mine/**"], skill: ".claude/skills/mine/SKILL.md" };
        });
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "failed" },
        ]);
      })
    );

    // Its entry is part of the config that holds the unowned change, so alpha goes uncommitted with it.
    assert.equal(head(), before, r.report);
    assert.equal(r.state.commit, undefined, r.report);
    assert.match(r.report, /scribe\.config\.json is not committed, nor is alpha/);
    assert.ok(status().includes(" M scribe.config.json"), status().join("\n"));
    assert.ok(status().includes(` M ${ALPHA_PATH}`), status().join("\n"));
  });

  for (const code of [0, 1]) {
    it(`the repo-level record advanced during an incomplete run is put back (claude exit ${code})`, async () => {
      const before = head();
      const text = readRel(root, "scribe.config.json");

      const r = await runOnce(
        session((s) => {
          must("skills", "stamp", "--bump", "minor");
          assert.notEqual(config().skills.version, "1.0");
          writeManifest(s, [{ id: "alpha", action: "failed" }]);
        }, code)
      );

      assert.equal(readRel(root, "scribe.config.json"), text, r.report);
      assert.equal(head(), before, r.report);
      assert.deepEqual(status(), []);
      assert.match(r.report, /the repo-level record was put back/);
    });
  }

  it("a removal the manifest names is committed with the finished run's files", async () => {
    const r = await runOnce(
      session((s) => {
        must("delete-concept", "beta", "--yes", "--keep-enriched");
        writeManifest(s, [
          { id: "alpha", action: "failed" },
          { id: "beta", action: "untouched", reason: "its code was deleted" },
        ]);
      })
    );

    assert.deepEqual(committedFiles(), ["scribe-output/beta.ast.json", "scribe.config.json"], r.report);
    assert.deepEqual(status(), []);
  });
});

describe("the files of a new concept the run did not finish", () => {
  const unfinished = (s: string) => {
    stageSkill(s, "gamma", "---\nname: gamma\ndescription: Gamma.\n---\n\n# gamma\n");
    editConfig((c) => (c.concepts.gamma = GAMMA));
    writeRel(root, "scribe-output/gamma.enriched.json", ENRICHMENT);
    writeManifest(s, [{ id: "gamma", action: "failed" }]);
  };

  for (const code of [0, 1]) {
    it(`leave the tree, and a copy is kept (claude exit ${code})`, async () => {
      trackScribeOutput();

      const r = await runOnce(session(unfinished, code));

      assert.ok(!fs.existsSync(path.join(root, "scribe-output/gamma.enriched.json")), r.report);
      const dir = path.join(root, "scribe-output/deleted");
      const copy = fs.readdirSync(dir).find((f) => f.endsWith(".gamma.enriched.json"));
      assert.equal(copy && fs.readFileSync(path.join(dir, copy), "utf8"), ENRICHMENT);
      assert.deepEqual(status(), []);
    });
  }

  it("are left alone when they existed before the run", async () => {
    trackScribeOutput();
    writeRel(root, "scribe-output/gamma.enriched.json", ENRICHMENT);

    const r = await runOnce(session(unfinished, 1));

    assert.equal(readRel(root, "scribe-output/gamma.enriched.json"), ENRICHMENT, r.report);
  });
});

describe("a commit git made before it was killed", () => {
  it("is reported as made, with what went wrong", async () => {
    const skill = ".claude/skills/beta/SKILL.md";
    writeRel(root, "src/beta/b.ts", "export const quiet = (label: string): string => label.toLowerCase();\n");
    writeRel(root, skill, readRel(root, skill) + "\n`quiet(label)` lower-cases a label.\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "beta: quiet, with its skill");
    const before = head();
    const snapshot = await snapshotBeforeRefresh(tryLoadConfig(root)!, ["beta"], cleanEnv());
    assert.ok(snapshot);
    must("extract", "beta");
    const hook = path.join(root, ".git", "hooks", "post-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nsleep 8\n", { mode: 0o755 });

    const outcome = await commitRefresh({ before: snapshot, refreshed: ["beta"], env: cleanEnv(), timeLeftMs: 5000 });

    assert.notEqual(head(), before);
    assert.equal(outcome.committed?.sha, head().slice(0, 12), JSON.stringify(outcome));
    assert.deepEqual(outcome.skipped, []);
    assert.match(refreshCommitItems(outcome)[0]?.text ?? "", /the commit was made, but git commit did not finish/);
  });

  it("of an unattended run is reported as made, with its files", async () => {
    // git kills itself from its post-commit hook: the commit stands, and `git commit` exits by signal.
    const hook = path.join(root, ".git", "hooks", "post-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nkill -9 $PPID\n", { mode: 0o755 });
    const before = head();

    const r = await runOnce();

    assert.notEqual(head(), before, r.report);
    assert.equal(r.state.commit, head().slice(0, 12), r.report);
    assert.equal(r.state.uncommitted, undefined, r.report);
    assert.match(r.report, /^- commit: [0-9a-f]{12} /m);
    assert.deepEqual(committedFiles(), RUN_FILES, r.report);
    assert.deepEqual(status(), [], r.report);
  });
});
