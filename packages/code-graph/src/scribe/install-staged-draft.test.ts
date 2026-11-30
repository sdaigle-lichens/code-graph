// `refresh-skills --install-staged <concept>` (update-staging.ts `installStagedDraft`): the staged draft
// a sandboxed session could not write is installed by hand with the Write tool. The write is refused when
// the target cannot be written (a read-only SKILL.md, a read-only directory that must gain one): the command
// then exits with the stamp's not-written code (9), prints the target and staged paths and the follow-up
// commands, and writes nothing. Real files, the built CLI (dist/cli.js), a real project and store from
// buildBehindProject; a refusal is a real chmod, which this uid (not root) honours.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tryLoadConfig } from "../config.js";
import { EXIT_STAMP_NOT_WRITTEN } from "../skills/commands.js";
import { installStagedDraft, stagingDirFor, toFinishSection, type UnfinishedConcept } from "./update-staging.js";
import {
  ALPHA_SKILL,
  assertDist,
  buildBehindProject,
  cg,
  cleanEnv,
  makeBase,
  readRel,
  stageSkill,
  writeManifest,
  writeRel,
} from "./update-fixture.js";

const REVISED = ALPHA_SKILL + "\nThe total is the sum of the line prices, before any discount.\n";
const RESTORE: (() => void)[] = [];
let base: string;
let root: string;
let staging: string;
let alphaSkill: string;
let stagedAlpha: string;

beforeEach(() => {
  assertDist();
  base = makeBase("cg-install-staged-");
  root = buildBehindProject(base);
  staging = stagingDirFor(path.join(root, "scribe-output"));
  alphaSkill = path.join(root, ".claude/skills/alpha/SKILL.md");
  stagedAlpha = path.join(staging, "alpha/SKILL.md");
  stageSkill(staging, "alpha", REVISED);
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

/** The CLI at the project root (the run's own cwd is never changed). */
const install = (args: string[], env?: NodeJS.ProcessEnv) =>
  cg(root, ["refresh-skills", "--install-staged", "alpha", ...args], env ?? cleanEnv());

/** Makes `file` read-only for the rest of the test; restored in afterEach. */
function readOnly(file: string, mode: number): void {
  const before = fs.statSync(file).mode & 0o777;
  fs.chmodSync(file, mode);
  RESTORE.push(() => fs.chmodSync(file, before));
}

/** The files under `dir` as relative paths, sorted: what a refused write must leave as it was. */
function listing(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

describe("refresh-skills --install-staged --print: says what to do, writes nothing", () => {
  it("prints the target and staged paths, the Write-tool step and the follow-up commands, exit 0", () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const r = install(["--print"]);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`not installed: ${alphaSkill}`), r.stdout);
    assert.ok(r.stdout.includes(`staged file: ${stagedAlpha}`), r.stdout);
    assert.match(r.stdout, /--print: nothing is written/);
    assert.ok(r.stdout.includes(`install it with the Write tool: write the whole content of the staged file`));
    assert.match(r.stdout, /then run, from .* each alone:/);
    assert.match(r.stdout, /skills stamp alpha --bump minor/, "the stamp comes first");
    assert.match(r.stdout, /extract alpha/);
    assert.match(r.stdout, /apply alpha/);
    assert.match(r.stdout, /if the stamp exits 9, set the lines it prints with Edit/);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "nothing written");
    assert.equal(fs.readFileSync(stagedAlpha, "utf8"), REVISED, "the staged file is kept");
  });

  it("a created concept's stamp is --bump initial", () => {
    writeManifest(staging, [{ id: "alpha", action: "created" }]);
    const r = install(["--print"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /skills stamp alpha --bump initial/);
    assert.doesNotMatch(r.stdout, /skills stamp alpha --bump minor/);
  });
});

