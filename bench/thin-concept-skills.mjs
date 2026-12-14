#!/usr/bin/env node
// The skills-thin arm (ticket 104): lay the hand-thinned copies in bench/thin-skills/<skill>/ over the
// workspace's root concept skills. A copy is a short SKILL.md (same frontmatter) plus new
// sub-concepts/*.md holding its sections verbatim (but for relative link targets, see relink); existing
// sub-concept files are not touched. Refuses
// (writing nothing) when a section of the workspace's SKILL.md is in none of the copy's files, so a
// copy that is stale against the pinned sha never drops text.
// Usage: node bench/thin-concept-skills.mjs <workspace>
// Also writes a marker command the init event lists, since skill names alone cannot show which text a
// session has. Exits 1 when a copy does not fit the workspace, 2 on a git work tree or no directory.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint, workspaceCli } from "./hide-concept-skills.mjs";
import { THIN_MARKER } from "./lib.mjs";

export const THIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "thin-skills");
export const MARKER_FILE = `.claude/commands/${THIN_MARKER}.md`;
const MARKER_TEXT =
  "---\ndescription: Bench marker, this workspace holds the thinned concept skills.\ndisable-model-invocation: true\n---\n\nNothing to do.\n";

const frontmatter = (text) => (/^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text) || [""])[0];

// The body of a SKILL.md as the text before the first `## ` heading and one block per `## ` section
// (headings inside code fences do not split).
export function sectionsOf(text) {
  const out = [[]];
  let fence = false;
  for (const line of text.slice(frontmatter(text).length).split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (!fence && line.startsWith("## ")) out.push([]);
    out.at(-1).push(line);
  }
  return out.map((l) => l.join("\n").trim()).filter(Boolean);
}

// The one edit a moved section may carry: a relative link target written for the skill folder, rewritten
// to resolve from sub-concepts/. Everything else stays byte for byte.
export const relink = (section) => section.replace(/\]\(sub-concepts\//g, "](").replace(/\]\(\.\.\//g, "](../../");

// The sections of the original that are in none of a copy's files ({ <path>: text }): verbatim in
// SKILL.md, or relinked in a sub-concept file.
export const missingSections = (original, files) =>
  sectionsOf(original).filter(
    (s) => !Object.entries(files).some(([path, text]) => text.includes(path === "SKILL.md" ? s : relink(s)))
  );

// One entry per thinned skill: { name, files: { <path under the skill dir>: text } }.
export function thinCopies(thinDir = THIN_DIR) {
  return readdirSync(thinDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const root = join(thinDir, e.name);
      const paths = ["SKILL.md", ...readdirSync(join(root, "sub-concepts")).map((f) => `sub-concepts/${f}`)];
      return { name: e.name, files: Object.fromEntries(paths.map((p) => [p, readFileSync(join(root, p), "utf8")])) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Checks every copy before writing any. Returns [{ name, before, after }] (SKILL.md tokens, chars / 4).
export function applyThinSkills(ws, thinDir = THIN_DIR) {
  const todo = thinCopies(thinDir).map((c) => {
    const dir = join(ws, ".claude", "skills", c.name);
    const md = join(dir, "SKILL.md");
    if (!existsSync(md)) throw new Error(`${c.name}: no SKILL.md in the workspace`);
    const original = readFileSync(md, "utf8");
    if (frontmatter(original) !== frontmatter(c.files["SKILL.md"]))
      throw new Error(`${c.name}: the thin SKILL.md frontmatter differs from the original`);
    const taken = Object.keys(c.files).filter((p) => p !== "SKILL.md" && existsSync(join(dir, p)));
    if (taken.length) throw new Error(`${c.name}: would overwrite existing ${taken.join(", ")}`);
    const lost = missingSections(original, c.files);
    if (lost.length)
      throw new Error(
        `${c.name}: ${lost.length} section(s) of SKILL.md are in no thin file, first: ${JSON.stringify(lost[0].slice(0, 60))}`
      );
    return { ...c, dir, before: Math.ceil(original.length / 4), after: Math.ceil(c.files["SKILL.md"].length / 4) };
  });
  if (!todo.length) return [];
  for (const c of todo) {
    for (const [p, text] of Object.entries(c.files)) {
      mkdirSync(dirname(join(c.dir, p)), { recursive: true });
      writeFileSync(join(c.dir, p), text);
    }
  }
  mkdirSync(dirname(join(ws, MARKER_FILE)), { recursive: true });
  writeFileSync(join(ws, MARKER_FILE), MARKER_TEXT);
  return todo.map(({ name, before, after }) => ({ name, before, after }));
}

// What keeps a workspace from being the thin arm: a thin file missing or different, or no marker.
export function thinProblems(ws, thinDir = THIN_DIR) {
  const p = [];
  for (const c of thinCopies(thinDir)) {
    for (const [path, text] of Object.entries(c.files)) {
      const f = join(ws, ".claude", "skills", c.name, path);
      if (!existsSync(f) || readFileSync(f, "utf8") !== text)
        p.push(`thin arm: .claude/skills/${c.name}/${path} is not the stored thin copy`);
    }
  }
  if (!existsSync(join(ws, MARKER_FILE))) p.push(`thin arm: ${MARKER_FILE} is missing`);
  return p;
}

if (isEntrypoint(import.meta.url)) {
  workspaceCli("thin-concept-skills", (root) => {
    const result = applyThinSkills(root);
    return { result, done: result.length > 0, nothing: `no thin copy under ${THIN_DIR}` };
  });
}
