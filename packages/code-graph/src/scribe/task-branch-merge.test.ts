// Task 112: task branches must not conflict on skill stamps or generated graph files. Real temp git repos
// (main checkout plus linked worktrees), the built dist/cli.js, the hook's real trigger; no `claude` runs.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { maybeStartUpdate, runUpdate, type UpdateLaunch } from "./update-run.js";
import {
  ALPHA_SKILL,
  ALPHA_SRC,
  buildBehindProject,
  cg,
  cleanEnv,
  DIST,
  git,
  makeBase,
  mustCg,
  readRel,
  writeRel,
} from "./update-fixture.js";

const ALPHA_REL = ".claude/skills/alpha/SKILL.md";
const SUB = ".claude/skills/alpha/sub-concepts";

let base: string;
let root: string;

beforeEach(() => {
  base = makeBase("cg-task-branch-");
  root = buildBehindProject(base);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function commit(dir: string, message: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

/** Stamps alpha and beta at HEAD on the main checkout, so nothing is behind. */
function stampMain(): void {
  mustCg(root, ["skills", "stamp", "alpha", "beta", "--bump", "minor", "--reviewed"]);
  commit(root, "stamp");
}

function worktree(branch: string): string {
  const dir = path.join(base, branch);
  git(root, "worktree", "add", "-q", "-b", branch, dir);
  return dir;
}

const commitsSince = (concept: string): number => {
  const report = JSON.parse(mustCg(root, ["skills", "status", "--json"])) as {
    concepts: { concept: string; commitsSince: number }[];
  };
  return report.concepts.find((c) => c.concept === concept)?.commitsSince ?? -1;
};

async function trigger(launches: UpdateLaunch[]) {
  return maybeStartUpdate(root, {
    env: cleanEnv(),
    spawn: (l) => {
      launches.push(l);
    },
    claudeAvailable: () => true,
    cliScript: DIST,
  });
}

describe("stamps in a linked worktree", () => {
  it("writes nothing over a stamp, stamps a new skill, obeys --in-worktree", () => {
    const dir = worktree("task");
    for (const args of [
      ["skills", "stamp", "alpha", "--bump", "minor"],
      ["skills", "stamp", "--bump", "minor"],
    ]) {
      const r = cg(dir, args);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout.trim().split("\n").length, 1, r.stdout);
      assert.match(r.stdout, /main checkout/);
    }
    assert.equal(git(dir, "status", "--porcelain"), "");

    writeRel(dir, ".claude/skills/gamma/SKILL.md", "---\nname: gamma\ndescription: New.\n---\n\n# gamma\n");
    mustCg(dir, ["skills", "stamp", "gamma", "--bump", "initial"]);
    assert.match(readRel(dir, ".claude/skills/gamma/SKILL.md"), /last-update:/);

    mustCg(dir, ["skills", "stamp", "alpha", "--bump", "minor", "--in-worktree", "--reviewed"]);
    assert.notEqual(readRel(dir, ALPHA_REL), readRel(root, ALPHA_REL));
  });

  it("keeps the stamp of a skill addressed by a directory name that differs from its frontmatter name", () => {
    const rel = ".claude/skills/delta-dir/SKILL.md";
    writeRel(root, rel, "---\nname: delta-name\ndescription: New.\n---\n\n# delta\n");
    mustCg(root, ["skills", "stamp", "delta-name", "--bump", "initial"]);
    commit(root, "delta: stamped");
    writeRel(root, "src/alpha/later.ts", "export const later = 1;\n");
    commit(root, "a later commit, so a new stamp would differ");
    const dir = worktree("task");

    for (const target of ["delta-dir", "delta-name"]) {
      const r = cg(dir, ["skills", "stamp", target, "--bump", "minor"]);
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /main checkout/, target);
      assert.equal(git(dir, "status", "--porcelain"), "", target);
    }
  });

  it("the main checkout still rewrites an existing stamp, and the repo-level record", () => {
    const before = readRel(root, ALPHA_REL);
    const record = readRel(root, "scribe.config.json");
    mustCg(root, ["skills", "stamp", "alpha", "--bump", "minor"]);
    assert.notEqual(readRel(root, ALPHA_REL), before);
    mustCg(root, ["skills", "stamp", "--bump", "minor"]);
    assert.notEqual(readRel(root, "scribe.config.json"), record);
  });

  it("two branches editing one SKILL.md merge cleanly; the next hook run stamps it without a session", async () => {
    writeRel(
      root,
      ALPHA_REL,
      readRel(root, ALPHA_REL) + "\n## One\n\nfirst\n\n## Keep\n\nx\n\ny\n\n## Two\n\nsecond\n"
    );
    commit(root, "alpha: sections");
    stampMain();

    for (const [branch, from, to] of [
      ["one", "first", "first, revised"],
      ["two", "second", "second, revised"],
    ] as const) {
      const dir = worktree(branch);
      writeRel(dir, ALPHA_REL, readRel(dir, ALPHA_REL).replace(from, to));
      writeRel(dir, `src/alpha/${branch}.ts`, `export const ${branch} = 1;\n`);
      mustCg(dir, ["skills", "stamp", "alpha", "--bump", "minor"]);
      commit(dir, `${branch}: alpha`);
    }
    git(root, "merge", "-q", "--no-ff", "--no-edit", "one");
    git(root, "merge", "-q", "--no-ff", "--no-edit", "two");

    const launches: UpdateLaunch[] = [];
    const covered = await trigger(launches);
    assert.equal(covered.started, false, "a covered concept alone starts no run");

    writeRel(root, "src/beta/more.ts", "export const more = 1;\n");
    commit(root, "beta: more");
    const before = readRel(root, ALPHA_REL);
    const started = await trigger(launches);
    assert.equal(started.started, true, started.reason);
    const launch = launches[0] as UpdateLaunch;
    assert.deepEqual(launch.concepts, ["beta"]);

    const prompts: string[] = [];
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async (args) => {
        prompts.push(args[args.indexOf("-p") + 1] as string);
        return { code: 0, stdout: "", stderr: "" };
      },
      env: cleanEnv(),
      cliScript: DIST,
    });
    assert.equal(prompts.length, 1);
    assert.doesNotMatch(prompts[0] as string, /\balpha\b/);
    assert.notEqual(readRel(root, ALPHA_REL), before, "alpha is stamped by the runner");
  });
});

