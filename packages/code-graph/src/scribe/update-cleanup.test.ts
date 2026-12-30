// The unattended cleanup of an oversized concept skill: when the hook starts one, what the runner accepts from
// the session, its commit, and everything being put back when a step fails. The session is injected; extract
// and apply are the built CLI.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import { runCleanupOnly } from "./cleanup-run.js";
import { CLEANUP_FAILURES_FILE } from "./state-ignore.js";
import { commitHelpers, stageRevisedAlpha, stagingFromSession } from "./update-commit-fixture.js";
import { assertDist, buildBehindProject, cleanEnv, DIST, git, mustCg, readRel, writeRel } from "./update-fixture.js";
import {
  claimUpdateRun,
  type ClaudeRun,
  conceptsBehindHead,
  maybeStartUpdate,
  type TriggerDeps,
  type UpdateLaunch,
  updateHookMessage,
  UPDATE_REPORT_FILE,
} from "./update-run.js";

const BETA = ".claude/skills/beta/SKILL.md";
const FILLER = "A sentence that repeats what the code already says, once more for the record.\n";

let base: string;
let root: string;
const { runOnce, head, committedFiles, status } = commitHelpers(() => root);

before(assertDist);
beforeEach(() => {
  base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "cg-cleanup-"));
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** Grows beta's SKILL.md past 20 KB and commits it. */
function growBeta(): string {
  const grown = readRel(root, BETA) + "\n" + FILLER.repeat(300);
  writeRel(root, BETA, grown);
  git(root, "add", BETA);
  git(root, "commit", "-q", "-m", "beta: a much longer skill");
  return grown;
}

/** A trimmed copy that passes the checks: half of the filler gone. */
const trim = (text: string) => text.replace(FILLER.repeat(150), "");

const draftDir = (args: string[]) =>
  /cleanup-skill (\S+) unattended/.exec(args[args.indexOf("-p") + 1] as string)?.[1] as string;

/** A session that rewrites the staged SKILL.md with `edit`. */
const cleaning =
  (edit: (text: string, dir: string) => string): ClaudeRun =>
  async (args) => {
    const file = path.join(draftDir(args), "SKILL.md");
    fs.writeFileSync(file, edit(fs.readFileSync(file, "utf8"), path.dirname(file)));
    return { code: 0, stdout: "trimmed", stderr: "" };
  };

async function cleanup(claude: ClaudeRun) {
  const claim = claimUpdateRun(path.join(root, "scribe-output"), {
    by: "hook",
    concepts: ["beta"],
    now: Date.now(),
    interval: 0,
    keepLock: true,
    cleanupOnly: true,
  });
  assert.ok(claim.claimed);
  await runCleanupOnly(root, claim.token, { claude, env: cleanEnv(), cliScript: DIST });
  return {
    report: readRel(root, `scribe-output/${UPDATE_REPORT_FILE}`),
    state: JSON.parse(readRel(root, "scribe-output/.update-skills.json")) as Record<string, unknown>,
  };
}

async function trigger(deps: TriggerDeps = {}) {
  const launches: UpdateLaunch[] = [];
  const t = await maybeStartUpdate(root, {
    env: cleanEnv(),
    behind: async () => [],
    claudeAvailable: () => true,
    spawn: (l) => launches.push(l),
    cliScript: DIST,
    ...deps,
  });
  return { t, launches };
}

