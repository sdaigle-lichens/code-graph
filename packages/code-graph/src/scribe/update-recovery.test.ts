// The unattended update run's recovery paths (task 081), through the real runner:
//  - the command the headless session is told to type, against the Bash allow rules it runs under (the
//    denial the hook's last run reported). Claude Code's own matcher is not in this repo, so the rules are
//    read here as they are written: `Bash(<prefix>:*)` admits a command that is the prefix or starts with
//    the prefix and a space. The fake-claude cases never launch a real `claude`.
//  - the refresh-skills lock, released after every ending of a run (complete, incomplete, claude that does
//    not start, a runner error).
//  - the "To finish" section that ends an incomplete run's report.
// Runs the built dist/cli.js through the fixtures, so run `pnpm build` after changing src.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  ALPHA_SKILL,
  DIST,
  PKG,
  assertDist,
  buildBehindProject,
  cleanEnv,
  makeBase,
  stageSkill,
  stagingFromPrompt,
  writeManifest,
  writeRel,
} from "./update-fixture.js";
import { parseLock } from "./skill-refresh.js";
import {
  type ClaudeRun,
  type TriggerDeps,
  type UpdateLaunch,
  UPDATE_REPORT_FILE,
  maybeStartUpdate,
  runUpdate,
  unattendedAllowedTools,
  unattendedCommand,
  unattendedPrompt,
} from "./update-run.js";
import { LOCK_FILE } from "./skill-refresh.js";
import { type CliRun, nodeCli, stagingDirFor } from "./update-staging.js";

const NO_SELF_STAMP = async () => new Map();

let base: string;
let root: string;
let clock: number;
let launches: UpdateLaunch[];
let stateDir: string;
let lockPath: string;

