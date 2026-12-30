import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { recordPendingRenames } from "./pending-renames.js";
import { loadConfig } from "../config.js";
import { reportAndThrow as fail } from "../concept-batch.js";
import { resolveDbPath } from "./db.js";
import { openStoreOrExit, rebuildSearchIndex } from "./bootstrap.js";
import {
  applyRemap,
  enrichmentIsCurrent,
  isConceptApplied,
  orphanSummary,
  planOrphansInStore,
  writeEnrichedDoc,
  type OrphanPlan,
} from "./enrich.js";
import { formatUnextracted, unextractedChanges } from "./unextracted.js";
import { EXIT_RENAMES_DEFERRED } from "./exit-codes.js";
import { docId, docKey, getRecord, inTransaction, mergeRecord, putRecord, toDocs, vertexId } from "./rows.js";
import {
  AstDocSchema,
  EnrichedDocSchema,
  type AstDoc,
  type EnrichedDoc,
  type Vertex,
  type EnrichedVertex,
  type EnrichedEdge,
} from "../schema.js";
import { astReadPath, buildSteps } from "./ast-path.js";

const AST_EDGE_TYPES = ["calls", "reads", "writes", "mounts", "uses-hook", "has-type"] as const;

function sha1key(s: string): string {
  return createHash("sha1").update(s).digest("hex").slice(0, 32);
}

function fmtError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    prev.splice(0, b.length + 1, ...curr);
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const dist = levenshtein(a, b);
  const maxLen = Math.max(a.length, b.length);
  return maxLen === 0 ? 1 : 1 - dist / maxLen;
}

/** The answer, or null when stdin ended without one (no terminal, nobody to ask). */
async function promptChoice(question: string): Promise<"y" | "n" | "skip-all" | null> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    let answered = false;
    rl.once("close", () => {
      if (!answered) resolve(null);
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      const a = answer.trim().toLowerCase();
      if (a === "y" || a === "yes") resolve("y");
      else if (a === "skip-all" || a === "s") resolve("skip-all");
      else resolve("n");
    });
  });
}

function nowISO(): string {
  return new Date().toISOString();
}

type AgentEnrichedEdge = {
  _from: string;
  _to: string;
  type: "delegates-to" | "triggers";
  concept: string;
  reason?: string;
  line?: number | null;
  agent: { authored_by: "claude" };
};

type AstEnrichedEdge = {
  _key: string;
  reason?: string;
};

function isAgentEdge(ee: EnrichedEdge): ee is AgentEnrichedEdge {
  return "_from" in ee;
}

function mergeVertexForInsert(
  astV: Vertex,
  ev: EnrichedVertex | undefined,
  inheritedAgent: Partial<Vertex["agent"]> | null,
  inheritedAgentFields: Partial<
    Pick<Vertex, "purpose" | "inputs" | "outputs" | "cross_concept_refs" | "document_ref" | "tags">
  > | null,
  now: string
): Record<string, unknown> {
  const doc: Record<string, unknown> = { ...astV, ast: { ...astV.ast, extracted_at: now } };

  // Apply inherited agent fields (from rename source)
  if (inheritedAgentFields) {
    if (inheritedAgentFields.purpose !== undefined) doc.purpose = inheritedAgentFields.purpose;
    if (inheritedAgentFields.inputs !== undefined) doc.inputs = inheritedAgentFields.inputs;
    if (inheritedAgentFields.outputs !== undefined) doc.outputs = inheritedAgentFields.outputs;
    if (inheritedAgentFields.cross_concept_refs !== undefined)
      doc.cross_concept_refs = inheritedAgentFields.cross_concept_refs;
    if (inheritedAgentFields.document_ref !== undefined) doc.document_ref = inheritedAgentFields.document_ref;
    if (inheritedAgentFields.tags !== undefined) doc.tags = inheritedAgentFields.tags;
  }
  if (inheritedAgent) {
    doc.agent = { ...(astV.agent as Record<string, unknown>), ...inheritedAgent };
  }

  // Apply enriched fields (override inherited)
  if (ev) {
    if (ev.purpose !== undefined) doc.purpose = ev.purpose;
    if (ev.inputs !== undefined) doc.inputs = ev.inputs;
    if (ev.outputs !== undefined) doc.outputs = ev.outputs;
    if (ev.cross_concept_refs !== undefined) doc.cross_concept_refs = ev.cross_concept_refs;
    if (ev.document_ref !== undefined) doc.document_ref = ev.document_ref;
    if (ev.tags !== undefined) doc.tags = ev.tags;
    if (ev.sig_seen !== undefined || ev.hash_seen !== undefined) {
      doc.agent = {
        ...(doc.agent as Record<string, unknown>),
        authored_by: "claude",
        authored_at: now,
        // A new vertex whose enrichment was written against a different body is stale on arrival.
        stale: ev.hash_seen !== undefined && ev.hash_seen !== astV.contentHash,
        ...(ev.sig_seen !== undefined ? { sig_seen: ev.sig_seen } : {}),
        ...(ev.hash_seen !== undefined ? { hash_seen: ev.hash_seen } : {}),
      };
    }
  }

  return doc;
}

