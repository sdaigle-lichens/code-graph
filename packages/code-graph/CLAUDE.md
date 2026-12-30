# packages/code-graph

The published CLI + library (`bin: code-graph` → `dist/cli.js`). Build from the repo root, never
from here.

## Layout notes

- `src/scribe/` writes the store (bootstrap, extract, apply, enrich, delete-concept); `src/query/` reads it;
  `src/skills/` is layer 1 (`code-graph skills *`); `src/eval/harness.ts` runs Layer-A eval and
  `src/eval/store.ts` opens the stripped temp copy it measures (`--store as-is` measures the store untouched).
- `src/scout/` is the refactor scout's $0 half (`code-graph scout`, driven by the `refactor-scout` plugin skill). `primer.ts` and
  `prompt.ts` are ports of the bench's measured text; `bench/refactor.mjs` keeps its own copy (its stored primers are fixed by
  measured commits) and `scout/scout.test.ts` pins the two together, so change them on purpose. The store holds no import
  edges: `run.ts` takes fan-in/out, hubs, cycles and exports from the catalog (ts-morph), concepts and cross relations from the store. `splitScope` packs groups largest first, so the session cap drops the smallest sessions. `proposals.ts` is `scout --proposals [answers-file]`: it makes the sessions' `PROPOSALS:` paths relative to the git root (exit 13 when the input has no `PROPOSALS:` line). The skill writes the sections to the plan's `answers:` file (`scribe-output/scout/answers.md`) with Write, pre-approved by `Edit(scribe-output/scout/**)` in its `allowed-tools`, instead of a heredoc that the Bash pattern did not match; stdin still works without the argument. Known limits: no realpath (a symlinked checkout or macOS `/private/tmp` is kept as given); the `Edit(...)` pattern resolves from the session's directory, so a session not started in the config root still prompts for the write, and no default-mode skill run has confirmed it yet.
- `scripts/e2e-update-run.mjs [checkout] [--sim revised|failed|readonly] [--keep]` is the manual e2e check of the hook's unattended update run (task 078; not in `just test`): it builds a throwaway fixture under `os.tmpdir()`, then runs the real trigger and runner, with real `claude -p` (from a plain terminal) or an injected session (`--sim`); exit 0 only for claude exit 0 and `result: complete`.
- `eval/tasks.json` is the default Layer-A fixture shipped in the npm `files` set — not this
  repo's own gate (that is the root `eval/`).

## Tests

- While iterating, run `just test-changed` (`--list` shows the selection, `--base=<ref>` replaces `main`):
  only the test files related to what differs from `main`, after rebuilding `dist/` and the bundle. A changed
  test file runs; a changed `src/` module runs `<module>.test.ts` and every test file that imports it. Ignored:
  `.claude/`, `docs/` (except `docs/usage.md`) and `CLAUDE.md` files; a version file whose `version` is its only
  change while all three agree; `plugin/scripts/code-graph.cjs` beside such a bump or a `src/` module change.
  It runs the full suite and says why when it cannot tell (any other file outside `src/`, `cli.ts`, a deleted
  module, a module no test imports, a bundle changed by itself, git failing). It is not the gate: tests that
  reach a module only through the spawned CLI are not selected. A new test that reads a file under an ignored
  path needs that path taken off the list in `scripts/test-changed.mjs`.
- **Before reporting a task done, run the full suite once**: `just build`, then `pnpm --filter code-graph test`.
  It takes minutes (`docs/test-timings.md`), so run it in the background where a foreground command has a time
  limit.
- One file or one test: `pnpm --filter code-graph test src/scribe/orphans.test.ts`, with
  `--test-name-pattern=<regex>` to narrow it. `scripts/run-tests.mjs` starts the largest files first and
  shares a V8 compile cache between the spawned CLI processes.
- Files run in parallel, the tests inside a file one after another, so one long file sets the wall time: split
  it (as `update-commit*.test.ts`, shared helpers in `update-commit-fixture.ts`).