describe("refresh-skills --install-staged: a refused write exits 9, names the paths, writes nothing", () => {
  it("a read-only SKILL.md (EACCES): exit 9, target and staged paths and the follow-ups named, no file changed", () => {
    readOnly(alphaSkill, 0o444);
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const config = readRel(root, "scribe.config.json");
    const skillDir = listing(path.join(root, ".claude/skills"));
    const r = install([]);
    assert.equal(r.code, EXIT_STAMP_NOT_WRITTEN, r.stdout + r.stderr);
    assert.equal(r.code, 9, "the stamp's not-written code");
    assert.ok(r.stdout.includes(`not installed: ${alphaSkill}`), r.stdout);
    assert.match(r.stdout, /^reason: EACCES/m, "the refusal's own reason is shown");
    assert.ok(r.stdout.includes(`staged file: ${stagedAlpha}`), r.stdout);
    assert.ok(r.stdout.includes(`install it with the Write tool`), r.stdout);
    assert.match(r.stdout, /skills stamp alpha --bump minor/);
    assert.match(r.stdout, /extract alpha/);
    assert.match(r.stdout, /apply alpha/);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "the SKILL.md is unchanged");
    assert.equal(readRel(root, "scribe.config.json"), config, "the config is unchanged");
    assert.deepEqual(listing(path.join(root, ".claude/skills")), skillDir, "no file appeared or vanished");
    assert.equal(fs.readFileSync(stagedAlpha, "utf8"), REVISED, "the staged draft is kept for the Write tool");
  });

  it("a directory that must gain the SKILL.md is refused (EACCES) and no directory is created", async () => {
    // delta is declared at a path under a read-only directory: the install cannot create its folder.
    const cfg = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: Record<string, unknown> };
    cfg.concepts.delta = { globs: ["src/beta/**"], skill: ".claude/skills/delta/SKILL.md" };
    writeRel(root, "scribe.config.json", JSON.stringify(cfg));
    stageSkill(staging, "delta", REVISED);
    readOnly(path.join(root, ".claude/skills"), 0o555);
    const config = tryLoadConfig(root);
    assert.ok(config, "the config declares delta");
    const before = listing(root);
    const result = await installStagedDraft({
      config,
      stagingDir: staging,
      id: "delta",
      command: "node /x/code-graph.cjs",
      graph: true,
      print: false,
    });
    assert.equal(result.status, "refused");
    const target = path.join(root, ".claude/skills/delta/SKILL.md");
    assert.ok(result.lines.includes(`not installed: ${target}`), result.lines.join("\n"));
    assert.ok(
      result.lines.some((l) => l.startsWith("reason: EACCES")),
      result.lines.join("\n")
    );
    assert.equal(fs.existsSync(path.join(root, ".claude/skills/delta")), false, "no folder was created");
    assert.deepEqual(listing(root), before, "nothing in the project changed");
  });

  it("the library call returns status refused with the paths and the follow-ups (no exit, no throw)", async () => {
    readOnly(alphaSkill, 0o444);
    const config = tryLoadConfig(root);
    assert.ok(config);
    const result = await installStagedDraft({
      config,
      stagingDir: staging,
      id: "alpha",
      command: "node /x/code-graph.cjs",
      graph: true,
      print: false,
    });
    assert.equal(result.status, "refused");
    assert.ok(result.lines.includes(`not installed: ${alphaSkill}`), result.lines.join("\n"));
    assert.ok(result.lines.includes(`staged file: ${stagedAlpha}`), result.lines.join("\n"));
    assert.ok(result.lines.includes("  node /x/code-graph.cjs skills stamp alpha --bump minor"), "stamp named");
    assert.ok(result.lines.includes("  node /x/code-graph.cjs extract alpha"), "extract named");
    assert.ok(result.lines.includes("  node /x/code-graph.cjs apply alpha"), "apply named");
  });
});

describe("refresh-skills --install-staged: a writable target is installed", () => {
  it("writes the staged content, names the stamp, extract and apply, exit 0, keeps the staging directory", () => {
    const r = install([]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), REVISED, "the staged content is installed");
    assert.ok(r.stdout.includes(`installed: ${alphaSkill}`), r.stdout);
    assert.match(r.stdout, /skills stamp alpha --bump minor/);
    assert.ok(fs.existsSync(stagedAlpha), "the staging directory is left for the stamp to be run after");
  });
});

/** Declares `delta` (a concept whose SKILL.md does not exist yet) in the temp project's config. */
function declareDelta(): void {
  const cfg = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: Record<string, unknown> };
  cfg.concepts.delta = { globs: ["src/beta/**"], skill: ".claude/skills/delta/SKILL.md" };
  writeRel(root, "scribe.config.json", JSON.stringify(cfg));
}

const CMD = "node /x/code-graph.cjs";

describe("refresh-skills --install-staged: the stamp a created concept gets", () => {
  it("no manifest entry and no target: the install prints --bump initial, as a created concept is stamped", async () => {
    declareDelta();
    stageSkill(staging, "delta", REVISED);
    const config = tryLoadConfig(root);
    assert.ok(config);
    const r = await installStagedDraft({
      config,
      stagingDir: staging,
      id: "delta",
      command: CMD,
      graph: false,
      print: true,
    });
    assert.equal(r.status, "printed");
    assert.ok(r.lines.includes(`  ${CMD} skills stamp delta --bump initial`), r.lines.join("\n"));
    assert.ok(!r.lines.some((l) => l.includes("--bump minor")), "not minor");
    assert.ok(!r.lines.some((l) => l.includes(" extract ")), "no graph, so no extract or apply");
  });
});

