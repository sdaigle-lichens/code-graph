// `skills check` and `skills status` against real fixtures: a temp project tree and, for status, a
// real git repository with real commits. Nothing is stubbed — the git window is whatever
// `git rev-list` / `git diff` say it is.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkConceptSkills, conceptSkillsStatus, gitWindow, selfStampable } from "./report.js";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cg-skills-report-"));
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

function marked(name: string, lastUpdate = "", version = "1.0"): string {
  return [
    "---",
    `name: ${name}`,
    'description: "x"',
    "metadata:",
    "  type: concept-skill",
    `  version: "${version}"`,
    `  last-update: ${lastUpdate}`,
    "---",
    "",
    "# Body",
    "",
  ].join("\n");
}

const unmarked = (name: string) => `---\nname: ${name}\ndescription: "x"\n---\n\n# Body\n`;
/** An unmarked skill whose description is `value`, the raw YAML scalar (quotes included when given). */
const unmarkedWith = (name: string, value: string) => `---\nname: ${name}\ndescription: ${value}\n---\n\n# Body\n`;

function config(concepts: Record<string, { globs: string[]; skill?: string }>, extra: object = {}): void {
  write("scribe.config.json", JSON.stringify({ project: "p", concepts, ...extra }, null, 2));
}

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", tmp, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  ).trim();
}

function commitAll(msg: string): string {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
  return git("rev-parse", "HEAD");
}