- Every spawned `extract` costs about half a second or more (loading ts-morph and the TypeScript libraries).
  A fixture `tsconfig.json` declares `"lib": ["ES2022"]` unless the test is about the default libraries:
  without it the DOM types load too. A project that several tests build the same way goes through `fromSnapshot(key, dir, build)` (`src/fixture-snapshot.ts`): built once per file, then copied.
  `key` names everything `build` depends on, assertions about the behaviour under test stay outside `build`,
  and a `dir` that already holds files is never cached. `buildBehindProject` (`scribe/update-fixture.ts`)
  already does this.
- No fixed sleeps. A test that needs a later timestamp awaits `nextSecond()` (`src/test-clock.ts`).

## Library surface

The `exports` map points at `dist`, not source: relative imports carry explicit `.js` extensions
against `.ts` files. `src/index.ts` re-exports the pure read path and deliberately omits
`loadConfig`, `deleteConcept`, `preflight.ts`, `run.ts` and `search()` (they `process.exit` and
write to stdout, which would crash a host process) and `extract.ts` / `catalog.ts` (the only
`ts-morph` importers). Keep that line when adding an export.

## The plugin bundle

`scripts/build-plugin.mjs` (esbuild, turbo `bundle` task) emits the committed
`plugin/scripts/code-graph.cjs`, which plugin skills run with no `node_modules` beside it.

- `typescript`/`ts-morph` are not bundled: every import goes through `requireFromProject`
  (`project-deps.ts`). Resolution order: (a) plugin-owned deps dir (`$CLAUDE_PLUGIN_DATA/deps/<key>`, then
  `<XDG_CACHE_HOME|~/.cache>/code-graph/deps/<key>`; both searched; `<key>` = `depsKey()`, the pins,
  e.g. `ts-morph@28.0.0`, not the version, so installs survive plugin updates; old `deps/0.3.*`
  folders are never searched and can be deleted; reinstall once after upgrading), populated only by the
  explicit `code-graph deps install` (`deps.ts`, npm, pins `PINNED_DEPS` — ts-morph only, it carries
  its own compiler; keep in step with package.json); (b) the project's own install via
  `createRequire(<project>/package.json)`. Neither → `MissingProjectDependencyError` naming
  `deps install`. Never download inside a graph command. A deps dir is probed with `probeDepsDir`
  (stat, then readdir of `node_modules`) into `present | absent | unreadable | not-visible`: EACCES/EPERM
  on either is `unreadable` (macOS Seatbelt allows stat on a denied dir but EPERMs readdir/open, so stat
  alone is not enough); ENOENT is `absent` outside a sandbox. Under `SANDBOX_RUNTIME=1` (bubblewrap can
  hide a denied home path) an ENOENT is told apart by listing `depsRootDir()` (cache root or plugin-data
  root), then its parent: listable, or denied but visible (Seatbelt: the ENOENT is genuine) = `absent`
  ("run deps install"); neither visible = `not-visible` ("may be absent or hidden", both fixes).
  `unreadable` ("exists but cannot be read", never "run deps install" alone) and `not-visible`
  (`blockedState`) make the error and `deps status` name `sandbox.filesystem.allowRead` and the
  absolute root(s) from `allowReadPaths`.
  `deps install` stays on `~/.cache`: `CLAUDE_PLUGIN_DATA` is unset in the user's shell and Claude Code
  documents no way to locate it from there.
- **No `node:sqlite`** (Node <22.5 or `--no-experimental-sqlite`): `sqlite-guard.ts` is the one catch.
  A commander `preAction` hook in `cli.ts` checks `isBuiltin("node:sqlite")` (`node:module`), without
  loading it, for the top-level commands in `STORE_COMMANDS` and exits `EXIT_NO_SQLITE` (8) with one
  line naming Node >=22.5 and `node --version`.
  Add any new store-opening command to that set; `skills`, `deps`, `extract`, `catalog` stay out.
  Deliberate exception: `refresh-skills` opens the store but stays out, so the Stop hook is a silent
  no-op without `node:sqlite` (`refreshSkipReason` checks `isBuiltin` before any store import). It also
  does its own no-concepts skip instead of `skippedForNoConcepts`.
- `extract`/`apply`/`drift` with no `concepts` in the config exit 0 with a skip message before
  importing anything heavy (`skippedForNoConcepts` in `cli.ts`); keep new concept-iterating commands
  behind it.