describe("unattended skill cleanup: covered concepts", () => {
  it("a cleanup-only run stamps them and commits that by itself", async () => {
    const alpha = ".claude/skills/alpha/SKILL.md";
    mustCg(root, ["skills", "stamp", "alpha", "--bump", "minor", "--reviewed"]);
    git(root, "commit", "-q", "-m", "alpha: reviewed", alpha);
    writeRel(root, alpha, readRel(root, alpha) + "\nUpdated with the code.\n");
    writeRel(root, "src/alpha/more.ts", "export const more = 1;\n");
    git(root, "add", alpha, "src/alpha/more.ts");
    git(root, "commit", "-q", "-m", "alpha: code and skill");
    growBeta();
    const before = readRel(root, alpha);
    const start = head();
    let sessions = 0;

    const r = await cleanup(async (args, o) => {
      sessions++;
      return cleaning(trim)(args, o);
    });

    assert.equal(sessions, 1, "the cleanup session only");
    assert.notEqual(readRel(root, alpha), before, r.report);
    assert.match(r.report, /## Stamped without a session[\s\S]*- alpha: /);
    assert.equal(git(root, "log", "--format=%H", `${start}..HEAD`).trim().split("\n").length, 2, r.report);
    assert.equal(r.state.complete, true, r.report);
    assert.deepEqual(status(), []);
    assert.deepEqual(await conceptsBehindHead(root), []);
  });
});

describe("unattended skill cleanup: the trigger", () => {
  it("starts a cleanup-only run for a committed oversized skill when no concept is behind", async () => {
    growBeta();
    const { t, launches } = await trigger();
    assert.equal(t.started, true, t.reason);
    assert.equal(launches[0]?.cleanupOnly, true);
    assert.deepEqual(launches[0]?.concepts, ["beta"]);
    assert.match(updateHookMessage(t, {}) ?? "", /Cleaning up the beta skill, which has grown too long/);
  });

  it("starts nothing for small skills, uncommitted edits, a recent failure, or cleanups turned off", async () => {
    assert.equal((await trigger()).t.started, false, "small skills");
    const grown = growBeta();

    writeRel(root, BETA, grown + "being edited\n");
    assert.equal((await trigger()).t.started, false, "uncommitted edit");
    writeRel(root, BETA, grown);

    assert.equal((await trigger({ env: cleanEnv({ CODE_GRAPH_AUTO_COMMIT: "0" }) })).t.started, false, "no commits");

    const failure = { beta: { at: Date.now() - 60_000, why: "refused" } };
    writeRel(root, `scribe-output/${CLEANUP_FAILURES_FILE}`, JSON.stringify(failure));
    assert.equal((await trigger()).t.started, false, "failed a minute ago");
    fs.rmSync(path.join(root, "scribe-output", CLEANUP_FAILURES_FILE));

    const config = JSON.parse(readRel(root, "scribe.config.json")) as { skills?: object };
    config.skills = { ...config.skills, cleanup: false };
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2));
    assert.equal((await trigger()).t.started, false, "turned off");
  });

  it("names an undeclared concept skill once, and only to a stop a person can answer", async () => {
    writeRel(root, ".claude/skills/rail/SKILL.md", readRel(root, BETA).replaceAll("beta", "rail"));
    assert.equal((await trigger({ noticesAllowed: false })).t.undeclared, undefined);
    const { t } = await trigger();
    assert.deepEqual(t.undeclared, [{ id: "rail", path: ".claude/skills/rail/SKILL.md" }]);
    const message = updateHookMessage(t, {}) ?? "";
    assert.match(message, /rail is not in scribe\.config\.json/);
    assert.match(message, /^ {4}→ \/code-graph:add-concept rail$/m);
    assert.equal((await trigger()).t.undeclared, undefined);
  });
});

