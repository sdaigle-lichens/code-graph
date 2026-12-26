// When a concept skill is due for a cleanup, and the size recorded after one.

import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planStamp } from "./concept-skills.js";
import { checkConceptSkills } from "./report.js";
import {
  bodyBytes,
  DEFAULT_CLEANUP_LIMITS,
  measureSkill,
  oversizedParts,
  planCleanedSize,
  readCleanupLimits,
} from "./skill-size.js";

const KB = 1024;
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-skill-size-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function write(rel: string, content: string): string {
  const p = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

const skill = (body: string, extra = "") =>
  `---\nname: auth\ndescription: "x"\nmetadata:\n  type: concept-skill\n  version: "1.0"\n  last-update: \n${extra}---\n${body}`;

const due = (kb: number, cleaned: number | null = null, subKb = 0, cleanedSub: number | null = null) =>
  oversizedParts(
    {
      body: kb * KB,
      sub: subKb * KB,
      cleanedBody: cleaned === null ? null : cleaned * KB,
      cleanedSub: cleanedSub === null ? null : cleanedSub * KB,
    },
    DEFAULT_CLEANUP_LIMITS
  ).map((p) => p.part);

describe("skill size", () => {
  it("a skill never cleaned is due over 20 KB only", () => {
    assert.deepEqual(due(20), []);
    assert.deepEqual(due(20.1), ["SKILL.md"]);
  });

  it("a cleaned skill is due once it grew 25%, even under 20 KB, and never under 10 KB", () => {
    assert.deepEqual(due(14.9, 12), []);
    assert.deepEqual(due(15, 12), ["SKILL.md"]);
    assert.deepEqual(due(9.9, 4), []);
    // A skill that is still over the cap after its cleanup is not cleaned again until it grows.
    assert.deepEqual(due(26, 24), []);
  });

  it("sub-concepts have their own higher limit, and the part furthest over comes first", () => {
    assert.deepEqual(due(5, null, 60), []);
    assert.deepEqual(due(5, null, 61), ["sub-concepts"]);
    assert.deepEqual(due(5, null, 40, 30), ["sub-concepts"]);
    assert.deepEqual(due(22, null, 120), ["sub-concepts", "SKILL.md"]);
  });

  it("measures the body without its frontmatter, and the sub-files apart", () => {
    const p = write("s/SKILL.md", skill("é".repeat(10)));
    write("s/sub-concepts/a.md", "12345");
    write("s/sub-concepts/b.txt", "ignored");
    assert.deepEqual(measureSkill(p), { body: 20, sub: 5, cleanedBody: null, cleanedSub: null });
    assert.equal(bodyBytes("---\r\nname: a\r\n---\r\nabc"), 3);
    assert.equal(bodyBytes("no frontmatter"), 14);
  });

  it("records the sizes in the metadata block; a stamp keeps them and recording twice changes nothing", () => {
    const p = write("s/SKILL.md", skill("12345\n"));
    const plan = planCleanedSize(p);
    assert.equal(plan.content, skill("12345\n", "  cleaned-size: 6\n  cleaned-sub-size: 0\n"));
    fs.writeFileSync(p, plan.content);
    assert.equal(planCleanedSize(p).changed, false);
    assert.equal(measureSkill(p).cleanedBody, 6);
    assert.match(planStamp(p, { version: "1.1", lastUpdate: "abc" }).content, /\n {2}cleaned-size: 6\n/);
  });

  it("reads the limits from skills.cleanup, ignores bad values, and false turns the rule off", () => {
    const cleanup = (value: unknown) => write("scribe.config.json", JSON.stringify({ skills: { cleanup: value } }));
    assert.deepEqual(readCleanupLimits(tmp), DEFAULT_CLEANUP_LIMITS);
    cleanup({ max_kb: 30, min_kb: -1, growth_percent: "x" });
    assert.deepEqual(readCleanupLimits(tmp), { ...DEFAULT_CLEANUP_LIMITS, maxBytes: 30 * KB });
    cleanup(false);
    assert.equal(readCleanupLimits(tmp), null);
  });

  it("skills check lists an oversized skill as a warning", async () => {
    write("scribe.config.json", JSON.stringify({ concepts: { auth: { globs: ["src/**"] } } }));
    write(".claude/skills/auth/SKILL.md", skill("a".repeat(21 * KB)));
    const report = await checkConceptSkills(tmp);
    assert.equal(report.ok, true);
    assert.deepEqual(report.oversized, [
      {
        concept: "auth",
        path: ".claude/skills/auth/SKILL.md",
        parts: [{ part: "SKILL.md", bytes: 21 * KB, limit: 20 * KB, cleaned: null }],
      },
    ]);
  });
});