- The version is baked in as `__CODE_GRAPH_VERSION__` and `packageRoot()` is null in the bundle —
  read version/package dir through `version.ts`, never `package.json`.
- **Versions stay in lockstep**: `packages/code-graph/package.json`, `plugin/.claude-plugin/plugin.json`
  and `.claude-plugin/marketplace.json` must carry the same version. `scripts/check-versions.mjs`
  enforces it (in `just check` and at the start of the bundle step); bump all three together.
- **`plugin/` stays clean and the gap-file format is pinned.** `scripts/check-plugin-clean.mjs` (in
  `just check`) fails if `plugin/` holds a `CLAUDE.md` or `.claude/`. The skill-gap channel file
  format lives in `plugin/contracts/skill-gaps.{schema,example}.json`; `src/skills/gap-contract.test.ts`
  tests it, so change all three together.
- **Scripts' run-directly check compares realpaths.** `.mjs` scripts (and `bench/strip-concept-skills.mjs`)
  use a local `isEntrypoint` helper (realpath of `argv[1]` vs `import.meta.url`) so a symlinked checkout
  still runs; `scribe/script-symlink.test.ts` covers it. Copy the helper into new scripts.
- **Layer 1 never loads the graph stack.** `skills *` must not load `node:sqlite`, `typescript` or
  `ts-morph`; `cli.ts` imports store/extract/query modules lazily inside each command. Keep new
  graph imports lazy and keep `skills/` free of them.

## Store conventions

- Vertex `_key` = `sha1(concept::filepath::name::type).slice(0,32)`; survives rename via drift
  detection. `status: live | archived` — never hard-delete; apply archives missing vertices.
- Agent fields (`purpose`, `inputs`, `outputs`, `cross_concept_refs`, `document_ref`, `tags`) are
  written only by enrichment and preserved across re-extracts; `agent.stale = true` flags a body
  change.
- Edge dedup `eKey = sha1(from|to|type|line)`. Re-apply replaces all AST edges; agent-authored
  edges (`agent.authored_by != null`) are upserted separately.
- Cross-concept edges are written by `extract` (`makeForeignResolver`): `crosses_concept: true` to the
  owning concept's deterministic vertex key (owner = first in config order, extracting concept and
  docs-only excluded). `apply` keeps the flag; queries hide edges whose far vertex is missing or
  archived. First `extract` after 0.3.27 rewrites each ast.json once.
- `concept.skill` is ingested as a `docs/<concept>::skill` vertex with `documented-by` edges to
  every live vertex in the concept.
- One FTS5 table `search_fts` over `vertices(name, purpose, tags)` + `docs(body_md)`, `porter
  unicode61` — one table because `bm25()` scores only compare within one index. Rebuilt wholesale
  at the end of every `apply`. Stopwords are stripped in JS (`toMatchExpr`, `scribe/rows.ts`).
  The `name` column holds the identifier plus its camelCase/snake words (`nameIndexText`) so
  un-enriched vertices match plain-language queries; changing that needs `code-graph reindex`.
- Search ranking on partly enriched stores: `searchStore` seeds the top 10 plus the best 2 docs (`DOC_SEED_RESERVE`) so a docs-only
  concept is not pushed out by enriched vertices, and multiplies the bm25 of a vertex whose name matches a query
  word by `NAME_HIT_FACTOR` (3; query-time, no reindex, order among name hits unchanged), and by 3 more when a non-type-def's whole name equals a query word
  (`NAME_EQUALS_TOKEN_FACTOR`; blended score only, left out of the `maxBm25` normaliser so other hits keep their order; scores can exceed 1, and no consumer assumes at most 1);
  a non-seed match reached by expansion keeps its boosted score in the blend (ticket 100; reported `bm25` stays 0 and seed-only);
  a doc seed whose concept has no hit gets up to `DOC_CONCEPT_MATCH_CAP` (5) of that concept's own matches when vertex seeds exist (unexpanded, `bm25` 0, boosted score in the blend);
  `just eval` and `just eval-as-is` are both 8/8 (task 4 `apply` on the real store; task 8 catches the ticket 100 expansion score), pinned by
  `query/search-partly-enriched.test.ts`, `query/search-expansion-score.test.ts` and `query/search-doc-concept-matches.test.ts`.