beforeEach(() => {
  assertDist();
  base = makeBase();
  root = path.join(base, "repo");
  fs.mkdirSync(root, { recursive: true });
  writeRel(
    root,
    "scribe.config.json",
    JSON.stringify({ project: "t", concepts: { alpha: { globs: ["src/alpha/**"] }, beta: { globs: ["src/beta/**"] } } })
  );
  clock = Date.now();
  launches = [];
  stateDir = path.join(root, "scribe-output");
  lockPath = path.join(stateDir, LOCK_FILE);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** Trigger deps with every external input injected (the same shape as update-run.test.ts). */
function deps(over: TriggerDeps = {}): TriggerDeps {
  return {
    env: cleanEnv(),
    now: () => clock,
    behind: async () => ["alpha"],
    head: async () => "HEAD-1",
    claudeAvailable: () => true,
    spawn: (l) => {
      launches.push(l);
    },
    cliScript: DIST,
    ...over,
  };
}

/** One start through the real trigger: the run holds the lock (the lock records its token). */
async function startRun(over: TriggerDeps = {}): Promise<UpdateLaunch> {
  const t = await maybeStartUpdate(root, deps(over));
  assert.equal(t.started, true, `expected a start, got: ${t.reason}`);
  return launches[launches.length - 1] as UpdateLaunch;
}

function report(): string {
  return fs.readFileSync(path.join(stateDir, UPDATE_REPORT_FILE), "utf8");
}

// ---------------------------------------------------------------------------------------------------------
// The allowlist: the command the session is told to type matches the Bash rules it runs under.
// ---------------------------------------------------------------------------------------------------------

/** Whether one Bash allow rule admits a command: `Bash(<prefix>:*)` admits `<prefix>` or `<prefix> ...`. */
function ruleAdmits(rule: string, command: string): boolean {
  const m = /^Bash\((.+):\*\)$/.exec(rule);
  if (!m) return false;
  const prefix = m[1] as string;
  return command === prefix || command.startsWith(`${prefix} `);
}

function admitted(tools: string[], command: string): boolean {
  return tools.some((t) => ruleAdmits(t, command));
}

/** A hook script in one plugin version folder, and another plugin root (an older version folder). */
function pluginLayout(dir: string): { hook: string; other: string } {
  const hook = fs.realpathSync(writeRel(base, `${dir}/0.3.49/scripts/code-graph.cjs`, "// hook script\n"));
  const otherScript = writeRel(base, `${dir}/0.3.48/scripts/code-graph.cjs`, "// older version\n");
  return { hook, other: path.dirname(path.dirname(fs.realpathSync(otherScript))) };
}

/** The commands a session could type for the same CLI, from the hook's script and another plugin root. */
function commandForms(
  hook: string,
  other: string
): { label: string; command: string; beforeFix: boolean; afterFix: boolean }[] {
  return [
    {
      label: "the skill's variable form, as written",
      command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" skills list',
      beforeFix: false,
      afterFix: false,
    },
    {
      label: "the skill's quoted form with CLAUDE_PLUGIN_ROOT on another version folder",
      command: `node "${other}/scripts/code-graph.cjs" skills list`,
      beforeFix: false,
      afterFix: false,
    },
    {
      label: "an unquoted path into another version folder",
      command: `node ${other}/scripts/code-graph.cjs skills list`,
      beforeFix: false,
      afterFix: false,
    },
    {
      label: "the quoted form of the hook's own script (the pre-fix denial)",
      command: `node "${hook}" skills list`,
      beforeFix: false,
      afterFix: true,
    },
    { label: "the unquoted hook script", command: `node ${hook} skills list`, beforeFix: true, afterFix: true },
    {
      label: "the absolute node binary and the hook script (the form the prompt names)",
      command: `${process.execPath} ${hook} skills list`,
      beforeFix: false,
      afterFix: true,
    },
    {
      label: "bare node with another script",
      command: "node /usr/share/other/code-graph.cjs skills list",
      beforeFix: false,
      afterFix: false,
    },
  ];
}

/** Runs the real runner with `cliScript` and `env` (fake claude, injected), and returns what it was given. */
async function captureRun(cliScript: string, env: NodeJS.ProcessEnv) {
  const launch = await startRun({ behind: async () => ["alpha"] });
  const calls: string[][] = [];
  const claude: ClaudeRun = async (args) => {
    calls.push(args);
    return { code: 0, stdout: "", stderr: "" };
  };
  await runUpdate(launch.root, launch.lockToken, launch.concepts, {
    claude,
    env,
    cliScript,
    selfStamp: NO_SELF_STAMP,
  });
  const args = calls[0] as string[];
  const prompt = args[args.indexOf("-p") + 1] as string;
  const tools = args.slice(args.indexOf("--allowedTools") + 1);
  const named = /command: (.+?) ; /.exec(prompt);
  return { prompt, tools, command: named ? (named[1] as string) : null };
}

describe("the allowlist: the command the session is told to type matches its Bash rules", () => {
  it("the denial reproduces with the pre-fix rule: the quoted form of the hook's own script is refused (proven by the rule's text); another plugin root is refused too (a second, inferred cause)", () => {
    const { hook, other } = pluginLayout("cache/code-graph");
    // The pre-fix allowlist (task 081 diff): one rule per spelling of the hook's script, always bare `node`.
    const preFixTools = [`Bash(node ${hook}:*)`];
    for (const c of commandForms(hook, other)) {
      assert.equal(admitted(preFixTools, c.command), c.beforeFix, `pre-fix rule, ${c.label}: ${c.command}`);
    }
  });

  it("with the fix, the command the prompt names and the hook's own quoted and unquoted forms match, under another CLAUDE_PLUGIN_ROOT; the other forms stay refused", async () => {
    const { hook, other } = pluginLayout("cache/code-graph");
    const run = await captureRun(hook, cleanEnv({ CLAUDE_PLUGIN_ROOT: other }));
    assert.equal(run.command, unattendedCommand(hook), "the prompt names the exact command");
    assert.ok(admitted(run.tools, `${run.command} skills list`), "the command the prompt names is admitted");
    for (const c of commandForms(hook, other)) {
      assert.equal(admitted(run.tools, c.command), c.afterFix, `fixed rules, ${c.label}: ${c.command}`);
    }
  });

  it("a plugin folder with a space in its path: the quoted command the prompt names is admitted", async () => {
    const { hook, other } = pluginLayout("plugin cache/code-graph");
    const run = await captureRun(hook, cleanEnv({ CLAUDE_PLUGIN_ROOT: other }));
    assert.ok(run.command?.includes(`"${hook}"`), `the prompt names the quoted path: ${run.command}`);
    assert.ok(admitted(run.tools, `${run.command} skills list`), `admitted: ${run.command}`);
    assert.equal(
      admitted(run.tools, `node ${hook} skills list`),
      false,
      "the unquoted spelling does not parse as one word"
    );
  });

  it("the unattended prompt names the exact command, the allowlist admits it, and the prompt never carries the variable form", () => {
    const { hook } = pluginLayout("cache/code-graph");
    const cmd = unattendedCommand(hook);
    const prompt = unattendedPrompt(["alpha"], "/s", hook);
    assert.ok(prompt.includes(`command: ${cmd} ; `), "the prompt names the command");
    assert.ok(!prompt.includes("${CLAUDE_PLUGIN_ROOT}"), "no variable form in the prompt");
    assert.ok(admitted(unattendedAllowedTools(hook), cmd), "the allowlist admits the named command");
  });

  it("the update-concept-skills unattended mode types the named command, not the variable form", () => {
    const text = fs.readFileSync(
      path.resolve(PKG, "../../plugin/skills/update-concept-skills/references/unattended.md"),
      "utf8"
    );
    const start = text.indexOf("- **The command (the hook's run).**");
    const end = text.indexOf("- **Claim the run first**");
    assert.ok(start >= 0 && end > start, "the unattended command bullet is present, before the claim step");
    const bullet = text.slice(start, end);
    assert.ok(bullet.includes("command: <node> <script>"), "the bullet names the command the prompt carries");
    assert.ok(bullet.includes("replaces the `${CLAUDE_PLUGIN_ROOT}` form"), "the bullet replaces the variable form");
    assert.ok(bullet.includes("Type no other form"), "the bullet forbids every other spelling");
  });
});

// ---------------------------------------------------------------------------------------------------------
// The refresh-skills lock is gone after every ending of a run.
// ---------------------------------------------------------------------------------------------------------

describe("the refresh-skills lock is released after every ending of a run", () => {
  it("an incomplete run (claude exits 0 with no manifest) releases the lock and reports INCOMPLETE", async () => {
    const launch = await startRun();
    assert.equal(
      parseLock(fs.readFileSync(lockPath, "utf8")).token,
      launch.lockToken,
      "the lock is held while the run is live"
    );
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async () => ({ code: 0, stdout: "", stderr: "" }),
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    assert.equal(fs.existsSync(lockPath), false, "the lock is gone after an incomplete run");
    assert.match(report(), /^- result: INCOMPLETE/m);
  });

  it("claude that does not start (no claude on PATH, a real spawn failure) releases the lock", async () => {
    const emptyBin = path.join(base, "empty-bin");
    fs.mkdirSync(emptyBin, { recursive: true });
    const launch = await startRun();
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      env: cleanEnv({ PATH: emptyBin }),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    assert.equal(fs.existsSync(lockPath), false, "the lock is gone when claude never started");
    assert.match(report(), /^- claude exit: did not start$/m);
  });

  it("claude whose launch rejects (an injected failure) releases the lock", async () => {
    const launch = await startRun();
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async () => {
        throw new Error("claude could not be launched");
      },
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    assert.equal(fs.existsSync(lockPath), false, "the lock is gone when the launch rejects");
    assert.match(report(), /^- claude exit: did not start$/m);
  });

  it("a runner error inside the install (an injected graph CLI that throws) releases the lock and still writes the report", async () => {
    buildBehindProject(base);
    const launch = await startRun({ behind: async () => ["alpha"] });
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
        stageSkill(staging, "alpha", ALPHA_SKILL);
        writeManifest(staging, [{ id: "alpha", action: "revised" }]);
        return { code: 0, stdout: "", stderr: "" };
      },
      cli: async () => {
        throw new Error("the graph CLI could not be run");
      },
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    assert.equal(fs.existsSync(lockPath), false, "the lock is gone after a runner error");
    assert.match(report(), /^- result: INCOMPLETE/m);
    assert.ok(report().includes("the graph CLI could not be run"), "the runner error is named in the report");
  });
});

// ---------------------------------------------------------------------------------------------------------
// The "To finish" section ends an incomplete run's report.
// ---------------------------------------------------------------------------------------------------------

/** Runs one real update with a fake claude that stages `files` and writes `entries` as its manifest. */
async function runStaging(
  entries: { id: string; action: string; reason?: string }[],
  files: Record<string, string>
): Promise<string> {
  buildBehindProject(base);
  const launch = await startRun({ behind: async () => ["alpha", "beta"] });
  await runUpdate(launch.root, launch.lockToken, launch.concepts, {
    claude: async (args) => {
      const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
      for (const [id, text] of Object.entries(files)) stageSkill(staging, id, text);
      writeManifest(staging, entries);
      return { code: 0, stdout: "", stderr: "" };
    },
    env: cleanEnv(),
    cliScript: DIST,
    selfStamp: NO_SELF_STAMP,
  });
  return report();
}

/** The report from its "## To finish" heading on (the "Installed by the runner" lines above it are not this). */
function finishSection(text: string): string {
  const at = text.indexOf("## To finish");
  return at >= 0 ? text.slice(at) : "";
}

/** The report's last section heading, and the last non-empty line. */
function lastSection(text: string): { heading: string | undefined; last: string | undefined } {
  const lines = text.split("\n");
  const heading = lines.filter((l) => l.startsWith("## ")).at(-1);
  const last = lines.filter((l) => l.trim() !== "").at(-1);
  return { heading, last };
}

describe("an incomplete run's report ends with To finish", () => {
  it("a failed concept with a staged file: To finish names the staged file and the command that finishes it", async () => {
    const text = await runStaging(
      [
        { id: "alpha", action: "failed", reason: "the code it describes was removed" },
        { id: "beta", action: "untouched" },
      ],
      { alpha: ALPHA_SKILL }
    );
    const cmd = unattendedCommand(DIST);
    assert.match(text, /^- result: INCOMPLETE/m);
    assert.equal(lastSection(text).heading, "## To finish", "To finish is the last section");
    assert.ok(
      text.includes("- alpha: the session could not revise it: the code it describes was removed"),
      "alpha's reason is listed"
    );
    assert.ok(
      text.includes("  - staged file: `scribe-output/update-staging/alpha/SKILL.md`"),
      "the staged file is named under the install step's staging dir"
    );
    assert.ok(
      text.includes("`/code-graph:update-single-concept-skill alpha` (give it the staged file as its draft)"),
      "the skill that finishes alpha, given its staged file"
    );
    assert.ok(
      text.includes(
        `\`${cmd} refresh-skills --install-staged alpha\` (it writes it to \`.claude/skills/alpha/SKILL.md\``
      ),
      "the install command and path for a complete staged file"
    );
    assert.ok(text.includes(`\`${cmd} extract alpha\``), "extract is named, the store exists");
    assert.ok(text.includes(`\`${cmd} apply alpha\``), "apply is named, the store exists");
    assert.equal(/^- beta:/m.test(finishSection(text)), false, `beta, untouched, is not listed to finish:\n${text}`);
    assert.ok(
      lastSection(text).last?.includes(`\`${cmd} skills stamp --bump minor\``),
      "the record advance ends the report"
    );
  });

  it("a revised concept with no staged file: To finish says the staged file is none and names the skill to finish it", async () => {
    const text = await runStaging(
      [
        { id: "alpha", action: "untouched" },
        { id: "beta", action: "revised" },
      ],
      {}
    );
    assert.equal(lastSection(text).heading, "## To finish", "To finish is the last section");
    assert.ok(
      text.includes("- beta: revised in the manifest but no staged beta/SKILL.md"),
      "beta's reason names the missing staged file"
    );
    assert.ok(text.includes("  - staged file: none"), "no staged file is named for beta");
    assert.ok(
      text.includes("`/code-graph:update-single-concept-skill beta`; it stamps, extracts and applies itself"),
      "the skill that finishes beta, with no staged draft"
    );
    assert.ok(!text.includes("give it the staged file as its draft"), "no draft is offered without a staged file");
    assert.equal(/^- alpha:/m.test(finishSection(text)), false, `alpha, untouched, is not listed to finish:\n${text}`);
  });
});

// ---------------------------------------------------------------------------------------------------------
// The printed commands are the ones the runner would have run: a created concept gets --bump initial, a
// partly failed batch stamp does not list the skill it did stamp, and a self-stamped concept whose SKILL.md
// could not be restored is only refreshed. Each case runs the real CLI, then follows the printed commands.
// ---------------------------------------------------------------------------------------------------------

const GAMMA_SKILL =
  "---\nname: gamma\ndescription: Gamma helpers (gamma concept).\n---\n\n# gamma\n\n" +
  "`src/gamma/g.ts` exports `gammaTotal(prices)`.\n";
const GAMMA_SRC = "export function gammaTotal(prices: number[]): number {\n  return prices.length;\n}\n";
const GAMMA_SKILL_PATH = ".claude/skills/gamma/SKILL.md";

/** A concept's SKILL.md as it is in the project now (stamped, when the fixture stamped it). */
function skillNow(id: string): string {
  return fs.readFileSync(path.join(root, `.claude/skills/${id}/SKILL.md`), "utf8");
}

/** The version a SKILL.md carries (`version: "1.1"`), or null. */
function versionOf(file: string): string | null {
  return /version: "([\d.]+)"/.exec(fs.readFileSync(file, "utf8"))?.[1] ?? null;
}

/** The real CLI, with `file` made read-only just before (or just after) a step whose args `when` names. */
function cliLocking(file: string, when: (args: string[]) => boolean, mode: "before" | "after"): CliRun {
  const real = nodeCli(DIST, root);
  return async (args) => {
    const hit = when(args);
    if (hit && mode === "before") fs.chmodSync(file, 0o444);
    const r = await real(args);
    if (hit && mode === "after") fs.chmodSync(file, 0o444);
    return r;
  };
}

/** The `finish:` line of one concept in the "To finish" section. */
function finishOf(text: string, id: string): string {
  const lines = finishSection(text).split("\n");
  const at = lines.findIndex((l) => l.startsWith(`- ${id}:`));
  assert.ok(at >= 0, `${id} is listed to finish:\n${text}`);
  const finish = lines.slice(at).find((l) => l.startsWith("  - finish: "));
  assert.ok(finish, `${id} has a finish line`);
  return finish as string;
}

/** The argv of the printed command (the backticked one containing `needle`), typed from the project root. */
function printedArgv(text: string, needle: string): string[] {
  const hit = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string).find((c) => c.includes(needle));
  assert.ok(hit, `the report prints a command containing "${needle}"`);
  return (hit as string).split(" ").map((w) => w.replace(/^"(.*)"$/, "$1"));
}

