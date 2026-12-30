---
name: scribe-pipeline
description: The code-graph write path — extract a concept to .ast.json, apply it to the SQLite store with drift detection, enrichment, the refresh hook and the unattended update run. Use when changing packages/code-graph/src/scribe.
metadata:
  type: concept-skill
  version: "1.37"
  last-update: 5ccc6782cc736498f869d4e1cfb07763a47abbc4
  cleaned-size: 12020
  cleaned-sub-size: 14447
---

# Scribe pipeline

The write path: `extract <concept>` → `scribe-output/<concept>.ast.json` → (enrich → `.enriched.json`) → `apply <concept>` → rows in `scribe-output/graph.db`. The read path (`src/query/`) belongs to `code-graph-search`.

Two parts have their own file; read it before touching their code:

- [sub-concepts/refresh-hook.md](sub-concepts/refresh-hook.md): `refresh-skills`, the Stop hook, its lock, memo, pause, notices, `.ast.json` commit and state ignore lines (`skill-refresh.ts`, `refresh-memo.ts`, `worktree-pause.ts`, `hook-notice.ts`, `state-ignore.ts`). What the hook prints is under "The hook's message" below.
- [sub-concepts/unattended-update.md](sub-concepts/unattended-update.md): the hook-started `claude -p` update run, from claim through staged install, report and commit (`update-run.ts`, `update-staging.ts`, `update-commit.ts`, `pending-renames.ts`, `read-only-git.ts`, `unattended-guard.ts`).

## File map

| File | Role |
| --- | --- |
| `concept-batch.ts` | batch `extract`/`apply`/`drift` (`<concept>...` or `--all`); `reportAndThrow`; loaded by `cli.ts`, imports no store or ts-morph |
| `scribe/extract.ts` | ts-morph walk of the globs; emits vertices and edges, never touches the store |
| `scribe/ast-output.ts` | writes `.ast.json` from the SKILL.md and the extraction; `extractDocsOnly` for no-code concepts; `assertAstNotNewer` |
| `scribe/ast-path.ts` | `astReadPath` / `astWritePath`. During an unattended session the file is `scribe-output/update-staging/.ast/<concept>.ast.json`, so always go through these, never `join(scribe-output, …)` |
| `scribe/apply.ts` | upserts vertices and edges, drift detection, archives vanished vertices, rebuilds FTS. Modes: interactive rename (`y`/`n`/skip-all), `--approve-drift`, `--dry-run` (`--json`), `--defer-renames`, `--approve-unambiguous-renames` |
| `scribe/atomic-write.ts` | `writeFileAtomic` for `.ast.json` and `.enriched.json`; `removeTempFilesOf` |
| `scribe/exit-codes.ts` | `EXIT_RENAMES_DEFERRED` (10), `EXIT_UPDATE_NOT_CLAIMED` (14), `EXIT_AST_WRITTEN_BY_NEWER` (15); no imports |
| `scribe/hook-message.ts` | `HookItem` and `renderHookMessage`, the one layout of the hook's message; no imports |
| `scribe/bootstrap.ts` | `SCHEMA_VERSION`, the `search_fts` table, `rebuildSearchIndex`, `ensureSearchIndexFormat`; `assertStoreNotNewer` / `NewerStoreError`; `openStoreOrExit` (exit 3) |
| `scribe/db.ts` | `resolveDbPath` and cached store handles. `getStore` sets `PRAGMA busy_timeout` before `PRAGMA journal_mode = WAL`; keep that order |
| `scribe/enrich.ts` | `enrich targets` (`--all`, `--core` no-op, `--vertex`, `--summary [--json]`; with no concept, the roll-up `enrichTargetsRollup`), `enrich merge`, `enrich prune`; `enrichmentIsCurrent`; `isConceptApplied` |
| `scribe/core.ts` | a concept's core (vertices named in its SKILL.md plus in-concept hubs); `isThinCore` flags a big concept whose skill names little |
| `scribe/freshness.ts` | per-concept graph freshness for `skills status` |
| `scribe/unextracted.ts` | `unextractedChanges`: rescans the globs, sha256s the code files, diffs against `meta.files` |
| `scribe/delete-concept.ts` | archives a concept and reports dangling cross-concept refs. `--yes` deletes its `.ast.json` and `.enriched.json`; `--keep-enriched` moves the enriched file to `scribe-output/deleted/` |
| `scribe/rows.ts` | row shaping, `nameIndexText`, `toMatchExpr` (quotes and ORs `queryTokens`; stopwords stripped in JS) |
| `scribe/update-cleanup.ts`, `scribe/cleanup-run.ts` | the unattended skill cleanup, see below |
| `src/remove-tree.ts` | `removeTree(dir)`: recursive removal that reports the refused entry's own errno |
| `src/fixture-snapshot.ts` | test-only `fromSnapshot(key, dest, build)`; the key must name everything `build` depends on |

