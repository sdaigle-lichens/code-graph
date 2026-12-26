// How big a concept skill is, and when it is due for a cleanup.
//
// Every update adds text and almost none removes any, so a skill only grows. Two rules catch that:
//   - never cleaned: due once it is over `max_kb`
//   - cleaned before: due once it is `growth_percent` bigger than after that cleanup, over `min_kb`
// The size after a cleanup is recorded in the `metadata:` block (`cleaned-size`, `cleaned-sub-size`), so
// the check compares files, not commits, and growth from any commit counts.
//
// `sub-concepts/` is measured apart, against its own higher limit: moving text out of the SKILL.md must
// not look like removing it.
//
// Layer 1: nothing here may load `node:sqlite`, `typescript` or `ts-morph`.

import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { listMarkdown, planMetadata, SUB_CONCEPTS_DIR, type MetadataPlan } from "./concept-skills.js";
import { parseFrontmatterMetadata } from "./frontmatter.js";
import { readRawConfig } from "./state.js";

/** `metadata:` keys: bytes of the SKILL.md body, and of all `sub-concepts/*.md`, right after a cleanup. */
export const CLEANED_SIZE_KEY = "cleaned-size";
export const CLEANED_SUB_SIZE_KEY = "cleaned-sub-size";

const KB = 1024;

/** `skills.cleanup` of scribe.config.json, in bytes. */
export interface CleanupLimits {
  maxBytes: number;
  minBytes: number;
  growthPercent: number;
  subMaxBytes: number;
}

export const DEFAULT_CLEANUP_LIMITS: CleanupLimits = {
  maxBytes: 20 * KB,
  minBytes: 10 * KB,
  growthPercent: 25,
  subMaxBytes: 60 * KB,
};

/** The project's limits; null when `skills.cleanup` is `false`. A value that is not a positive number is ignored. */
export function readCleanupLimits(projectRoot: string): CleanupLimits | null {
  const block = readRawConfig(projectRoot).skills;
  const raw = block && typeof block === "object" ? (block as Record<string, unknown>).cleanup : undefined;
  if (raw === false) return null;
  const given = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const read = (key: string, unit: number, fallback: number) => {
    const v = given[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v * unit : fallback;
  };
  return {
    maxBytes: read("max_kb", KB, DEFAULT_CLEANUP_LIMITS.maxBytes),
    minBytes: read("min_kb", KB, DEFAULT_CLEANUP_LIMITS.minBytes),
    growthPercent: read("growth_percent", 1, DEFAULT_CLEANUP_LIMITS.growthPercent),
    subMaxBytes: read("sub_concepts_max_kb", KB, DEFAULT_CLEANUP_LIMITS.subMaxBytes),
  };
}

export interface SkillSize {
  /** Bytes of the SKILL.md without its frontmatter. */
  body: number;
  /** Bytes of every `sub-concepts/*.md`. */
  sub: number;
  /** The same two right after the last cleanup; null when never recorded. */
  cleanedBody: number | null;
  cleanedSub: number | null;
}

/** Bytes of a SKILL.md after its frontmatter block. */
export function bodyBytes(content: string): number {
  return Buffer.byteLength(content.replace(/^---\s*\r?\n[\s\S]*?\r?\n---[^\S\n]*\r?\n?/, ""));
}

function recorded(value: string | undefined): number | null {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : null;
}

/** Measures a skill from its SKILL.md path. Throws when the SKILL.md cannot be read. */
export function measureSkill(skillPath: string): SkillSize {
  const content = readFileSync(skillPath, "utf8");
  const metadata = parseFrontmatterMetadata(content);
  const subDir = join(dirname(skillPath), SUB_CONCEPTS_DIR);
  return {
    body: bodyBytes(content),
    sub: listMarkdown(subDir).reduce((sum, f) => sum + statSync(join(subDir, f)).size, 0),
    cleanedBody: recorded(metadata[CLEANED_SIZE_KEY]),
    cleanedSub: recorded(metadata[CLEANED_SUB_SIZE_KEY]),
  };
}

/** One part (the body or the sub-files) that is over its limit. */
export interface OversizedPart {
  part: "SKILL.md" | "sub-concepts";
  bytes: number;
  /** The size it had to stay under. */
  limit: number;
  /** The size after the last cleanup; null when this part was never cleaned. */
  cleaned: number | null;
}

function checkPart(
  part: OversizedPart["part"],
  bytes: number,
  cleaned: number | null,
  max: number,
  min: number,
  growthPercent: number
): OversizedPart | null {
  if (bytes < min) return null;
  const limit = cleaned === null ? max : Math.max(min, cleaned * (1 + growthPercent / 100));
  const over = cleaned === null ? bytes > limit : bytes >= limit;
  return over ? { part, bytes, limit: Math.round(limit), cleaned } : null;
}

/** The parts of a skill due for a cleanup, the one furthest over its limit first; empty when none is. */
export function oversizedParts(size: SkillSize, limits: CleanupLimits): OversizedPart[] {
  const { maxBytes, minBytes, growthPercent, subMaxBytes } = limits;
  return [
    checkPart("SKILL.md", size.body, size.cleanedBody, maxBytes, minBytes, growthPercent),
    // Sub-files keep the same distance between their floor and their cap: half of it.
    checkPart("sub-concepts", size.sub, size.cleanedSub, subMaxBytes, subMaxBytes / 2, growthPercent),
  ]
    .filter((p): p is OversizedPart => p !== null)
    .sort((a, b) => overBy(b) - overBy(a));
}

/** How far over its limit a part is, as a ratio: what decides which skill is cleaned first. */
export function overBy(part: OversizedPart): number {
  return part.bytes / part.limit;
}

export function formatKb(bytes: number): string {
  return `${(bytes / KB).toFixed(1)} KB`;
}

/** `SKILL.md is 24.1 KB, over 20.0 KB` / `SKILL.md is 14.0 KB, up from 10.4 KB at its last cleanup`. */
export function describeOversized(part: OversizedPart): string {
  const size = `${part.part} is ${formatKb(part.bytes)}`;
  return part.cleaned === null
    ? `${size}, over ${formatKb(part.limit)}`
    : `${size}, up from ${formatKb(part.cleaned)} at its last cleanup`;
}

/** The SKILL.md with its current sizes recorded as the size after a cleanup; no other line changes. */
export function planCleanedSize(skillPath: string): MetadataPlan {
  const size = measureSkill(skillPath);
  return planMetadata(readFileSync(skillPath, "utf8"), skillPath, {
    [CLEANED_SIZE_KEY]: String(size.body),
    [CLEANED_SUB_SIZE_KEY]: String(size.sub),
  });
}