- `search` exits 7 (results still printed) when the top cluster is a weak match or its concept is
  un-enriched: `assessConfidence` in `query/search.ts`, thresholds `LOW_CONFIDENCE_MIN_SCORE` /
  `LOW_CONFIDENCE_MIN_ENRICHED`. Exact name hits and docs-only concepts are exempt. `--json` adds
  `low_confidence` + `low_confidence_reason`.
- `skills` block `{ version, last_update, agents[] }` in `scribe.config.json`: loose `z.record` in
  `config.ts`, validated in `skills/state.ts` from raw JSON (works without `concepts`/`tsconfig`).
  Legacy `.claude/concept-skills.json` is a read-only per-field fallback; the first write seeds
  from it.

## Gotchas

- `bootstrap` is idempotent but never migrates. A schema change = bump `SCHEMA_VERSION`, delete
  `scribe-output/graph.db`, re-run `extract` + `apply`.
- `node:sqlite` binds anonymous `?` only; `?1`/`?2` raise "column index out of range".
- `EDGE_SCAN_ORDER` in `queries.ts` reproduces ArangoDB's reverse edge-index scan. It looks
  arbitrary, but it picks which edge represents a vertex after dedup — changing it changes
  `impact`/`vertex` output.
- The destructured store-action resolution in `extract.ts` (`resolveToVertexKey` →
  `BindingElement`) is load-bearing for impact queries through hooks.
- Docs-only detection (`isDocsOnly`, `extractDocsOnly`) lives in `scribe/ast-output.ts`, not
  `extract.ts`: `cli.ts` checks it before importing `extract.ts`, so a docs-only `extract` never
  loads ts-morph. Keep it that way.
- **Start directory** (`chooseStartDir`, `skills/state.ts`; `resolveStartDir` in `config.ts`): global
  `--root`, then `$CLAUDE_PROJECT_DIR` (read mode: only with a config at or above it), then cwd. `cli.ts`'s
  preAction hook chdirs there, so commands keep reading `process.cwd()`; code that resolves paths before
  that hook (module load) sees the invoking directory instead.
- A concept's SKILL.md resolves via `resolveConceptSkillPath` (`skills/concept-skills.ts`): explicit
  `skill` (returned as declared even if missing), else the marked skill whose id/dir equals the
  concept key, else `skillsDir/<concept>/SKILL.md`.
- `drift --json` / `apply --dry-run --json` `changed` is ast.json vs store: run `extract` first.
  `skills status --json` graph freshness (`scribe/freshness.ts`) is lazy and optional; a bad
  `last-update` sha reports `unknownFreshness`, never throws.
- **Unextracted changes** (`scribe/unextracted.ts`): `extract` records a sha256 per code file
  (`.[cm]?[jt]sx?`) its globs match in `.ast.json` `meta.files` (a scan, not only tsconfig files, so the
  same scan later finds new ones). `skills status` (`concepts[].unextracted`, text `unextracted: N
  changed, N new, N removed file(s)`) and `drift`/`apply --dry-run` (`unextracted` in `--json`) rescan
  and diff; counts are **files**, separate from vertex `changed`. Null/absent for an ast.json from
  before 0.3.17: the first `extract` rewrites each committed ast.json once to add `meta.files`.
  A docs-only `extract` (`extractDocsOnly`) records `meta.files` too (`{}` when no code file matches;
  0.3.71), so `store-fresh` rebuilds a docs-only concept whose globs start matching code and names the new files.
  `meta.files` moves with the source while `extracted_at`/`extractor_version` keep the byte-stability
  rule. The module imports only fs/crypto/minimatch; `skills/unextracted-imports.test.ts` guards that
  the `skills status` import graph never reaches typescript, ts-morph or node:sqlite.
