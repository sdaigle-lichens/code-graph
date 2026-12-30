// The unattended run's install step (update-staging.ts) and the runner around it (runUpdate): the
// fail-safes (a failed or missing staged file, a missing manifest, a claude that did not exit 0) leave
// every SKILL.md and scribe.config.json byte-identical and never advance the repo-level record; a refused
// write (EACCES, a stamp exit 9, a read-only graph store) ends the run INCOMPLETE and names the refused
// path; automatic adds, removals and renames keep their enriched data. The claude process is the only
// injected piece (a session that writes the staging directory); the CLI each step runs is the real built
// CLI, and a CLI wrapper only changes the filesystem (a chmod) between two real steps where a test needs a
// refusal the sandbox would produce.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { type ClaudeRun, claimUpdateRun, runUpdate, UPDATE_REPORT_FILE } from "./update-run.js";
import { type CliRun, baselinePathFor, nodeCli, stagingDirFor } from "./update-staging.js";
import type { JustifyingCommit } from "../skills/report.js";
import {
  ALPHA_SKILL,
  ALPHA_SRC,
  BETA_SKILL,
  BETA_SRC,
  DIST,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  enrich,
  enrichedKeys,
  git,
  gitInitCommit,
  makeBase,
  mustCg,
  readRel,
  stagingFromPrompt,
  stateOf,
  stageSkill,
  writeManifest,
  writeProjectFiles,
  writeRel,
} from "./update-fixture.js";

const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";
const RESTORE: (() => void)[] = [];
let base: string;
let root: string;
let stateDir: string;
let staging: string;
let alphaSkill: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = buildBehindProject(base);
  stateDir = path.join(root, "scribe-output");
  staging = stagingDirFor(stateDir);
  alphaSkill = path.join(root, ".claude/skills/alpha/SKILL.md");
});
afterEach(() => {
  for (const undo of RESTORE.splice(0).reverse()) {
    try {
      undo();
    } catch {
      // the path was removed by the test itself
    }
  }
  fs.rmSync(base, { recursive: true, force: true });
});

/** A claude process that writes what `write` stages and exits `code`. The prompt's staging dir is the one used. */
function session(write: (staging: string) => void, code = 0): ClaudeRun {
  return async (args) => {
    write(stagingFromPrompt(args[args.indexOf("-p") + 1] as string));
    return { code, stdout: "session output", stderr: "" };
  };
}

/** The real CLI, with a log of every call and an optional hook that runs before each call (a chmod). */
function recordingCli(calls: string[][], before?: (args: string[]) => void): CliRun {
  const real = nodeCli(DIST, root);
  return async (args) => {
    calls.push(args);
    before?.(args);
    return real(args);
  };
}

/** One runner pass for `concepts` (default alpha), claimed the way the hook claims it. */
async function runOnce(claude: ClaudeRun, o: { cli?: CliRun; concepts?: string[] } = {}) {
  const claim = claimUpdateRun(stateDir, {
    by: "hook",
    concepts: ["alpha"],
    now: Date.now(),
    interval: 0,
    keepLock: true,
  });
  assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
  const code = await runUpdate(root, claim.token, o.concepts ?? ["alpha"], {
    claude,
    env: cleanEnv(),
    cliScript: DIST,
    ...(o.cli ? { cli: o.cli } : {}),
  });
  return {
    code,
    report: readRel(root, path.join("scribe-output", UPDATE_REPORT_FILE)),
    state: stateOf(root),
    lockExists: fs.existsSync(path.join(stateDir, ".refresh-skills.lock")),
  };
}

/** Writes a revised alpha SKILL.md and a manifest that names it. */
function stageRevisedAlpha(s: string): void {
  stageSkill(s, "alpha", REVISED);
  writeManifest(s, [{ id: "alpha", action: "revised" }]);
}

function repoLevelStamps(calls: string[][]): string[][] {
  return calls.filter((a) => a[0] === "skills" && a[1] === "stamp" && !a.some((x) => x === "alpha" || x === "beta"));
}

describe("the install step on a complete run", () => {
  it("installs the staged SKILL.md, stamps it, re-applies it, advances the record and removes the staging dir", async () => {
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => stageRevisedAlpha(s)),
      { cli: recordingCli(calls) }
    );
    assert.equal(r.code, 0);
    assert.match(r.report, /^- result: complete$/m);
    assert.equal(r.state?.complete, true);
    const installed = readRel(root, ".claude/skills/alpha/SKILL.md");
    assert.ok(installed.includes("before any discount"), "the staged text is what got installed");
    assert.match(installed, /1\.1/, "the revised skill was stamped minor (1.0 to 1.1)");
    assert.ok(calls.some((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("alpha") && a.includes("minor")));
    assert.ok(
      calls.some((a) => a[0] === "extract" && a.includes("alpha")),
      "extract ran on the installed concept"
    );
    assert.ok(
      calls.some((a) => a[0] === "apply" && a.includes("alpha") && a.includes("--approve-unambiguous-renames"))
    );
    assert.equal(repoLevelStamps(calls).length, 1, "the repo-level record advanced once, after the concept");
    assert.equal(fs.existsSync(staging), false, "the staging dir is removed on a complete run");
    assert.equal(r.lockExists, false, "the lock is released");
  });
});

