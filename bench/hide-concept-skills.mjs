#!/usr/bin/env node
// The skills-hidden arm (ticket 104): hide every concept skill from skill loading and keep its files,
// so a task that edits a concept SKILL.md still finds it (strip-concept-skills.mjs, the older noskills
// arm, deletes them instead). Writes `skillOverrides: { "<name>": "off" }` into the workspace's
// .claude/settings.local.json, which `--setting-sources project,local` loads; no skill file is touched.
// Usage: node bench/hide-concept-skills.mjs <workspace>
// Prints the hidden and kept skills as JSON. Exits 1 when the workspace has no concept skill, 2 when it
// is not a directory or sits inside a git work tree (maestro-setup.sh calls it on a fresh workspace).
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { listSkills } from "./strip-concept-skills.mjs";

export const SETTINGS_LOCAL = ".claude/settings.local.json";

// Every name one concept skill can be listed or invoked under: its frontmatter name and directory
// name, and for a nested `.claude/skills` also the `<subdir>:<name>` form Claude Code uses on a clash.
function namesOf(s) {
  const names = [...new Set([s.name, basename(s.dir)])];
  const prefix = s.rel.split(sep).join("/").split(".claude/skills/")[0].replace(/\/$/, "");
  return prefix ? [...names, ...names.map((n) => `${prefix}:${n}`)] : names;
}

export const conceptNames = (root) => [
  ...new Set(
    listSkills(root)
      .filter((s) => s.concept)
      .flatMap(namesOf)
  ),
];

// Returns { hidden, kept } (lists of { rel, name }). Other settings in the file are kept.
export function hideConceptSkills(root) {
  const all = listSkills(root);
  const pick = (x) => ({ rel: x.rel, name: x.name });
  const hidden = all.filter((s) => s.concept);
  if (hidden.length) {
    const file = join(root, SETTINGS_LOCAL);
    const settings = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    settings.skillOverrides = {
      ...settings.skillOverrides,
      ...Object.fromEntries(hidden.flatMap(namesOf).map((n) => [n, "off"])),
    };
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  }
  return { hidden: hidden.map(pick), kept: all.filter((s) => !s.concept).map(pick) };
}

// Real paths on both sides: import.meta.url has symlinks resolved, argv[1] does not.
export function isEntrypoint(url) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

// CLI of a script that rewrites a bench workspace: `fn(root)` returns the result and whether it did
// anything. Refuses anything that is not a directory outside every git work tree.
export function workspaceCli(label, fn) {
  const arg = process.argv[2];
  const die = (code, msg) => {
    console.error(`${label}: ${msg}`);
    process.exit(code);
  };
  const root = resolve(arg || "");
  if (!arg || !existsSync(root) || !statSync(root).isDirectory()) die(2, `not a directory: ${arg || "(none given)"}`);
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  if (spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root, env, encoding: "utf8" }).status === 0) {
    die(2, `refusing, ${root} is inside a git work tree (run it only on a fresh bench workspace)`);
  }
  let r;
  try {
    r = fn(root);
  } catch (e) {
    die(1, e.message);
  }
  console.log(JSON.stringify(r.result));
  if (!r.done) die(1, r.nothing);
}

if (isEntrypoint(import.meta.url)) {
  workspaceCli("hide-concept-skills", (root) => {
    const result = hideConceptSkills(root);
    return { result, done: result.hidden.length > 0, nothing: `no concept skill found under ${root}` };
  });
}