/** Runs a printed command as a terminal would (no shell, from the project root); asserts it exits 0. */
function runPrinted(argv: string[]): void {
  const [node, ...rest] = argv as [string, ...string[]];
  const r = spawnSync(node, rest, { cwd: root, encoding: "utf8", env: cleanEnv() });
  assert.equal(r.status, 0, `${argv.join(" ")} exited ${r.status}: ${r.stderr}${r.stdout}`);
}

/**
 * Declares a created concept `gamma` in the project's own config (merged, so the tsconfig key stays: without it
 * a concept is docs-only and extract never reads its sources).
 */
function declareGamma(): void {
  const file = path.join(root, "scribe.config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8")) as { concepts: Record<string, unknown> };
  cfg.concepts.gamma = { globs: ["src/gamma/**/*.ts"], skill: GAMMA_SKILL_PATH };
  fs.writeFileSync(file, JSON.stringify(cfg));
}

describe("a created concept is told --bump initial, whichever step failed", () => {
  it("a created concept whose stamp is refused: To finish prints --bump initial, and following it yields 1.0", async () => {
    buildBehindProject(base);
    declareGamma();
    writeRel(root, "src/gamma/g.ts", GAMMA_SRC);
    const launch = await startRun({ behind: async () => ["alpha", "beta"] });
    const gammaFile = path.join(root, GAMMA_SKILL_PATH);
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
        stageSkill(staging, "gamma", GAMMA_SKILL);
        writeManifest(staging, [
          { id: "alpha", action: "untouched" },
          { id: "beta", action: "untouched" },
          { id: "gamma", action: "created" },
        ]);
        return { code: 0, stdout: "", stderr: "" };
      },
      // The copy into .claude/skills succeeds; the stamp that follows is refused (a read-only SKILL.md).
      cli: cliLocking(gammaFile, (a) => a[0] === "skills" && a[1] === "stamp" && a.includes("gamma"), "before"),
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    const text = report();
    assert.match(text, /^- result: INCOMPLETE/m);
    assert.ok(text.includes("refused: EACCES on"), "the refused stamp is named");
    const finish = finishOf(text, "gamma");
    assert.ok(finish.includes("skills stamp gamma --bump initial"), `created gamma is stamped initial: ${finish}`);
    assert.equal(finish.includes("--bump minor"), false, `never minor for a created concept: ${finish}`);
    // The unstamped revision is not left in place: it stays in staging until the printed commands install it.
    assert.equal(fs.existsSync(gammaFile), false);
    runPrinted(printedArgv(text, "refresh-skills --install-staged gamma"));
    runPrinted(printedArgv(text, "skills stamp gamma --bump initial"));
    assert.equal(versionOf(gammaFile), "1.0", "the printed command gives a created concept 1.0, as the runner would");
    runPrinted(printedArgv(text, "extract gamma"));
    runPrinted(printedArgv(text, "apply gamma"));
  });

  it("a created concept whose graph refresh fails: To finish prints --bump initial for the re-stamp, and following the printed steps yields 1.0", async () => {
    buildBehindProject(base);
    declareGamma(); // no src/gamma file: extract fails with "no source files matched"
    const launch = await startRun({ behind: async () => ["alpha", "beta"] });
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
        stageSkill(staging, "gamma", GAMMA_SKILL);
        writeManifest(staging, [
          { id: "alpha", action: "untouched" },
          { id: "beta", action: "untouched" },
          { id: "gamma", action: "created" },
        ]);
        return { code: 0, stdout: "", stderr: "" };
      },
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    const text = report();
    assert.match(text, /^- result: INCOMPLETE/m);
    assert.ok(text.includes("extract gamma exited 1"), "the failed refresh is named");
    // The refresh failure put the created SKILL.md back out: the user copies the staged file, then stamps.
    const gammaFile = path.join(root, GAMMA_SKILL_PATH);
    assert.equal(fs.existsSync(gammaFile), false, "the failed refresh removed the created SKILL.md");
    const finish = finishOf(text, "gamma");
    assert.ok(finish.includes("skills stamp gamma --bump initial"), `created gamma is stamped initial: ${finish}`);
    assert.equal(finish.includes("--bump minor"), false, finish);
    // Follow the printed steps: fix the cause (add the code), put the staged draft in place (the copy that `refresh-skills --install-staged gamma` makes), stamp, extract, apply.
    writeRel(root, "src/gamma/g.ts", GAMMA_SRC);
    fs.mkdirSync(path.dirname(gammaFile), { recursive: true });
    fs.copyFileSync(path.join(root, "scribe-output/update-staging/gamma/SKILL.md"), gammaFile);
    runPrinted(printedArgv(text, "skills stamp gamma --bump initial"));
    assert.equal(versionOf(gammaFile), "1.0", "the printed command gives a created concept 1.0, as the runner would");
    runPrinted(printedArgv(text, "extract gamma"));
    runPrinted(printedArgv(text, "apply gamma"));
  });
});