describe("checkConceptSkills", () => {
  it("is ok when every concept has its marked skill, by name or by declared path", async () => {
    config({
      auth: { globs: ["src/auth/**"] },
      billing: { globs: ["src/billing/**"], skill: "apps/web/.claude/skills/billing/SKILL.md" },
    });
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    write("apps/web/.claude/skills/billing/SKILL.md", marked("billing"));
    assert.deepEqual(await checkConceptSkills(tmp), {
      ok: true,
      missing: [],
      mismatches: [],
      unmarked: [],
      docsOnly: [],
      badStamps: [],
      longDescriptions: [],
      oversized: [],
    });
  });

  it("lists a description over 300 characters, not one at exactly 300, and stays ok", async () => {
    const described = (name: string, description: string) =>
      marked(name).replace('description: "x"', () => description);
    config({ at: { globs: ["src/at/**"] }, over: { globs: ["src/over/**"] } });
    write(".claude/skills/at/SKILL.md", described("at", `description: "${"a".repeat(300)}"`));
    write(".claude/skills/over/SKILL.md", described("over", `description: ${"a".repeat(301)}`));
    // A folded block and a wrapped value are measured whole, not by their first line.
    const half = "a".repeat(150);
    write(".claude/skills/block/SKILL.md", described("block", `description: >-\n  ${half}\n  ${half}`));
    write(".claude/skills/wrapped/SKILL.md", described("wrapped", `description: '${half}\n  ${half}'`));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.longDescriptions, [
      { concept: "block", path: ".claude/skills/block/SKILL.md", length: 301 },
      { concept: "over", path: ".claude/skills/over/SKILL.md", length: 301 },
      { concept: "wrapped", path: ".claude/skills/wrapped/SKILL.md", length: 301 },
    ]);
  });

  it("counts characters, not UTF-16 units, and keys a docs-only skill by its id without clearing ok", async () => {
    const described = (name: string, description: string) =>
      marked(name).replace('description: "x"', () => description);
    config({ auth: { globs: ["src/auth/**"] } });
    // 300 emoji are 600 UTF-16 units but 300 characters: not over the limit.
    write(".claude/skills/auth/SKILL.md", described("auth", `description: "${"😀".repeat(300)}"`));
    // No concept claims this one, so it is a docs-only skill and reports under its id.
    write(".claude/skills/ops/SKILL.md", described("ops", `description: ${"😀".repeat(301)}`));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.equal(r.docsOnly.length, 1);
    assert.deepEqual(r.longDescriptions, [{ concept: "ops", path: ".claude/skills/ops/SKILL.md", length: 301 }]);
  });

  it("keys a long description by the concept when its declared skill sits under another directory", async () => {
    config({ billing: { globs: ["src/billing/**"], skill: "apps/web/.claude/skills/invoices/SKILL.md" } });
    write(
      "apps/web/.claude/skills/invoices/SKILL.md",
      marked("invoices").replace('description: "x"', () => `description: ${"a".repeat(301)}`)
    );
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.longDescriptions, [
      { concept: "billing", path: "apps/web/.claude/skills/invoices/SKILL.md", length: 301 },
    ]);
  });

  it("reports a concept with no skill, and one whose declared path is absent", async () => {
    config({
      ghost: { globs: ["src/ghost/**"] },
      gone: { globs: ["src/gone/**"], skill: ".claude/skills/gone/SKILL.md" },
    });
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, [
      { concept: "ghost", declared: null },
      { concept: "gone", declared: ".claude/skills/gone/SKILL.md" },
    ]);
  });

  it("reports a mismatch when the declared path disagrees with the marked skill named after the concept", async () => {
    config({ auth: { globs: ["src/auth/**"], skill: "docs/auth/SKILL.md" } });
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, false);
    assert.deepEqual(r.mismatches, [
      { concept: "auth", declared: "docs/auth/SKILL.md", found: ".claude/skills/auth/SKILL.md" },
    ]);
    assert.deepEqual(r.missing, []);
  });

  it("reports an unmarked declared skill without failing ok", async () => {
    config({ auth: { globs: ["src/auth/**"], skill: ".claude/skills/auth/SKILL.md" } });
    write(".claude/skills/auth/SKILL.md", unmarked("auth"));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.unmarked, [{ concept: "auth", path: ".claude/skills/auth/SKILL.md" }]);
    assert.deepEqual(r.missing, []);
  });

  it("measures a declared SKILL.md with no marker under its concept key, and stays ok", async () => {
    config({ auth: { globs: ["src/auth/**"], skill: ".claude/skills/auth/SKILL.md" } });
    write(".claude/skills/auth/SKILL.md", unmarkedWith("auth", "a".repeat(301)));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.unmarked, [{ concept: "auth", path: ".claude/skills/auth/SKILL.md" }]);
    assert.deepEqual(r.longDescriptions, [{ concept: "auth", path: ".claude/skills/auth/SKILL.md", length: 301 }]);
  });

  it("does not list an unmarked declared SKILL.md at exactly 300 characters", async () => {
    config({ auth: { globs: ["src/auth/**"], skill: ".claude/skills/auth/SKILL.md" } });
    write(".claude/skills/auth/SKILL.md", unmarkedWith("auth", "a".repeat(300)));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.longDescriptions, []);
  });

  it("counts an unmarked description's escapes after unescaping, as the marked one does", async () => {
    config({ auth: { globs: ["src/auth/**"], skill: ".claude/skills/auth/SKILL.md" } });
    // 299 letters and a \n escape: 300 characters once unescaped, so not over the limit.
    write(".claude/skills/auth/SKILL.md", unmarkedWith("auth", `"${"a".repeat(299)}\\n"`));
    assert.deepEqual((await checkConceptSkills(tmp)).longDescriptions, []);
    write(".claude/skills/auth/SKILL.md", unmarkedWith("auth", `"${"a".repeat(300)}\\n"`));
    assert.deepEqual((await checkConceptSkills(tmp)).longDescriptions, [
      { concept: "auth", path: ".claude/skills/auth/SKILL.md", length: 301 },
    ]);
  });

  it("does not measure a declared path that is absent, and reports it missing", async () => {
    config({ gone: { globs: ["src/gone/**"], skill: ".claude/skills/gone/SKILL.md" } });
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, false);
    assert.deepEqual(r.longDescriptions, []);
    assert.deepEqual(r.missing, [{ concept: "gone", declared: ".claude/skills/gone/SKILL.md" }]);
  });

  it("skips a declared path that is a directory, without crashing", async () => {
    config({ dir: { globs: ["src/dir/**"], skill: ".claude/skills/dir/SKILL.md" } });
    fs.mkdirSync(path.join(tmp, ".claude/skills/dir/SKILL.md"), { recursive: true });
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.longDescriptions, []);
    assert.deepEqual(r.unmarked, [{ concept: "dir", path: ".claude/skills/dir/SKILL.md" }]);
  });

  it("gives each concept that declares the same unmarked file its own entry", async () => {
    config({
      a: { globs: ["src/a/**"], skill: "shared/SKILL.md" },
      b: { globs: ["src/b/**"], skill: "shared/SKILL.md" },
    });
    write("shared/SKILL.md", unmarkedWith("shared", "a".repeat(301)));
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.longDescriptions, [
      { concept: "a", path: "shared/SKILL.md", length: 301 },
      { concept: "b", path: "shared/SKILL.md", length: 301 },
    ]);
  });

  it("does not measure an unmarked skill that no concept declares", async () => {
    config({ ops: { globs: ["src/ops/**"] } });
    write(".claude/skills/ops/SKILL.md", unmarkedWith("ops", "a".repeat(301)));
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.longDescriptions, []);
    assert.deepEqual(r.missing, [{ concept: "ops", declared: null }]);
  });

  it("lists marked skills belonging to no concept as docs-only, which is allowed", async () => {
    config({});
    write("infra/.claude/skills/terraform-layout/SKILL.md", marked("terraform-layout"));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.deepEqual(r.docsOnly, [{ id: "terraform-layout", path: "infra/.claude/skills/terraform-layout/SKILL.md" }]);
  });

  it("works with no scribe.config.json at all: every marked skill is docs-only", async () => {
    write(".claude/skills/a/SKILL.md", marked("a"));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, true);
    assert.equal(r.docsOnly.length, 1);
  });
});