describe("an update run in a linked worktree", () => {
  it("--finish-update says which stamps stay with the main checkout", () => {
    const dir = worktree("task");
    mustCg(dir, ["refresh-skills", "--claim-update", "--concepts", "alpha"]);
    const r = mustCg(dir, ["refresh-skills", "--finish-update"]);
    assert.match(r, /left for the main checkout/);
    assert.match(readRel(dir, "scribe-output/update-skills-report.md"), /left for the main checkout/);
    assert.doesNotMatch(mustCg(root, ["refresh-skills", "--finish-update"]), /main checkout/);
  });
});

describe("an edit to sub-concepts/*.md is a real skill update", () => {
  it("covers an ordinary commit; a stamp-only edit does not", () => {
    stampMain();
    writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const two = 2;\n");
    writeRel(root, `${SUB}/totals.md`, "# totals\n");
    commit(root, "alpha: code and sub-concept");
    assert.equal(commitsSince("alpha"), 0);

    writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const three = 3;\n");
    writeRel(root, ALPHA_REL, readRel(root, ALPHA_REL).replace(/version: .*/, 'version: "9.0"'));
    commit(root, "alpha: code and stamp only");
    assert.equal(commitsSince("alpha"), 1);
  });

  for (const withSub of [true, false]) {
    it(`a conflict resolution ${withSub ? "with" : "without"} a sub-concept edit`, () => {
      stampMain();
      git(root, "branch", "side");
      writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const v = 1;\n");
      writeRel(root, `${SUB}/main.md`, "# main\n");
      commit(root, "alpha: main side");
      git(root, "switch", "-q", "side");
      writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const v = 2;\n");
      writeRel(root, `${SUB}/side.md`, "# side\n");
      commit(root, "alpha: other side");
      git(root, "switch", "-q", "main");
      assert.throws(() => git(root, "merge", "-q", "--no-ff", "side"));
      writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const v = 3;\n");
      if (withSub) writeRel(root, `${SUB}/resolved.md`, "# resolved\n");
      commit(root, "merge side");
      assert.equal(commitsSince("alpha"), withSub ? 0 : 1);
    });
  }

  it("a sub-concept-only commit is self-stamped by the next hook run that starts", async () => {
    stampMain();
    writeRel(root, "src/alpha/a.ts", ALPHA_SRC + "export const two = 2;\n");
    writeRel(root, `${SUB}/totals.md`, "# totals\n");
    commit(root, "alpha: code and sub-concept");
    assert.equal(commitsSince("alpha"), 0);
    const before = readRel(root, ALPHA_REL);

    writeRel(root, "src/beta/more.ts", "export const more = 1;\n");
    commit(root, "beta: more");
    const launches: UpdateLaunch[] = [];
    const started = await trigger(launches);
    assert.equal(started.started, true, started.reason);
    const launch = launches[0] as UpdateLaunch;
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async () => ({ code: 0, stdout: "", stderr: "" }),
      env: cleanEnv(),
      cliScript: DIST,
    });
    assert.notEqual(readRel(root, ALPHA_REL), before, "alpha is self-stamped");
  });

  it("the unchanged fixture skill is still behind", () => {
    assert.equal(readRel(root, ALPHA_REL).includes(ALPHA_SKILL.split("# alpha")[1] as string), true);
    assert.equal(commitsSince("alpha"), 1);
  });
});

