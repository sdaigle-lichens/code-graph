// The human overview page of a concept: `docs/concepts/<concept>.md` beside scribe.config.json,
// written by the plugin's `write-concept-overview` skill. Reads the page and asks git whether the
// files it names changed since the commit it records. No code-graph import (that is graph.ts's) and
// no write of any kind.
//
// The page is project content, so its values are not trusted: `commit` must be a bare hex sha before
// it reaches git, and a listed path must stay inside the repository.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ConceptOverview, OverviewBox, OverviewFreshness } from "../shared/ipc.js";

const run = promisify(execFile);
const SHA = /^[0-9a-f]{7,64}$/i;

/** Page path relative to the config root, always with `/`. */
export function overviewRelPath(concept: string): string {
  return `docs/concepts/${concept}.md`;
}

/** Absolute page path, or null when the name would leave `docs/concepts/`. */
export function overviewPath(configRoot: string, concept: string): string | null {
  const dir = path.join(configRoot, "docs", "concepts");
  const file = path.resolve(configRoot, overviewRelPath(concept));
  return file.startsWith(dir + path.sep) ? file : null;
}

export interface ParsedOverview {
  commit: string | null;
  updated: string | null;
  /** The Markdown without its frontmatter. */
  body: string;
  /** Rows of the "Where each box lives" table. */
  boxes: OverviewBox[];
}

export function parseOverview(source: string): ParsedOverview {
  const text = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  const meta = new Map<string, string>();
  for (const line of front?.[1]?.split("\n") ?? []) {
    const m = /^([A-Za-z_-]+):\s*(.*?)\s*$/.exec(line);
    if (m) meta.set(m[1]!, m[2]!.replace(/^(["'])(.*)\1$/, "$2"));
  }
  const body = front ? text.slice(front[0].length) : text;
  return { commit: meta.get("commit") || null, updated: meta.get("updated") || null, body, boxes: parseBoxes(body) };
}

function parseBoxes(body: string): OverviewBox[] {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^##\s+Where each box lives\s*$/i.test(l));
  if (start < 0) return [];
  const boxes: OverviewBox[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##?\s/.test(line)) break;
    const cells = /^\s*\|(.*)\|\s*$/.exec(line)?.[1]?.split("|");
    if (!cells || cells.length < 2) continue;
    // The header and separator rows carry no backticked path.
    const paths = [
      ...cells
        .slice(1)
        .join("|")
        .matchAll(/`([^`]+)`/g),
    ]
      .map((m) => m[1]!.trim())
      .filter(Boolean);
    if (paths.length > 0) boxes.push({ box: cells[0]!.trim(), paths });
  }
  return boxes;
}

/** Like the library's `gitEnv`: an inherited GIT_DIR must not redirect `git -C` to another repository. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  return env;
}

/** stdout, or null when git fails, is absent or times out. */
async function git(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["--literal-pathspecs", "-C", cwd, ...args], {
      env: gitEnv(),
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 10_000,
    });
    return stdout;
  } catch {
    return null;
  }
}

function staysInside(root: string, p: string): boolean {
  if (path.isAbsolute(p)) return false;
  const full = path.resolve(root, p);
  return full === root || full.startsWith(root + path.sep);
}

const unknown = (reason: string): OverviewFreshness => ({ state: "unknown", reason });

/** Did a listed file change since the page's commit? Uncommitted changes to tracked files count. */
async function freshnessOf(file: string, page: ParsedOverview): Promise<OverviewFreshness> {
  const paths = [...new Set(page.boxes.flatMap((b) => b.paths))];
  if (paths.length === 0) return unknown('The page has no "Where each box lives" table, so no files can be checked.');

  const top = (await git(path.dirname(file), ["rev-parse", "--show-toplevel"]))?.replace(/\r?\n$/, "");
  if (!top) return unknown("This project is not in a git repository, or git is not available.");
  const root = path.resolve(top);
  const outside = paths.filter((p) => !staysInside(root, p));
  if (outside.length > 0) return unknown(`The page lists a path outside the repository: ${outside[0]}`);

  let since: string | null = null;
  if (page.commit && SHA.test(page.commit)) {
    if ((await git(root, ["cat-file", "-e", `${page.commit}^{commit}`])) !== null) since = page.commit;
  }
  // A squash or rebase drops the recorded commit: compare with the page's own last commit instead.
  since ??= (await git(path.dirname(file), ["log", "-1", "--format=%H", "--", path.basename(file)]))?.trim() || null;
  if (!since) return unknown("The commit recorded in the page does not exist, and the page itself is not committed.");

  const diff = await git(root, ["diff", "--name-only", "-z", "--no-ext-diff", since, "--", ...paths]);
  if (diff === null) return unknown("git could not compare the listed files.");
  const changed = new Set(diff.split("\0").filter(Boolean));
  // A path that never existed at `since` is absent from the diff, but the page is still wrong about it.
  for (const p of paths) if (!existsSync(path.join(root, p))) changed.add(p);
  return changed.size === 0 ? { state: "current", since } : { state: "outdated", since, files: [...changed].sort() };
}

export async function readOverview(configRoot: string, concept: string): Promise<ConceptOverview> {
  const file = overviewPath(configRoot, concept);
  if (!file) throw new Error(`"${concept}" cannot have an overview page: its name leaves docs/concepts/.`);
  const base = {
    concept,
    path: overviewRelPath(concept),
    writeCommand: `/code-graph:write-concept-overview ${concept}`,
  };
  if (!existsSync(file)) return { ...base, page: null };
  const parsed = parseOverview(readFileSync(file, "utf8"));
  return { ...base, page: { ...parsed, freshness: await freshnessOf(file, parsed) } };
}