describe("checkConceptSkills: a last-update that names no commit (task 101)", () => {
  it("lists empty and unresolvable stamps (concept, docs-only, repo-level) and makes ok false", async () => {
    git("init", "-q");
    write("src/a.ts", "1");
    const head = commitAll("base");
    config(
      {
        blank: { globs: ["src/**"] },
        unknown: { globs: ["src/**"] },
        malformed: { globs: ["src/**"] },
        good: { globs: ["src/**"] },
      },
      { skills: { version: "1.0", last_update: "" } }
    );
    write(".claude/skills/blank/SKILL.md", marked("blank", ""));
    write(".claude/skills/unknown/SKILL.md", marked("unknown", "0123456789abcdef0123456789abcdef01234567"));
    write(".claude/skills/malformed/SKILL.md", marked("malformed", "HEAD~1"));
    write(".claude/skills/good/SKILL.md", marked("good", head));
    write("infra/.claude/skills/tf/SKILL.md", marked("tf", ""));
    const r = await checkConceptSkills(tmp);
    assert.equal(r.ok, false);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.mismatches, []);
    assert.deepEqual(r.badStamps, [
      { concept: "blank", path: ".claude/skills/blank/SKILL.md", reason: "empty" },
      { concept: "unknown", path: ".claude/skills/unknown/SKILL.md", reason: "unresolvable" },
      { concept: "malformed", path: ".claude/skills/malformed/SKILL.md", reason: "unresolvable" },
      { concept: "tf", path: "infra/.claude/skills/tf/SKILL.md", reason: "empty" },
      { concept: null, path: "scribe.config.json", reason: "empty" },
    ]);
  });

  it("is ok when every stamp names a commit, abbreviated or not", async () => {
    git("init", "-q");
    write("src/a.ts", "1");
    const head = commitAll("base");
    config({ a: { globs: ["src/**"] }, b: { globs: ["src/**"] } }, { skills: { version: "1.0", last_update: head } });
    write(".claude/skills/a/SKILL.md", marked("a", head));
    write(".claude/skills/b/SKILL.md", marked("b", head.slice(0, 8)));
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.badStamps, []);
    assert.equal(r.ok, true);
  });

  it("lists nothing outside a git repository: no commit can be named there", async () => {
    config({ a: { globs: ["src/**"] } }, { skills: { version: "1.0", last_update: "" } });
    write(".claude/skills/a/SKILL.md", marked("a", ""));
    const r = await checkConceptSkills(tmp);
    assert.deepEqual(r.badStamps, []);
    assert.equal(r.ok, true);
  });

  it("names the legacy .claude/concept-skills.json record when its last_update is empty or unknown", async () => {
    git("init", "-q");
    write("src/a.ts", "1");
    commitAll("base");
    config({ a: { globs: ["src/**"] } });
    write(".claude/concept-skills.json", JSON.stringify({ version: "1.0", last_update: "" }));
    const blank = await checkConceptSkills(tmp);
    assert.equal(blank.ok, false);
    assert.deepEqual(blank.badStamps, [{ concept: null, path: ".claude/concept-skills.json", reason: "empty" }]);

    write(".claude/concept-skills.json", JSON.stringify({ version: "1.0", last_update: "HEAD~1" }));
    const bad = await checkConceptSkills(tmp);
    assert.deepEqual(bad.badStamps, [{ concept: null, path: ".claude/concept-skills.json", reason: "unresolvable" }]);
  });
});