- `.ast.json` is byte-stable across re-extracts of unchanged code: vertices/edges carry no
  `ast.extracted_at` there (optional in the schema); `apply` stamps `ast.extracted_at` into the
  store's JSON column. `meta` (`extractor_version` + `extracted_at`) is kept whole when vertices,
  edges and skill are unchanged, so `meta.extractor_version` = the version that last changed the
  file's content. Per-vertex `ast.extractor_version` is optional in the file (schema unchanged,
  `SCHEMA_VERSION` too): `apply` fills the store's value from `meta`, a legacy per-vertex value wins.
  The first `extract` after 0.3.5 rewrites each committed file once. Guarded by
  `scribe/ast-stability.test.ts`; don't add timestamps or other per-run values to the file.
- Enrichment is merged, not replaced: `enrich merge <concept> <partial>` (`scribe/enrich.ts`)
  upserts by `_key` into `<concept>.enriched.json` (sorted, stable) and stamps `sig_seen` +
  `hash_seen` from ast.json; `enrich targets` lists what needs enriching. `apply` has no `--merge`.
  `enrich targets` is lazy: a never-enriched vertex is `new` only if core, touched since the previous
  apply (`touchedSinceApply`) or `--vertex`-named; the rest count in `core.leftOut` (always
  reported). `apply` stamps `agent.touched_at` (optional in `VertexSchema`, no `SCHEMA_VERSION` bump)
  on un-enriched new/changed vertices or approved renames, never on a concept's first apply. `--all` = old listing,
  `--core` = no-op, `--vertex` narrows to the named vertices (full details), `--summary` = counts +
  core block + one line per target, no edge arrays (compact JSON with `--json`), plus `applied`.
  `enrich targets --summary` with **no concept** (`enrichTargetsRollup`) is the cross-concept roll-up:
  `{ total, neverApplied[], notExtracted[], concepts[{ concept, extracted, applied, total, counts, core }] }`,
  same selection rules, no target lines; `applied` = live vertices or a `docs` row (reporting only,
  `touchedSinceApply` keeps its live-vertex rule). No concept without `--summary` (or with `--vertex`) exits 1.
  Staleness: a changed vertex is fresh only if `hash_seen === contentHash`; entries with no
  `hash_seen` (pre-0.3.6) keep the `sig_seen === signature` rule (`enrichmentIsCurrent`). `gaps`
  counts a vertex as enriched only with a non-stale purpose.
- Enrichment runs on demand only (a person asks, or an `enrich only:` gap); no update run enriches.
- **Orphaned enriched entries** (key not in ast.json; `orphanKeys`/`planOrphans`/`planOrphansInStore`/
  `applyRemap`/`orphanSummary`/`enrichPrune` in `scribe/enrich.ts`): `apply` identifies an orphan from its
  store record (live or archived, by `_key`) and remaps it onto the one unclaimed vertex of the same type
  with the same name (narrowed by contentHash), else the same contentHash; two orphans wanting one vertex
  are ambiguous; a key the store never saw is unmatched. Remaps are persisted (`writeEnrichedDoc`, same
  layout as `enrich merge`) except under `--dry-run`. The rest is one stderr `note:` line, never one
  warning per entry. Only `enrich prune <concept> [--yes]` deletes (dry run default). No file-format or
  exit-code change; `enrich targets` shows `orphans` only when > 0, `apply --dry-run --json` likewise.
- A concept's **core** (`scribe/core.ts`, pure `coreVertices(vertices, edges, skillBody)`) = vertices
  named in the SKILL.md (whole identifier, name 3+ chars) ∪ in-concept hubs (3+ inbound
  `calls`/`mounts` from the same concept). Shared by `enrich targets` (only "new" is
  filtered; changed/stale/named always listed; JSON has `targets[].core` and top-level
  `core {size, leftOut, thin, message?}`) and `gaps` (`fetchConceptCounts(db, {core: true})` reads
  the SKILL.md from the `docs` row and `calls`/`mounts` edges). `gaps` ratio is over the core when
  non-empty, else all live vertices. Thin core (`isThinCore`: 50+ live, <5 core) is reported in
  `GapReport.thinCores` and `enrich targets`, routing to `update-single-concept-skill`.
  Thresholds are constants in `core.ts`; no schema change.
