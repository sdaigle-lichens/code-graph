// What finishes a concept after a hand merge (task 087, second part): `refresh-skills --install-staged <id>` refusing
// a SKILL.md changed since its draft was staged prints the stamp (with bump), extract and apply to run next, in the
// run's command form, exits 1 and writes nothing; the runner's "To finish" for a concept left at step install names
// both paths. Real files, the built CLI (dist/cli.js), a project from buildBehindProject, a real hook-started run.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { baselinePathFor, stagingDirFor } from "./update-staging.js";
import { maybeStartUpdate, runUpdate, UPDATE_REPORT_FILE, type ClaudeRun, type UpdateLaunch } from "./update-run.js";
import { noticesAllowed } from "./hook-notice.js";
import {
  ALPHA_SKILL,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  DIST,
  makeBase,
  readRel,
  stageSkill,
  stagingFromPrompt,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";

let base: string;
let root: string;
let staging: string;
let before: string;
let edited: string;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const out = (r: { stdout: string; stderr: string }) => r.stdout + r.stderr;
const install = (args: string[] = []) => cg(root, ["refresh-skills", "--install-staged", "alpha", ...args], cleanEnv());

beforeEach(() => {
  assertDist();
  base = makeBase("cg-handmerge-");
  root = buildBehindProject(base);
  staging = stagingDirFor(path.join(root, "scribe-output"));
  before = readRel(root, ALPHA_REL);
  // The draft was staged over the SKILL.md as it was then (the record says so), and the user edited it since.
  stageSkill(staging, "alpha", REVISED);
  fs.writeFileSync(
    baselinePathFor(staging),
    JSON.stringify({ alpha: { path: ALPHA_REL, sha256: sha(before) } }, null, 2) + "\n"
  );
  edited = before + "\nA hand edit made after the draft was staged.\n";
  writeRel(root, ALPHA_REL, edited);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("refresh-skills --install-staged refuses a changed SKILL.md and says what finishes it", () => {
  it("exit 1, nothing written, and the stamp (bump), extract and apply to run after the hand merge, in order", () => {
    const r = install();
    assert.equal(r.code, 1, out(r));
    const text = out(r);
    assert.match(text, /changed since the draft for alpha was staged: not installing .* over it/);
    assert.match(text, /then run, from .* each alone:/);
    const stamp = text.search(/ skills stamp alpha --bump minor$/m);
    const extract = text.search(/ extract alpha$/m);
    const apply = text.search(/ apply alpha$/m);
    assert.ok(stamp > 0 && extract > stamp && apply > extract, `stamp, extract, apply in that order:\n${text}`);
    assert.match(text, /if the stamp exits 9, set the lines it prints with Edit/);
    assert.equal(readRel(root, ALPHA_REL), edited, "the hand edit is kept");
    assert.equal(fs.readFileSync(path.join(staging, "alpha", "SKILL.md"), "utf8"), REVISED, "the draft is kept");
  });

  it("the --print form names the same commands in the same form as the refusal (a non-refused state)", () => {
    const refused = out(install()).match(/^\s+(.*) skills stamp alpha --bump minor$/m);
    assert.ok(refused, "the refusal prints the stamp command");
    writeRel(root, ALPHA_REL, before);
    const printed = install(["--print"]);
    assert.equal(printed.code, 0, out(printed));
    const same = out(printed).match(/^\s+(.*) skills stamp alpha --bump minor$/m);
    assert.ok(same, out(printed));
    assert.equal(same[1], refused[1], "the same command form");
  });

  it("after the hand merge, the printed stamp, extract and apply finish the concept", () => {
    const text = out(install());
    const stamp = text.match(/^\s+(.*) skills stamp alpha --bump minor$/m);
    assert.ok(stamp, text);
    // The user merges by hand: the edit kept, the draft's new line carried over.
    writeRel(root, ALPHA_REL, edited + "\nThe total is the sum of the line prices, before any discount.\n");
    const merged = cg(root, ["skills", "stamp", "alpha", "--bump", "minor"], cleanEnv());
    assert.equal(merged.code, 0, out(merged));
    assert.match(readRel(root, ALPHA_REL), /1\.1/, "the stamp moved alpha to 1.1");
    assert.equal(cg(root, ["extract", "alpha"], cleanEnv()).code, 0, "extract after the merge");
    assert.equal(cg(root, ["apply", "alpha"], cleanEnv()).code, 0, "apply after the merge");
  });
});

describe("the runner's To finish for a concept left at step install names both paths", () => {
  it("the report's To finish: the install-staged path when the SKILL.md holds the record or the draft, else the hand merge and its commands", async () => {
    // The session stages a revision of alpha, then the SKILL.md is edited while it runs: the install refuses it.
    const EDITED_DURING_RUN = ALPHA_SKILL + "\nA newer hand edit, made while the session ran.\n";
    let launches: UpdateLaunch[] = [];
    const env = cleanEnv();
    const trigger = await maybeStartUpdate(root, {
      env,
      noticesAllowed: noticesAllowed(JSON.stringify({ hook_event_name: "Stop" }), env),
      claudeAvailable: () => true,
      spawn: (l) => {
        launches.push(l);
      },
      cliScript: DIST,
    });
    assert.equal(trigger.started, true, trigger.reason);
    const [launch] = launches as [UpdateLaunch];
    writeRel(root, ALPHA_REL, before);
    const claude: ClaudeRun = async (args) => {
      const s = stagingFromPrompt(args[1] as string);
      stageSkill(s, "alpha", REVISED);
      writeManifest(s, [{ id: "alpha", action: "revised" }]);
      writeRel(root, ALPHA_REL, EDITED_DURING_RUN);
      return { code: 0, stdout: "done", stderr: "" };
    };
    await runUpdate(root, launch.lockToken, launch.concepts, { claude, env: cleanEnv(), cliScript: DIST });
    const report = readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE));
    const at = report.indexOf("## To finish");
    assert.ok(at >= 0, report);
    const finish = report.slice(at);
    assert.match(finish, /refresh-skills --install-staged alpha/, finish);
    assert.match(finish, /holds what it did before the run, or the staged file/, finish);
    assert.match(
      finish,
      /Else \(it changed, and `[^`]*refresh-skills --install-staged alpha` refuses it\): carry over by hand into `\.claude\/skills\/alpha\/SKILL\.md`/,
      finish
    );
    assert.match(finish, /skills stamp alpha --bump minor/, finish);
    assert.equal(readRel(root, ALPHA_REL), EDITED_DURING_RUN, "the edit made during the run is kept");
  });
});