describe("gitWindow", () => {
  it("is 'unstamped' without a sha", () => {
    assert.deepEqual(gitWindow(tmp, "", []), { commitsSince: null, filesChanged: [], reason: "unstamped" });
  });

  it("is 'not-a-git-repo' outside a repository", () => {
    assert.deepEqual(gitWindow(tmp, "abc123", []), { commitsSince: null, filesChanged: [], reason: "not-a-git-repo" });
  });

  it("is 'unknown-commit' for a sha git does not have", () => {
    git("init", "-q");
    write("a.txt", "a");
    commitAll("one");
    assert.deepEqual(gitWindow(tmp, "0123456789abcdef0123456789abcdef01234567", []), {
      commitsSince: null,
      filesChanged: [],
      reason: "unknown-commit",
      unknownFreshness: true,
    });
  });

  it("is 'malformed-sha' with unknownFreshness for non-hex or option-like shas, even outside a repo", () => {
    for (const sha of ["not-a-sha", "--output=/tmp/x", "-1", "abc 123", "abc", "zzzz1234"]) {
      assert.deepEqual(gitWindow(tmp, sha, []), {
        commitsSince: null,
        filesChanged: [],
        reason: "malformed-sha",
        unknownFreshness: true,
      });
    }
  });

  it("an unknown commit also carries unknownFreshness", () => {
    git("init", "-q");
    write("a.txt", "a");
    commitAll("one");
    const w = gitWindow(tmp, "deadbeefdeadbeef", []);
    assert.equal(w.reason, "unknown-commit");
    assert.equal(w.unknownFreshness, true);
    assert.equal(w.commitsSince, null);
  });

  it("counts commits and files since the sha, scoped by :(glob) pathspecs", () => {
    git("init", "-q");
    write("src/auth/a.ts", "1");
    write("src/billing/b.ts", "1");
    const base = commitAll("base");
    write("src/auth/a.ts", "2");
    commitAll("auth change");
    write("src/billing/b.ts", "2");
    commitAll("billing change");
    write("src/auth/deep/nested/c.ts", "1");
    commitAll("auth nested add");

    assert.deepEqual(gitWindow(tmp, base, ["src/auth/**"]), {
      commitsSince: 2,
      filesChanged: ["src/auth/a.ts", "src/auth/deep/nested/c.ts"],
      filesChangedCounts: [
        { path: "src/auth/a.ts", commits: 1 },
        { path: "src/auth/deep/nested/c.ts", commits: 1 },
      ],
    });
    assert.deepEqual(gitWindow(tmp, base, []), {
      commitsSince: 3,
      filesChanged: ["src/auth/a.ts", "src/auth/deep/nested/c.ts", "src/billing/b.ts"],
      filesChangedCounts: [
        { path: "src/auth/a.ts", commits: 1 },
        { path: "src/auth/deep/nested/c.ts", commits: 1 },
        { path: "src/billing/b.ts", commits: 1 },
      ],
    });
    // `:(glob)` magic: a single `*` does not cross a directory.
    assert.deepEqual(gitWindow(tmp, base, ["src/auth/*"]), {
      commitsSince: 1,
      filesChanged: ["src/auth/a.ts"],
      filesChangedCounts: [{ path: "src/auth/a.ts", commits: 1 }],
    });
    const head = git("rev-parse", "HEAD");
    assert.deepEqual(gitWindow(tmp, head, ["src/auth/**"]), {
      commitsSince: 0,
      filesChanged: [],
      filesChangedCounts: [],
    });
  });
});

