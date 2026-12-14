---
name: scribe-pipeline
description: How the code-graph write path works — extract a concept to an .ast.json, apply it into the SQLite store with drift detection, and ingest the concept's SKILL.md as a doc vertex. Read before changing packages/code-graph/src/scribe.
metadata:
  type: concept-skill
  version: "1.32"
  last-update: ff7cfa5817b2f2f101f14101ee4a183a34e705fc
---

# Scribe pipeline

The write path of code-graph: `extract <concept>` → `scribe-output/<concept>.ast.json` →
(enrichment → `.enriched.json`) → `apply <concept>` → rows in `scribe-output/graph.db`.
The read path (`src/query/`) is the `code-graph-search` skill's concern.

## File map

| File | Role |
| --- | --- |
| `concept-batch.ts` | batch forms of `extract`/`apply`/`drift` (`<concept>...` or `--all`): `resolveConceptArgs`, `runConceptBatch`, `batchFailureSummary`, `ReportedError`, `reportAndThrow`; loaded statically by `cli.ts`, so it imports nothing that touches the store or ts-morph |
| `scribe/extract.ts` | ts-morph walk of the concept's globs; emits vertices and edges, never touches the store; caches one `Project` per tsconfig path per process, so a batch extract parses the tsconfig once |
| `scribe/ast-output.ts` | reads the concept's SKILL.md, writes the `.ast.json`; `extractDocsOnly` for concepts with no code (records `meta.files` too, 0.3.71); `assertAstNotNewer` refuses to overwrite a `.ast.json` written by a newer code-graph (task 088) |
| `scribe/apply.ts` | upserts vertices/edges, runs drift detection, archives vertices that vanished, rebuilds FTS; modes: interactive rename prompt (`y`/`n`/skip-all), `--approve-drift`, `--dry-run` (exit 0, `--json`), `--defer-renames` (see Invariants), `--approve-unambiguous-renames` (see Invariants) |
| `scribe/update-run.ts` | the unattended update-concept-skills run (task 078): the trigger `maybeStartUpdate` (`refresh-skills --hook` calls it after its refresh; one detached runner per start), the runner `runUpdate` (`refresh-skills --run-update <token>`), the claim/finish pair `claimUpdateRun` / `finishUpdateRun` / `finishSessionRun` (`refresh-skills --claim-update`, `--finish-update`), the state `.update-skills.json` and `.update-skills.head`, the report `update-skills-report.md`, the dontAsk allowlist `unattendedAllowedTools` and `READ_ONLY_GIT`, the prompt line `CLAIMED_BY_RUNNER`, and `unattendedCommand(cliScript, context)` (the one command text the prompt, the report's `code-graph command:` and `code-graph command form:` lines, "To finish" and the repo-level stamp line use; `nodeWord` names Node as the plain `node` when `nodeOnPath` (PATH read with no shell and no `which`, real paths compared with `process.execPath`) finds the same binary, else its absolute path (0.3.49; plain `node` since 0.3.53); `cliRules` builds the Bash rules for it). `claudeNotLoggedIn` (a failed `claude -p` whose output is at most 500 characters and says `not logged in`) and `NOT_LOGGED_IN_LINE` (the hook's one line) make a run SKIPPED (`state.skipped: 'not-logged-in'`, task 090). The outer `finally` always releases the lock and writes `finishUpdateRun`, whatever the result. `CODE_GRAPH_UPDATE_MODEL` / `CODE_GRAPH_UPDATE_PLUGIN_DIR` pass `--model` / `--plugin-dir` to `claude -p`. The runner sets `CODE_GRAPH_UNATTENDED_ROOT` (the project) beside `CODE_GRAPH_UNATTENDED`. Before starting `claude`, `runUpdate` asks `selfStampable` (`skills/report.ts`, lazily imported; injectable as `selfStamp`) which concepts moved their SKILL.md with the code and takes them out of the session's scope (task 080, see Invariants). Imports no store, ts-morph or typescript |
| `scribe/worktree-pause.ts` | the hook's pause (task 094): `unmergedWorktrees(root)` lists the other worktrees whose branch (checked out, or being rebased there) is not an ancestor of HEAD, unrelated history included; `pausedHookLine(cwd)` returns the one line `refresh-skills --hook` prints instead of refreshing (null when nothing blocks, or no concepts). Read-only git through `gitEnv` (`src/git-run.ts`); a git failure blocks nothing. Imports no store, ts-morph or typescript |
| `scribe/update-commit.ts` | the commits of unattended runs: `snapshotBeforeRun` (before anything is written; never throws) and `commitRun` (task 082; every run, complete or incomplete, by name since task 097; its spawn env from `gitEnv` plus `GIT_TERMINAL_PROMPT=0`: one pathspec commit of the run's changed files on the current branch, subject `docs(skills): unattended update (<concept> <version>, ...)`, never `--no-verify`, never retried); a no-commit case returns `{ reason }`. Every run passes `finished: { ids, config }`: files are named one by one (`dirs = []`, so `sub-concepts/` is not committed; a concept the run did not finish is not either) and `scribe.config.json` only when `declarationOwnership` (`update-staging.ts`) says so. `madeAnyway` takes HEAD as the run's commit only when its parent is the pre-commit HEAD and it holds exactly the run's files, all clean; `CommitOutcome.trouble` keeps git's trimmed error text. `restoreFailedArtifacts` puts a failed concept's files back (a changed or new one is copied to `scribe-output/deleted/` by `keepAsideCopy`, `state-ignore.ts`); `changedDuringRun` names files others changed. The hook's own commit: `snapshotBeforeRefresh`, `commitRefresh` (`refresh-skills --hook`, under the refresh lock, subject `chore(skills): re-extract`, `HOOK_BUDGET_MS` 105 s) and `refreshCommitMessage`. Imports no store, ts-morph or typescript |
| `scribe/ast-path.ts` | where a `<concept>.ast.json` is read and written: `astReadPath`, `astWritePath`. The checkout's file, or during an unattended session `scribe-output/update-staging/.ast/<concept>.ast.json` (`AST_STAGING_ENV`, `CODE_GRAPH_AST_STAGING_DIR`, set by the runner for the session only; used only when `CODE_GRAPH_UNATTENDED_ROOT` is the config root). `apply.ts` and `ast-output.ts` go through these helpers, never `join(scribe-output, …)` |
| `scribe/state-ignore.ts` | the runner's state `.gitignore` (hook path, Node builtins only): `ensureStateIgnore` appends missing lines under `STATE_IGNORE_HEADER` and never rewrites one; `stateIgnorePatterns` (the directory next to `graph.db`), `ROOT_STATE_PATTERNS` (a directory holding `scribe.config.json`: the runner's own file names only), `patternsFor`, `isStateFile`; tracked state files: `trackedStateFiles`, `untrackCommand` (text only, never run); `RENAME_NOTICE_FILE` (`.refresh-skills.renames`) and `UNTRACK_NOTICE_FILE` (`.update-skills.tracked`) are the two hook records, `LOGIN_NOTICE_FILE` (`.update-skills.login`, task 090) a third; `BASELINE_FILE` (`.update-skills.baseline.json`) is the stale-draft record, in both pattern lists; `gitText` (exported; wraps `gitRead` in `src/git-run.ts`, so a git read that exceeds `GIT_READ_TIMEOUT_MS` counts as failed) |
| `scribe/hook-notice.ts` | the one gate for the hook's notices that ask a person to act (hook path, Node builtins only): `noticesAllowed(stdin, env)` (false for a SubagentStop, a payload with `agent_id`, `permission_mode: "dontAsk"`, an unattended run, `CLAUDE_CODE_SESSION_ATTENDED=0`, or a `CLAUDE_CODE_ENTRYPOINT` starting `sdk-`); `takeRenameNotice` (the deferred-rename question), `takeLoginNotice` (the skipped-run line, record `LOGIN_NOTICE_FILE`) and `takeUntrackNotice` (the `git rm --cached` command, null when nothing is tracked) each return a value only when allowed and not yet asked at this HEAD (`takeOncePerHead`: the HEAD goes into the record beside the lock; an unwritable record means no notice). A suppressed stop records nothing |
| `scribe/unattended-guard.ts` | the CLI refusals under `CODE_GRAPH_UNATTENDED` (task 079): `unattendedRefusal` for `enrich prune --yes`, `delete-concept --yes` without `--keep-enriched`, `refresh-skills --install-staged` without `--print`, and a `--root` outside `CODE_GRAPH_UNATTENDED_ROOT` (else `$CLAUDE_PROJECT_DIR`, else cwd); `refuseUnattended` prints one stderr line and exits 1. The `cli.ts` `preAction` hook runs them before any command. Imports only node:fs and node:path |
| `scribe/update-staging.ts` | staged install: the session writes SKILL.md files and `manifest.json` under `scribe-output/update-staging/`; `installStaged` copies them into place, stamps them (`--bump minor`, `initial` for a created one, `--reviewed` for stamp-only), stamps the runner's `selfStamped` concepts (`--bump minor --reviewed`, no staged file), and after all stamps one `extract` + `apply` covers every stamped concept (revised, created, `stamp-only`, `selfStamped`; task 091), and advances the repo-level record only when every entry succeeded. When the install does not complete, `rollbackDeclarations` (`configBefore`) undeclares the concepts the run created, reverts a failed concept's `scribe.config.json` entry to its pre-run value, puts back the repo-level record and keeps a copy of the file as it was left (`keepAsideCopy`). `installStaged` lists the finished concepts (installed, plus removed ones whose manifest entry is `untouched`) for `commitRun`. `refusedWriteIn` reads an EPERM/EROFS/EACCES path out of a child's output; a refused write makes the run INCOMPLETE. `installStaged` returns `unfinished` (per concept the step left: `revise`, `install`, `stamp`, `reviewed`, `refresh`) and `toFinishSection` turns it into the report's "To finish" section (0.3.49). `installStagedDraft` (`refresh-skills --install-staged <concept> [--print]`, 0.3.52) writes one staged draft over its SKILL.md and prints the stamp, extract and apply to run next; it stamps nothing itself. A refused write exits 9 and names the Write-tool fallback. `handBump` picks `initial` or `minor` for a concept finished by hand, shared by `installStagedDraft` and `toFinishSection`; `followUps` builds the command list. The stale-draft record (0.3.53) is `.update-skills.baseline.json` (`baselinePathFor`: beside `update-staging/`, never inside it): `snapshotBaselines` hashes each declared SKILL.md, `writeStagedBaselines` writes the record; `runUpdate` writes it before the session and again from memory after, adding only concepts the run's config did not declare; `installStagedDraft` refuses a draft whose target changed since staging (`--print` too) and prints `stale-draft check skipped` without an entry; `removeStaging` removes the record with the directory; the runner's install checks each revised/created target against the in-memory record before copying (`baselineFor`, `wouldLoseChange`, 0.3.54), and `withCommand` names the run's command in failure details |
| `scribe/update-fixture.ts` | test-only helpers for the update-run tests (`update-run`, `update-staging`, `update-probes`, `update-recovery`, `update-commit*`, `update-node-command`, `update-command-guardrails`, `update-command-form`, `update-baseline`, `update-baseline-session`, `update-install-handmerge`, `update-io`, `update-behind-stamp` `.test.ts`): `buildBehindProject` (a throwaway git project whose concepts are behind HEAD; built once per file through `fromSnapshot`, keyed by its `BehindOptions`, so a new build input goes in `BehindOptions`), `fakeClaudeOnPath`, `stageSkill`/`writeManifest`, `cleanEnv` (drops the `CODE_GRAPH_*` update variables). Runs the built `dist/cli.js` (`assertDist`) |
| `scribe/update-commit-fixture.ts` | test-only helpers shared by the split `update-commit.test.ts`, `update-commit-refused.test.ts` and `update-commit-state.test.ts` (task 084): `REVISED`, `ALPHA_PATH`, `RUN_FILES`, `session` (a fake `claude` that stages), `commitHelpers(getRoot)` (`runOnce`, `head`, `staged`, `trackScribeOutput`, `assertUncommitted`). New shared commit helpers go here |
| `src/remove-tree.ts` | `removeTree(dir)`: recursive removal that reports the entry it could not remove on every platform. `rmSync` recursive reports a refused child as its own errno on Linux but as ENOTEMPTY for the parent on macOS, so on ENOTEMPTY it retries entry by entry and the refused unlink/rmdir throws its own errno (what `isWriteBlocked` classifies). Used by the staging and prompt-dir cleanup: `removeStaging` (`scribe/update-staging.ts`) and `freshPromptDir` (`scout/run.ts`); use it wherever cleanup classifies an errno |
| `src/fixture-snapshot.ts` | test-only `fromSnapshot(key, dest, build)`: runs `build` once per process per `key`, then copies the result into each `dest` (a `dest` that already holds files is built in place, never cached; a result holding its own absolute path throws). The key must name everything `build` depends on |
| `scribe/pending-renames.ts` | the ambiguous renames `apply --approve-unambiguous-renames` left unapplied, in `scribe-output/ambiguous-renames.json`; `pendingRenamesSection(stateDir, configRoot, command)` lists them in each update report until settled (`command`: the run's form, 0.3.54) |
| `scribe/read-only-git.ts` | `code-graph git diff\|log\|show [args...]`: runs git with no shell and refuses `--output` / `--output=` (exit 1, nothing written); `gitSafeEnv` removes the program-running `GIT_*` variables (`GIT_EXTERNAL_DIFF`, `GIT_PAGER`, `GIT_CONFIG_*`, `GIT_SSH*`, ...) first; the only history read the headless run is allowed |
| `scribe/refresh-memo.ts` | the hook's memory between stops (task 099): `readMemo` / `writeMemo` (`.refresh-skills.deferred.json`, empty on any trouble), `inputsKey`, `storedKey`; no ts-morph |
| `scribe/atomic-write.ts` | `writeFileAtomic` (temp file + rename; `.ast.json`, `.enriched.json`) and `removeTempFilesOf` (a killed child's leftovers) |
| `scribe/skill-refresh.ts` | `refresh-skills [--hook] [--json]`: finds applied concepts whose SKILL.md changed, runs `extract` + `apply --defer-renames` per concept as child CLI processes under a lock, builds the hook's `systemMessage` (`gateRenameNotice` drops the deferred lines unless `takeRenameNotice` allows them at this HEAD); owns `HOOK_TIMEOUT_SECONDS` (120), `takeLock(lock, { kind, concepts })`/`releaseLock`/`adoptLock`/`parseLock`/`lockHeldReason` (the lock's JSON holder record; a stale lock is replaced in place, takeovers gated by `<lock>.takeover`; every held-lock message names the holder), exports `LOCK_FILE` (the lock the update run shares), and re-exports `EXIT_RENAMES_DEFERRED` (10, defined in `scribe/exit-codes.ts`). Run by `plugin/hooks/hooks.json` on Stop/SubagentStop; silent and writes nothing when `inLinkedWorktree(cwd)` (task 088) |
| `scribe/exit-codes.ts` | shared exit codes with no imports: `EXIT_RENAMES_DEFERRED` (10), `EXIT_UPDATE_NOT_CLAIMED` (14: `--claim-update` refused, not an error); `apply.ts` reads it from here so the write path never imports the hook module |
| `scribe/bootstrap.ts` | schema (`SCHEMA_VERSION`), the single `search_fts` table, `rebuildSearchIndex` (stamps `meta.fts_format` = `FTS_FORMAT`), `ensureSearchIndexFormat` (one-time reindex used by `search`); the newer-store refusal: `assertStoreNotNewer` / `NewerStoreError`, and `openStoreOrExit` (exit 3), which every store command opens through (see Gotchas) |
| `scribe/db.ts` | `resolveDbPath` (`dbPath` override; delegates to `dbPathFor(cfg)` in `config.ts`, the sqlite-free store-path rule that hook-path code calls directly), cached store handles; `getStore` sets `PRAGMA busy_timeout` before `PRAGMA journal_mode = WAL` (the WAL switch itself fails while another process closes the store), so keep that order |
| `scribe/enrich.ts` | `enrich targets` (what needs enriching; lazy, see Invariants; `--all` lists every never-enriched vertex, `--core` is a no-op, `--vertex` narrows to the named vertices with full details, `--summary` is the compact form with no edge arrays, plus `applied`; `--summary [--json] [--all]` with no concept is the cross-concept roll-up `enrichTargetsRollup`: `{ total, neverApplied[], notExtracted[], concepts[] }`, same selection rules, no target lines) and `enrich merge` (upsert a partial into `.enriched.json`, stamping `sig_seen`/`hash_seen`) and `enrich prune` (orphans `apply` cannot remap; dry run unless `--yes`); orphan planning and remap live here too (`planOrphans`, `applyRemap`); `enrichmentIsCurrent` is the staleness rule `apply` uses; `isConceptApplied` (a live vertex OR a docs row) is the one definition of "applied" (`enrich targets`, `apply`'s first-apply check, never-applied `drift`, `refresh-skills`) |
| `scribe/core.ts` | a concept's core (vertices named in its SKILL.md plus in-concept hubs); shared by `enrich targets` (core-first by default) and `gaps`; `isThinCore` / `thinCoreMessage` flag a big concept whose skill names little |
| `scribe/freshness.ts` | per-concept graph freshness surfaced by `skills status` (a newer store exits 3 here, the one read error it does not swallow) |
| `scribe/unextracted.ts` | rescans a concept's globs, sha256s code files and diffs against `.ast.json` `meta.files` (`unextractedChanges`); layer-1 safe, used by `skills status` and `drift` |
| `scribe/delete-concept.ts` | archive a concept and report dangling cross-concept refs; `--yes` deletes its `.ast.json` and `.enriched.json`, `--keep-enriched` moves the enriched file to `scribe-output/deleted/` instead (the unattended run's removal) |
| `scribe/rows.ts` | row shaping and `toMatchExpr`, which quotes and ORs `queryTokens` (query stopwords are stripped in JS; `search` also reads `queryTokens` for its whole-name boost) |

## Invariants

- Vertex `_key` includes the filepath, so moving a file orphans its enrichment. `apply` remaps an unambiguous orphan itself
  (`planOrphansInStore`, persisted except in a dry run) and prints one `note:` line for the rest; only
  `enrich prune <concept> [--yes]` deletes (dry run by default; `--yes` is refused under `CODE_GRAPH_UNATTENDED`). Back up the gitignored `.enriched.json` first.
- Agent fields come only from enrichment and survive re-extracts; a body change sets `agent.stale`
  on every changed vertex, never-enriched ones included.
- `enrich targets` is lazy: a never-enriched vertex is `new` only when core, touched since the
  previous apply, or `--vertex`-named; the rest count in `core.leftOut`. Touched
  (`touchedSinceApply`) = not in the store yet, a body differing from the store's, `agent.touched_at`
  or `agent.stale` set. `apply` stamps `agent.touched_at` on a purpose-less vertex that is new or
  body-changed, or the new key of an approved rename (`--approve-drift` or interactive `y`) whose
  merged vertex has no purpose, but never on a concept's first apply (an empty store for it): that
  ingest is not a task, so nothing is touched before it.
- "Applied" (`isConceptApplied`, exported from `enrich.ts`) = the concept has live vertices or a `docs`
  row, so a docs-only concept counts. `touchedSinceApply` keeps its live-vertex rule for individual
  vertices. Reuse this definition rather than writing another.
- Enrichment is partial-friendly: `.enriched.json` is the only committed copy and `apply` reads it as
  the whole truth (edge reasons are re-inserted from it), so never overwrite it with a partial; use
  `enrich merge`. A changed vertex is fresh only when the entry's `hash_seen` equals its new
  `contentHash`; entries without `hash_seen` fall back to `sig_seen === signature` (no mass-stale on
  upgrade). `gaps` counts only non-stale purposes as enriched.
- Nothing is hard-deleted: apply archives missing vertices (`status: archived`).
- Rename detection pairs each missing vertex with each new one of the same filepath and type, scores
  Levenshtein similarity of `"<signature> <name>"` (>= 0.8 is a candidate) and keeps unique pairs by
  greedy best score. An approved rename writes the new key carrying the old agent fields and archives
  the old key (counted 1 inserted + 1 archived); a rejected one archives the old key and inserts the new
  one as new.
- `apply --defer-renames` exits `EXIT_RENAMES_DEFERRED` (10) before any store write when there are rename
  candidates (the whole concept is left unapplied, so a later interactive `apply` sees the same drift; the
  orphan remap in `.enriched.json` runs earlier and is kept: the message's "the store was not written" refers to the store, and when a remap was persisted it also reports `scribe-output/<concept>.enriched.json` was updated);
  combining it with `--approve-drift` exits 1. `EXIT_RENAMES_DEFERRED` lives in `scribe/exit-codes.ts`
  (re-exported by `skill-refresh.ts`), so `apply.ts` never imports the hook module and the hook path
  imports no store module up front.
- `refresh-skills` only touches concepts already applied (`isConceptApplied`, checked first): the SKILL.md
  `contentHash` differs from the `docs/<concept>::skill` row's `body_hash`, or the concept is applied but
  has no doc row. A first ingest is `add-concept`'s job. Decision (ticket 058): a concept whose vertices
  are all archived and that has no doc row is not applied, so it is no longer refreshed (the old check
  counted archived vertices); re-ingest it by hand with `extract` + `apply`. Each concept runs as a child process so
  extract/apply's stdout and `process.exit` never reach the hook's JSON stdout. Lock
  `.refresh-skills.lock` sits next to `graph.db`. Its content is one JSON object `{ token, kind, concepts, startedAt, pid }`
  (`LockHolder`): `kind` is `hook refresh`, `manual refresh`, `unattended update runner` or `session claim`, `concepts` the
  concepts it names (`[]` = none), `startedAt` ISO 8601, `pid` the process (the runner records its own with `adoptLock`).
  Read it with `parseLock`, never by comparing the raw content to a token; a bare `<pid>-<random>` token from an older version
  is still read, taken over when stale and released, and its holder is described as unknown. `takeLock` returns the owner token
  (`parseLock(...).token`), replaces a lock older than `HOOK_TIMEOUT_SECONDS` in place (one rename over it, so the lock path never empties).
  Takeovers are serialised by a `<lock>.takeover` gate created with wx: only its holder re-checks the age and
  replaces the lock; losers return null. A gate older than one timeout (a crashed taker's) is removed and retried.
  `releaseLock` deletes only a lock holding its own token. Keep
  that constant equal to the `timeout` in `plugin/hooks/hooks.json`.
- **Linked worktree (task 088, 0.3.56).** `refresh-skills --hook` returns before any refresh, prints nothing and writes nothing when its
  cwd is inside a linked git worktree (`inLinkedWorktree` over `checkoutOf`, `skills/state.ts`); `maybeStartUpdate` returns `none` there
  too. Interactive `refresh-skills` is unchanged.
- **Extractor downgrade guard (task 088, 0.3.56).** `extract` never rewrites `<concept>.ast.json` whose `meta.extractor_version` is newer
  than the running code-graph (`assertAstNotNewer`, also called by `writeAstOutput`). It prints two lines, writes nothing, throws
  `ExtractorDowngradeError` (a `ReportedError`) and exits 15 (`EXIT_AST_WRITTEN_BY_NEWER`, `scribe/exit-codes.ts`). A batch extracts the
  others first, then exits 15. Same or older, missing, unversioned or unparseable versions pass; a pre-release suffix is ignored.
- `refresh-skills` is deliberately outside `STORE_COMMANDS` and `skippedForNoConcepts`:
  `refreshSkipReason` returns a silent skip for no config, no concepts, no tsconfig or no `node:sqlite`
  (checked with `isBuiltin`, before any store import), and a missing store is skipped too. `--hook` always
  exits 0 and prints only `{ systemMessage }` or nothing; without `--hook`: 1 if any concept failed, 10 if
  any was deferred, else 0. A deferred concept stays unapplied until applied by hand; the hook names it once per
  HEAD, and only at a stop a person can answer (`hook-notice.ts`); `refresh-skills` run by hand always names it. The hook does not redo a deferred concept's
  `extract` + `apply` while nothing it depended on changed (task 099, 0.3.68): `refresh-memo.ts` keeps `inputs` (SKILL.md hash, config entry,
  version, `scanConceptFiles`) and `stored` (doc row, vertex rows, `.ast.json` hash) per concept in `.refresh-skills.deferred.json`, and the skipped
  concept is reported deferred again (`reused`) so the once-per-HEAD question still works. Only the hook reads or writes the memo. The hook
  also works in a `RefreshBudget` (no child starts with little time left, a child runs under a `SIGKILL` timeout, outcome `unfinished`, concepts that
  failed or ran out of time go last next time, the longest waiting first (no memo written: config order); `atomic-write.ts` keeps `.ast.json` and `.enriched.json` whole). A manual run has neither.
- **`apply` without a terminal (task 096, 0.3.64).** The interactive rename prompt (`promptChoice`) returns null when stdin ends without an answer; `apply` then exits 1 (`fail`; the store is not written, an orphan remap already saved to `.enriched.json` stays) naming `code-graph apply <concept>`. Known gap: a stdin that stays open without an answer still waits. Before, the unanswered prompt left the concept unapplied with exit 0. Piped answers still work. `just regraph` therefore stops at that concept.
- **`ensure-store.mjs` (`just store-fresh`, task 096).** Builds a concept the store lacks AND one that is behind the code: its `.ast.json` is unreadable, has no `meta.files` (docs-only concepts too, 0.3.71), `unextractedChanges` (dist `scribe/unextracted.js`) reports a changed/new/removed file, or the store's live `key -> contentHash` differs from the `.ast.json` (extracted, not applied), or `changedSkillsIn` (dist `scribe/skill-refresh.js`, the comparison `refresh-skills` uses via `changedSkillConcepts`) reports its SKILL.md differs from the `docs/<concept>::skill` body last applied (any concept, code or docs-only; task 098). A current concept is never rebuilt (enriched file untouched). It applies with `--defer-renames`: exit 10 makes it exit 3 naming `just regraph` / `code-graph apply <concept>`, before any score. The `store:` line names each concept and why.
- `.ast.json` is byte-stable for unchanged code: no per-item `ast.extracted_at` in the file (`apply`
  stamps it into the store), and the whole `meta` (`extractor_version` + `extracted_at`) is kept when
  vertices, edges and skill are unchanged. So `meta.extractor_version` = the version that last
  changed the file's content. `meta.files` (optional path -> sha256 of every code file the globs match,
  no `SCHEMA_VERSION` bump) is the exception: it moves with the source and is kept even when vertices
  are unchanged, feeding unextracted-change detection; the first `extract` after 0.3.17 rewrites each
  file once; a docs-only extract records it too (`{}` when its globs match no code, 0.3.71), so the first extract after 0.3.71 rewrites each docs-only `.ast.json` once. There is no per-vertex `extractor_version` in the file, `apply` fills
  the store's `ast.extractor_version` from `meta` (a legacy per-vertex value still wins).
- Cross-concept edges are emitted at extract time (`makeForeignResolver` in `extract.ts`): a call into a
  file owned by another concept gets an edge with `crosses_concept: true` to that concept's deterministic
  `vKey`, no enrichment needed. Owner = first concept in config order, the extracting concept and
  docs-only concepts excluded; a file the extracting concept matches resolves locally first. `apply`
  keeps `crosses_concept === true`. The target may be unapplied or later archived: the edge stays and the
  queries (`oneHop`, `twoHops`, `oneHopAnyTable`, `queryConcept`, `queryCross`) hide edges whose far
  vertex is missing or archived. No `SCHEMA_VERSION`/`FTS_FORMAT` bump; the first `extract` after 0.3.27
  rewrites each ast.json once. Guarded by `scribe/cross-concept-edges.test.ts`.
- Batch (`cli.ts` `runForConcepts`): one name without `--all` runs the single-concept path unchanged;
  several names or `--all` (config order) run each concept, go on past a failure, then print
  `<command>: N of M concept(s) failed: …` and exit 1 (`extract` exits 15 when any concept was refused as newer). Batch `drift --json` passes `collect` to `apply`,
  which returns its report instead of printing it, and prints one `{ concepts, failed }` line.
- **Errors in `apply`/`extract` print, then throw `ReportedError`; never `process.exit`** (a batch must
  reach the next concept). `apply`'s `fail(...lines)` does both; the CLI skips re-printing a
  `ReportedError`. A dry run returns instead of `process.exit(0)`. The one print-then-throw is
  `reportAndThrow(...lines)` in `concept-batch.ts`, used by `extract.ts`, `ast-output.ts` and `apply.ts`
  (as `fail`); do not write another.
- "Applied" means `isConceptApplied(store, concept)` in `enrich.ts`: a live vertex or a docs row (a
  docs-only concept has no vertex). Use it, don't re-derive it. On a never-applied concept, `apply
  --dry-run`/`drift` print one line (`{ concept, neverApplied: true, vertices }` in JSON) instead of
  listing every vertex as new. `apply`'s `conceptWasApplied` and `enrich targets`' `conceptApplied`
  are locals holding the `isConceptApplied` result, and `refresh-skills` calls it too.
- Re-apply replaces all AST edges; agent-authored edges are upserted separately.
- The concept SKILL.md becomes a `docs/<concept>::skill` vertex with `documented-by` edges to every
  live vertex. A docs-only concept (no code vertices) still gets the doc vertex, which is what makes
  `search` find skills in repos with no tsconfig.
- **Update run (task 078).** A Stop/SubagentStop hook start and a session claim both go through `claimUpdateRun`, which takes
  `LOCK_FILE` and refuses (`EXIT_UPDATE_NOT_CLAIMED`, 14) while the lock is held, while an unfinished run is younger than
  `MAX_UPDATE_RUN_MINUTES` (120), or within the interval (`DEFAULT_UPDATE_INTERVAL_MINUTES`, 60; `CODE_GRAPH_UPDATE_INTERVAL_MINUTES`
  or `--update-interval`). The hook-started runner heartbeats the lock every 30 s (`HEARTBEAT_MS`), so a long `claude -p` is not
  taken over at `HOOK_TIMEOUT_SECONDS`; a session claim releases the lock at once. The runner sets `CODE_GRAPH_UNATTENDED=1`, so a stop
  inside it starts nothing, and `CODE_GRAPH_UNATTENDED_ROOT` to the project. `CODE_GRAPH_AUTO_UPDATE=0` turns the trigger off.
- **Skipped run: claude not logged in (task 090).** A hook-started run whose `claude -p` fails with `not logged in` output (`claudeNotLoggedIn`; matched, never stored) ends SKIPPED, not INCOMPLETE: `removeStaging`, nothing installed, stamped or committed, `result: SKIPPED` in the report, no "To finish", lock released. `takeFinishedAnnouncement` gives the next stop that can answer one line (`NOT_LOGGED_IN_LINE`), once per HEAD (`takeLoginNotice`, `.update-skills.login`). The interval still counts from the skipped run's start.
- **Paused while a task branch is unmerged (task 094, 0.3.62).** `pausedHookLine(cwd)` (`scribe/worktree-pause.ts`) runs in
  `refresh-skills --hook` after the linked-worktree check, when the checkout has concepts: any other worktree (not prunable,
  not detached, not this one) whose branch, or the branch its rebase is on, is not an ancestor of HEAD (`git merge-base
  --is-ancestor`; exit 1 counts, any other failure does not; unrelated history counts) pauses the hook. A paused stop writes
  nothing (no refresh, no update run, no state record) and prints one `systemMessage` line naming each `branch (path)`. It
  prints at every stop until the branch is merged or the worktree removed. Explicit commands are never paused. A run already
  started is not stopped.
- **Behind HEAD (`conceptsBehindHead`, task 101).** A concept is behind when `skills status` counts a commit since its `last-update`,
  or when its skill is marked and its `last-update` is empty or names no commit (malformed, unknown to git: `unknownFreshness`), so
  the next stop re-stamps a bad stamp. The bad-stamp rule applies only while HEAD resolves (`report.head !== ""`): outside git, on a
  branch with no commit, or for a concept with no marked skill, nothing is behind (else the hook would start a run at every stop).
  Concepts behind only by code-graph's own commits (`behindOnlyBySubject`) are left out. Guarded by `update-behind-stamp.test.ts`.
- **Self-stamp before the session (task 080).** `runUpdate` first runs `selfStampable` over its scope (the passed concepts, else
  `conceptsBehindHead`): a concept whose every commit since its `last-update` that touched its files made a real update of its
  SKILL.md (`isRealUpdate`: beyond the stamp lines) is removed from the
  session's concepts and handed to `installStaged` as `selfStamped` (with its justifying commits). Any error in that check is
  swallowed and sends every concept to the session: it is an optimisation, never a gate. When every concept qualifies (`noSession`)
  no `claude -p` starts, the staging dir is not reset, `installStaged` expects no manifest, and the report says `claude exit: not
  started` and has no "Session report". The report's `concepts behind HEAD:` line still lists the original scope.
- **Unattended refusals (task 079).** With `CODE_GRAPH_UNATTENDED` set, `enrich prune --yes`, `delete-concept --yes` without
  `--keep-enriched`, and a `--root` outside `CODE_GRAPH_UNATTENDED_ROOT` exit 1 before the command runs: one stderr line, nothing
  written (`unattended-guard.ts`). `refresh-skills --install-staged` without `--print` is refused the same way (the runner
  installs staged files itself). The same commands work in a normal session. Skill text still says never to run them; the CLI is the enforcement.
- **Finishing an incomplete run (task 081).** `runUpdate` decides the result in one place, `isComplete()` (`install.complete`
  and no run failure); the report, the state file and the lock all read it. Anything that throws inside the run ends it INCOMPLETE
  with a report (the self-stamp check is the one error swallowed). An incomplete report ends with `## To finish`: one entry per
  unfinished concept with its staged file (`scribe-output/update-staging/<id>/SKILL.md`, or none) and the command that finishes it,
  then `skills stamp --bump minor` once nothing is left. A concept the session created gets `--bump initial`. A batch stamp that
  partly failed lists only skills whose bytes did not change. A self-stamped concept whose SKILL.md could not be restored gets
  extract and apply only.
- **Commit of a run (task 082; incomplete runs 0.3.63).** `runUpdate` takes `snapshotBeforeRun` before anything is written and calls
  `commitRun` when the run was not skipped and did not fail (`update-run.ts`), complete or incomplete. Every run commits by name only, the files of the concepts it finished (`finished`, Invariants; task 097). A session-claimed run never commits (`finishSessionRun` does not).
  `commitRun` leaves everything uncommitted, with the reason in the report, when `CODE_GRAPH_AUTO_COMMIT` is `0`, `false`, `off`
  or `no`; a rebase, merge (`MERGE_HEAD`), pending squash merge (`SQUASH_MSG`), cherry-pick or revert is in progress; HEAD is
  detached or the branch changed; a file of a finished concept (not its `.ast.json`) was uncommitted before the run; a difference
  in `scribe.config.json` belongs to no finished concept (the file stays uncommitted, and `dirtyBefore` makes later runs commit
  nothing until a person resolves it); `install.configStuck` (a concept still declared was not finished); the run changed none of
  its files; or git refuses (a hook, a locked index).
- **The hook's own commit (0.3.63).** `refresh-skills --hook` takes `snapshotBeforeRefresh` before its refresh and `commitRefresh`
  after it, under the refresh lock and before `maybeStartUpdate`, so it commits also when an update starts. It commits only the
  `<concept>.ast.json` files the refresh left different from HEAD, by literal path, never `--no-verify`, never retried. Skipped
  (with the reason in its message) during an operation in progress, detached HEAD, `CODE_GRAPH_AUTO_COMMIT=0`, a local install,
  inside an unattended run, a file already uncommitted before the refresh, a staged removal, an uncommitted SKILL.md or mapped
  file, an untracked file, or under 5 s of the 120 s hook timeout left (`MIN_HOOK_COMMIT_MS`).
- **Local install (task 092).** `snapshotBeforeRun` returns `blocked: LOCAL_NO_COMMIT_REASON` when `readInstallMode(configRoot)`
  is `local` (`src/install-mode.ts`, the record in the git common dir), so a local project's run never commits; the report
  and the hook message say why. A session's update never reaches that check.
- The commit is one pathspec commit (`git commit -- <files>`) of the run's changed files. New ones are `git add`ed first and
  unstaged again when the commit is refused. Never `git add -A`, never `--no-verify`, never retried.
- A dirty `<concept>.ast.json` never blocks: it is generated, so it goes into the commit. A staged removal of it, and any
  staged change to a state `.gitignore`, stay out of it; the run reads `git diff --cached` before any `git add` and never
  undoes what the user staged.
- Accepted limit: a user edit to a run file (the concept's SKILL.md, `.enriched.json`) made during the run is committed with it. A `sub-concepts/` file or a concept added to `scribe.config.json` during the run is not committed (task 097); the report names it.
- Known limit (0.3.54): a `stamp-only` entry whose SKILL.md was edited during the run is still stamped (only metadata lines are rewritten).
- **State ignore (task 082).** The update run, `refresh-skills` and pending renames call `ensureStateIgnore` for the directory
  holding the state (`.gitignore` beside `graph.db`, `scribe-output/` by default). It appends and never rewrites. A new runner
  state file goes into both `stateIgnorePatterns` and `ROOT_STATE_PATTERNS`; a directory holding `scribe.config.json` (where
  `dbPath` can put the store) takes the narrower root list. In a local install `ensureStateIgnore` returns early through
  `ensureLocalStateExclude` (`readInstallMode` is `local`): the same patterns, anchored to the repository top, go to
  `.git/info/exclude` via `addExcludePatterns`, and no `.gitignore` is written.
- **Tracked state files (task 082).** An ignore line does not untrack a file git already tracks. `takeUntrackNotice` prints
  `git rm --cached <files> && git commit -m 'stop tracking code-graph state files'` once per HEAD (recorded in
  `.update-skills.tracked`); the run's report names it on every run. It shares the rename question's gate (`hook-notice.ts`):
  a SubagentStop or other stop nobody can answer neither shows nor records it. Only the user runs the command; code-graph never does.
- `finishSessionRun` (`--finish-update`) finishes only a state with `by === 'session'`; a hook-started run is finished only by its
  runner (`runUpdate`). A stray `--finish-update` cannot end a hook run or overwrite its report.
- The headless session has no Bash rule for `git diff|log|show` (their `--output=<file>` writes any file). It reads history through
  `code-graph git diff|log|show`, which refuses `--output` and runs git without the `GIT_*` program-running variables (`gitSafeEnv`).
  `READ_ONLY_GIT` keeps only `status`, `rev-parse`, `rev-list`, `ls-files`.
- Staged install: the session never writes `.claude/skills`. It writes `scribe-output/update-staging/<concept>/SKILL.md` and a
  `manifest.json`. `installStaged` installs and stamps each `revised`/`created` entry it can (a bad entry is a problem, not a stop),
  stamps the `stamp-only` ones with `--reviewed`, then the `selfStamped` ones (`--bump minor --reviewed`; a concept with no
  resolvable or readable SKILL.md is a problem), then runs one `extract` + `apply --approve-unambiguous-renames` over every stamped
  concept (`stamp-only` and `selfStamped` included, task 091) when a store exists, so each committed `.ast.json` matches its committed
  SKILL.md. The stamp goes in before that extract, so the store ingests the stamped SKILL.md; when the extract or
  apply fails, each installed, `stamp-only` or self-stamped SKILL.md is restored to its prior bytes (removed if it was new), so no concept keeps a
  fresh stamp over a failed refresh. The repo-level `skills stamp --bump minor` runs only with no problem at all; the staging directory is
  removed then and kept otherwise. A missing manifest (unless `noSession`), an in-scope concept missing from it, a `failed` entry, a non-zero `claude`
  exit, or a refused write (EPERM, EROFS, EACCES named by `refusedWriteIn`; `SQLITE_READONLY` for `graph.db`) ends the run
  INCOMPLETE and the report names the refused path. The self-stamped concepts are listed under "Stamped without a session" with
  their commits. When the install does not complete, a concept the run created is also
  removed from `scribe.config.json` (`configBefore` from the run's start; its staged SKILL.md stays in staging), so a failed run
  leaves the config as it found it.
- **Installing a staged draft by hand (task 083, 0.3.52).** `refresh-skills --install-staged <concept> [--print]` writes
  `scribe-output/update-staging/<concept>/SKILL.md` over the concept's SKILL.md and prints the `skills stamp` (then `extract`
  and `apply` when a store exists) to run next. It never stamps, extracts or applies itself. A refused write (EROFS, EPERM,
  EACCES) writes nothing, exits 9 and names the path; the user or session then Writes the staged file's whole content to it.
  A stale-draft refusal's message ends with the same follow-up commands, for after a merge by hand (task 087), and "To
  finish" for a concept at step `install` names both paths.
- **Stale-draft record (task 083 follow-up, 0.3.53).** `.update-skills.baseline.json` holds, per declared concept, its SKILL.md path and
  sha256 (null when the file did not exist) from before the session. `installStagedDraft` compares the target with it: a changed target that
  differs from the draft is refused (exit 1, nothing written, `--print` too); no usable entry for the concept or its path means the
  `stale-draft check skipped: <why>` line, and nothing is refused. A successful install records the installed bytes. Staging removal
  (complete install or reset) deletes the record; a write failure is named in the report header (`stale-draft check:`).
- **Runner install and the stale-draft record (task 086, 0.3.54).** `installStaged` takes the runner's in-memory `baselines` (never re-read from disk). A `revised`/`created` target that holds neither the draft nor the recorded bytes is not copied over: that concept fails at step `install` with the edit as the reason, its draft and the record stay, "To finish" names `--install-staged <concept>`, the run is INCOMPLETE and the other concepts proceed. No entry for the concept or path installs with a `stale-draft check skipped` note. The record is the one taken before the session, so a concept first declared during the session has no entry (the post-session addition goes to the file only).
- **Command form in runner report lines (task 086, 0.3.54).** Runner-written lines that name code-graph use the run's `unattendedCommand`: the pending-rename `settle with ... enrich prune` lines, the header's `permissions:` git command, and failed-step details through `withCommand` (rewrites bare `code-graph` before `apply|bootstrap|deps|enrich|extract|reindex`). `finishSessionRun` (`--finish-update`) has no chosen form and keeps bare `code-graph`, as `apply` and `enrich` output does.
- `apply --approve-unambiguous-renames` applies the concept (exit 0). A candidate is ambiguous when its old or new key appears in
  more than one raw candidate, or when both keys are already in `.enriched.json`. Unambiguous ones are re-keyed. An ambiguous one is
  not applied: its old key is archived and the new key inserted as new, its old enriched entry stays as an orphan (nothing deleted),
  and it is recorded in `scribe-output/ambiguous-renames.json`. Combining it with `--approve-drift`, `--defer-renames` or `--dry-run`
  exits 1. The drift JSON marks each candidate `renameCandidates[].ambiguous`.
- `delete-concept --keep-enriched` never deletes `<concept>.enriched.json` (it is unrecoverable): it moves it to `scribe-output/deleted/`.
  Under `CODE_GRAPH_UNATTENDED`, `delete-concept --yes` without `--keep-enriched` is refused.

## Traps

- `extract` needs `ts-morph` via `requireFromProject`: the plugin deps dir (`deps install`) first, then
  the project's node_modules; `apply` and `search` do not. With no `concepts` configured, `extract`,
  `apply` and `drift` skip with exit 0. Docs-only concepts skip ts-morph entirely.
- A code concept whose globs match no source file (after the tsconfig filter) makes `extract` fail with
  exit 1: `error: no source files matched concept "<name>" (globs: <glob>, ...)`, and no `.ast.json` is
  written (in a batch the other concepts still run). Deliberately an error, not an empty extract: an
  empty `.ast.json` would make `apply` archive every vertex the concept had. Usual causes: a glob typo
  or files the tsconfig `include` misses. A concept with no code at all is a separate case and extracts
  fine.
- `extract.ts` caches one ts-morph `Project` per tsconfig path for the life of the process and never
  refreshes it from disk. Fine for the CLI; a long-lived caller must call `clearProjectCache()` before
  re-extracting edited sources.
- `removeTree` (`src/remove-tree.ts`) instead of `rmSync(dir, { recursive: true })` wherever cleanup classifies the
  errno: on macOS the recursive call throws ENOTEMPTY for a child it could not remove, hiding the EACCES/EPERM.
- Known limit (`refresh-skills` lock, `takeLock`): a crashed taker's `<lock>.takeover` gate is removed once a full
  timeout old. Two takers that find that gate stale in the same instant can both remove and re-create it, so both may
  replace the lock and both return a token. It needs a crashed gate and a race inside that instant. Not fixed: do not
  treat the lock as a guarantee of exclusion.
- `pnpm format` rewrites bodies, changing `contentHash` and marking enrichment stale: re-graph after.
- Which store and ast.json a write touches follows the project root (`--root`, then `$CLAUDE_PROJECT_DIR`,
  then cwd; see `concept-skills-layer`, Project root). From a session whose cwd is another checkout, pass
  `--root <dir>` instead of changing directory.
- The FTS index is rebuilt wholesale at the end of every `apply`; a half-failed apply leaves a stale index.
- Resolving a deferred concept with `--approve-drift` looks like the fix and isn't: it accepts every
  candidate unreviewed (ticket 045 cites an installing-maestro run reported as 4 inserted, 2 archived with
  enrichment lost). Have a person run `apply <concept>` and answer the prompts.
- `bootstrapStore` (`scribe/bootstrap.ts`) reads `PRAGMA user_version` before `applySchema` writes it and throws
  `NewerStoreError` for a newer store; the store commands open through `openStoreOrExit` (exit 3, store left
  unchanged), while `skills status` (`graphFreshness`) and `refresh-skills` call `assertStoreNotNewer` directly. A version
  check placed after bootstrap would never fire. Guarded by `scribe/schema-version.test.ts`.
- Hook-path code that must not load `node:sqlite` takes the store path from `dbPathFor(cfg)` (`config.ts`), never `resolveDbPath`
  (`scribe/db.ts`, which imports `node:sqlite` directly). `update-run.ts`, `update-staging.ts`,
  `pending-renames.ts`, `read-only-git.ts`, `hook-notice.ts` and `state-ignore.ts` import no store module for this reason; `update-run.ts` reaches
  `skills/report.ts` (`selfStampable`, `conceptsBehindHead`) only through a dynamic `import()` and a type-only import.
- Exit 14 from `refresh-skills --claim-update` means the run was not claimed (lock, unfinished run, or interval). It is not a failure:
  the caller reports the reason it printed and stops.
- The update-run tests (`update-run`, `update-staging`, `update-probes`, `update-recovery`) spawn the built `dist/cli.js`, not the source:
  run `pnpm build` (or `just dist-fresh`) after changing `src/` or they test stale code.
- A Claude Code Bash allow rule matches the command text as the session types it. The skills' quoted
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"` fails a `Bash(node <cli>:*)` rule, so the unattended prompt names the
  one command (`unattendedCommand`: plain `node` when the PATH's `node` is the runner's binary, else its absolute path). A `CLAUDE_PLUGIN_ROOT` in another plugin version folder is a second possible cause, inferred
  and not observed. `update-recovery.test.ts` reproduces the first with a `cliScript` and a plugin root that differ.
- `installStaged` throwing part-way is the one way "To finish" can mislead. A throw reaches `runUpdate`'s catch, which lists every
  in-scope concept as `revise` and every self-stamped one as `reviewed`, even a concept already stamped (e.g. when a step after
  a stamp throws). Compare with `skills status <id>` before any `--reviewed` stamp. The staging-directory removal after a
  complete install is wrapped: a failure there is a note, not a throw.
- `pendingRenamesLines` (`update-run.ts`) wraps `pendingRenamesSection` in both the runner's report and `finishSessionRun`
  (`--finish-update`), so a throw there cannot lose a report or end a session's finish call.
- Tests that spawn the hook (`refresh-skills --hook`) inherit `CLAUDE_CODE_SESSION_ATTENDED` and `CLAUDE_CODE_ENTRYPOINT` from a
  Claude Code session, which changes whether a notice shows. Delete both from the child's env (as `skill-refresh.test.ts` does;
  `update-fixture.ts`'s `cleanEnv` drops them too).
- A run's commit (and the hook's `.ast.json` commit) moves HEAD. A test or caller that compares `last-update` with HEAD must read HEAD before the run.
- A runner killed mid-session leaves `.update-skills.baseline.json` as written before the session: a concept the session declared has no
  entry (its draft's check is skipped), and a SKILL.md edited during the session is compared with its pre-session bytes.
- The update-run tests also include `update-node-command`, `update-command-guardrails`, `update-command-form`, `update-baseline`,
  `update-baseline-session`, `update-commit-baseline`, `update-install-handmerge`, `update-io` and `update-behind-stamp`; several use the `update-fixture.ts` helpers, which run the built `dist/cli.js`, so `pnpm build` first.

## Relationships

`code-graph-search` reads what this writes; `concept-skills-layer` (`skills status`) reads graph
freshness from here; the update runner calls `concept-skills-layer`'s `selfStampable` and `behindOnlyBySubject` (`skills/report.ts`).