**The hook path must not load the store:** the files of both sub-concepts and of the cleanup, except `skill-refresh.ts` and `refresh-memo.ts`, import no store module, ts-morph or typescript. Hook code takes the store path from `dbPathFor(cfg)` (`config.ts`), never `resolveDbPath`, which imports `node:sqlite`. They reach `skills/report.ts` only through a dynamic `import()` and a type-only import.

## The hook's message

- Each source returns `HookItem[]` (`section`, `text`, optional `command`, `notes`, `report`) and formats nothing itself: `refreshItems` (`skill-refresh.ts`), `refreshCommitItems` (`update-commit.ts`), `updateItems` (`update-run.ts`), `pausedItems` (`worktree-pause.ts`, one item per unmerged worktree). `cli.ts` collects them and calls `renderHookMessage` once. Never add a `code-graph: ...` line of your own.
- Sections, in print order: `needs-you`, `running`, `not-finished` (tried again without the person), `done`. Empty ones are left out; no items means a silent stop. One plain sentence per item; anything the person must run goes in `command`, exactly as typed (paths through `shellWord`).
- Only one `Details:` line is printed, from the first item that has a `report`.
- An incomplete update run is `needs-you`; a failed cleanup is `not-finished` (`cleanupFailed` in the run state).
- The model and off switches of background runs show only with the first run started in a project (`takeSettingsNotice`, record `.update-skills.settings`: once per project, not per HEAD). Every report header repeats them.

## Unattended skill cleanup

Shortens at most one concept skill per run, the one furthest over its limit (size rule: `concept-skills-layer`). `cleanupStep` (`update-run.ts`) serves both callers: `runUpdate`, after its own commit, when `claude` exited 0 and leaving out unfinished concepts; `runCleanupOnly` (`--run-update <token> --cleanup-only`), when `maybeStartUpdate` finds nothing behind HEAD. Same lock, interval, state file and report.

- `dueCleanups` keeps only skills that can be committed now (`commitBlocker`: auto-commit on, not a local install, no git operation, a branch, no uncommitted file of the concept; SKILL.md tracked).
- The session edits a copy in `cleanup-staging/` and gets no code-graph command. `draftProblem` refuses a draft that changed the name or metadata, lost the description, kept under 30% of the size or broke a `sub-concepts/` link. A draft that is not smaller is dropped and only the size is recorded.
- Then install, `extract` + `apply`, and its own commit (`CLEANUP_SUBJECT`, ignored by `conceptsBehindHead`); `extraFiles` lets it commit `sub-concepts/`, which an update run never does.
- Any failure after the install puts every file back. A failed skill waits 24 h (`.update-skills.cleanup.json`), else a refused draft would be paid for at every interval; a skill edited during the session is not recorded and stays due.
- The hook also names each concept skill missing from `scribe.config.json`, once per path, not per HEAD (`takeUndeclaredNotice`, `.update-skills.undeclared`).

## Invariants

**Vertices and enrichment**