function buildAgentUpdate(
  dbV: Vertex,
  ev: EnrichedVertex | undefined,
  changedTo: Pick<Vertex, "signature" | "contentHash"> | null,
  now: string
): Record<string, unknown> {
  const update: Record<string, unknown> = {};

  if (ev) {
    if (ev.purpose !== undefined) update.purpose = ev.purpose;
    if (ev.inputs !== undefined) update.inputs = ev.inputs;
    if (ev.outputs !== undefined) update.outputs = ev.outputs;
    if (ev.cross_concept_refs !== undefined) update.cross_concept_refs = ev.cross_concept_refs;
    if (ev.document_ref !== undefined) update.document_ref = ev.document_ref;
    if (ev.tags !== undefined) update.tags = ev.tags;
  }

  const seen: Record<string, unknown> = {};
  if (ev?.sig_seen !== undefined) seen.sig_seen = ev.sig_seen;
  if (ev?.hash_seen !== undefined) seen.hash_seen = ev.hash_seen;

  // Changed vertices go stale unless the enrichment was written against the new body (hash_seen),
  // or, for entries that predate hash_seen, the new signature.
  if (changedTo !== null) {
    const agentUpdate: Record<string, unknown> = { ...dbV.agent, stale: true, ...seen };
    if (enrichmentIsCurrent(ev, changedTo)) {
      agentUpdate.stale = false;
      agentUpdate.authored_by = "claude";
      agentUpdate.authored_at = now;
    }
    update.agent = agentUpdate;
  } else if (Object.keys(seen).length > 0) {
    const agentUpdate: Record<string, unknown> = { ...dbV.agent, ...seen };
    // Unchanged body: enrichment stamped with this exact hash clears a stale flag left by an earlier edit.
    if (dbV.agent?.stale === true && ev?.hash_seen !== undefined && ev.hash_seen === dbV.contentHash) {
      agentUpdate.stale = false;
      agentUpdate.authored_by = "claude";
      agentUpdate.authored_at = now;
    }
    update.agent = agentUpdate;
  }

  return update;
}

/** `drift --json` for a concept never applied: one line instead of every vertex listed as new. */
export interface NeverAppliedDrift {
  concept: string;
  neverApplied: true;
  /** Vertices in the concept's .ast.json, all of which the first apply will insert. */
  vertices: number;
}

/** What `apply --dry-run --json` / `drift --json` reports for one concept. */
export type DriftJson = NeverAppliedDrift | Record<string, unknown>;

/**
 * Apply a concept's .ast.json (+ .enriched.json) to the store, or with `dryRun` only report the
 * drift. With `dryRun` + `json` the report is printed as one JSON line and returned; `collect` returns
 * it without printing (batch `drift --json` prints all concepts as one object). Errors are printed
 * and thrown as `ReportedError`.
 */