describe("refresh-skills --install-staged: other failures and flags", () => {
  it("a target that is a directory is a write error, not a refusal: exit 1, and the directory is left alone", () => {
    fs.rmSync(alphaSkill);
    fs.mkdirSync(alphaSkill);
    const r = install([]);
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /refresh-skills failed: /);
    assert.equal(r.stdout.includes("not installed:"), false, "not reported as a refusal");
    assert.ok(fs.statSync(alphaSkill).isDirectory(), "the directory is not removed");
  });

  it("--json, --claim-update, --finish-update and --run-update cannot combine with --install-staged (exit 1)", () => {
    for (const extra of [["--json"], ["--claim-update"], ["--finish-update"], ["--run-update", "tok"]]) {
      const r = install(extra);
      assert.equal(r.code, 1, `${extra.join(" ")}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /--install-staged takes only --print/, extra.join(" "));
    }
  });
});

describe("the To finish section names --install-staged, and the stamp each branch needs", () => {
  /** The `To finish` lines for `unfinished`, with the staged file present, this run's staging and the store. */
  async function finish(unfinished: UnfinishedConcept[]): Promise<string> {
    const lines = await toFinishSection({
      config: tryLoadConfig(root),
      configRoot: root,
      stagingDir: staging,
      stagedByThisRun: true,
      graph: true,
      command: CMD,
      unfinished,
    });
    return lines.join("\n");
  }

  it("a failed install with a staged file names --install-staged and then the stamp; a created concept gets --bump initial", async () => {
    writeManifest(staging, [{ id: "alpha", action: "created" }]);
    const text = await finish([{ id: "alpha", step: "install", why: "the install failed" }]);
    assert.ok(text.includes(`\`${CMD} refresh-skills --install-staged alpha\``), text);
    assert.ok(text.includes(`\`${CMD} skills stamp alpha --bump initial\``), text);
    assert.equal(text.includes("skills stamp alpha --bump minor"), false, text);
  });

  it("a revised concept with a staged file names --install-staged as its way to a finished install", async () => {
    const text = await finish([{ id: "alpha", step: "revise", why: "the session stopped" }]);
    assert.ok(text.includes(`\`${CMD} refresh-skills --install-staged alpha\``), text);
  });

  it("an undeclared concept with a staged file: declare it, then --install-staged, then the initial stamp", async () => {
    stageSkill(staging, "gamma", REVISED);
    const text = await finish([{ id: "gamma", step: "install", why: "not declared" }]);
    assert.ok(text.includes("declare `concepts.gamma`"), text);
    assert.ok(text.includes(`\`${CMD} refresh-skills --install-staged gamma\``), text);
    assert.ok(text.includes(`\`${CMD} skills stamp gamma --bump initial\``), text);
  });

  it("a concept the install would stamp as created (no manifest entry, no target) is finished with --bump initial too", async () => {
    declareDelta();
    stageSkill(staging, "delta", REVISED);
    const text = await finish([{ id: "delta", step: "install", why: "the install failed" }]);
    assert.ok(text.includes(`\`${CMD} skills stamp delta --bump initial\``), text);
  });
});