- Vertex `_key` includes the filepath, so moving a file orphans its enrichment. `apply` remaps an unambiguous orphan itself (`planOrphansInStore`) and prints one `note:` line for the rest. Only `enrich prune <concept> [--yes]` deletes (dry run by default). Back up the gitignored `.enriched.json` first.
- Agent fields come only from enrichment and survive re-extracts. A body change sets `agent.stale` on every changed vertex, never-enriched ones included.
- `apply` reads `.enriched.json` as the whole truth. Never overwrite it with a partial; use `enrich merge`. A changed vertex is fresh only when `hash_seen` equals its new `contentHash`; entries without `hash_seen` fall back to `sig_seen === signature`. `gaps` counts only non-stale purposes.
- `enrich targets` is lazy. A never-enriched vertex is `new` only when core, touched since the previous apply, or `--vertex`-named; the rest count in `core.leftOut`. Touched means: not in the store yet, body differs, or `agent.touched_at` / `agent.stale` set. `apply` stamps `agent.touched_at` on a purpose-less new or body-changed vertex, but never on a concept's first apply.
- Enrichment is invoked by the update flows and the retrieval skill's "yes, build it" path only.

**Applied, rename and drift**

- "Applied" means `isConceptApplied`: a live vertex or a `docs` row. Reuse it; `apply`, `enrich targets`, never-applied `drift` and `refresh-skills` all call it. On a never-applied concept `apply --dry-run` and `drift` print one line (`neverApplied: true`) instead of listing every vertex as new.
- Nothing is hard-deleted: `apply` archives missing vertices (`status: archived`).
- Rename detection pairs each missing vertex with each new one of the same filepath and type, scores Levenshtein similarity of `"<signature> <name>"` (>= 0.8 is a candidate) and keeps unique pairs by greedy best score. An approved rename writes the new key with the old agent fields and archives the old key. A rejected one archives the old key and inserts the new one as new.
- `--defer-renames` exits 10 before any store write when rename candidates exist; the whole concept stays unapplied. An orphan remap already persisted to `.enriched.json` is kept.
- `--approve-unambiguous-renames` applies the concept (exit 0). A candidate is ambiguous when its old or new key appears in more than one raw candidate, or both keys already sit in `.enriched.json`. Ambiguous ones are treated as rejected, the old enriched entry stays as an orphan, and the pair goes to `ambiguous-renames.json`. Combining it with `--approve-drift`, `--defer-renames` or `--dry-run` exits 1. The drift JSON marks `renameCandidates[].ambiguous`.
- `--approve-drift` accepts every candidate unreviewed. It looks like the fix for a deferred concept and is not (a past run lost enrichment this way). Have a person run `apply <concept>` and answer the prompts.
- Without a terminal, the rename prompt returns null when stdin ends without an answer, so `apply` exits 1 naming `code-graph apply <concept>` and the store is not written (`just regraph` stops there). A stdin that stays open without an answer still waits. Piped answers work.
- Re-apply replaces all AST edges; agent-authored edges are upserted separately.
- The FTS index is rebuilt wholesale at the end of every `apply`. `FTS_FORMAT` 3 indexes live vertices only.
- The concept SKILL.md becomes a `docs/<concept>::skill` vertex with `documented-by` edges to every live vertex. A docs-only concept gets it too, which is what makes `search` find skills in repos with no tsconfig.

**Extract**

- `.ast.json` is byte-stable for unchanged code: no per-item `extracted_at` (`apply` stamps it into the store), and `meta` (`extractor_version`, `extracted_at`) is kept when vertices, edges and skill are unchanged. So `meta.extractor_version` is the version that last changed the content.
- `meta.files` (path → sha256 of every code file the globs match; a docs-only extract records `{}` when no code matches) moves with the source even when vertices are unchanged. It needs no `SCHEMA_VERSION` bump.
- Cross-concept edges are emitted at extract time (`makeForeignResolver`): a call into a file owned by another concept gets `crosses_concept: true` to that concept's deterministic `vKey`. The owner is the first concept in config order; the extracting concept and docs-only concepts are excluded, and a file the extracting concept matches resolves locally first. `apply` keeps the flag. The far vertex may be unapplied or archived; the queries (`oneHop`, `twoHops`, `oneHopAnyTable`, `queryConcept`, `queryCross`) hide those edges. Guarded by `scribe/cross-concept-edges.test.ts`.
- **Downgrade guard:** `extract` never rewrites an `.ast.json` whose `meta.extractor_version` is newer than the running code-graph (`assertAstNotNewer`): two lines, nothing written, exit 15. Same, older, missing, unversioned or unparseable versions pass; a pre-release suffix is ignored.
- Batch (`runForConcepts`): one name without `--all` runs the single-concept path. Several names or `--all` run in config order, go past a failure, then print `<command>: N of M concept(s) failed: …` and exit 1. `drift --json` in a batch prints one `{ concepts, failed }` line.
- **Errors print, then throw `ReportedError`; never `process.exit`** in `apply` and `extract`, so a batch reaches the next concept. A dry run returns instead of exiting 0. `reportAndThrow` is the one place for this; do not write another.