describe("a staging directory that cannot be removed after a complete install", () => {
  it("the run stays complete and the lock is released; the report notes the directory left behind", async () => {
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => stageRevisedAlpha(s)),
      {
        cli: recordingCli(calls, (args) => {
          // Just before the repo-level stamp (the last step before the removal), the staged concept's folder
          // becomes read-only: rmSync cannot unlink its SKILL.md. The stamp itself never reads staging.
          if (args.join(" ") === "skills stamp --bump minor") {
            const dir = path.join(staging, "alpha");
            fs.chmodSync(dir, 0o555);
            RESTORE.push(() => fs.chmodSync(dir, 0o755));
          }
        }),
      }
    );
    assert.equal(r.code, 0);
    assert.match(r.report, /^- result: complete$/m, "a leftover directory fails nothing");
    assert.equal(r.state?.complete, true);
    assert.match(r.report, /the staging directory could not be removed: /, "the report says what was left");
    assert.equal(fs.existsSync(path.join(staging, "alpha", "SKILL.md")), true, "the leftover is still there");
    assert.match(readRel(root, ".claude/skills/alpha/SKILL.md"), /1\.1/, "the install and its stamp stand");
    assert.equal(r.lockExists, false, "the lock is released");
  });
});

describe("fail-safes: nothing installed, record not advanced, reported INCOMPLETE", () => {
  it("a missing manifest installs nothing, makes no CLI call and names the manifest", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED); // staged, but no manifest.json
      }),
      { cli: recordingCli(calls) }
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, /no valid manifest\.json in the staging directory/);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "alpha's SKILL.md is byte-identical");
    assert.equal(calls.length, 0, "no stamp, extract or apply ran");
    assert.equal(r.state?.complete, false);
    assert.equal(fs.existsSync(staging), true, "the staging dir is kept for the next look");
  });

  it("a manifest entry marked failed installs nothing and blocks the repo-level record", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        writeManifest(s, [{ id: "alpha", action: "failed", reason: "the diff was unreadable" }]);
      }),
      { cli: recordingCli(calls) }
    );
    assert.match(r.report, /^- failed: alpha: the session could not revise it: the diff was unreadable$/m);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before);
    assert.equal(repoLevelStamps(calls).length, 0, "the repo-level record was not advanced");
    assert.equal(r.state?.complete, false);
  });

  it("a concept in scope but missing from the manifest is a failure, not a silent pass", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        writeManifest(s, []); // alpha is in scope and not listed
      }),
      { cli: recordingCli(calls) }
    );
    assert.match(r.report, /^- failed: alpha: missing from the manifest$/m);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before);
    assert.equal(calls.length, 0);
    assert.equal(r.state?.complete, false);
  });

  it("a revised entry with no staged SKILL.md installs nothing for that concept", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const r = await runOnce(
      session((s) => {
        writeManifest(s, [{ id: "alpha", action: "revised" }]); // no alpha/SKILL.md staged
      })
    );
    assert.match(
      r.report,
      /^- failed: alpha: revised in the manifest but no staged alpha\/SKILL\.md or sub-concepts file$/m
    );
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before);
    assert.equal(r.state?.complete, false);
  });

  it("a claude run that exits non-zero installs nothing, even when it staged a complete revision", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => stageRevisedAlpha(s), 1),
      { cli: recordingCli(calls) }
    );
    assert.equal(r.code, 1);
    assert.match(r.report, /^- claude exit: 1$/m);
    assert.match(r.report, /claude did not exit 0, so nothing staged was installed/);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "nothing was installed");
    assert.equal(calls.length, 0);
    assert.equal(fs.existsSync(path.join(staging, "alpha", "SKILL.md")), true, "the staged work is kept");
    assert.equal(r.state?.complete, false);
  });
});

describe("refused writes end the run INCOMPLETE and name the refused path", () => {
  it("a real EACCES on the installed SKILL.md (read-only file) is refused, named and not stamped", async () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        fs.chmodSync(alphaSkill, 0o444); // the file the runner must overwrite is not writable
        RESTORE.push(() => fs.chmodSync(alphaSkill, 0o644));
      }),
      { cli: recordingCli(calls) }
    );
    assert.equal(r.code, 0, "claude itself exited 0; the runner refused the install");
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, new RegExp(`^- refused: EACCES on ${escapeRe(alphaSkill)}$`, "m"));
    assert.match(r.report, /^- sandboxed: the hook runner was sandboxed/m);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "the refused file is unchanged");
    assert.equal(calls.length, 0, "nothing was stamped or applied after the refusal");
    assert.equal(r.state?.complete, false);
  });

  it("a stamp refused with EACCES (exit 9) is named with its path and blocks the repo-level record", async () => {
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => stageRevisedAlpha(s)),
      {
        cli: recordingCli(calls, (args) => {
          // Between the install (a writable copy) and the stamp (a write into the same file), the file
          // becomes read-only: the stamp is refused, as a sandboxed write would be.
          if (args[0] === "skills" && args[1] === "stamp" && args.includes("alpha")) {
            fs.chmodSync(alphaSkill, 0o444);
            RESTORE.push(() => fs.chmodSync(alphaSkill, 0o644));
          }
        }),
      }
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, new RegExp(escapeRe(alphaSkill)), "the refused SKILL.md path is named");
    assert.equal(repoLevelStamps(calls).length, 0, "no repo-level stamp after a refused stamp");
    assert.equal(r.state?.complete, false);
  });

  it("a read-only graph store is reported as SQLITE_READONLY naming graph.db, and the run is INCOMPLETE", async () => {
    const dbPath = path.join(stateDir, "graph.db");
    const r = await runOnce(
      session((s) => stageRevisedAlpha(s)),
      {
        cli: recordingCli([], (args) => {
          if (args[0] === "apply") {
            fs.chmodSync(dbPath, 0o444);
            RESTORE.push(() => fs.chmodSync(dbPath, 0o644));
          }
        }),
      }
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, new RegExp(`^- refused: SQLITE_READONLY on ${escapeRe(dbPath)}$`, "m"));
    assert.equal(r.state?.complete, false);
  });
});

