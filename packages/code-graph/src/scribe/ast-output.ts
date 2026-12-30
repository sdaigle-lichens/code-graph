// The parts of `extract` that need no TypeScript compiler: resolving a concept's SKILL.md, deciding
// whether a concept is docs-only, and writing `<concept>.ast.json`. Kept apart from extract.ts so a
// docs-only extract never imports ts-morph (a repo with no TypeScript has none to load).

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ScribeConfig } from "../config.js";
import { ExtractorDowngradeError, reportAndThrow } from "../concept-batch.js";
import { resolveConceptSkillPath } from "../skills/concept-skills.js";
import { packageVersion } from "../version.js";
import type { Edge, Vertex } from "../schema.js";
import { scanConceptFiles, type FileHashes } from "./unextracted.js";
import { astReadPath, astWritePath } from "./ast-path.js";
import { writeFileAtomic } from "./atomic-write.js";
import { ensureAstIgnore } from "./state-ignore.js";

export type SkillField = { path: string; body: string; contentHash: string };

/** A glob that ends in an explicit non-code extension (`docs/**\/*.md`). `src/**` is NOT one. */
const NON_CODE_GLOB = /\.(?:md|mdx|markdown|txt|rst|json|ya?ml|toml|html?|css)$/i;

/** A concept with no tsconfig, or whose every glob ends in an explicit non-code extension. */
export function isDocsOnly(config: ScribeConfig, conceptName: string): boolean {
  const concept = config.concepts[conceptName];
  if (!concept) return false;
  return !config.tsconfig || (concept.globs.length > 0 && concept.globs.every((g) => NON_CODE_GLOB.test(g)));
}

export function sha256hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Read the concept's SKILL.md (explicit `skill`, marker-discovered, then `skillsDir`). */
export async function readConceptSkill(config: ScribeConfig, conceptName: string): Promise<SkillField | undefined> {
  const concept = config.concepts[conceptName];
  const path = await resolveConceptSkillPath(config.configRoot, conceptName, concept?.skill, config.skillsDir);
  if (!path) return undefined;
  const body = readFileSync(join(config.configRoot, path), "utf-8");
  return { path, body, contentHash: "sha256:" + sha256hex(body) };
}

function readPrevious(path: string): Record<string, any> | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}

/** `major.minor.patch` of a `code-graph@x.y.z` (or bare `x.y.z`) string; null when it does not parse. */
function parseExtractorVersion(text: string): [number, number, number] | null {
  const m = /^(?:code-graph@)?(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `recorded` parses as a version strictly newer than `running`. Unparseable is never newer. */
export function isNewerExtractorVersion(recorded: string, running: string): boolean {
  const a = parseExtractorVersion(recorded);
  const b = parseExtractorVersion(running);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * Throws (after printing the reason to stderr) when `<concept>.ast.json` exists and its
 * `meta.extractor_version` is newer than the running code-graph. Writes nothing. A missing, unreadable
 * or unversioned file, and a same or older version, pass.
 */
export function assertAstNotNewer(config: ScribeConfig, conceptName: string): void {
  const path = astReadPath(config.configRoot, conceptName);
  const recorded = readPrevious(path)?.meta?.extractor_version;
  if (typeof recorded !== "string") return;
  const running = `code-graph@${packageVersion()}`;
  if (!isNewerExtractorVersion(recorded, running)) return;
  const lines = [
    `error: ${conceptName}.ast.json was written by ${recorded}, newer than the running ${running}; left unchanged.`,
    `  Update the code-graph plugin (or the plugin copy a worker image carries), then run extract again.`,
  ];
  for (const l of lines) console.error(l);
  throw new ExtractorDowngradeError(lines[0]);
}

export function writeAstOutput(
  config: ScribeConfig,
  conceptName: string,
  vertices: Vertex[],
  edges: Edge[],
  skill: SkillField | undefined,
  files?: FileHashes
): void {
  assertAstNotNewer(config, conceptName);
  const path = astWritePath(config.configRoot, conceptName);
  const previousPath = astReadPath(config.configRoot, conceptName);
  mkdirSync(dirname(path), { recursive: true });
  const output = {
    concept: conceptName,
    vertices,
    edges,
    ...(skill && { skill }),
    meta: {
      extractor_version: `code-graph@${packageVersion()}`,
      extracted_at: new Date().toISOString(),
      ...(files && { files }),
    },
  };
  // meta describes the last real change to the content (vertices, edges, skill), not the last run: when
  // the content is unchanged the previous meta is kept whole, extractor_version included, so a plugin
  // upgrade alone leaves the file byte-identical and safe to commit.
  const previous = readPrevious(previousPath);
  if (
    previous &&
    typeof previous.meta?.extracted_at === "string" &&
    typeof previous.meta?.extractor_version === "string" &&
    JSON.stringify({ vertices: previous.vertices, edges: previous.edges, skill: previous.skill }) ===
      JSON.stringify({ vertices: output.vertices, edges: output.edges, skill: output.skill })
  ) {
    // `meta.files` is a fresh scan, not content: it moves with the source (a comment edit changes a hash
    // but no vertex) while the version and timestamp stay.
    output.meta = {
      extractor_version: previous.meta.extractor_version,
      extracted_at: previous.meta.extracted_at,
      ...(files && { files }),
    };
  }
  writeFileAtomic(path, JSON.stringify(output, null, 2));
  // Not for an unattended session's staged copy: its install extracts again on the real path.
  if (path === join(config.configRoot, "scribe-output", `${conceptName}.ast.json`)) ensureAstIgnore(config.configRoot);
}

/**
 * Extract a docs-only concept: zero vertices, the skill block, and `meta.files`, the same per-file scan of
 * code files under its globs that a code extract records (`{}` when none matches). Recording it lets
 * `skills status`, `drift` and `just store-fresh` notice when the globs later start matching code.
 */
export async function extractDocsOnly(config: ScribeConfig, conceptName: string): Promise<void> {
  const skill = await readConceptSkill(config, conceptName);
  if (!skill) {
    reportAndThrow(
      `error: docs-only concept "${conceptName}" has no SKILL.md (set concepts.${conceptName}.skill, mark a ` +
        `concept skill named "${conceptName}", or add <skillsDir>/${conceptName}/SKILL.md)`
    );
  }
  const globs = config.concepts[conceptName]?.globs ?? [];
  writeAstOutput(config, conceptName, [], [], skill, scanConceptFiles(config.configRoot, globs));
  process.stderr.write(`0 vertices, 0 edges, skill body ${skill.body.length} chars (docs-only)\n`);
}