- `search --json` honours `--max-tokens` (default 3000) via `budgetSearchJson` in `query/search.ts`:
  adds `truncated`/`dropped` (incl. `dropped.gaps`) only when trimming and bounds the whole payload:
  `gaps` is the compact `CompactGaps` (`query/gaps.ts`, one line per gapped concept, never listed
  twice) and is cut before any hit (relevant concepts, then counts). `strength` is always kept; the
  floor is the empty skeleton (~150 tokens), and the best hit may be dropped as a last resort.
  `search` stamps `meta.fts_format` (`FTS_FORMAT`, `scribe/bootstrap.ts`) in `rebuildSearchIndex` and
  reindexes once via `ensureSearchIndexFormat` when it is missing or older (no `SCHEMA_VERSION` bump);
  bump `FTS_FORMAT` whenever the indexed text changes. `skills status --summary` is the compact form
  (`summarizeStatus`, `skills/report.ts`). `concept|impact|cross|vertex|file --json`
  (`query/run.ts`) still bypass `--max-tokens`. See the `code-graph-search` skill.
- **Errors in `extract`/`ast-output`/`apply`** go through one helper, `reportAndThrow` (`concept-batch.ts`:
  print to stderr, throw `ReportedError`, never `process.exit`). `extract` on a code concept whose globs
  match no source file is that kind of error, naming the concept and its globs, and writes no `.ast.json`
  (an empty one would make `apply` archive the concept). `extract.ts` caches one ts-morph `Project` per
  tsconfig for the process life; long-lived callers use `clearProjectCache()`.
- `refresh-skills` uses `isConceptApplied` (`scribe/enrich.ts`, shared with drift, apply and the enrich
  roll-up). Its lock is owner-checked: `takeLock` returns a token, takes a stale lock over by atomic
  rename; `releaseLock` removes only its own. The lock file is JSON `{ token, kind, concepts, startedAt, pid }`
  (`parseLock`; a bare pre-0.3.62 token is still read); every held-lock message names that holder (`lockHeldReason`). `EXIT_RENAMES_DEFERRED` lives in `scribe/exit-codes.ts`
  so `apply.ts` never imports `skill-refresh.ts`.
- **The hook's message has one layout**, `renderHookMessage` (`scribe/hook-message.ts`): each module returns `HookItem`s
  (section, text, optional command), never its own `code-graph: ...` line. Plain words, one sentence per item, the exact
  command on anything the person must do.
- **The hook skips a deferred refresh and keeps its time (task 099, 0.3.68).** A deferred apply writes nothing, so the stored
  SKILL.md hash never catches up; `refreshSkills(..., "hook refresh")` therefore records each concept it ends deferred in
  `.refresh-skills.deferred.json` (`scribe/refresh-memo.ts`, `REFRESH_MEMO_FILE` in both state-ignore pattern lists) with
  two fingerprints: `inputs` (SKILL.md hash, the concept's config entry, the code-graph version, and `scanConceptFiles` over its
  globs, so added and removed files count) taken before the work, and `stored` (doc row, vertex rows, `.ast.json` bytes) after it.
  While both match, the hook runs neither `extract` nor `apply` and reports the concept deferred again (`reused: true`), so
  `gateRenameNotice` still asks once per HEAD, also at a new HEAD. No ts-morph and no extract is loaded to check. Only the hook reads
  or writes the memo; a manual `refresh-skills` and `apply` always work, and an entry for a concept that is no longer changed is
  dropped. A missing, corrupt or unwritable memo means the refresh runs. A failed concept is not recorded as deferred: it is retried at later stops.
  The hook also takes a `RefreshBudget` (`HOOK_BUDGET_MS` from the process start, less `HOOK_REFRESH_RESERVE_MS` for the commit step):
  no child starts with under `minStartMs` left, each child runs under a `SIGKILL` timeout of what is left, and a stopped or unstarted
  concept is an `unfinished` outcome. A concept that failed or ran out of time goes last at later stops, the longest waiting first (`slow` in the memo, a queue), so one
  that uses up the time at every stop cannot keep the others from being refreshed. `writeFileAtomic` (`scribe/atomic-write.ts`) writes `.ast.json` and
  `.enriched.json` so a killed child leaves the old file or the whole new one; the store write is one transaction. The lock is released in a `finally`.