describe("a failed graph refresh leaves no fresh stamp", () => {
  for (const failing of ["extract", "apply"] as const) {
    it(`a failed ${failing} after the install restores the SKILL.md (stamp included) and ends INCOMPLETE`, async () => {
      const before = readRel(root, ".claude/skills/alpha/SKILL.md");
      const calls: string[][] = [];
      const real = recordingCli(calls);
      const r = await runOnce(
        session((s) => stageRevisedAlpha(s)),
        {
          cli: async (args) =>
            args[0] === failing
              ? (calls.push(args), { code: 1, stdout: "", stderr: `error: ${failing} broke` })
              : real(args),
        }
      );
      assert.ok(
        calls.some((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("alpha")),
        "the stamp ran before the refresh"
      );
      assert.match(r.report, /^- result: INCOMPLETE/m);
      assert.match(r.report, new RegExp(`^- failed: ${failing} alpha.* exited 1: error: ${failing} broke$`, "m"));
      assert.match(r.report, /^- alpha: \.claude\/skills\/alpha\/SKILL\.md restored, not stamped/m);
      assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "no revision or fresh stamp is left");
      assert.equal(repoLevelStamps(calls).length, 0, "the repo-level record was not advanced");
      assert.equal(fs.existsSync(path.join(staging, "alpha", "SKILL.md")), true, "the revision is kept in staging");
      assert.equal(r.state?.complete, false);
      assert.equal(r.lockExists, false);
    });
  }
});