describe("conceptSkillsStatus", () => {
  it("reports per-concept freshness over its globs, docs-only skills over the repo, and the list record", async () => {
    git("init", "-q");
    config(
      { auth: { globs: ["src/auth/**"] }, billing: { globs: ["src/billing/**"] } },
      { skills: { version: "1.2", last_update: "" } }
    );
    write("src/auth/a.ts", "1");
    write("src/billing/b.ts", "1");
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    const base = commitAll("base");

    // Stamp the skills and the list at `base`, then move on.
    write(".claude/skills/auth/SKILL.md", marked("auth", base, "2.1"));
    write("docs/.claude/skills/runbook/SKILL.md", marked("runbook", base, "1.3"));
    config(
      { auth: { globs: ["src/auth/**"] }, billing: { globs: ["src/billing/**"] } },
      { skills: { version: "1.2", last_update: base } }
    );
    commitAll("stamp");
    write("src/auth/a.ts", "2");
    commitAll("auth change");
    const head = git("rev-parse", "HEAD");

    const r = await conceptSkillsStatus(tmp);
    assert.equal(r.head, head);
    assert.deepEqual(r.list, {
      version: "1.2",
      lastUpdate: base,
      source: "scribe.config.json",
      commitsSince: 2,
      filesChanged: [
        ".claude/skills/auth/SKILL.md",
        "docs/.claude/skills/runbook/SKILL.md",
        "scribe.config.json",
        "src/auth/a.ts",
      ],
      filesChangedCounts: [
        { path: ".claude/skills/auth/SKILL.md", commits: 1 },
        { path: "docs/.claude/skills/runbook/SKILL.md", commits: 1 },
        { path: "scribe.config.json", commits: 1 },
        { path: "src/auth/a.ts", commits: 1 },
      ],
    });
    assert.deepEqual(r.concepts, [
      {
        concept: "auth",
        skill: "auth",
        path: ".claude/skills/auth/SKILL.md",
        version: "2.1",
        lastUpdate: base,
        globs: ["src/auth/**"],
        scope: "globs",
        commitsSince: 1,
        filesChanged: ["src/auth/a.ts"],
        filesChangedCounts: [{ path: "src/auth/a.ts", commits: 1 }],
      },
      {
        concept: "billing",
        skill: null,
        path: null,
        version: null,
        lastUpdate: null,
        globs: ["src/billing/**"],
        scope: "globs",
        commitsSince: null,
        filesChanged: [],
        reason: "unstamped",
      },
      {
        concept: null,
        skill: "runbook",
        path: "docs/.claude/skills/runbook/SKILL.md",
        version: "1.3",
        lastUpdate: base,
        globs: [],
        scope: "repo",
        commitsSince: 2,
        filesChanged: [
          ".claude/skills/auth/SKILL.md",
          "docs/.claude/skills/runbook/SKILL.md",
          "scribe.config.json",
          "src/auth/a.ts",
        ],
        filesChangedCounts: [
          { path: ".claude/skills/auth/SKILL.md", commits: 1 },
          { path: "docs/.claude/skills/runbook/SKILL.md", commits: 1 },
          { path: "scribe.config.json", commits: 1 },
          { path: "src/auth/a.ts", commits: 1 },
        ],
      },
    ]);
  });

  it("reads the list record from the legacy file when the config has no block", async () => {
    git("init", "-q");
    write("a.txt", "a");
    const base = commitAll("base");
    write(".claude/concept-skills.json", JSON.stringify({ version: "3.0", last_update: base }));
    const r = await conceptSkillsStatus(tmp);
    assert.equal(r.list?.source, ".claude/concept-skills.json");
    assert.equal(r.list?.commitsSince, 0);
  });

  it("outside git: empty head and not-a-git-repo windows", async () => {
    config({ auth: { globs: ["src/auth/**"] } });
    write(".claude/skills/auth/SKILL.md", marked("auth", "abc123"));
    const r = await conceptSkillsStatus(tmp);
    assert.equal(r.head, "");
    assert.equal(r.list, null);
    assert.equal(r.concepts[0].reason, "not-a-git-repo");
    assert.equal(r.concepts[0].commitsSince, null);
  });
});