- **`.ast.json` paths** go through `astReadPath` / `astWritePath` (`scribe/ast-path.ts`), never `join(scribe-output, ...)`.
  During an unattended session they point into `scribe-output/update-staging/.ast/` (`CODE_GRAPH_AST_STAGING_DIR`), so a
  session's extract does not touch the checkout's file.
- **The hook's `.ast.json` commit** (`commitRefresh`, `scribe/update-commit.ts`) runs inside `refresh-skills --hook`, under
  the refresh lock and before the update trigger; a change to its ordering or lock must keep that.
- **An update run commits by name only**: `commitRun` (complete or incomplete) takes the finished concepts' files plus the `sub-concepts/`
  files the runner installed for them (`extraFiles`); any other `sub-concepts/` file stays out and is named in the report. `scribe.config.json`
  goes in only when `declarationOwnership` (`update-staging.ts`) says every difference is a finished concept's.
- **Session output and intervals**: `scribe/claude-output.ts` parses `claude -p --output-format json` (no imports) for the report's text and usage
  line (tokens, cost, models; a missing figure is "unavailable", never a failure). `scribe/staged-skill.ts` reads a staged set (`readSubFiles`).
  Minimum interval: 240 min for a hook-started run (`DEFAULT_UPDATE_INTERVAL_MINUTES`), 60 for `--claim-update` (`DEFAULT_CLAIM_INTERVAL_MINUTES`).
- **Stamp lookup by directory**: `skills stamp` / `skills cleaned` find an existing stamp by id, directory name or SKILL.md path (`findMarkedSkill`, `skills/commands.ts`).
- **Unattended skill cleanup** (`scribe/update-cleanup.ts`; limits and size rules in `skills/skill-size.ts`): one skill per run, on
  a copy in `scribe-output/cleanup-staging/`, own commit (`CLEANUP_SUBJECT`, which `conceptsBehindHead` ignores). `cleanupStep`
  (`update-run.ts`) serves both callers: `runUpdate` after its own commit, and `runCleanupOnly` (`cleanup-run.ts`) when nothing is
  behind. A failure restores every byte and goes in `.update-skills.cleanup.json` for 24 h; without that record a refused draft would
  be paid for again every interval. `skills stamp` must keep the `cleaned-size` keys. Tests: `scribe/update-cleanup.test.ts`.
- **Behind count**: a commit that makes a real update (more than the stamp lines) of the concept's SKILL.md or one of its
  `sub-concepts/*.md` is not counted (`conceptWindow`, `skills/report.ts`). Every consumer reads that one count; do not count commits again elsewhere.
- Edits to `extract.ts` change `contentHash`; drift shows "changed" until `apply` runs.
- A repo-level `skills stamp` without `--bump` **refuses** (exit 1, nothing written) when a
  version exists (config or legacy file); `--bump initial` resets to 1.0 on purpose. Always pass `--bump`.
- `skills stamp` exits **9** (`EXIT_STAMP_NOT_WRITTEN`) when the SKILL.md write hits EROFS/EPERM/EACCES
  (`isWriteBlocked`): `planStamp` computes the result, the CLI prints the lines to apply by hand.
  `--print` forces that path with exit 0.
- `skills stamp` exits **16** (`EXIT_STAMP_NO_COMMIT`, `stampCommit`) before any write, in every form, when no commit
  resolves: no `--sha` and HEAD unreadable, or a `--sha` that is not hex and not a commit (`isCommitSha`). Refs like `HEAD~1` are refused.
- `skills check` reports `badStamps` (`stampProblem`: `empty` or `unresolvable`; repo-level record as `concept: null`); any entry makes `ok` false.
- `skills stamp <skill>` **warns, never refuses** on a blind stamp (`blindStampWarning`, `skills/report.ts`):
  mapped files changed since the previous `last-update`, SKILL.md and `sub-concepts/*.md` unchanged in the window and in
  the working tree (staged or not). Stderr + `warning` in the JSON; `--reviewed` suppresses; exit 9 is unaffected.
  `skills status <skill>` lists changed files with commit counts (`filesChangedCounts`) and unchanged ones.