describe("a read-only run directory", () => {
  it("when the state dir cannot be written, the runner does not throw: it ends the run and releases the lock", async () => {
    const claim = claimUpdateRun(stateDir, {
      by: "hook",
      concepts: ["alpha"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.equal(claim.claimed, true);
    fs.chmodSync(stateDir, 0o555);
    RESTORE.push(() => fs.chmodSync(stateDir, 0o755));
    let threw: unknown = null;
    let code: number | null | undefined;
    try {
      code = await runUpdate(root, claim.token, ["alpha"], {
        claude: session(() => {}),
        env: cleanEnv(),
        cliScript: DIST,
      });
    } catch (err) {
      threw = err;
    }
    assert.equal(threw, null, `runUpdate must not throw on a read-only state dir: ${(threw as Error | null)?.message}`);
    assert.equal(code, null, "claude was never started (its staging dir could not be created)");
  });
});

describe("automatic adds, removals and renames keep their enriched data", () => {
  it("an added concept (a new directory of code) is installed, stamped 1.0 and built, with no question", async () => {
    // The session edits scribe.config.json (the one config edit the allowlist grants) and stages the new skill.
    const configPath = path.join(root, "scribe.config.json");
    const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as { concepts: Record<string, unknown> };
    writeRel(
      root,
      "src/gamma/g.ts",
      "/** Doubles a number. */\nexport function doubled(n: number): number {\n  return n * 2;\n}\n"
    );
    const GAMMA_SKILL =
      "---\nname: gamma\ndescription: Doubling helpers (gamma concept).\n---\n\n# gamma\n\n`src/gamma/g.ts` exports `doubled(n)`.\n";
    const r = await runOnce(
      session((s) => {
        cfg.concepts.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
        fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n");
        stageSkill(s, "gamma", GAMMA_SKILL);
        writeManifest(s, [
          { id: "alpha", action: "untouched", reason: "no change" },
          { id: "gamma", action: "created", reason: "a new directory of code" },
        ]);
      }),
      { concepts: ["alpha"] }
    );
    assert.equal(r.state?.complete, true, `the add completes: ${r.report}`);
    assert.match(readRel(root, ".claude/skills/gamma/SKILL.md"), /1\.0/);
    assert.ok(fs.existsSync(path.join(root, "scribe-output", "gamma.ast.json")), "gamma was extracted");
  });

  it("a run that adds a concept and then fails leaves scribe.config.json and the SKILL.md as it found them", async () => {
    const configPath = path.join(root, "scribe.config.json");
    const configBefore = fs.readFileSync(configPath, "utf8");
    const cfg = JSON.parse(configBefore) as { concepts: Record<string, unknown> };
    writeRel(
      root,
      "src/gamma/g.ts",
      "/** Doubles. */\nexport function doubled(n: number): number {\n  return n * 2;\n}\n"
    );
    const real = nodeCli(DIST, root);
    const failingApply: CliRun = async (args) =>
      args[0] === "apply" ? { code: 1, stdout: "", stderr: "error: boom" } : real(args);
    const r = await runOnce(
      session((s) => {
        cfg.concepts.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
        fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n");
        stageSkill(s, "gamma", "---\nname: gamma\ndescription: Doubling (gamma).\n---\n\n# gamma\n\n`doubled`.\n");
        writeManifest(s, [
          { id: "alpha", action: "untouched" },
          { id: "gamma", action: "created" },
        ]);
      }),
      { cli: failingApply }
    );
    assert.equal(r.state?.complete, false);
    assert.equal(fs.readFileSync(configPath, "utf8"), configBefore, "config as the run found it");
    assert.equal(fs.existsSync(path.join(root, ".claude/skills/gamma/SKILL.md")), false, "no SKILL.md left");
    assert.match(r.report, /gamma: removed from scribe\.config\.json/);
  });

  // The same rollback at the other two points a run can fail after it declared a concept: its extract, and
  // its install stamp (the SKILL.md stamp that runs before the refresh).
  const failurePoints: [string, (args: string[]) => boolean][] = [
    ["extract", (args) => args[0] === "extract"],
    ["the install stamp", (args) => args[0] === "skills" && args.includes("initial")],
  ];
  for (const [stage, fails] of failurePoints) {
    it(`a run that adds a concept and fails at ${stage} leaves scribe.config.json and the SKILL.md as it found them`, async () => {
      const configPath = path.join(root, "scribe.config.json");
      const configBefore = fs.readFileSync(configPath, "utf8");
      const cfg = JSON.parse(configBefore) as { concepts: Record<string, unknown> };
      writeRel(
        root,
        "src/gamma/g.ts",
        "/** Doubles. */\nexport function doubled(n: number): number {\n  return n * 2;\n}\n"
      );
      const real = nodeCli(DIST, root);
      const failing: CliRun = async (args) =>
        fails(args) ? { code: 1, stdout: "", stderr: "error: boom" } : real(args);
      const r = await runOnce(
        session((s) => {
          cfg.concepts.gamma = { globs: ["src/gamma/**"], skill: ".claude/skills/gamma/SKILL.md" };
          fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n");
          stageSkill(s, "gamma", "---\nname: gamma\ndescription: Doubling (gamma).\n---\n\n# gamma\n\n`doubled`.\n");
          writeManifest(s, [
            { id: "alpha", action: "untouched" },
            { id: "gamma", action: "created" },
          ]);
        }),
        { cli: failing }
      );
      assert.equal(r.state?.complete, false);
      assert.match(r.report, /failed: .*exited 1/, "the report names the failed step");
      assert.equal(fs.readFileSync(configPath, "utf8"), configBefore, "config as the run found it");
      assert.equal(fs.existsSync(path.join(root, ".claude/skills/gamma/SKILL.md")), false, "no SKILL.md left");
    });
  }

  it("a removed concept keeps its enriched entries: delete-concept --keep-enriched moves them, none lost", () => {
    // Build beta's graph and enrich one of its vertices, then remove beta the way the skill does.
    const betaKeysBefore = (() => {
      cg(root, ["extract", "beta"]);
      cg(root, ["apply", "beta"]);
      enrich(root, base, "beta", { shout: "Upper-cases a label for display." });
      return enrichedKeys(root, "beta");
    })();
    assert.equal(betaKeysBefore.length, 1);
    const r = cg(root, ["delete-concept", "beta", "--yes", "--keep-enriched"]);
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /kept:\s+scribe-output\/beta\.enriched\.json moved to scribe-output\/deleted\//);
    assert.equal(fs.existsSync(path.join(root, "scribe-output", "beta.enriched.json")), false);
    const kept = fs
      .readdirSync(path.join(root, "scribe-output", "deleted"))
      .filter((f) => f.startsWith("beta") && f.endsWith(".enriched.json"));
    assert.equal(kept.length, 1, "one kept enriched file");
    const doc = JSON.parse(fs.readFileSync(path.join(root, "scribe-output", "deleted", kept[0] as string), "utf8")) as {
      vertices: { _key: string }[];
    };
    assert.deepEqual(
      doc.vertices.map((v) => v._key),
      betaKeysBefore,
      "every enriched entry survives the removal"
    );
    assert.ok(
      !JSON.parse(fs.readFileSync(path.join(root, "scribe.config.json"), "utf8")).concepts.beta,
      "beta left the config"
    );
  });
});

describe("a concept whose SKILL.md moved with the code is stamped without a session", () => {
  type Move = "both" | "code" | "none";
  const BETA_REVISED = BETA_SKILL + "\nThe label is trimmed as well.\n";
  const ALPHA_CODE =
    ALPHA_SRC +
    "\n/** Total after a percentage discount. */\nexport function computeDiscountedTotal(prices: number[], percent: number): number {\n" +
    "  return computeTotal(prices) * (1 - percent / 100);\n}\n";
  const BETA_CODE =
    BETA_SRC +
    "\n/** Trims a label. */\nexport function trimLabel(label: string): string {\n  return label.trim();\n}\n";
  // The SKILL.md edit appends a body note to the file as the stamp left it, so its metadata (version, last-update) survives.
  const EDITS: Record<"alpha" | "beta", { file: string; code: string; note: string }> = {
    alpha: {
      file: "src/alpha/a.ts",
      code: ALPHA_CODE,
      note: "The total is the sum of the line prices, before any discount.\n",
    },
    beta: { file: "src/beta/b.ts", code: BETA_CODE, note: "The label is trimmed as well.\n" },
  };

  /**
   * A stamped project (alpha and beta at 1.0, graph built) with one commit per concept after the stamp:
   * `both` changes the concept's code and its SKILL.md together, `code` changes the code alone, `none` adds nothing.
   */
  function buildStampedProject(moves: Record<"alpha" | "beta", Move>): string {
    const project = path.join(base, "self");
    fs.mkdirSync(project, { recursive: true });
    writeProjectFiles(project);
    gitInitCommit(project, "initial: alpha and beta");
    mustCg(project, ["skills", "stamp", "alpha", "beta", "--bump", "initial"]);
    mustCg(project, ["skills", "stamp", "--bump", "initial"]);
    mustCg(project, ["extract", "alpha", "beta"]);
    mustCg(project, ["apply", "alpha", "beta"]);
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "stamp concept skills 1.0 and graph");
    for (const id of ["alpha", "beta"] as const) {
      const move = moves[id];
      if (move === "none") continue;
      writeRel(project, EDITS[id].file, EDITS[id].code);
      if (move === "both") {
        const skillPath = path.join(project, ".claude", "skills", id, "SKILL.md");
        const stamped = fs.readFileSync(skillPath, "utf8");
        writeRel(project, `.claude/skills/${id}/SKILL.md`, stamped.replace(/\n?$/, "\n") + EDITS[id].note);
      }
      git(project, "add", "-A");
      git(project, "commit", "-q", "-m", `${id}: change its code${move === "both" ? " and its SKILL.md" : ""}`);
    }
    return project;
  }

  interface Ran {
    code: number | null;
    report: string;
    state: Record<string, unknown> | null;
    lockExists: boolean;
    prompts: string[];
    calls: string[][];
  }

  /**
   * One runner pass over `project`, claimed the way the hook claims it. Each claude call is recorded as a
   * prompt and runs `session` (which stages what a session would); `failStep` may refuse a CLI step by
   * returning its result, otherwise the real built CLI runs.
   */
  async function runProject(
    project: string,
    concepts: string[],
    o: {
      session?: (staging: string) => void;
      failStep?: (args: string[]) => { code: number; stdout: string; stderr: string } | null;
      selfStamp?: (root: string, concepts: string[]) => Promise<Map<string, JustifyingCommit[]>>;
    } = {}
  ): Promise<Ran> {
    const sd = path.join(project, "scribe-output");
    const prompts: string[] = [];
    const calls: string[][] = [];
    const real = nodeCli(DIST, project);
    const claim = claimUpdateRun(sd, {
      by: "hook",
      concepts: ["alpha", "beta"],
      now: Date.now(),
      interval: 0,
      keepLock: true,
    });
    assert.equal(claim.claimed, true, claim.claimed ? "" : claim.reason);
    const claude: ClaudeRun = async (args) => {
      const prompt = args[args.indexOf("-p") + 1] as string;
      prompts.push(prompt);
      o.session?.(stagingFromPrompt(prompt));
      return { code: 0, stdout: "session output", stderr: "" };
    };
    const cli: CliRun = async (args) => {
      calls.push(args);
      const forced = o.failStep?.(args);
      return forced ?? real(args);
    };
    const code = await runUpdate(project, claim.token, concepts, {
      claude,
      cli,
      env: cleanEnv(),
      cliScript: DIST,
      ...(o.selfStamp ? { selfStamp: o.selfStamp } : {}),
    });
    return {
      code,
      report: readRel(project, path.join("scribe-output", UPDATE_REPORT_FILE)),
      state: stateOf(project),
      lockExists: fs.existsSync(path.join(sd, ".refresh-skills.lock")),
      prompts,
      calls,
    };
  }

  /** The concepts named in a prompt's scope (`concepts behind HEAD: a, b;`). */
  const scopeOf = (prompt: string | undefined): string | undefined =>
    /concepts behind HEAD: ([^;]+);/.exec(prompt ?? "")?.[1];

  /** `git log` lines (`<short sha> <subject>`), newest first. */
  const logLines = (project: string): string[] => git(project, "log", "--format=%h %s").trim().split("\n");

  it("every behind concept qualifies: claude is never started, both are stamped, and the record advances last", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "both" });
    const [betaLine, alphaLine] = logLines(project);
    const headBefore = git(project, "rev-parse", "HEAD").trim();
    const r = await runProject(project, ["alpha", "beta"]);

    assert.equal(r.prompts.length, 0, "no claude -p session was started");
    assert.equal(r.code, 0);
    assert.match(r.report, /^- claude exit: not started \(every concept was stamped without a session\)$/m);
    assert.match(r.report, /^- result: complete$/m);
    assert.match(r.report, /^## Stamped without a session$/m);
    assert.match(r.report, /^- alpha: 1 commit\(s\) touched its files and its SKILL\.md$/m);
    assert.match(r.report, /^- beta: 1 commit\(s\) touched its files and its SKILL\.md$/m);
    assert.ok(r.report.includes(`  - ${alphaLine}`), "alpha's justifying commit is listed");
    assert.ok(r.report.includes(`  - ${betaLine}`), "beta's justifying commit is listed");
    assert.doesNotMatch(r.report, /^## Session report$/m, "there is no session report");

    const stampBoth = r.calls.find((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("--reviewed"));
    assert.ok(stampBoth?.includes("alpha") && stampBoth.includes("beta"), "both are stamped together, with --reviewed");
    assert.ok(stampBoth?.includes("minor"), "each is stamped minor, as a staged revision is");
    assert.ok(
      r.calls.some((a) => a[0] === "extract" && a.includes("alpha") && a.includes("beta")),
      "extract ran on the stamped concepts"
    );
    assert.deepEqual(
      r.calls[r.calls.length - 1],
      ["skills", "stamp", "--bump", "minor"],
      "the repo-level record is the last call"
    );
    assert.ok(
      r.calls.indexOf(stampBoth as string[]) < r.calls.findIndex((a) => a[0] === "extract"),
      "the stamp goes in before the extract"
    );
    assert.match(readRel(project, ".claude/skills/alpha/SKILL.md"), /1\.1/, "alpha was stamped minor");
    assert.match(
      readRel(project, ".claude/skills/beta/SKILL.md"),
      new RegExp(`last-update: ${headBefore}`),
      "beta's last-update moved to the HEAD the run started on"
    );
    assert.equal(git(project, "rev-parse", "HEAD~1").trim(), headBefore, "the run committed its result on top");
    assert.equal(r.state?.complete, true, "the run is complete");
    assert.equal(r.lockExists, false, "the lock is released");
    assert.equal(fs.existsSync(stagingDirFor(path.join(project, "scribe-output"))), false, "no staging dir is left");
  });

  it("a run resolved from HEAD also stamps a covered concept, without passing it to the session", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "code" });
    const skill = readRel(project, ".claude/skills/alpha/SKILL.md");
    const r = await runProject(project, [], {
      session: (staging) => {
        stageSkill(staging, "beta", BETA_REVISED);
        writeManifest(staging, [{ id: "beta", action: "revised" }]);
      },
    });
    assert.equal(r.prompts.length, 1);
    assert.match(r.report, /^## Stamped without a session$/m);
    assert.match(r.report, /^- result: complete$/m);
    assert.notEqual(readRel(project, ".claude/skills/alpha/SKILL.md"), skill, "alpha is covered: stamped");
    assert.doesNotMatch(r.prompts[0] as string, /concepts:[^;\n]*alpha/);
  });

  for (const concepts of [["alpha", "beta"]]) {
    const label = concepts.join(", ");
    it(`a mix in one run (${label}): only the concept whose SKILL.md did not move reaches the session`, async () => {
      const project = buildStampedProject({ alpha: "both", beta: "code" });
      const r = await runProject(project, concepts, {
        session: (staging) => {
          stageSkill(staging, "beta", BETA_REVISED);
          writeManifest(staging, [{ id: "beta", action: "revised" }]);
        },
      });

      assert.equal(r.prompts.length, 1, "one claude session, for the one concept that needs it");
      assert.equal(scopeOf(r.prompts[0]), "beta", "the session prompt is scoped to beta alone");
      assert.doesNotMatch(r.report, /missing from the manifest/, "alpha is not expected in the manifest");
      assert.match(r.report, /^## Stamped without a session$/m);
      assert.match(r.report, /^- alpha: 1 commit\(s\) touched its files and its SKILL\.md$/m);
      assert.doesNotMatch(r.report, /^- beta: 1 commit/m, "beta was not stamped without a session");
      assert.match(r.report, /^## Session report$/m, "the session ran");
      assert.match(r.report, /session output/);
      assert.match(r.report, /^- result: complete$/m);
      assert.equal(r.state?.complete, true);

      const alphaStamp = r.calls.find((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("--reviewed"));
      assert.ok(alphaStamp?.includes("alpha") && !alphaStamp.includes("beta"), "alpha alone is self-stamped");
      assert.ok(
        r.calls.some((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("beta") && a.includes("minor")),
        "beta is stamped as the session's revision"
      );
      assert.ok(readRel(project, ".claude/skills/beta/SKILL.md").includes("The label is trimmed as well."));
      assert.deepEqual(r.calls[r.calls.length - 1], ["skills", "stamp", "--bump", "minor"], "record advances last");
    });
  }

  it("an uncommitted change to a mapped file sends that concept to the session, the other is still stamped", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "both" });
    writeRel(project, "src/alpha/a.ts", ALPHA_CODE + "// edited after the commit\n");
    const r = await runProject(project, ["alpha", "beta"], {
      session: (staging) => writeManifest(staging, [{ id: "alpha", action: "untouched" }]),
    });

    assert.equal(r.prompts.length, 1, "one session, for alpha");
    assert.equal(scopeOf(r.prompts[0]), "alpha", "alpha, with the uncommitted change, is the one in the session");
    assert.match(r.report, /^- beta: 1 commit\(s\) touched its files and its SKILL\.md$/m);
    assert.doesNotMatch(r.report, /^- alpha: 1 commit/m, "alpha was not stamped without a session");
  });

  it("when the self-check throws, every behind concept goes to the session", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "both" });
    const before = {
      alpha: readRel(project, ".claude/skills/alpha/SKILL.md"),
      beta: readRel(project, ".claude/skills/beta/SKILL.md"),
    };
    const r = await runProject(project, ["alpha", "beta"], {
      selfStamp: async () => {
        throw new Error("selfStamp broke");
      },
      session: (staging) =>
        writeManifest(staging, [
          { id: "alpha", action: "untouched" },
          { id: "beta", action: "untouched" },
        ]),
    });

    assert.equal(r.prompts.length, 1, "the session started");
    assert.equal(scopeOf(r.prompts[0]), "alpha, beta", "both concepts are in the session's scope");
    assert.match(r.report, /^- claude exit: 0$/m);
    assert.match(r.report, /^## Session report$/m);
    assert.doesNotMatch(r.report, /Stamped without a session/, "nothing was stamped without a session");
    assert.equal(readRel(project, ".claude/skills/alpha/SKILL.md"), before.alpha, "the runner did not stamp alpha");
    assert.equal(readRel(project, ".claude/skills/beta/SKILL.md"), before.beta, "the runner did not stamp beta");
    assert.equal(r.calls.filter((a) => a.includes("--reviewed")).length, 0, "no self-stamp step ran");
  });

  it("a self-stamp that fails leaves the record unadvanced and the SKILL.md files as they were", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "both" });
    const before = {
      alpha: readRel(project, ".claude/skills/alpha/SKILL.md"),
      beta: readRel(project, ".claude/skills/beta/SKILL.md"),
    };
    const r = await runProject(project, ["alpha", "beta"], {
      failStep: (args) =>
        args[0] === "skills" && args.includes("--reviewed")
          ? { code: 1, stdout: "", stderr: "error: stamp broke" }
          : null,
    });

    assert.equal(r.prompts.length, 0, "no session was started");
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, /^- failed: skills stamp alpha beta exited 1: error: stamp broke$/m);
    assert.equal(readRel(project, ".claude/skills/alpha/SKILL.md"), before.alpha, "alpha's SKILL.md is unchanged");
    assert.equal(readRel(project, ".claude/skills/beta/SKILL.md"), before.beta, "beta's SKILL.md is unchanged");
    assert.equal(
      r.calls.filter((a) => a[0] === "skills" && a[1] === "stamp" && !a.includes("alpha") && !a.includes("beta"))
        .length,
      0,
      "the repo-level record was not advanced"
    );
    assert.equal(r.state?.complete, false);
    assert.equal(r.lockExists, false);
  });

  it("a graph refresh that fails after the self-stamp restores each SKILL.md (stamp included) and leaves the record alone", async () => {
    const project = buildStampedProject({ alpha: "both", beta: "both" });
    const before = {
      alpha: readRel(project, ".claude/skills/alpha/SKILL.md"),
      beta: readRel(project, ".claude/skills/beta/SKILL.md"),
    };
    const r = await runProject(project, ["alpha", "beta"], {
      failStep: (args) => (args[0] === "extract" ? { code: 1, stdout: "", stderr: "error: extract broke" } : null),
    });

    assert.ok(
      r.calls.some((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("--reviewed")),
      "the self-stamp ran before the refresh"
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, /^- failed: extract alpha beta exited 1: error: extract broke$/m);
    assert.match(r.report, /^- alpha: \.claude\/skills\/alpha\/SKILL\.md restored, not stamped/m);
    assert.match(r.report, /^- beta: \.claude\/skills\/beta\/SKILL\.md restored, not stamped/m);
    assert.equal(readRel(project, ".claude/skills/alpha/SKILL.md"), before.alpha, "no fresh stamp is left on alpha");
    assert.equal(readRel(project, ".claude/skills/beta/SKILL.md"), before.beta, "no fresh stamp is left on beta");
    assert.equal(
      r.calls.filter((a) => a[0] === "skills" && a[1] === "stamp" && !a.includes("alpha") && !a.includes("beta"))
        .length,
      0,
      "the repo-level record was not advanced"
    );
    assert.equal(r.state?.complete, false);
  });
});