describe("refresh-skills --install-staged: refusals of the command itself", () => {
  it("an unattended run may not install (exit 1, nothing written); --print is allowed there", () => {
    const before = readRel(root, ".claude/skills/alpha/SKILL.md");
    const env = cleanEnv({ CODE_GRAPH_UNATTENDED: "1" });
    const refused = install([], env);
    assert.equal(refused.code, 1, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /refresh-skills --install-staged is refused in an unattended run/);
    assert.equal(readRel(root, ".claude/skills/alpha/SKILL.md"), before, "nothing written");
    const printed = install(["--print"], env);
    assert.equal(printed.code, 0, printed.stderr);
  });

  it("--install-staged with --hook, or --print alone, is an error (exit 1)", () => {
    const hook = cg(root, ["refresh-skills", "--install-staged", "alpha", "--hook"], cleanEnv());
    assert.equal(hook.code, 1);
    assert.match(hook.stderr, /--install-staged takes only --print/);
    const alone = cg(root, ["refresh-skills", "--print"], cleanEnv());
    assert.equal(alone.code, 1);
    assert.match(alone.stderr, /--print needs --install-staged <concept>/);
  });

  it("a concept with no staged draft, and a concept not declared, are errors (exit 1)", () => {
    const noDraft = cg(root, ["refresh-skills", "--install-staged", "beta"], cleanEnv());
    assert.equal(noDraft.code, 1);
    assert.match(noDraft.stderr, /no staged draft for beta/);
    stageSkill(staging, "gamma", REVISED);
    const undeclared = cg(root, ["refresh-skills", "--install-staged", "gamma"], cleanEnv());
    assert.equal(undeclared.code, 1);
    assert.match(undeclared.stderr, /gamma is not a concept in scribe\.config\.json/);
  });

  it("with no scribe.config.json there is nothing to install into (exit 5)", () => {
    const bare = path.join(base, "bare");
    fs.mkdirSync(bare);
    const r = cg(bare, ["refresh-skills", "--install-staged", "alpha"], cleanEnv());
    assert.equal(r.code, 5, r.stderr);
    assert.match(r.stderr, /no scribe\.config\.json/);
  });
});

describe("the To finish stamp: handBump's remaining branches", () => {
  /** The `To finish` text for one concept with the given config, staging flag and unfinished step. */
  async function finishText(o: {
    config: ReturnType<typeof tryLoadConfig>;
    stagedByThisRun?: boolean;
    id?: string;
    step?: UnfinishedConcept["step"];
  }): Promise<string> {
    const lines = await toFinishSection({
      config: o.config,
      configRoot: root,
      stagingDir: staging,
      stagedByThisRun: o.stagedByThisRun ?? true,
      graph: true,
      command: CMD,
      unfinished: [{ id: o.id ?? "alpha", step: o.step ?? "stamp", why: "the test" }],
    });
    return lines.join("\n");
  }

  it("an existing SKILL.md with no manifest entry is a revision: the finish stamp is --bump minor", async () => {
    const text = await finishText({ config: tryLoadConfig(root) });
    assert.ok(text.includes(`\`${CMD} skills stamp alpha --bump minor\``), text);
    assert.equal(text.includes("--bump initial"), false, text);
  });

  it("a manifest left by an earlier run is ignored when this run staged nothing: the existing target decides", async () => {
    writeManifest(staging, [{ id: "alpha", action: "created" }]);
    const text = await finishText({ config: tryLoadConfig(root), stagedByThisRun: false });
    assert.ok(text.includes(`\`${CMD} skills stamp alpha --bump minor\``), text);
    assert.equal(text.includes("--bump initial"), false, text);
  });

  it("this run's revised entry decides: minor even when the SKILL.md does not exist yet", async () => {
    declareDelta();
    writeManifest(staging, [{ id: "delta", action: "revised" }]);
    const text = await finishText({ config: tryLoadConfig(root), id: "delta" });
    assert.ok(text.includes(`\`${CMD} skills stamp delta --bump minor\``), text);
    assert.equal(text.includes("--bump initial"), false, text);
  });

  it("with no scribe.config.json loaded, the finish stamp follows the manifest, and is minor without one", async () => {
    let text = await finishText({ config: null });
    assert.ok(text.includes(`\`${CMD} skills stamp alpha --bump minor\``), text);
    writeManifest(staging, [{ id: "alpha", action: "created" }]);
    text = await finishText({ config: null });
    assert.ok(text.includes(`\`${CMD} skills stamp alpha --bump initial\``), text);
  });

  it("an unresolvable skill path does not throw: no manifest entry gives minor, a created entry gives initial", async () => {
    // delta is declared with no skill path, and no marked or skillsDir SKILL.md matches it: dest stays null.
    const cfg = JSON.parse(readRel(root, "scribe.config.json")) as { concepts: Record<string, unknown> };
    cfg.concepts.delta = { globs: ["src/beta/**"] };
    writeRel(root, "scribe.config.json", JSON.stringify(cfg));
    stageSkill(staging, "delta", REVISED);
    let text = await finishText({ config: tryLoadConfig(root), id: "delta", step: "install" });
    assert.ok(text.includes(`\`${CMD} skills stamp delta --bump minor\``), text);
    writeManifest(staging, [{ id: "delta", action: "created" }]);
    text = await finishText({ config: tryLoadConfig(root), id: "delta", step: "install" });
    assert.ok(text.includes(`\`${CMD} skills stamp delta --bump initial\``), text);
  });
});