describe(".ast.json is a local cache", () => {
  const astStatus = () =>
    git(root, "status", "--porcelain", "--untracked-files=all")
      .split("\n")
      .filter((l) => l.includes(".ast.json"));

  it("is ignored, also with a dbPath outside scribe-output", () => {
    const config = JSON.parse(readRel(root, "scribe.config.json")) as Record<string, unknown>;
    writeRel(root, "scribe.config.json", JSON.stringify({ ...config, dbPath: "cache/graph.db" }, null, 2) + "\n");
    fs.rmSync(path.join(root, "scribe-output", ".gitignore"), { force: true });
    git(root, "rm", "-q", "--cached", "scribe-output/alpha.ast.json", "scribe-output/beta.ast.json");
    git(root, "commit", "-q", "-m", "untrack ast");
    mustCg(root, ["extract", "alpha", "beta"]);
    assert.match(readRel(root, "scribe-output/.gitignore"), /^\/\*\.ast\.json$/m);
    assert.deepEqual(astStatus(), []);
  });

  it("an unattended run and its hook refresh leave ignored .ast.json out of git status and out of every commit", async () => {
    const config = JSON.parse(readRel(root, "scribe.config.json")) as Record<string, unknown>;
    writeRel(root, "scribe.config.json", JSON.stringify({ ...config, dbPath: "cache/graph.db" }, null, 2) + "\n");
    git(root, "rm", "-q", "--cached", "scribe-output/alpha.ast.json", "scribe-output/beta.ast.json");
    fs.rmSync(path.join(root, "scribe-output", ".gitignore"), { force: true });
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "untrack ast and custom dbPath");
    const untracked = git(root, "rev-parse", "HEAD").trim();

    const launches: UpdateLaunch[] = [];
    const started = await trigger(launches);
    assert.equal(started.started, true, started.reason);
    const launch = launches[0] as UpdateLaunch;
    await runUpdate(launch.root, launch.lockToken, launch.concepts, {
      claude: async () => ({ code: 0, stdout: "", stderr: "" }),
      env: cleanEnv(),
      cliScript: DIST,
    });
    assert.equal(fs.existsSync(path.join(root, "scribe-output", "alpha.ast.json")), true, "the run rebuilt the cache");
    assert.deepEqual(astStatus(), []);
    assert.equal(git(root, "log", "--name-only", "--format=", `${untracked}..HEAD`).includes(".ast.json"), false);
  });

  it("a project whose .gitignore already ignores scribe-output/.gitignore gets no git add in the untrack command", async () => {
    writeRel(root, ".gitignore", "scribe-output/.gitignore\n");
    commit(root, "ignore the state ignore file");
    const launches: UpdateLaunch[] = [];
    const first = await trigger(launches);
    const command = first.untrack?.command ?? "";
    assert.match(command, /git rm --cached .*alpha\.ast\.json/);
    assert.doesNotMatch(command, /git add/);
  });

  it("a tracked one is named once per HEAD, stays tracked, and stays out once the user untracks it", async () => {
    const launches: UpdateLaunch[] = [];
    const first = await trigger(launches);
    assert.match(first.untrack?.command ?? "", /git rm --cached .*alpha\.ast\.json/);
    const second = await trigger(launches);
    assert.equal(second.untrack, undefined);
    assert.match(git(root, "ls-files", "scribe-output"), /alpha\.ast\.json/);

    git(root, "rm", "-q", "--cached", "scribe-output/alpha.ast.json");
    git(root, "commit", "-q", "-m", "untrack ast");
    mustCg(root, ["extract", "alpha"]);
    assert.deepEqual(astStatus(), []);
  });
});

describe("with no .ast.json the graph is not built", () => {
  beforeEach(() => {
    for (const f of fs.readdirSync(path.join(root, "scribe-output"))) {
      if (f.endsWith(".ast.json") || f.startsWith("graph.db")) fs.rmSync(path.join(root, "scribe-output", f));
    }
  });

  it("apply, drift and enrich name extract then apply", () => {
    for (const args of [
      ["apply", "alpha"],
      ["drift", "alpha"],
      ["enrich", "targets", "alpha"],
    ]) {
      const r = cg(root, args);
      assert.notEqual(r.code, 0, args.join(" "));
      assert.match(r.stderr, /not built/);
      assert.match(r.stderr, /code-graph extract alpha, then code-graph apply alpha/);
    }
  });

  it("status and the queries report not built, never stale", () => {
    const summary = JSON.parse(mustCg(root, ["skills", "status", "--summary"])) as {
      concepts: { notBuilt?: boolean; graph?: unknown }[];
    };
    assert.equal(
      summary.concepts.every((c) => c.notBuilt === true && c.graph === undefined),
      true
    );
    const text = mustCg(root, ["skills", "status"]);
    assert.match(text, /graph: not built/);
    assert.doesNotMatch(text, /\bstale\b/);
    const status = cg(root, ["status"]);
    assert.match(status.stdout + status.stderr, /graph not built/);
    assert.match(cg(root, ["query", "concept", "alpha"]).stderr, /not built/);
  });
});