describe("a partly failed batch stamp does not list the skill it stamped", () => {
  it("alpha is stamped, beta is refused: only beta is left to stamp, and the printed command yields the version alpha got", async () => {
    buildBehindProject(base);
    const launch = await startRun({ behind: async () => ["alpha", "beta"] });
    const betaFile = path.join(root, ".claude/skills/beta/SKILL.md");
    const alphaFile = path.join(root, ".claude/skills/alpha/SKILL.md");
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
        stageSkill(staging, "alpha", skillNow("alpha") + "Adds a note on alpha.\n");
        stageSkill(staging, "beta", skillNow("beta") + "Adds a note on beta.\n");
        writeManifest(staging, [
          { id: "alpha", action: "revised" },
          { id: "beta", action: "revised" },
        ]);
        return { code: 0, stdout: "", stderr: "" };
      },
      // The batch `skills stamp alpha beta --bump minor` stamps alpha, then beta's write is refused.
      cli: cliLocking(
        betaFile,
        (a) => a[0] === "skills" && a[1] === "stamp" && a.includes("alpha") && a.includes("beta"),
        "before"
      ),
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: NO_SELF_STAMP,
    });
    const text = report();
    assert.match(text, /^- result: INCOMPLETE/m);
    assert.equal(versionOf(alphaFile), "1.1", "the batch stamped alpha before beta was refused");
    assert.equal(/^- alpha:/m.test(finishSection(text)), false, `alpha was stamped, so it is not listed:\n${text}`);
    const finish = finishOf(text, "beta");
    assert.ok(finish.includes("skills stamp beta --bump minor"), `beta is stamped again: ${finish}`);
    assert.equal(finish.includes("skills stamp alpha"), false, "no printed command stamps alpha again");
    // Follow the printed command after write access is back: beta gets the same version alpha got.
    fs.chmodSync(betaFile, 0o644);
    runPrinted(printedArgv(text, "skills stamp beta --bump minor"));
    assert.equal(versionOf(betaFile), "1.1", "the printed command gives beta the version the runner gives alpha");
    assert.equal(versionOf(alphaFile), "1.1", "alpha is not bumped a second time");
  });
});

