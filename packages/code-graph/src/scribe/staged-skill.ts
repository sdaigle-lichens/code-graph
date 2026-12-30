// A skill's `sub-concepts/` files as an update run stages and installs them: what a staged set holds, and
// the link problems it would add to the skill. No store, ts-morph or typescript here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listMarkdown, SUB_CONCEPTS_DIR } from "../skills/concept-skills.js";

/** A skill's Markdown: its SKILL.md ("" when it has none) and its `sub-concepts/*.md` by file name. */
export interface SkillText {
  skill: string;
  subs: Map<string, string>;
}

/** The names of the `sub-concepts/*.md` files of the skill (or staged skill) in `dir`. */
export const subFilesIn = (dir: string): string[] => listMarkdown(join(dir, SUB_CONCEPTS_DIR));

export function readSubFiles(dir: string): Map<string, string> {
  return new Map(subFilesIn(dir).map((f) => [f, readFileSync(join(dir, SUB_CONCEPTS_DIR, f), "utf-8")]));
}

/** `path/sub-concepts/name.md`, with whatever leads to it. */
const PATH_LINK = /([\w.~$@{}/-]*)sub-concepts\/([\w.-]+\.md)/g;
/** A Markdown link to a sibling file, as one `sub-concepts/` file links another: `](name.md)`. */
const SIBLING_LINK = /\]\((?:\.\/)?([\w.-]+\.md)(?:#[^)]*)?\)/g;

/** Whether a link's leading path points into the skill's own folder, not into another skill's. */
function isOwn(lead: string, skillDir: string, inSubFile: boolean): boolean {
  const parts = lead.split("/").filter((s) => s !== "" && s !== ".");
  // From inside `sub-concepts/`, `../sub-concepts/` is the same folder.
  if (inSubFile && parts.length === 1 && parts[0] === "..") return true;
  const last = parts.at(-1);
  return last === undefined || last === skillDir || last.startsWith("$");
}

/** The names of the own sub-concept files `text` links to. */
function ownLinks(text: string, skillDir: string, inSubFile: boolean): string[] {
  const paths = [...text.matchAll(PATH_LINK)]
    .filter((m) => isOwn(m[1] as string, skillDir, inSubFile))
    .map((m) => m[2] as string);
  return inSubFile ? [...paths, ...[...text.matchAll(SIBLING_LINK)].map((m) => m[1] as string)] : paths;
}

/**
 * The link problems `after` has and `before` did not: a link to a missing file of the skill's own
 * `sub-concepts/`, and a new file nothing links to. Problems the skill already had, and links into another
 * skill's `sub-concepts/`, are not reported.
 */
export function newLinkProblems(before: SkillText, after: SkillText, skillDir: string): string[] {
  const links = (t: SkillText) => [
    { from: "SKILL.md", to: ownLinks(t.skill, skillDir, false) },
    ...[...t.subs].map(([name, text]) => ({ from: name, to: ownLinks(text, skillDir, true) })),
  ];
  const missing = (t: SkillText) => new Set(links(t).flatMap((l) => l.to.filter((n) => !t.subs.has(n))));
  const had = missing(before);
  const linked = new Set(links(after).flatMap((l) => l.to.filter((n) => n !== l.from)));
  return [
    ...[...missing(after)].filter((n) => !had.has(n)).map((n) => `it links to a missing sub-concepts/${n}`),
    ...[...after.subs.keys()]
      .filter((n) => !before.subs.has(n) && !linked.has(n))
      .map((n) => `nothing links to the new sub-concepts/${n}`),
  ];
}