describe("unattended skill cleanup: the run", () => {
  it("installs a smaller draft, records its size and commits the skill alone", async () => {
    growBeta();
    const { report, state } = await cleanup(
      cleaning((text, dir) => {
        fs.mkdirSync(path.join(dir, "sub-concepts"));
        fs.writeFileSync(path.join(dir, "sub-concepts", "labels.md"), "# Labels\n");
        return trim(text) + "\nSee [labels](sub-concepts/labels.md).\n";
      })
    );
    assert.match(report, /- result: .* KB -> .* KB/);
    assert.match(git(root, "log", "-1", "--format=%s"), /^docs\(skills\): unattended cleanup \(beta /);
    assert.ok(committedFiles().includes(BETA));
    assert.ok(committedFiles().includes(".claude/skills/beta/sub-concepts/labels.md"));
    assert.ok(committedFiles().every((f) => f.includes("beta")));
    assert.deepEqual(status(), []);
    assert.match(readRel(root, BETA), /cleaned-size: /);
    assert.equal(state.complete, true);
    assert.match(String(state.cleanup), /^Cleaned up beta: .*undo: git revert /);
    assert.ok(!fs.existsSync(path.join(root, "scribe-output/cleanup-staging")));
    assert.equal((await trigger({ intervalMinutes: 0 })).t.started, false, "not due again");
    assert.ok(!(await conceptsBehindHead(root)).includes("beta"));
  });

  it("deletes a sub-file the session emptied", async () => {
    const sub = ".claude/skills/beta/sub-concepts/old.md";
    writeRel(root, sub, "# Old\n");
    git(root, "add", sub);
    growBeta();
    await cleanup(
      cleaning((text, dir) => {
        fs.writeFileSync(path.join(dir, "sub-concepts", "old.md"), "");
        return trim(text);
      })
    );
    assert.ok(!fs.existsSync(path.join(root, sub)));
    assert.ok(committedFiles().includes(sub));
    assert.deepEqual(status(), []);
  });

  it("records the size and keeps the text when the session cut nothing", async () => {
    growBeta();
    const { state } = await cleanup(cleaning((text) => text));
    assert.match(String(state.cleanup), /left it as it is/);
    assert.ok(readRel(root, BETA).includes(FILLER.repeat(300)));
    assert.equal((await trigger({ intervalMinutes: 0 })).t.started, false);
  });

  const refusals: [string, (text: string) => string, RegExp][] = [
    ["changes the metadata", (t) => trim(t).replace(/version: .*/, 'version: "9.0"'), /name or metadata/],
    ["cuts nearly everything", (t) => t.replace(FILLER.repeat(300), ""), /too much for one cleanup/],
    ["links to a missing file", (t) => trim(t) + "\nSee sub-concepts/gone.md\n", /missing sub-concepts\/gone\.md/],
  ];
  for (const [what, edit, why] of refusals) {
    it(`refuses a draft that ${what}, and leaves the skill alone for a day`, async () => {
      const grown = growBeta();
      const at = head();
      const { report, state } = await cleanup(cleaning(edit));
      assert.match(report, why);
      assert.equal(state.complete, false);
      assert.equal(readRel(root, BETA), grown);
      assert.equal(head(), at);
      assert.equal((await trigger({ intervalMinutes: 0 })).t.started, false);
    });
  }

  it("keeps an edit made to the skill while the session ran", async () => {
    const grown = growBeta();
    const { report } = await cleanup(
      cleaning((text) => {
        writeRel(root, BETA, grown + "edited meanwhile\n");
        return trim(text);
      })
    );
    assert.match(report, /edited while the session ran/);
    assert.equal(readRel(root, BETA), grown + "edited meanwhile\n");
  });

  it("puts every file back when git refuses the commit", async () => {
    const grown = growBeta();
    const at = head();
    const ast = readRel(root, "scribe-output/beta.ast.json");
    fs.writeFileSync(path.join(root, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { report } = await cleanup(cleaning(trim));
    assert.match(report, /could not be committed/);
    assert.equal(head(), at);
    assert.equal(readRel(root, BETA), grown);
    assert.equal(readRel(root, "scribe-output/beta.ast.json"), ast);
    assert.deepEqual(status(), []);
  });

  it("ends as a skip, with nothing recorded against the skill, when claude is not logged in", async () => {
    growBeta();
    const { state } = await cleanup(async () => ({ code: 1, stdout: "Not logged in", stderr: "" }));
    assert.equal(state.skipped, "not-logged-in");
    assert.ok(!fs.existsSync(path.join(root, "scribe-output", CLEANUP_FAILURES_FILE)));
  });

  it("runs after an update run's own commit, as a second commit", async () => {
    growBeta();
    const at = head();
    let cleanupTools: string[] = [];
    const { report, state } = await runOnce(async (args, o) => {
      if (args[args.indexOf("-p") + 1]?.includes("cleanup-skill")) {
        cleanupTools = args.slice(args.indexOf("--allowedTools") + 1);
        return cleaning(trim)(args, o);
      }
      stageRevisedAlpha(stagingFromSession(args));
      return { code: 0, stdout: "session output", stderr: "" };
    });
    const subjects = git(root, "log", "--format=%s", `${at}..HEAD`).trim().split("\n");
    assert.equal(subjects.length, 2);
    assert.match(subjects[0] as string, /unattended cleanup \(beta/);
    assert.match(subjects[1] as string, /unattended update \(alpha/);
    assert.match(report, /## Skill cleanup/);
    assert.equal(state.complete, true);
    const edits = cleanupTools.filter((t) => t.startsWith("Edit("));
    assert.ok(edits.length > 0 && edits.every((t) => t.includes("cleanup-staging")), edits.join(" "));
    assert.ok(!cleanupTools.some((t) => t.includes("cli.js")));
  });
});

describe("the cleanup session's usage and text in the report (task 113)", () => {
  const RESULT = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Trimmed beta.",
    total_cost_usd: 0.5,
    modelUsage: {
      "model-c": { inputTokens: 7, outputTokens: 8, cacheReadInputTokens: 9, cacheCreationInputTokens: 0 },
    },
  });

  it("shows the cleanup session's tokens, cost and model, and its text readably", async () => {
    growBeta();
    const { report } = await cleanup(async (args, o) => ({ ...(await cleaning(trim)(args, o)), stdout: RESULT }));
    assert.ok(
      report.includes(
        "- cleanup session usage: model model-c; tokens: input 7, output 8, cache read 9, cache write 0; cost $0.5000"
      ),
      report
    );
    assert.match(report, /Trimmed beta\./);
    assert.doesNotMatch(report, /"subtype"/);
  });

  it("says the cleanup usage is unavailable for plain text, and the cleanup still lands", async () => {
    const grown = growBeta();
    const { report } = await cleanup(cleaning(trim));
    assert.match(report, /- cleanup session usage: unavailable \(claude gave no token, cost or model figures\)/);
    assert.notEqual(readRel(root, BETA), grown);
  });
});