describe("selfStampable", () => {
  // The sha both concepts were stamped at; tests write SKILL.md files that keep it (or move it on purpose).
  let stampSha = "";
  /** A real update: more than the two marker lines, which alone cover nothing. */
  const revised = (name: string, note = "Revised.") => `${marked(name, stampSha, "1.1")}\n${note}\n`;

  /**
   * auth and billing are stamped at `base` (the SKILL.md last-update names it) and nothing is behind yet.
   * The stamp commit itself touches only the SKILL.md files, outside every concept's globs.
   */
  function stampedRepo(): string {
    git("init", "-q");
    config({ auth: { globs: ["src/auth/**"] }, billing: { globs: ["src/billing/**"] } });
    write("src/auth/a.ts", "1");
    write("src/billing/b.ts", "1");
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    write(".claude/skills/billing/SKILL.md", marked("billing"));
    const base = commitAll("base");
    write(".claude/skills/auth/SKILL.md", marked("auth", base));
    write(".claude/skills/billing/SKILL.md", marked("billing", base));
    commitAll("stamp");
    stampSha = base;
    return base;
  }

  it("qualifies a concept whose every commit since its stamp touched its files and its SKILL.md", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    const sha = git("log", "-1", "--format=%h");
    const r = await selfStampable(tmp, ["auth", "billing"]);
    assert.deepEqual([...r.keys()], ["auth"], "billing has no commit since its stamp");
    assert.deepEqual(r.get("auth"), [{ sha, subject: "auth: change the code and its skill" }]);
  });

  it("lists every justifying commit, newest first, when several each moved the SKILL.md with the code", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: first");
    write("src/auth/a.ts", "3");
    write(".claude/skills/auth/SKILL.md", revised("auth", "More."));
    commitAll("auth: second");
    const r = await selfStampable(tmp, ["auth"]);
    assert.deepEqual(
      r.get("auth")?.map((c) => c.subject),
      ["auth: second", "auth: first"]
    );
  });

  it("disqualifies a concept with a code commit that left its SKILL.md alone", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    write("src/auth/a.ts", "3");
    commitAll("auth: code only");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("disqualifies a concept whose mapped file has an uncommitted change", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    write("src/auth/a.ts", "uncommitted");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("disqualifies a concept with an untracked file under its globs", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    write("src/auth/new.ts", "untracked");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("still qualifies when the uncommitted change is outside the concept's globs", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    write("src/billing/scratch.ts", "not mapped to auth");
    write("notes.md", "untracked at the root");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), true);
  });

  it("leaves out a concept that is not behind HEAD (its stamp is the newest commit)", async () => {
    stampedRepo();
    assert.deepEqual([...(await selfStampable(tmp, ["auth", "billing"])).keys()], []);
  });

  it("leaves out an unstamped concept (no last-update)", async () => {
    git("init", "-q");
    config({ auth: { globs: ["src/auth/**"] } });
    write("src/auth/a.ts", "1");
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    commitAll("base");
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", marked("auth"));
    commitAll("auth: change the code and its skill");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("leaves out a concept with a malformed last-update sha", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    write(".claude/skills/auth/SKILL.md", marked("auth", "not-a-sha"));
    commitAll("auth: break the stamp");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("leaves out a concept with no globs", async () => {
    stampedRepo();
    config({ auth: { globs: [] }, billing: { globs: ["src/billing/**"] } });
    write("src/auth/a.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    commitAll("auth: change the code and its skill");
    assert.equal((await selfStampable(tmp, ["auth"])).has("auth"), false);
  });

  it("returns only the concepts asked for", async () => {
    stampedRepo();
    write("src/auth/a.ts", "2");
    write("src/billing/b.ts", "2");
    write(".claude/skills/auth/SKILL.md", revised("auth"));
    write(".claude/skills/billing/SKILL.md", revised("billing"));
    commitAll("both: change the code and the skill");
    assert.deepEqual([...(await selfStampable(tmp, ["billing"])).keys()], ["billing"]);
    assert.deepEqual([...(await selfStampable(tmp, [])).keys()], []);
  });

  it("outside a git repository it qualifies nothing and does not throw", async () => {
    config({ auth: { globs: ["src/auth/**"] } });
    write("src/auth/a.ts", "1");
    write(".claude/skills/auth/SKILL.md", marked("auth", "abcdef1"));
    const r = await selfStampable(tmp, ["auth"]);
    assert.equal(r.size, 0);
  });
});
