// The exclude lines of a local install (task 092): everything code-graph writes that a shared install
// would commit goes to `.git/info/exclude`. `refreshLocalExclude` is idempotent and re-run wherever a new
// file can appear (a concept skill is stamped, an update run ends); it does nothing in a shared project.

import { basename, dirname, join, relative, resolve } from "node:path";
import { dbPathFor } from "../config.js";
import { addExcludePatterns, anchorPrefix, readInstallMode } from "../install-mode.js";
import { localStatePatterns } from "../scribe/state-ignore.js";
import { discoverConceptSkills, resolveConceptSkillPath } from "./concept-skills.js";
import { CONFIG_FILE, readConcepts, readRawConfig } from "./state.js";

/** The patterns (anchored to the repository top) a local install of the project at `projectRoot` excludes. */
export async function localExcludePatterns(projectRoot: string): Promise<string[]> {
  const prefix = anchorPrefix(projectRoot);
  if (!prefix) return [];
  const raw = readRawConfig(projectRoot);
  const dbPath = typeof raw.dbPath === "string" ? raw.dbPath : null;
  const stateDir = dirname(dbPathFor({ configRoot: projectRoot, ...(dbPath ? { dbPath } : {}) }));
  const output = join(projectRoot, "scribe-output");
  const patterns = [`${prefix}${CONFIG_FILE}`];
  for (const dir of new Set([stateDir, output])) {
    const p = anchorPrefix(dir) ?? `${prefix}${relative(projectRoot, dir).replace(/\\/g, "/")}/`;
    patterns.push(
      ...localStatePatterns(dir, p, dbPath ? basename(dbPath) : undefined),
      `${p}*.ast.json`,
      `${p}*.enriched.json`
    );
  }
  for (const skill of await discoverConceptSkills(projectRoot)) {
    const dir = relative(projectRoot, dirname(skill.skillPath)).replace(/\\/g, "/");
    if (dir && !dir.startsWith("..")) patterns.push(`${prefix}${dir}/`);
  }
  // A declared concept's SKILL.md counts before it carries the marker (a stamp is blocked, or a marker was
  // written by hand after it). Only that file: a declared `skill` path may point anywhere, a docs file included.
  const skillsDir = typeof raw.skillsDir === "string" ? raw.skillsDir : undefined;
  for (const [name, concept] of Object.entries(readConcepts(projectRoot))) {
    const declared = await resolveConceptSkillPath(projectRoot, name, concept.skill, skillsDir);
    if (!declared) continue;
    const rel = relative(projectRoot, resolve(projectRoot, declared)).replace(/\\/g, "/");
    if (rel && !rel.startsWith("..")) patterns.push(`${prefix}${rel}`);
  }
  return [...new Set(patterns)];
}

/** Adds the missing exclude lines when the project is a local install; returns what was added ([] otherwise). */
export async function refreshLocalExclude(projectRoot: string): Promise<string[]> {
  if (readInstallMode(projectRoot) !== "local") return [];
  try {
    return addExcludePatterns(projectRoot, await localExcludePatterns(projectRoot));
  } catch {
    return [];
  }
}