// The runner's own install checks each target against the record taken before the session (the in-memory
// copy, written again after it). An edit made while the session ran is never overwritten by the install.
describe("the runner's install refuses a SKILL.md edited during the run", () => {
  const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
  const BETA_REL = ".claude/skills/beta/SKILL.md";
  const EDITED = ALPHA_SKILL + "\nA newer hand edit, made while the session ran.\n";
  const BETA_REVISED = BETA_SKILL + "\nThe label is trimmed as well.\n";
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  const recordPath = () => baselinePathFor(staging);
  const recordEntries = () =>
    JSON.parse(fs.readFileSync(recordPath(), "utf-8")) as Record<string, { path: string; sha256: string | null }>;
  const refusedAlpha = /^- failed: alpha: \.claude\/skills\/alpha\/SKILL\.md was edited during the run/m;

  it("the edited concept is left to finish: not overwritten, draft and record kept, To finish names --install-staged, no commit", async () => {
    const headBefore = git(root, "rev-parse", "HEAD").trim();
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        writeRel(root, ALPHA_REL, EDITED);
      }),
      { cli: recordingCli(calls) }
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED, "the edit is kept");
    assert.equal(fs.readFileSync(path.join(staging, "alpha", "SKILL.md"), "utf8"), REVISED, "the draft is kept");
    assert.equal(fs.existsSync(recordPath()), true, "the record is kept");
    assert.match(r.report, /^## To finish$/m);
    assert.match(r.report, /refresh-skills --install-staged alpha/, "To finish names --install-staged alpha");
    assert.equal(calls.length, 0, "no stamp, extract or apply ran");
    assert.equal(r.state?.complete, false);
    assert.equal(r.state?.commit, undefined, "nothing was committed");
    assert.equal(git(root, "rev-parse", "HEAD").trim(), headBefore, "HEAD did not move");
  });

  it("an edited and an unchanged concept in one run: the unchanged one installs, the edited one is left, the run is incomplete", async () => {
    const calls: string[][] = [];
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        stageSkill(s, "beta", BETA_REVISED);
        writeManifest(s, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "revised" },
        ]);
        writeRel(root, ALPHA_REL, EDITED);
      }),
      { cli: recordingCli(calls), concepts: ["alpha", "beta"] }
    );
    assert.match(r.report, /^- result: INCOMPLETE/m);
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED, "alpha's edit is kept");
    assert.ok(readRel(root, BETA_REL).includes("The label is trimmed as well."), "beta, unchanged, is installed");
    assert.match(r.report, /^- beta: revised, installed \.claude\/skills\/beta\/SKILL\.md$/m);
    assert.doesNotMatch(r.report, /beta: stale-draft check skipped/, "beta has a record entry: no skipped note");
    assert.ok(
      calls.some((a) => a[0] === "skills" && a[1] === "stamp" && a.includes("beta") && a.includes("minor")),
      "beta is stamped"
    );
    assert.equal(repoLevelStamps(calls).length, 0, "no repo-level stamp for an incomplete run");
    assert.equal(fs.existsSync(path.join(staging, "alpha", "SKILL.md")), true, "alpha's draft is kept");
    assert.equal(r.state?.complete, false);
  });

  it("a record the session rewrote to match the edited bytes does not let the install overwrite them", async () => {
    const found = readRel(root, ALPHA_REL);
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        writeRel(root, ALPHA_REL, EDITED);
        fs.writeFileSync(recordPath(), JSON.stringify({ alpha: { path: ALPHA_REL, sha256: sha(EDITED) } }));
      })
    );
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED);
    assert.equal(recordEntries().alpha?.sha256, sha(found), "the record is written back from the runner's memory");
    assert.equal(r.state?.complete, false);
  });

  it("a record the session deleted is written back from memory, and the edit is still refused", async () => {
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        writeRel(root, ALPHA_REL, EDITED);
        fs.rmSync(recordPath());
      })
    );
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED);
    assert.equal(fs.existsSync(recordPath()), true, "the record exists again");
    assert.equal(r.state?.complete, false);
  });

  it("a record that cannot be replaced is reported, and the in-memory record still refuses the edit", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root replaces a read-only directory's contents");
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        writeRel(root, ALPHA_REL, EDITED);
        // The record path becomes a directory whose child cannot be removed: the runner's rewrite fails.
        fs.rmSync(recordPath());
        fs.mkdirSync(recordPath());
        fs.writeFileSync(path.join(recordPath(), "stuck"), "x");
        fs.chmodSync(recordPath(), 0o555);
        RESTORE.push(() => fs.chmodSync(recordPath(), 0o755));
      })
    );
    assert.match(r.report, /stale-draft check: no record of the SKILL\.md files was written/);
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED);
    assert.equal(r.state?.complete, false);
  });

  it("a SKILL.md missing before the run (record sha null), created during it: refused, not overwritten", async () => {
    fs.rmSync(alphaSkill);
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [{ id: "alpha", action: "created" }]);
        writeRel(root, ALPHA_REL, EDITED);
      })
    );
    assert.equal(recordEntries().alpha?.sha256, null, "the record holds the file as missing");
    assert.match(r.report, refusedAlpha);
    assert.equal(readRel(root, ALPHA_REL), EDITED);
    assert.equal(r.state?.complete, false);
  });

  it("a SKILL.md missing before the run and still missing at install: created, stamped 1.0, complete", async () => {
    fs.rmSync(alphaSkill);
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [{ id: "alpha", action: "created" }]);
      })
    );
    assert.equal(r.state?.complete, true, r.report);
    assert.match(readRel(root, ALPHA_REL), /before any discount/);
    assert.match(readRel(root, ALPHA_REL), /1\.0/);
  });

  it("a SKILL.md missing before the run (record sha null), then created with the draft's bytes: installed", async () => {
    fs.rmSync(alphaSkill);
    const r = await runOnce(
      session((s) => {
        stageSkill(s, "alpha", REVISED);
        writeManifest(s, [{ id: "alpha", action: "created" }]);
        writeRel(root, ALPHA_REL, REVISED);
      })
    );
    assert.equal(r.state?.complete, true, r.report);
    assert.doesNotMatch(r.report, /stale-draft check skipped/, "the record holds an entry for alpha");
    assert.match(readRel(root, ALPHA_REL), /1\.0/);
  });

  it("a SKILL.md unreadable before the run has no record entry: installed, and the report says the check was skipped", async (t) => {
    if (process.getuid?.() === 0) return t.skip("root reads any file");
    fs.chmodSync(alphaSkill, 0o000);
    RESTORE.push(() => fs.chmodSync(alphaSkill, 0o644));
    const r = await runOnce(
      session((s) => {
        fs.chmodSync(alphaSkill, 0o644);
        stageRevisedAlpha(s);
      })
    );
    assert.equal(r.state?.complete, true, r.report);
    assert.match(
      r.report,
      /^- alpha: stale-draft check skipped: no record of \.claude\/skills\/alpha\/SKILL\.md for alpha; whether it changed during the run is unknown$/m
    );
    assert.match(readRel(root, ALPHA_REL), /before any discount/);
  });

  it("a declared concept whose skill path moved during the run has no entry for the new path: installed, check skipped", async () => {
    const moved = ".claude/skills/alpha-moved/SKILL.md";
    const r = await runOnce(
      session((s) => {
        stageRevisedAlpha(s);
        const config = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: Record<string, unknown> };
        config.concepts.alpha = { ...(config.concepts.alpha as object), skill: moved };
        writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
      })
    );
    assert.match(
      r.report,
      /^- alpha: stale-draft check skipped: no record of \.claude\/skills\/alpha-moved\/SKILL\.md for alpha;/m
    );
    assert.ok(readRel(root, moved).includes("before any discount"), "the draft landed at the moved path");
  });

  // A concept first declared during the session has no entry in the record taken before it ran, so its install
  // is noted as unchecked, whether its SKILL.md was absent, created during the session, or edited during it.
  const GAMMA_REL = ".claude/skills/gamma/SKILL.md";
  const GAMMA_SKILL =
    "---\nname: gamma\ndescription: Doubling helpers (gamma concept).\n---\n\n# gamma\n\n`src/gamma/g.ts` exports `doubled(n)`.\n";
  const GAMMA_BY_HAND = "---\nname: gamma\ndescription: Written by hand during the run.\n---\n\n# gamma\n";
  const cases: [string, (s: string) => void][] = [
    ["with no SKILL.md on disk", () => {}],
    ["whose SKILL.md was created during the session", () => writeRel(root, GAMMA_REL, GAMMA_BY_HAND)],
  ];
  for (const [name, before] of cases) {
    it(`a concept first declared during the session ${name} installs with the skipped-check note`, async () => {
      writeRel(
        root,
        "src/gamma/g.ts",
        "/** Doubles. */\nexport function doubled(n: number): number {\n  return n * 2;\n}\n"
      );
      const r = await runOnce(
        session((s) => {
          before(s);
          declareGamma();
          stageSkill(s, "gamma", GAMMA_SKILL);
          writeManifest(s, [
            { id: "alpha", action: "untouched" },
            { id: "gamma", action: "created" },
          ]);
        })
      );
      assert.match(
        r.report,
        /^- gamma: stale-draft check skipped: no record of \.claude\/skills\/gamma\/SKILL\.md for gamma;/m
      );
      assert.equal(r.state?.complete, true, r.report);
      assert.match(readRel(root, GAMMA_REL), /1\.0/);
    });
  }

  it("a concept first declared during the session whose SKILL.md was edited during it installs with the note", async () => {
    writeRel(
      root,
      "src/gamma/g.ts",
      "/** Doubles. */\nexport function doubled(n: number): number {\n  return n * 2;\n}\n"
    );
    writeRel(root, GAMMA_REL, GAMMA_BY_HAND);
    const r = await runOnce(
      session((s) => {
        writeRel(root, GAMMA_REL, GAMMA_BY_HAND + "\nAn edit made during the session.\n");
        declareGamma();
        stageSkill(s, "gamma", GAMMA_SKILL);
        writeManifest(s, [
          { id: "alpha", action: "untouched" },
          { id: "gamma", action: "created" },
        ]);
      })
    );
    assert.match(
      r.report,
      /^- gamma: stale-draft check skipped: no record of \.claude\/skills\/gamma\/SKILL\.md for gamma;/m
    );
    assert.equal(r.state?.complete, true, r.report);
    assert.match(readRel(root, GAMMA_REL), /1\.0/);
  });

  /** Declares gamma in scribe.config.json, as the session does. */
  function declareGamma(): void {
    const config = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: Record<string, unknown> };
    config.concepts.gamma = { globs: ["src/gamma/**"], skill: GAMMA_REL };
    writeRel(root, "scribe.config.json", JSON.stringify(config, null, 2) + "\n");
  }
});

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
