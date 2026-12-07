// The baseline record (`scribe-output/.update-skills.baseline.json`, update-staging.ts `baselinePathFor`):
// the SKILL.md each staged draft would replace, as its sha256 when the draft was staged. `--install-staged`
// refuses to write a draft over a SKILL.md that changed since (a newer edit is never overwritten silently);
// a missing or unparseable record counts as no record, and the output says the check was skipped. Real
// files, the built CLI (dist/cli.js), a project from buildBehindProject.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { baselinePathFor, readStagingManifest, stagingDirFor } from "./update-staging.js";
import {
  ALPHA_SKILL,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  makeBase,
  readRel,
  stageSkill,
  writeRel,
} from "./update-fixture.js";

const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";
const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
let base: string;
let root: string;
let staging: string;
let record: string;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const install = (args: string[] = []) => cg(root, ["refresh-skills", "--install-staged", "alpha", ...args], cleanEnv());
const text = (r: { stdout: string; stderr: string }) => r.stdout + r.stderr;

beforeEach(() => {
  assertDist();
  base = makeBase("cg-baseline-");
  root = buildBehindProject(base);
  staging = stagingDirFor(path.join(root, "scribe-output"));
  record = baselinePathFor(staging);
  stageSkill(staging, "alpha", REVISED);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** Writes the record: one entry for alpha with the given path and sha. */
function writeRecord(entry: unknown, file: string = ALPHA_REL): void {
  fs.writeFileSync(record, JSON.stringify({ alpha: { path: file, ...(entry as object) } }, null, 2) + "\n");
}

describe("the baseline record: where it is and what the staging readers see", () => {
  it("sits beside the staging directory, not inside it", () => {
    assert.equal(path.dirname(record), path.dirname(staging));
    assert.equal(path.basename(record), ".update-skills.baseline.json");
    assert.equal(record.startsWith(staging + path.sep), false);
  });

  it("a record next to the staging directory does not change what the manifest reader returns", () => {
    writeManifest([{ id: "alpha", action: "revised" }]);
    const before = readStagingManifest(staging);
    writeRecord({ sha256: sha(ALPHA_SKILL) });
    assert.deepEqual(readStagingManifest(staging), before);
    assert.deepEqual(before, [{ id: "alpha", action: "revised" }]);
  });
});

function writeManifest(concepts: { id: string; action: string }[]): void {
  fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify({ concepts }));
}

describe("--install-staged: no usable record means the check is skipped, and the output says so", () => {
  it("a missing record: installed, and the output names the skipped check and why", () => {
    const r = install();
    assert.equal(r.code, 0, text(r));
    assert.match(text(r), /stale-draft check skipped: .*\.update-skills\.baseline\.json is missing/);
    assert.equal(readRel(root, ALPHA_REL), REVISED);
  });

  it("an unparseable record: installed, the output says it is unreadable or not JSON", () => {
    fs.writeFileSync(record, "{ not json");
    const r = install();
    assert.equal(r.code, 0, text(r));
    assert.match(text(r), /stale-draft check skipped: .* is unreadable or not JSON/);
    assert.equal(readRel(root, ALPHA_REL), REVISED);
  });

  it("a record that is not an object: installed, the output says it is not a record", () => {
    fs.writeFileSync(record, "[]");
    const r = install();
    assert.equal(r.code, 0, text(r));
    assert.match(text(r), /stale-draft check skipped: .* is not a record/);
  });

  it("an entry for another path, or a malformed sha, is no record of this SKILL.md", () => {
    writeRecord({ sha256: sha(ALPHA_SKILL) }, ".claude/skills/other/SKILL.md");
    const other = install();
    assert.match(text(other), /stale-draft check skipped: no record of \.claude\/skills\/alpha\/SKILL\.md for alpha/);
    fs.rmSync(record);
    fs.writeFileSync(record, JSON.stringify({ alpha: { path: ALPHA_REL, sha256: 42 } }));
    const malformed = install();
    assert.match(text(malformed), /stale-draft check skipped: no record of/);
  });
});

describe("--install-staged: a SKILL.md changed since the draft was staged is never overwritten", () => {
  it("a newer edit (sha differs from the record): refused, nothing written, the edit kept", () => {
    const staged = readRel(root, ALPHA_REL);
    writeRecord({ sha256: sha(staged) });
    const edit = staged + "\nA newer hand edit made after staging.\n";
    writeRel(root, ALPHA_REL, edit);
    const r = install();
    assert.notEqual(r.code, 0, text(r));
    assert.match(text(r), /changed since the draft for alpha was staged: not installing .* over it/);
    assert.equal(readRel(root, ALPHA_REL), edit);
  });

  it("the same refusal with --print: still refused, and nothing is written", () => {
    writeRecord({ sha256: sha(readRel(root, ALPHA_REL)) });
    const edit = readRel(root, ALPHA_REL) + "\nA newer hand edit.\n";
    writeRel(root, ALPHA_REL, edit);
    const r = install(["--print"]);
    assert.notEqual(r.code, 0, text(r));
    assert.match(text(r), /changed since the draft for alpha was staged/);
    assert.equal(readRel(root, ALPHA_REL), edit);
  });

  it("a record matching the current SKILL.md: installed with no skipped line, and the record now holds the installed bytes", () => {
    writeRecord({ sha256: sha(readRel(root, ALPHA_REL)) });
    const r = install();
    assert.equal(r.code, 0, text(r));
    assert.equal(text(r).includes("stale-draft check skipped"), false, text(r));
    assert.equal(readRel(root, ALPHA_REL), REVISED);
    const after = JSON.parse(fs.readFileSync(record, "utf-8")) as Record<string, { path: string; sha256: string }>;
    assert.equal(after.alpha.sha256, sha(REVISED));
    assert.equal(after.alpha.path, ALPHA_REL);
  });

  it("the target already holds the draft: it loses nothing, so it is installed even when the record differs", () => {
    writeRecord({ sha256: sha("an older text") });
    writeRel(root, ALPHA_REL, REVISED);
    const r = install();
    assert.equal(r.code, 0, text(r));
    assert.equal(readRel(root, ALPHA_REL), REVISED);
  });
});

describe("--install-staged refusal without a store", () => {
  it("prints the stamp line alone and leaves the stale-draft record byte for byte", () => {
    const before = readRel(root, ALPHA_REL);
    stageSkill(staging, "alpha", REVISED);
    const entry = { alpha: { path: ALPHA_REL, sha256: sha(before) } };
    fs.writeFileSync(baselinePathFor(staging), JSON.stringify(entry, null, 2) + "\n");
    writeRel(root, ALPHA_REL, before + "\nA hand edit.\n");
    for (const f of ["graph.db", "graph.db-wal", "graph.db-shm"]) {
      fs.rmSync(path.join(root, "scribe-output", f), { force: true });
    }
    const recordBefore = fs.readFileSync(baselinePathFor(staging), "utf8");
    const r = install();
    assert.equal(r.code, 1, text(r));
    assert.match(text(r), / skills stamp alpha --bump minor$/m, text(r));
    assert.doesNotMatch(text(r), / extract alpha$/m, "no store, so no extract line");
    assert.equal(fs.readFileSync(baselinePathFor(staging), "utf8"), recordBefore, "the record is unchanged");
  });
});