describe("a self-stamped concept whose SKILL.md could not be restored is only refreshed", () => {
  it("the finish line names extract and apply only, and following it keeps the stamp the runner wrote", async () => {
    buildBehindProject(base);
    const launch = await startRun({ behind: async () => ["alpha", "beta"] });
    const alphaFile = path.join(root, ".claude/skills/alpha/SKILL.md");
    const alphaSrc = path.join(root, "src/alpha/a.ts");
    const alphaSrcBytes = fs.readFileSync(alphaSrc);
    // alpha's code is gone, so the refresh fails after the runner stamped it; alpha's SKILL.md then goes read-only.
    fs.rmSync(alphaSrc);
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        const staging = stagingFromPrompt(args[args.indexOf("-p") + 1] as string);
        stageSkill(staging, "beta", skillNow("beta") + "Adds a note on beta.\n");
        writeManifest(staging, [{ id: "beta", action: "revised" }]);
        return { code: 0, stdout: "", stderr: "" };
      },
      cli: cliLocking(alphaFile, (a) => a[0] === "skills" && a[1] === "stamp" && a.includes("alpha"), "after"),
      env: cleanEnv(),
      cliScript: DIST,
      selfStamp: async (_root, concepts) =>
        new Map(concepts.includes("alpha") ? [["alpha", [{ sha: "1234567", subject: "feat: total" }]]] : []) as never,
    });
    const text = report();
    assert.match(text, /^- result: INCOMPLETE/m);
    assert.ok(text.includes("could not restore .claude/skills/alpha/SKILL.md"), "the restore refusal is named");
    assert.equal(versionOf(alphaFile), "1.1", "the runner's self-stamp is still in the file");
    const finish = finishOf(text, "alpha");
    assert.equal(finish.includes("skills stamp"), false, `the self-stamped concept is not stamped again: ${finish}`);
    assert.ok(finish.includes("extract alpha") && finish.includes("apply alpha"), `extract and apply: ${finish}`);
    // Follow the printed steps after the fix (the code is back, write access is back).
    fs.chmodSync(alphaFile, 0o644);
    fs.writeFileSync(alphaSrc, alphaSrcBytes);
    runPrinted(printedArgv(text, "extract alpha"));
    runPrinted(printedArgv(text, "apply alpha"));
    assert.equal(versionOf(alphaFile), "1.1", "following the printed steps does not bump alpha again");
  });
});