**Cache (`.ast.json` is local)**

- `ensureAstIgnore` (`state-ignore.ts`) writes `/*.ast.json` into `<configRoot>/scribe-output/.gitignore` under its own header, also with a custom `dbPath` and also where `.ast.json` files are tracked. It is not a state file: the state-file matcher does not read a leading wildcard, and the runner's commit step leaves out state files only.
- Tracked `.ast.json` files are never untracked automatically. `untrackTrackedCommand` names them with the state files in the once-per-HEAD notice (and the run's report); only the user runs `git rm --cached`. Until then they are refreshed and committed as before. An ignored `.ast.json` is never added, committed or reported as uncommitted.
- No `.ast.json`: `buildSteps` (`ast-path.ts`) gives `code-graph extract <c>, then code-graph apply <c>`. `skills status` says `notBuilt`, `enrich targets --summary` (no concept) prints `graph not built:`, and query commands say `not built` only when the store holds no vertex and no doc row (`noteNotBuilt`, `query/preflight.ts`). Never stale.

**Store**

- **`ensure-store.mjs` (`just store-fresh`)** builds a concept the store lacks, or one behind the code: no readable `.ast.json`, no `meta.files`, `unextractedChanges` reports a file, the store's `key -> contentHash` differs from the `.ast.json`, or `changedSkillsIn` (the `refresh-skills` comparison) reports its SKILL.md. A current concept is never rebuilt (enriched file untouched). It applies with `--defer-renames`; exit 10 makes it exit 3 naming `just regraph` / `code-graph apply <concept>`, before any score.

## Traps

- `extract` needs `ts-morph` via `requireFromProject`: the plugin deps dir first (`deps install`), then the project's node_modules. `apply` and `search` do not. With no `concepts` configured, `extract`, `apply` and `drift` skip with exit 0. Docs-only concepts never load ts-morph.
- A code concept whose globs match no source file (after the tsconfig filter) makes `extract` exit 1 with `error: no source files matched concept "<name>" (globs: ...)` and writes no `.ast.json`. Deliberate: an empty one would make `apply` archive every vertex. Usual causes: a glob typo, or files the tsconfig `include` misses.
- `extract.ts` caches one ts-morph `Project` per tsconfig for the life of the process. A long-lived caller must call `clearProjectCache()` before re-extracting edited sources.
- Use `removeTree`, not `rmSync(dir, { recursive: true })`, wherever cleanup classifies the errno: on macOS a refused child shows as ENOTEMPTY on the parent.
- `bootstrapStore` reads `PRAGMA user_version` before `applySchema` writes it and throws `NewerStoreError` for a newer store. A version check placed after bootstrap never fires. The store commands open through `openStoreOrExit` (store unchanged); `skills status` and `refresh-skills` call `assertStoreNotNewer` directly. Guarded by `scribe/schema-version.test.ts`.
- `pnpm format` rewrites bodies, changing `contentHash` and marking enrichment stale: re-graph afterwards.
- Which store and `.ast.json` a write touches follows the project root (`--root`, then `$CLAUDE_PROJECT_DIR`, then cwd; see `concept-skills-layer`). From a session whose cwd is another checkout, pass `--root <dir>`; do not change directory.
- An update or cleanup run's commit and the hook's `.ast.json` commit move HEAD. A test or caller comparing `last-update` with HEAD must read HEAD before the run.

## Relationships

`code-graph-search` reads what this writes. `concept-skills-layer` (`skills status`) reads graph freshness from here, and the runner calls its `selfStampable`, `behindOnlyBySubject` and `oversizedConceptSkills`.