export async function apply(
  concept: string,
  opts: {
    dryRun: boolean;
    approveDrift: boolean;
    json?: boolean;
    deferRenames?: boolean;
    /**
     * Non-interactive: approve every unambiguous rename candidate (see `isAmbiguous` below) and re-key
     * its `.enriched.json` entry; leave each ambiguous one unapplied (its entry kept as an orphan,
     * recorded in `pending-renames.ts` for the update report). The concept is applied either way, exit 0.
     * The unattended update-concept-skills run uses it.
     */
    approveUnambiguousRenames?: boolean;
    collect?: boolean;
  }
): Promise<DriftJson | void> {
  const config = loadConfig();
  const { configRoot } = config;
  const now = nowISO();

  // Creates the store file + schema on first run; cheap and idempotent after.
  const store = openStoreOrExit(resolveDbPath(config));

  // Load ast.json (required)
  const astPath = astReadPath(configRoot, concept);
  if (!existsSync(astPath)) {
    fail(`error: graph of ${concept} is not built: ${astPath} not found — run: ${buildSteps(concept)}`);
  }

  let astDoc: AstDoc;
  try {
    const raw = JSON.parse(readFileSync(astPath, "utf-8"));
    astDoc = AstDocSchema.parse(raw);
  } catch (err) {
    fail(`error: ast.json validation failed — ${fmtError(err)}`, `  re-run: code-graph extract ${concept}`);
  }

  if (astDoc.concept !== concept) {
    fail(`error: ast.json concept "${astDoc.concept}" !== arg "${concept}"`);
  }

  // Load enriched.json (optional)
  const enrichedPath = join(configRoot, "scribe-output", `${concept}.enriched.json`);
  let enrichedDoc: EnrichedDoc | null = null;
  if (existsSync(enrichedPath)) {
    try {
      const raw = JSON.parse(readFileSync(enrichedPath, "utf-8"));
      enrichedDoc = EnrichedDocSchema.parse(raw);
    } catch (err) {
      fail(
        `error: enriched.json validation failed — ${fmtError(err)}`,
        `  re-run: ask the scribe skill to enrich ${concept}`
      );
    }

    if (enrichedDoc.concept !== concept) {
      fail(`error: enriched.json concept "${enrichedDoc.concept}" !== arg "${concept}"`);
    }
  }

  // The .ast.json records the extractor version once in meta; the store keeps it per vertex. An older
  // file that still carries it per vertex keeps its own value.
  for (const v of astDoc.vertices) {
    v.ast = { ...v.ast, extractor_version: v.ast.extractor_version ?? astDoc.meta.extractor_version };
  }

  // Build AST maps
  const astKeySet = new Set(astDoc.vertices.map((v) => v._key));
  const astVertexMap = new Map(astDoc.vertices.map((v) => [v._key, v]));

  // Orphaned enriched entries (key not in ast.json, e.g. a moved file): remap the unambiguous ones onto
  // their new vertex (persisted on a real apply), report the rest in one line, delete nothing.
  let orphans: OrphanPlan | null = null;
  if (enrichedDoc) {
    orphans = planOrphansInStore(store, concept, astDoc, enrichedDoc);
    if (orphans.remapped.length > 0) {
      enrichedDoc = applyRemap(enrichedDoc, orphans.remapped);
      if (!opts.dryRun) writeEnrichedDoc(enrichedPath, enrichedDoc);
    }
    // With approveUnambiguousRenames the line waits for the rename step: an entry it re-keys onto the
    // renamed vertex is no orphan, and a note naming it would point at `enrich prune`.
    if (!opts.approveUnambiguousRenames) {
      const line = orphanSummary(concept, orphans, opts.dryRun);
      if (line) process.stderr.write(`${line}\n`);
    }
  }

  // Entries still unknown to ast.json (ambiguous or unmatched) stay in the file and are not applied.
  const enrichedVertices = (enrichedDoc?.vertices ?? []).filter((ev) => astKeySet.has(ev._key));
  const enrichedVertexMap = new Map(enrichedVertices.map((ev) => [ev._key, ev]));

  // Split enriched edges into AST enrichments vs agent-authored
  const enrichedEdgeReasons = new Map<string, string>(); // _key → reason
  const agentEdges: AgentEnrichedEdge[] = [];
  if (enrichedDoc) {
    for (const ee of enrichedDoc.edges) {
      if (isAgentEdge(ee)) {
        agentEdges.push(ee);
      } else {
        const astEe = ee as AstEnrichedEdge;
        if (astEe.reason) enrichedEdgeReasons.set(astEe._key, astEe.reason);
      }
    }
  }

  // Fetch live DB vertices for this concept
  const dbVertices = toDocs<Vertex>(
    store.prepare("SELECT doc FROM vertices WHERE concept = ? AND status = 'live'").all(concept) as { doc: string }[]
  );
  const dbMap = new Map(dbVertices.map((v) => [v._key, v]));
  // A concept's first apply ingests every vertex at once: none of them was touched by a task, so
  // only later applies stamp `agent.touched_at` on un-enriched new/changed vertices (lazy targets).
  // "Applied" is `isConceptApplied` (a live vertex or a doc row), the same rule `enrich targets` uses.
  const conceptWasApplied = isConceptApplied(store, concept);

  // Never applied: every vertex would read as new, so the drift report says so in one line instead
  // of listing them all.
  if (opts.dryRun && !conceptWasApplied) {
    const n = astDoc.vertices.length;
    if (opts.json) {
      const report: NeverAppliedDrift = { concept, neverApplied: true, vertices: n };
      if (!opts.collect) console.log(JSON.stringify(report));
      return report;
    }
    console.log(`Concept: ${concept}  never applied, ${n} vertices to insert — run: code-graph apply ${concept}`);
    return;
  }

  // Compute diff sets
  const newKeys: string[] = [];
  const changedKeys: string[] = [];
  const unchangedKeys: string[] = [];
  for (const k of astKeySet) {
    const dbV = dbMap.get(k);
    if (!dbV) {
      newKeys.push(k);
    } else if (dbV.contentHash !== astVertexMap.get(k)!.contentHash) {
      changedKeys.push(k);
    } else {
      unchangedKeys.push(k);
    }
  }
  const missingKeys = [...dbMap.keys()].filter((k) => !astKeySet.has(k));

  // Rename detection: missing × new pairs sharing (filepath, type)
  type RenameCandidate = { oldKey: string; newKey: string; score: number };
  const renameCandidates: RenameCandidate[] = [];
  for (const oldKey of missingKeys) {
    const oldV = dbMap.get(oldKey)!;
    for (const newKey of newKeys) {
      const newV = astVertexMap.get(newKey)!;
      if (oldV.filepath !== newV.filepath || oldV.type !== newV.type) continue;
      const score = similarity(`${oldV.signature} ${oldV.name}`, `${newV.signature} ${newV.name}`);
      if (score >= 0.8) {
        renameCandidates.push({ oldKey, newKey, score });
      }
    }
  }

  // Keep unique pairs (greedy best-score)
  const usedOld = new Set<string>();
  const usedNew = new Set<string>();
  const uniqueRenames: RenameCandidate[] = [];
  for (const c of renameCandidates.sort((a, b) => b.score - a.score)) {
    if (!usedOld.has(c.oldKey) && !usedNew.has(c.newKey)) {
      uniqueRenames.push(c);
      usedOld.add(c.oldKey);
      usedNew.add(c.newKey);
    }
  }

  // A kept pair is unambiguous only when neither side had another candidate (score >= 0.8): the greedy
  // pick above then had no choice to make. A new key that already has its own enriched entry is a
  // conflict (re-keying the old entry would overwrite it), so it counts as ambiguous too.
  const oldCandidates = new Map<string, number>();
  const newCandidates = new Map<string, number>();
  for (const c of renameCandidates) {
    oldCandidates.set(c.oldKey, (oldCandidates.get(c.oldKey) ?? 0) + 1);
    newCandidates.set(c.newKey, (newCandidates.get(c.newKey) ?? 0) + 1);
  }
  const enrichedKeys = new Set((enrichedDoc?.vertices ?? []).map((ev) => ev._key));
  const isAmbiguous = (r: RenameCandidate): boolean =>
    oldCandidates.get(r.oldKey)! > 1 ||
    newCandidates.get(r.newKey)! > 1 ||
    (enrichedKeys.has(r.oldKey) && enrichedKeys.has(r.newKey));

  const renamedOldKeys = new Set(uniqueRenames.map((r) => r.oldKey));
  const renamedNewKeys = new Set(uniqueRenames.map((r) => r.newKey));
  const toArchiveKeys = missingKeys.filter((k) => !renamedOldKeys.has(k));
  const trueNewKeys = newKeys.filter((k) => !renamedNewKeys.has(k));

  // Check doc hash in DB for drift report
  let docHashDisplay = "n/a";
  if (astDoc.skill) {
    const existingDoc = getRecord<{ body_hash?: string }>(store, "docs", docKey(concept));
    if (!existingDoc?.body_hash) {
      docHashDisplay = "changed";
    } else {
      docHashDisplay = existingDoc.body_hash === astDoc.skill.contentHash ? "unchanged" : "changed";
    }
  }

  // Changed vertices whose enrichment is not current (hash_seen, or signature for pre-hash_seen entries)
  const staleChangedKeys = changedKeys.filter(
    (k) => !enrichmentIsCurrent(enrichedVertexMap.get(k), astVertexMap.get(k)!)
  );
  const willBeStaleCount = staleChangedKeys.length;

  const conceptGlobs = config.concepts[concept]?.globs;
  const unextracted = conceptGlobs ? unextractedChanges(configRoot, concept, conceptGlobs) : null;

  if (opts.json && opts.dryRun) {
    const ref = (v: Vertex) => ({ name: v.name, type: v.type, file: v.filepath });
    // Unchanged vertices stay stale unless the enrichment now carries their exact hash.
    const stillStale = unchangedKeys.filter((k) => {
      const dbV = dbMap.get(k)!;
      const ev = enrichedVertexMap.get(k);
      return dbV.agent?.stale === true && !(ev?.hash_seen !== undefined && ev.hash_seen === dbV.contentHash);
    });
    const staleKeys = [...staleChangedKeys, ...stillStale];
    const report = {
      concept,
      new: trueNewKeys.map((k) => ref(astVertexMap.get(k)!)),
      changed: changedKeys.map((k) => ref(astVertexMap.get(k)!)),
      stale: staleKeys.map((k) => ref(astVertexMap.get(k) ?? dbMap.get(k)!)),
      missing: missingKeys.map((k) => ref(dbMap.get(k)!)),
      renameCandidates: uniqueRenames.map((r) => ({
        from: ref(dbMap.get(r.oldKey)!),
        to: ref(astVertexMap.get(r.newKey)!),
        score: Number(r.score.toFixed(2)),
        // false: `apply --approve-unambiguous-renames` applies it; true: it leaves it for a person.
        ambiguous: isAmbiguous(r),
      })),
      doc: { bodyHashChanged: docHashDisplay === "changed" },
      // Enriched entries not in ast.json: counts only (the stderr line names the next step).
      // Present only when there are some, so the documented shape of a clean concept is unchanged.
      ...(orphans && orphans.remapped.length + orphans.ambiguous.length + orphans.unmatched.length > 0
        ? {
            orphans: {
              remappable: orphans.remapped.length,
              ambiguous: orphans.ambiguous.length,
              unmatched: orphans.unmatched.length,
            },
          }
        : {}),
      // Files edited/added/removed since the last extract; null when ast.json predates `meta.files`.
      unextracted,
    };
    if (!opts.collect) console.log(JSON.stringify(report));
    return report;
  }

  // Print drift report
  console.log(`Concept: ${concept}`);
  console.log(`  new:        ${trueNewKeys.length}`);
  console.log(`  changed:    ${changedKeys.length} (${willBeStaleCount} became stale: true)`);
  console.log(`  unchanged:  ${unchangedKeys.length}`);
  console.log(
    `  missing:    ${missingKeys.length} (${uniqueRenames.length} rename candidates, ${toArchiveKeys.length} to archive)`
  );
  if (astDoc.skill) {
    console.log(`  doc:        body_hash ${docHashDisplay}`);
  }

  if (opts.dryRun && unextracted && unextracted.files.length > 0) {
    console.log(`  ${formatUnextracted(unextracted)} since the last extract — vertex counts above do not include them`);
    for (const f of unextracted.files) console.log(`    ${f.kind.padEnd(8)} ${f.path}`);
    console.log(`  run: code-graph extract ${concept} && code-graph apply ${concept}`);
  }

  if (uniqueRenames.length > 0) {
    console.log(`\nRename candidates:`);
    for (const r of uniqueRenames) {
      const oldV = dbMap.get(r.oldKey)!;
      const newV = astVertexMap.get(r.newKey)!;
      console.log(`  ${oldV.name} → ${newV.name} (score: ${r.score.toFixed(2)})${isAmbiguous(r) ? " ambiguous" : ""}`);
    }
  }

  // Dry-run: stop here (return, not exit, so a batch drift goes on to the next concept)
  if (opts.dryRun) return;

  // Non-interactive mode: never prompt and never decide a rename. The whole concept is left
  // unapplied (no partial write) so the person who runs `apply <concept>` later sees the same drift.
  if (opts.deferRenames && uniqueRenames.length > 0) {
    // The orphan remap above is already persisted to the enriched file; only the store is untouched.
    const remapped = orphans?.remapped.length ?? 0;
    const enrichedNote =
      remapped > 0
        ? ` The enriched file was updated (${remapped} orphaned entr${remapped === 1 ? "y" : "ies"} remapped in scribe-output/${concept}.enriched.json).`
        : "";
    console.log(
      `\nDeferred: ${uniqueRenames.length} rename candidate(s) need a decision; the store was not written.` +
        enrichedNote +
        `\n  run: code-graph apply ${concept}`
    );
    // exitCode, not exit: a batch `apply --defer-renames` goes on to the next concept.
    process.exitCode = EXIT_RENAMES_DEFERRED;
    return;
  }

  // Unattended: the concept is applied. Unambiguous renames are approved and carry their enriched
  // entry to the new key; ambiguous ones are not applied (old key archived, new key inserted as new),
  // their old enriched entry stays in the file as an orphan (nothing deleted) and is recorded in
  // PENDING_RENAMES_FILE, which every update run's report lists until a person settles it.
  const ambiguousRenames = opts.approveUnambiguousRenames ? uniqueRenames.filter(isAmbiguous) : [];
  if (opts.approveUnambiguousRenames) {
    if (ambiguousRenames.length > 0) {
      const at = now;
      recordPendingRenames(
        dirname(resolveDbPath(config)),
        ambiguousRenames.map((r) => {
          const oldV = dbMap.get(r.oldKey)!;
          const newV = astVertexMap.get(r.newKey)!;
          return {
            concept,
            oldKey: r.oldKey,
            oldName: oldV.name,
            newKey: r.newKey,
            newName: newV.name,
            filepath: newV.filepath,
            score: Number(r.score.toFixed(2)),
            recordedAt: at,
            oldEnriched: enrichedKeys.has(r.oldKey),
            newEnriched: enrichedKeys.has(r.newKey),
          };
        })
      );
      console.log(
        `\nNot applied: ${ambiguousRenames.length} ambiguous rename candidate(s); their enriched entries stay ` +
          `in scribe-output/${concept}.enriched.json as orphans and are listed in every update-skills report until settled.`
      );
      for (const r of ambiguousRenames) {
        const oldV = dbMap.get(r.oldKey)!;
        const newV = astVertexMap.get(r.newKey)!;
        console.log(`  ambiguous: ${oldV.name} → ${newV.name} (${newV.filepath}, score: ${r.score.toFixed(2)})`);
      }
      console.log(`  settle: code-graph enrich prune ${concept} (dry run, then --yes), or re-enrich the new vertex`);
    }
    const rekey = uniqueRenames
      .filter((r) => !isAmbiguous(r) && enrichedKeys.has(r.oldKey))
      .map((r) => ({ from: r.oldKey, to: r.newKey }));
    if (enrichedDoc && rekey.length > 0) {
      enrichedDoc = applyRemap(enrichedDoc, rekey);
      writeEnrichedDoc(enrichedPath, enrichedDoc);
      for (const { to } of rekey) {
        const ev = enrichedDoc.vertices.find((e) => e._key === to);
        if (ev) enrichedVertexMap.set(to, ev);
      }
      console.log(
        `\nRenamed: ${rekey.length} enriched entr${rekey.length === 1 ? "y" : "ies"} re-keyed in scribe-output/${concept}.enriched.json.`
      );
    }
    if (orphans) {
      const rekeyed = new Set(rekey.map((r) => r.from));
      const left: OrphanPlan = {
        remapped: orphans.remapped,
        ambiguous: orphans.ambiguous.filter((k) => !rekeyed.has(k)),
        unmatched: orphans.unmatched.filter((k) => !rekeyed.has(k)),
      };
      const line = orphanSummary(concept, left, false);
      if (line) process.stderr.write(`${line}\n`);
    }
  }

  // Interactive rename prompts
  const approvedRenames: RenameCandidate[] = [];
  if (uniqueRenames.length > 0) {
    if (opts.approveDrift) {
      approvedRenames.push(...uniqueRenames);
    } else if (opts.approveUnambiguousRenames) {
      approvedRenames.push(...uniqueRenames.filter((r) => !isAmbiguous(r)));
    } else {
      let skipAll = false;
      for (const r of uniqueRenames) {
        if (skipAll) break;
        const oldV = dbMap.get(r.oldKey)!;
        const newV = astVertexMap.get(r.newKey)!;
        const answer = await promptChoice(
          `Approve rename: ${oldV.name} → ${newV.name} (score: ${r.score.toFixed(2)})? [y/n/skip-all] `
        );
        if (answer === null) {
          // Nothing can answer (stdin closed: a script, a session without a terminal). Deciding "no" would
          // apply the concept with every rename rejected, and the process would otherwise exit 0 unapplied.
          console.log("");
          fail(
            `error: ${uniqueRenames.length} rename candidate(s) in "${concept}" need a decision and there is no terminal to ask; the store was not written`,
            `  run in a terminal: code-graph apply ${concept}`
          );
        }
        if (answer === "y") approvedRenames.push(r);
        else if (answer === "skip-all") skipAll = true;
      }
    }
  }

  const approvedOldKeys = new Set(approvedRenames.map((r) => r.oldKey));
  const approvedNewKeys = new Set(approvedRenames.map((r) => r.newKey));

  // Rejected rename targets: treat new key as true new, old key as archived
  const rejectedOldKeys = uniqueRenames.filter((r) => !approvedOldKeys.has(r.oldKey)).map((r) => r.oldKey);

  const finalNewKeys = newKeys.filter((k) => !approvedNewKeys.has(k));
  const finalArchiveKeys = [...toArchiveKeys, ...rejectedOldKeys];

  const docUpdated = docHashDisplay === "changed";
  let insertedCount = 0;
  let updatedCount = 0;
  let archivedCount = 0;

  // One transaction for the whole write phase. The AST edges for a concept
  // are deleted and re-inserted, so a crash between those two steps would
  // otherwise leave the concept with no edges at all.
  inTransaction(store, () => {
    // Apply approved renames: copy agent fields to new key, archive old
    for (const r of approvedRenames) {
      const oldV = dbMap.get(r.oldKey)!;
      const newV = astVertexMap.get(r.newKey)!;
      const ev = enrichedVertexMap.get(r.newKey);
      const merged = mergeVertexForInsert(
        newV,
        ev,
        { ...oldV.agent, stale: false },
        {
          purpose: oldV.purpose,
          inputs: oldV.inputs,
          outputs: oldV.outputs,
          cross_concept_refs: oldV.cross_concept_refs,
          document_ref: oldV.document_ref,
          tags: oldV.tags,
        },
        now
      );
      // A renamed vertex that was never enriched is still a task's touch: keep it an `enrich targets` target.
      if (conceptWasApplied && !merged.purpose) {
        merged.agent = { ...(merged.agent as Record<string, unknown>), touched_at: now };
      }
      putRecord(store, "vertices", r.newKey, merged);
      mergeRecord(store, "vertices", r.oldKey, { status: "archived", archivedAt: now });
      insertedCount++;
      archivedCount++;
    }

    // Insert new vertices
    for (const k of finalNewKeys) {
      const astV = astVertexMap.get(k)!;
      const ev = enrichedVertexMap.get(k);
      const doc = mergeVertexForInsert(astV, ev, null, null, now);
      if (conceptWasApplied && !doc.purpose) doc.agent = { ...(doc.agent as Record<string, unknown>), touched_at: now };
      putRecord(store, "vertices", k, doc);
      insertedCount++;
    }

    // Update changed vertices
    for (const k of changedKeys) {
      const astV = astVertexMap.get(k)!;
      const dbV = dbMap.get(k)!;
      const ev = enrichedVertexMap.get(k);
      const agentUpdate = buildAgentUpdate(dbV, ev, astV, now);
      if (!agentUpdate.purpose && !dbV.purpose) {
        agentUpdate.agent = { ...(agentUpdate.agent as Record<string, unknown>), touched_at: now };
      }
      mergeRecord(store, "vertices", k, {
        filepath: astV.filepath,
        start_line: astV.start_line,
        end_line: astV.end_line,
        signature: astV.signature,
        contentHash: astV.contentHash,
        type: astV.type,
        name: astV.name,
        displayKey: astV.displayKey,
        ast: { ...astV.ast, extracted_at: now },
        ...agentUpdate,
      });
      updatedCount++;
    }

    // Update unchanged vertices that have fresh enriched data or a stale signature
    for (const k of unchangedKeys) {
      const astV = astVertexMap.get(k)!;
      const ev = enrichedVertexMap.get(k);
      const dbV = dbMap.get(k)!;
      const agentUpdate = ev ? buildAgentUpdate(dbV, ev, null, now) : {};
      const updates: Record<string, unknown> = { ...agentUpdate };
      if (dbV.signature !== astV.signature) updates.signature = astV.signature;
      if (Object.keys(updates).length > 0) {
        mergeRecord(store, "vertices", k, updates);
        updatedCount++;
      }
    }

    // Archive missing vertices (not renamed)
    for (const k of finalArchiveKeys) {
      mergeRecord(store, "vertices", k, { status: "archived", archivedAt: now });
      archivedCount++;
    }

    // Build keyToConcept map for crosses_concept computation
    const keyToConcept = new Map<string, string>();
    for (const v of astDoc.vertices) keyToConcept.set(v._key, v.concept);
    for (const v of dbVertices) keyToConcept.set(v._key, v.concept);

    function crossesConceptForEdge(from: string, to: string): boolean {
      const fromKey = from.split("/")[1];
      const toKey = to.split("/")[1];
      if (!fromKey || !toKey) return false;
      const fc = keyToConcept.get(fromKey);
      const tc = keyToConcept.get(toKey);
      if (!fc || !tc) return false;
      return fc !== tc;
    }

    // Replace-all AST-owned edges for concept, then re-insert from ast.json
    store
      .prepare(`DELETE FROM edges WHERE concept = ? AND type IN (${AST_EDGE_TYPES.map(() => "?").join(", ")})`)
      .run(concept, ...AST_EDGE_TYPES);

    for (const edge of astDoc.edges) {
      const reason = enrichedEdgeReasons.get(edge._key);
      putRecord(store, "edges", edge._key, {
        ...edge,
        // extract already marks an edge into another concept's file; the target may not be applied yet
        // (unknown to keyToConcept), so keep that flag rather than recomputing it down to false.
        crosses_concept: edge.crosses_concept === true || crossesConceptForEdge(edge._from, edge._to),
        ...(reason !== undefined ? { reason } : {}),
      });
    }

    // Upsert agent-owned edges from enriched.json
    for (const ae of agentEdges) {
      const line = ae.line ?? 0;
      const key = sha1key(`${ae._from}|${ae._to}|${ae.type}|${line}`);
      putRecord(store, "edges", key, {
        _key: key,
        _from: ae._from,
        _to: ae._to,
        type: ae.type,
        concept: ae.concept,
        crosses_concept: crossesConceptForEdge(ae._from, ae._to),
        ...(ae.reason !== undefined ? { reason: ae.reason } : {}),
        ...(ae.line !== undefined ? { line: ae.line } : {}),
        agent: ae.agent,
        ast: { extracted_at: now },
      });
    }

    if (astDoc.skill) {
      putRecord(store, "docs", docKey(concept), {
        _key: docKey(concept),
        concept,
        kind: "skill",
        path: astDoc.skill.path,
        body_md: astDoc.skill.body,
        body_hash: astDoc.skill.contentHash,
      });

      // Merge rather than replace: the concept record accumulates fields across
      // runs, matching the "update" upsert this used before.
      mergeRecord(store, "concepts", concept, {
        _key: concept,
        owner_skill_path: astDoc.skill.path,
        last_scribed_at: now,
      });

      // Upsert describes edge (idempotent)
      const descFrom = docId(concept);
      const descTo = `concepts/${concept}`;
      putRecord(store, "edges", sha1key(`${descFrom}|${descTo}|describes|0`), {
        _key: sha1key(`${descFrom}|${descTo}|describes|0`),
        _from: descFrom,
        _to: descTo,
        type: "describes",
        concept,
        crosses_concept: false,
        ast: { extracted_at: now },
        agent: { authored_by: null },
      });

      // Replace-all documented-by edges for concept, then re-insert one per live vertex
      store.prepare("DELETE FROM edges WHERE concept = ? AND type = 'documented-by'").run(concept);

      const skillTo = docId(concept);
      for (const v of astDoc.vertices) {
        const from = vertexId(v._key);
        const key = sha1key(`${from}|${skillTo}|documented-by|0`);
        putRecord(store, "edges", key, {
          _key: key,
          _from: from,
          _to: skillTo,
          type: "documented-by",
          concept,
          crosses_concept: false,
          ast: { extracted_at: now },
          agent: { authored_by: null },
        });
      }
    }

    // The full-text index is derived from vertices + docs, so it is rebuilt once
    // after every write rather than maintained row by row.
    rebuildSearchIndex(store);
  });

  // Print summary
  console.log(`\nApplied: ${insertedCount} inserted, ${updatedCount} updated, ${archivedCount} archived`);
  console.log(`  edges: ${astDoc.edges.length} AST edges replaced, ${agentEdges.length} agent edges upserted`);
  if (astDoc.skill) {
    console.log(`  doc: ${docUpdated ? "updated" : "unchanged"}`);
    console.log(`  documented-by: ${astDoc.vertices.length} edges`);
  }
}
