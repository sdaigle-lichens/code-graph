// What the hook's refresh remembers between stops (task 099), in `<store dir>/.refresh-skills.deferred.json`:
//
//   - `deferred`: a concept whose apply was left waiting on a rename decision, with the fingerprint of what
//     that result depended on. A concept counts as changed while its SKILL.md hash differs from the one
//     stored at its last apply, and a deferred apply writes nothing, so without this the same extract +
//     apply would run at every stop. While the fingerprint is the same, the hook does not redo the work.
//   - `slow`: a queue of the concepts that failed or ran out of time, run last and in this order at the next
//     stop, so one that uses up the time at every stop cannot keep the others from being refreshed.
//
// The fingerprint is two parts. `inputs` is taken before the work: the SKILL.md hash, the concept's config
// entry, the code-graph version and the hashes of the source files its globs match (added and removed files
// included: `scanConceptFiles`, the scan that detects unextracted changes). `stored` is taken after it: what
// the store and the concept's extracted file hold. Nothing here loads ts-morph or extracts.
//
// Local state, never read by a manual run. A missing, unreadable or malformed file is an empty memo, and a
// file that cannot be written is ignored: the refresh then simply runs.

import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { ScribeConfig } from "../config.js";
import { packageVersion } from "../version.js";
import { astReadPath } from "./ast-path.js";
import { REFRESH_MEMO_FILE } from "./state-ignore.js";
import { scanConceptFiles } from "./unextracted.js";

export type DeferredEntry = { detail: string; inputs: string; stored: string };
export type RefreshMemo = { deferred: Record<string, DeferredEntry>; slow: string[] };

export const emptyMemo = (): RefreshMemo => ({ deferred: {}, slow: [] });

const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** What the refresh of `concept` reads before it runs. Throws when the config entry is missing. */
export function inputsKey(config: ScribeConfig, concept: string, skillHash: string): string {
  const entry = config.concepts[concept];
  return digest({
    version: packageVersion(),
    skill: skillHash,
    entry,
    files: scanConceptFiles(config.configRoot, entry.globs),
  });
}

/** What the store and the extracted file hold for `concept`: its doc row, its vertex rows and the .ast.json bytes. */
export function storedKey(store: DatabaseSync, config: ScribeConfig, concept: string): string {
  const doc = store.prepare("SELECT doc FROM docs WHERE key = ?").get(`${concept}::skill`) as
    { doc: string } | undefined;
  const rows = store.prepare("SELECT key, doc FROM vertices WHERE concept = ? ORDER BY key").all(concept);
  let ast: string | null = null;
  try {
    ast = createHash("sha256")
      .update(readFileSync(astReadPath(config.configRoot, concept)))
      .digest("hex");
  } catch {
    // no extracted file
  }
  return digest({ doc: doc?.doc ?? null, rows, ast });
}

/** The memo in `stateDir`; empty when the file is missing, unreadable or not a memo. */
export function readMemo(stateDir: string): RefreshMemo {
  try {
    const raw = JSON.parse(readFileSync(join(stateDir, REFRESH_MEMO_FILE), "utf-8")) as Partial<RefreshMemo> | null;
    const memo = emptyMemo();
    for (const [concept, e] of Object.entries(raw?.deferred ?? {})) {
      if (e && typeof e.detail === "string" && typeof e.inputs === "string" && typeof e.stored === "string") {
        memo.deferred[concept] = { detail: e.detail, inputs: e.inputs, stored: e.stored };
      }
    }
    if (Array.isArray(raw?.slow)) memo.slow = raw.slow.filter((c): c is string => typeof c === "string");
    return memo;
  } catch {
    return emptyMemo();
  }
}

/** Writes the memo (removes the file when it is empty). Never throws. */
export function writeMemo(stateDir: string, memo: RefreshMemo): void {
  const path = join(stateDir, REFRESH_MEMO_FILE);
  try {
    if (Object.keys(memo.deferred).length === 0 && memo.slow.length === 0) rmSync(path, { force: true });
    else writeFileSync(path, JSON.stringify(memo, null, 2) + "\n");
  } catch {
    // unwritable: the next stop runs the refresh
  }
}
