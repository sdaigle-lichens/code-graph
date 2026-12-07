// The baseline record across a run (update-run.ts `runUpdate`): the runner writes it before the session and
// again afterwards from what it holds in memory, so a record deleted, corrupted or rewritten while the
// session ran never lets `--install-staged` overwrite a newer SKILL.md silently. Only a concept the run's
// config did not declare is added after the session. Real files and git, the built CLI, an injected `claude`.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { baselinePathFor, stagingDirFor, writeStagedBaselines } from "./update-staging.js";
import type { ClaudeRun } from "./update-run.js";
import {
  ALPHA_SKILL,
  CONCEPTS,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  makeBase,
  readRel,
  writeRel,
} from "./update-fixture.js";
import { ALPHA_PATH, commitHelpers, session, stageRevisedAlpha } from "./update-commit-fixture.js";

const NEWER = ALPHA_SKILL + "\nA newer hand edit, made while the session ran.\n";
let base: string;
let root: string;
let record: string;
/** alpha's SKILL.md as the run found it (the fixture stamps it, so it differs from ALPHA_SKILL). */
let found: string;
const h = commitHelpers(() => root);

beforeEach(() => {
  assertDist();
  base = makeBase("cg-baseline-session-");
  root = buildBehindProject(base);
  record = baselinePathFor(stagingDirFor(path.join(root, "scribe-output")));
  found = readRel(root, ALPHA_PATH);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const install = (id = "alpha") => cg(root, ["refresh-skills", "--install-staged", id], cleanEnv());
const entries = () => JSON.parse(fs.readFileSync(record, "utf-8")) as Record<string, { path: string; sha256: string }>;

/** A session that stages the revision, runs `during`, and exits 1 so the runner installs nothing. */
const failing = (during: () => void): ClaudeRun =>
  session((staging) => {
    stageRevisedAlpha(staging);
    during();
  }, 1);

function assertRefused(): void {
  const r = install();
  assert.notEqual(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /changed since the draft for alpha was staged/);
  assert.equal(readRel(root, ALPHA_PATH), NEWER);
}

function assertSkipped(): void {
  const r = install();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /stale-draft check skipped: no record of .* for alpha/);
}

/** Rewrites scribe.config.json with `concepts`. */
function declare(concepts: Record<string, unknown>): void {
  const config = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: unknown };
  config.concepts = concepts;
  writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
}

describe("a record tampered with while the session runs", () => {
  const tampering: [string, () => void][] = [
    ["deleted", () => fs.rmSync(record)],
    ["corrupted", () => fs.writeFileSync(record, "{ not json")],
    ["rewritten to match the newer SKILL.md", () => rewrite(sha(NEWER))],
    [
      "replaced by a directory",
      () => {
        fs.rmSync(record);
        fs.mkdirSync(record);
      },
    ],
  ];
  const rewrite = (hash: string) =>
    fs.writeFileSync(record, JSON.stringify({ alpha: { path: ALPHA_PATH, sha256: hash } }));

  for (const [name, tamper] of tampering) {
    it(`${name}: the runner's own entry is written back and the newer SKILL.md is kept`, async () => {
      await h.runOnce(
        failing(() => {
          writeRel(root, ALPHA_PATH, NEWER);
          tamper();
        })
      );
      assert.equal(entries().alpha?.sha256, sha(found));
      assertRefused();
    });
  }
});

describe("the entries added after the session", () => {
  it("a declared concept whose SKILL.md could not be read before the session stays unchecked", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root reads any file");
    const file = path.join(root, ALPHA_PATH);
    fs.chmodSync(file, 0o000);
    await h.runOnce(failing(() => fs.chmodSync(file, 0o644)));
    assert.equal(entries().alpha, undefined);
    assertSkipped();
  });

  it("a declared concept whose skill path moved keeps no entry for the new path", async () => {
    const moved = ".claude/skills/alpha-moved/SKILL.md";
    await h.runOnce(
      failing(() => {
        writeRel(root, moved, NEWER);
        declare({ ...CONCEPTS, alpha: { ...CONCEPTS.alpha, skill: moved } });
      })
    );
    assert.equal(entries().alpha?.path, ALPHA_PATH);
    // The unfinished concept's entry is put back; the session's config is kept in staging.
    assert.equal(JSON.parse(readRel(root, "scribe.config.json")).concepts.alpha.skill, CONCEPTS.alpha.skill);
    declare({ ...CONCEPTS, alpha: { ...CONCEPTS.alpha, skill: moved } });
    assertSkipped();
  });

  it("a concept the session declared is added", async () => {
    const skill = ".claude/skills/gamma/SKILL.md";
    await h.runOnce(failing(() => declare({ ...CONCEPTS, gamma: { globs: ["src/gamma/**"], skill } })));
    assert.deepEqual(entries().gamma, { path: skill, sha256: null });
  });
});

describe("the post-session config cannot be loaded", () => {
  it("the record holds the runner's own pre-session entries, not what the session wrote", async () => {
    await h.runOnce(
      failing(() => {
        writeRel(root, ALPHA_PATH, NEWER);
        writeRel(root, "scribe.config.json", "{ not json");
        fs.writeFileSync(record, JSON.stringify({ alpha: { path: ALPHA_PATH, sha256: sha(NEWER) } }));
      })
    );
    assert.equal(entries().alpha?.sha256, sha(found));
    assert.equal(entries().alpha?.path, ALPHA_PATH);
  });
});

describe("a write that fails, then one that succeeds", () => {
  it("the failed write reports why; the next write replaces the record and reports nothing", (t) => {
    if (process.getuid?.() === 0) return t.skip("root writes into a read-only directory");
    const staging = stagingDirFor(path.join(root, "scribe-output"));
    const dir = path.dirname(record);
    const want = { alpha: { path: ALPHA_PATH, sha256: sha(found) } };
    fs.chmodSync(dir, 0o500);
    let why: string | null;
    try {
      why = writeStagedBaselines(staging, want);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
    assert.notEqual(why, null, "the write into a read-only directory failed");
    assert.equal(writeStagedBaselines(staging, want), null);
    assert.equal(entries().alpha?.sha256, sha(found));
  });
});
