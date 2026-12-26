---
name: update-concept-skills
description: "Reconciles the concept-skill list with what changed since its last update (added, removed and outdated concepts), then refreshes the graph and re-enriches revised concepts. Use after a feature lands, when an agent is added or removed, to fold in a code-change report, or when the concept list is stale."
---

# Update Concept Skills

The list already exists; this skill keeps it true. It is the shallow, wide pass — it reconciles the
whole list against what changed. `update-single-concept-skill` is the deep, narrow one. A
**code-change report** in `$ARGUMENTS` makes it much cheaper.

Every command is `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" …` (written `cg`; when
`$ARGUMENTS` names `command:`, `cg` is that command instead, see "Unattended mode"). Run each
`stamp`, `extract`, `apply` alone in its own Bash call, and use their **batch forms**: one call
names every concept (`cg extract a b c`, `cg skills stamp a b c --bump minor`), not one call per
concept. A batch goes on past a failing concept and exits non-zero at the end, naming the failures.

## User's intention

$ARGUMENTS

(If that reads as an empty or literal placeholder, nothing was passed — derive the changes yourself.)

**If it carries an approved list of concepts to add or delete**, a previous run proposed one and the
caller settled it. Step 5 is done: apply it in step 6 without re-proposing, and say you resumed.

## Which mode you are in

| Signal | Mode | What changes |
| --- | --- | --- |
| `$ARGUMENTS` carries a report of code changes | **Report-driven** | Trust the report for *what* changed; use `status`/`drift` only to check it missed no concept. |
| An agent was added or removed | **Agent-scoped** | Only `agents/` subdirectories and the `agents` list are in scope. Skip step 4.1–4.3. |
| Neither | **Full** | Derive the changes from the reports in step 3. |

Any of those can also run **unattended**: `$ARGUMENTS` says `unattended` (the code-graph Stop hook's
background run says so), or you have no `AskUserQuestion` (a subagent, such as the Maestro scribe).
Read the next section first in that case.

## Unattended mode

Nobody answers questions in this mode, and nobody relays a proposal to a main session: the run goes to
the end and reports. Only **step 1's NO LIST stop** remains. Installing the plugin and writing the first
concept list (`create-concept-skills`) always ask the user; this mode never creates a first list.

- **The command (the hook's run).** When `$ARGUMENTS` names `command: <node> <script>`, that text is
  `cg` for the whole run: type it exactly as written, then the arguments, one command per Bash call.
  `<node>` is the plain word `node` when the `node` on `PATH` is the runner's own binary, else that
  binary's absolute path; keep whichever the prompt gives, even when a hook or a rule suggests another.
  It replaces the `${CLAUDE_PLUGIN_ROOT}` form here, in every skill and file this run loads (scribe,
  `enrichment.md`, `cleanup-skill`) and in each subagent's prompt. Type no other form: the quoted
  `node "${CLAUDE_PLUGIN_ROOT}/…"` form fails the run's allow rule (and the variable may also point at
  another plugin version), as does a shell variable, a `cd` or a pipe. Step 1: if the list did not
  load, run `cg skills list` yourself. A denied `cg` call means the text differs from `command:`: retype
  it, and if it is still denied report the exact line under `incomplete:`.
- **Claim the run first** so a session and the hook never do the same work twice. They share the
  refresh-skills lock and a minimum interval between runs (60 minutes by default):

  ```bash
  cg refresh-skills --claim-update --concepts <concept>,<concept>
  ```

  Exit 14 = not claimed (another update is running, holds the lock, or started within the interval):
  stop and report the reason it printed. After the report, run `cg refresh-skills --finish-update`.
  **Exception, the hook's run:** when `$ARGUMENTS` names `claimed: by the runner`, the runner
  already holds the claim and the lock (a claim would exit 14). Run neither `--claim-update` nor
  `--finish-update`, and do not check an environment variable or the state file to decide. Without that
  line (a session-started run, such as the Maestro scribe), claim and finish as above.
- **Scope**: the concepts you were given (the hook passes the ones behind HEAD; the scribe passes the
  ones its task touched). Do not widen it to the whole list; the Stop hook catches the rest.
- **What starts the hook's run**: a concept behind HEAD at a stop (at most one run per interval). While
  another worktree's branch is unmerged the hook is paused and starts none. A session's own run is not
  paused.
- **Step 5 is not a stop.** Revisions, additions and removals are applied in step 6 without asking:
  - **Add** a concept for a directory of core code that no glob covers (a new top-level directory under
    a source root, not a single stray file): new `concepts.<key>` with `globs` and `skill`, a lean
    SKILL.md, `--bump initial`, and the first-time graph build of step 6 (no enrichment).
  - **Remove** a concept only when its globs match no file at all now **and** git shows its files were
    deleted, not moved: `cg delete-concept <name> --yes --keep-enriched` (the enrichment is moved to
    `scribe-output/deleted/`, never deleted).
  - **Moved files** (`cg git diff --name-status -M <lastUpdate>..HEAD` shows `R` lines out of a concept's
    globs) are a **glob revision** of that concept, never a remove plus an add: the files keep their
    concept, so `apply` re-keys their enrichment.
  - The `agents` list (step 4.5) stays a proposal: write it in the report, do not run `agents-set`.
- **Renames**: run `cg apply <concept>... --approve-unambiguous-renames`, never `--approve-drift`. A
  rename with exactly one candidate on each side is applied and its enriched entries are re-keyed. An
  ambiguous candidate does not block its concept: `apply` still applies the concept (exit 0), leaves
  that rename unapplied, keeps its enriched entry in `scribe-output/<concept>.enriched.json` as an
  orphan and prints `Not applied: N ambiguous rename candidate(s)` with one `ambiguous:` line each. It
  also records them in `scribe-output/ambiguous-renames.json`, and every update report lists them until a
  person settles each with `enrich prune <concept>` (the hook run's report prints the full command) or a
  re-enrich. Copy the lines into the
  report under "ambiguous renames left for a person"; settle none of them yourself.
- **Staging (the hook's run).** When `$ARGUMENTS` names `staging: <dir>`, a headless session cannot
  write under the project's `.claude/` (the sandbox and Claude Code's own protection refuse it, whatever
  the permission mode). So never Edit or Write a concept's SKILL.md there and never run `skills stamp`
  (per skill or repo-level). Write each revised or created SKILL.md **in full** to
  `<dir>/<concept>/SKILL.md`. Then, as the last step before the report, write `<dir>/manifest.json`:
  `{"concepts":[{"id":"<concept>","action":"revised|created|stamp-only|untouched|failed","reason":"..."}]}`,
  one entry per concept in scope and per concept added (`stamp-only` = reviewed, prose still holds;
  `failed` = you could not produce it). The runner stamps each `stamp-only` concept too, then re-extracts
  and applies every concept it stamped before it commits, so its `.ast.json` matches the stamped SKILL.md.
  Your `extract` and `apply` write and read `<dir>/.ast/<concept>.ast.json` (the checkout's file stays as
  committed; the runner extracts the concepts it installs). A concept you removed from `scribe.config.json`
  (with `delete-concept`) gets an `untouched` entry with the reason `removed`: in an incomplete run, without
  it the removal stays uncommitted.
  Everything else runs as usual: `scribe.config.json`, extract, apply, enrichment. Enrichment partials go to `<dir>/partials/<concept>.partial.<n>.json` instead of
  `$TMPDIR` (give that path as `outPath` to any enrichment subagent too): the session cannot read its
  environment, and a path outside the project would need a permission prompt. Use only the tools and
  commands this skill names (`cg …`, read-only `git status|rev-parse|rev-list|ls-files`, Read, Glob,
  Grep); anything else is denied. Read history with `cg git diff|log|show <args>`: the plain
  forms are denied directly (their `--output` writes a file, which `cg git` refuses). Edit and Write work only under `<dir>/` and on
  `scribe.config.json`: an edit to any other file is denied, so never retry one; write it to staging or
  report it. After the session the runner installs the files, stamps them, re-applies their
  docs, and advances the repo-level record only when every entry succeeded. A missing manifest makes
  the run incomplete, and its report ends with a "To finish" section for each concept left undone. The
  runner already stamped, without you, any concept whose SKILL.md moved with its code (every commit since its
  last update that touched its files also made a real update of its SKILL.md); those are left out of your
  concept scope. Its check covers the concepts you were given, or those behind HEAD when none were given. The runner never installs a draft over a
  SKILL.md edited while you ran: that concept is left to finish (the draft is kept). One it holds no record
  for is installed, and the report says its stale-draft check was skipped.
  If `claude` is not logged in the runner ends the run as a skip (report `result: SKIPPED`), never an
  incomplete run: nothing is installed, stamped or committed, and the hook says so once per HEAD. You will
  never see this case yourself (no session did any work); a skipped run needs no "To finish".
- **Finishing an earlier incomplete run** (a normal session, never the hook's run). Install a staged
  draft with `cg refresh-skills --install-staged <concept>`, only when the draft is complete, then run the
  stamp, `extract` and `apply` it names. Exit 9 = the write was refused (the sandbox protects
  `.claude/skills`) and nothing was written: Read the staged file it names and Write its whole content,
  unchanged, to the target it names (Read the target first), then run the same commands. Do not replay the
  differences with Edit. `--print` shows the paths and commands without writing. Exit 1 with `changed since
  the draft ... was staged` (also under `--print`) = the SKILL.md moved on after the draft: do not Write the
  staged file over it; carry over by hand only what it still lacks, then run the stamp, `extract` and
  `apply` that message names (do not retry `--install-staged`: it refuses again). A `stale-draft check skipped` line = nothing
  could be compared: before installing, check yourself that the SKILL.md did not move on after the draft.
- **Never advance the record over a failure.** When any in-scope concept's revision or stamp was not
  written (a blocked edit, a stamp exit 9 you could not apply, a failed command), stamp nothing for that
  concept, skip the repo-level `cg skills stamp --bump minor`, and start the report with
  `incomplete:` naming each one and why. The concept stays visibly behind, and the next run retries it.
- **Never orphan an enrichment entry.** `apply` prints a `note:` line for entries it could not remap:
  copy it into the report. Never run `enrich prune`, and never delete a `scribe-output/*.enriched.json`.
- **Never commit.** No `git add`, no `git commit`. In the hook's run (`claimed: by the runner`) the
  runner commits, after you end, the files of the concepts it finished, also when the run is incomplete,
  and nothing of a concept it did not finish; it commits nothing when a file of a finished concept (a
  `.ast.json` aside) was uncommitted before the run, and leaves `scribe.config.json` uncommitted when a
  change in it belongs to no finished concept. Otherwise, and in a session's own run, the user reviews the
  working-tree diff. A command in a report that untracks state files is the user's: never run it.
- Enrichment sizing (step 6) does not ask: incremental concepts only, within the 20-target cap; list
  first-time builds and the rest under "left to enrich".
- **Known limit**: the quality of a concept-list reconcile run by Haiku (the scribe subagent's model) is
  unmeasured. Scoping each run to the touched concepts keeps it small, and the Stop hook's run catches
  what a scoped run left behind; review the run's commit or the working-tree diff.

## Workflow

Create a task per step with `TaskCreate`, wired with `TaskUpdate addBlockedBy`.

### 1. Confirm a list exists

```bash
cg skills state
```

Run the `load-concept-skills` skill for the list. **NO LIST** → stop; tell the user to run
`create-concept-skills`. A list that exists but whose `state` is `{"present": false}` is real, just
unrecorded: carry on, step 6 records it.

### 2. Find the freshness picture

```bash
cg skills status --summary
cg skills check --json
```

`status --summary` (compact, about 2 KB for 16 concepts; the full `--json` is 30+ KB, read it only
for one concept's file list) gives per concept `id`, `v` (version), `at` (last-update), `commits`
and `files` since (over the concept's globs) and a `graph` count block; `list` carries the
repo-level window. `commits: null` means the window could not be counted (unstamped, unknown
commit, not a git repo): treat that skill as stale. `check` lists concepts with no
SKILL.md, path mismatches, unmarked skills, docs-only skills, `badStamps` (a `last-update` that is empty or names no commit; reported as `ok: false`) and `longDescriptions` (a concept skill's description over 300 characters, also that of a declared SKILL.md with no version marker, under its concept key; `ok` stays true, step 4.3 rewrites it) and `oversized` (a concept skill due for a cleanup; `ok` stays true. In a normal run, offer the user `cleanup-skill` for it; in unattended mode leave it, the Stop hook cleans one skill per run). **Each skill is diffed from its own
`lastUpdate`**, not the repo's — a skill deepened by `update-single-concept-skill` is ahead, and
re-doing it wastes the pass. A concept with `commits: 0` is untouched; skip it. A commit that made a real
update of the concept's own SKILL.md (beyond its `metadata.version` and `metadata.last-update` lines) is not
counted, so `commits` and `files` leave it out; `skills status <skill>` shows its files as `covered`.

`status` also carries `unextracted: { changed, new, removed, files[] }` per concept: source files
under its globs that were edited, added or removed since the last `extract` (file counts, not
vertices; absent until the concept's `.ast.json` records `meta.files`, i.e. after one `extract` on
0.3.17+). Any non-zero count means the graph is behind the source: that concept goes through
`extract` + `apply` in step 3 and step 6 even when its vertex-level `graph.changed` reads 0.

`--summary` carries it as `unextracted: { changed, new, removed }` (counts only, no `files[]`).

This works with **no tsconfig and no graph**: `status` is a git-diff window over the globs (the
whole repo when a concept declares none), and is the whole staleness signal in such a repo.

### 3. Read what moved

For each concept with `commits > 0` or a non-zero `unextracted` count:

1. **Documentation first** — `README.md`, `CLAUDE.md`, `AGENTS.md`, `docs/`. A reframed concept shows
   up here in the author's words.
2. **The graph's drift report**, when the concept is built (a store exists and `tsconfig` is set),
   for all those concepts in one batch:

   ```bash
   cg extract <concept>... && cg drift <concept>... --json
   ```

   With several concepts the output is one `{ concepts: [...], failed: [{ concept, error }] }` object;
   each entry is `{ concept, new[], changed[], stale[], missing[], renameCandidates[], doc: { bodyHashChanged }, unextracted }`
   (one concept alone prints that entry by itself). A concept that was **never applied** reads
   `{ concept, neverApplied: true, vertices }` instead: nothing to compare, so treat it as a graph to
   build in step 6, not as drift.
   (`drift` compares the `.ast.json` just written with the store; run `extract` first, as above, or its
   vertex lists miss unextracted edits. `unextracted` then reads zero.)
   `new`/`missing` are vertices added or gone — a concept gaining a whole directory or losing one is
   a candidate to **add or delete**; `changed`/`stale` are where the SKILL.md's claims may now be
   wrong (`stale` = prose enriched against an older body); `renameCandidates` are moves, not
   delete+add — revise file maps rather than treating them as new code; `doc.bodyHashChanged` says
   the SKILL.md itself was edited since the last `apply`.
3. **Without a graph** (no tsconfig, or the concept was never extracted): skip `drift`, and read the
   window instead — `cg git diff --stat <lastUpdate>..HEAD -- <globs>` and the file list from
   `cg skills status --json` (full form; read it for that concept only). For a large diff, **with the
   Agent tool**, delegate to a subagent and ask only *which concepts are implicated*. **Without it**
   (a subagent), do it inline and scoped: only the concepts in scope, `cg git diff --stat` first, then read
   the diff of **up to 20** files, most-committed first (`cg skills status <concept-id>` gives the
   counts). List the files left unread in the report; never skip the inline part because the diff is
   long.

### 4. Decide what changes

Before deciding edit or stamp-only for a skill, run `cg skills status <concept-id>` and show its file list
(changed files with commit counts). A **stamp-only** needs you to read the SKILL.md sections covering those
files, and a one-line reason per stamp-only in this run's report (which files, why the prose still holds).

Work through all five, in order, writing the answer to each even when "nothing":

1. **Concepts to add** — core code belonging to no existing skill (`new[]` with no home; files from
   `cg catalog --json` covered by no glob; or a code-change report naming one).
2. **Concepts to delete** — a skill whose subject is gone. A concept that merely shrank is revised.
3. **Skills to revise** — the `SKILL.md`, a `sub-concepts/*.md`, or both. Most changes land here.
   Every concept in scope that `check` lists under `longDescriptions` is one of them, also with
   `commits: 0` (rewrite it as step 6 says).
4. **`agents/` notes to revise** — only for agents in `cg skills agents`. A removed agent loses its
   notes; an added agent gets none from this skill.
5. **The `agents` list itself** — compare `cg skills agents` with `cg skills agents-discover`. A
   project agent the list lacks is a proposed addition; a listed agent that no longer exists, a
   removal. Both go into step 5's proposal; apply only after the user agrees, with
   `cg skills agents-set <name>...` (it replaces the whole list).

### 5. Confirm additions and deletions

**Only additions and deletions** — revisions to existing skills need no asking. If step 4 found none,
go straight to step 6. A deletion needs the user because a skill may hold hard-won notes that outlive
the code.

**With `AskUserQuestion`** (main session): ask with real labelled options, as in `create-concept-skills`
step 5.

**Unattended** (no `AskUserQuestion`, or `unattended` in `$ARGUMENTS`): no stop and no proposal; apply
the additions and removals under the rules of "Unattended mode" above, which are the only judgement
this skill allows itself. Outside that mode, never create or delete a concept skill on your own
judgement.

### 6. Write, stamp, refresh the graph

Apply the changes. This pass reconciles, it does not expand: keep each file as lean and short as
possible without losing what an agent needs, since every agent and subagent that loads it pays for its
text again — cut narrative and history, what the code, a file name or a plain grep already shows, and
examples that add no rule (keep exact commands and trap examples). A skill needing
more says so in the report and is left for `update-single-concept-skill`. Declare a new concept in
`scribe.config.json` (`concepts.<key>.globs` and `skill`) preserving every other key; remove a
deleted one with `cg delete-concept <name> --yes --keep-enriched` (when a graph exists; it also removes
the concept from `scribe.config.json`), which moves its enrichment to `scribe-output/deleted/` instead
of deleting it.

**Descriptions, in every mode.** A concept skill's frontmatter `description` is as short as possible
while it keeps one sentence on what the concept covers and its "Use when..." trigger words (main
modules, user-facing feature), never over **300 characters**. Write each new one so, and rewrite each
in-scope one over 300 (keep the trigger words). Move dropped detail into the body when the body does not already say it; do not delete
it. Such a rewrite is a revision like any other (a minor bump; with `staging:`, the full SKILL.md in
staging and `revised` in the manifest).

Unattended, every `apply` in this step is `cg apply <concept>... --approve-unambiguous-renames` (see
"Unattended mode"); it applies every concept, and its ambiguous renames go into the report.

**Before stamping, warn the user** when any skill to stamp lives under the project's own
`.claude/skills`: the sandbox often blocks writes there, so those stamps may come back unwritten
(exit 9) with lines to set by hand, and you will offer to apply them with Edit.

Every skill you touched — **a minor bump**, all in one call:

```bash
cg skills stamp <concept-id>... --bump minor
```

A skill created this run gets `--bump initial` (a separate call, since `--bump` covers the whole
batch). Every target is resolved first: an unknown skill or a marked one with no `--bump` exits 1 with
nothing stamped. A blocked write does not stop the others; the output lists the stamped skills, then
under `N stamp(s) computed, not written; apply these lines by hand with Edit:` each blocked SKILL.md
with its lines, and exits 9. Offer to apply them all with Edit (`--json`: `{ stamped[], blocked[{ path,
heading, lines }], failed[] }`). A skill you did not touch is **not** stamped: its
`last-update` states when it was last checked against code, and moving it forward for free makes a
stale skill invisible. Then the repo-level record, but only once every skill you meant to revise is
written and stamped (a revision or stamp still missing means no repo-level stamp; say so in the
report). It is always minor, even when concepts were added or deleted (a major is a wholesale
re-derivation, `create-concept-skills`' job). With `staging:` in `$ARGUMENTS` (see "Unattended mode")
skip both stamps: the runner does them.

```bash
cg skills stamp --bump minor
```

Stamping without editing the SKILL.md prints a blind-stamp warning naming the changed files (still exit 0).
Pass `--reviewed` only after the comparison above, never by default. Edit the skill first when the warning is right.

Exit 9 means the sandbox blocked a SKILL.md write: per blocked skill the output says `set exactly these
lines in its metadata block:` (or, for an unmarked skill, `replace the metadata block (or add it to the
frontmatter) with exactly:`) and the lines. Apply them with Edit, then re-run `cg skills status`. If that
Edit is refused too (for example auto mode in a worker session), do not retry it or find another route: put the
printed lines in your report as "stamp left for the lander", skip the repo-level stamp (see "Never advance the record
over a failure"), and leave that concept's `extract` and `apply` until the stamp is written.

Never call a bare `skills stamp` without `--bump`: at repo level it refuses (exit 1) over an
existing version; `--bump initial` would reset it to 1.0. Pass `--sha <session-start-commit>` if the session committed since it started.

**Then the graph** (skip entirely with no tsconfig / no `concepts`). First note which concepts have
never been applied — `apply` would flip them to applied, so read this **before** any `apply`:

```bash
cg enrich targets --summary --json
```

With no concept it rolls every concept up in one call: `{ total, neverApplied[], notExtracted[],
concepts[{ concept, extracted, applied, total, counts, core }] }`. Keep `neverApplied`. A
never-applied concept is a **first-time build**, not an incremental update: give it
`create-concept-skills`' graph build (its step 8: `extract` + `apply`, **no enrichment**) and leave its
enrichment to a later `scribe` pass after `update-single-concept-skill` deepens its skill. Do not run
`create-concept-skills` itself: it stops when a list exists.

Then run `extract` + `apply` for every concept whose skill you revised, every concept with a non-zero
`unextracted` count (even when its skill text needs no change), and every never-applied concept:

```bash
cg extract <concept>...
cg apply <concept>...
```

All named in one call each (`--all` when every concept needs it).

**Size the enrichment before any fan-out.** Re-run `cg enrich targets --summary --json` (after the
applies, so the counts are current) and report: the total, each concept's `total`, and the
never-applied concepts from the first call, called first-time builds. Print each first-time build with
its `core.leftOut` beside it (from that concept's `concepts[]` entry in the re-run), e.g.
`first-time build: <concept> — total T, core.leftOut L`. A first-time build's `total` is its core only,
and a total of 0 can still hide its real size: a never-applied concept whose SKILL.md names no vertices
shows total 0 while `core.leftOut` holds what a full first pass would add. Never read a 0 total as
nothing to do. Then ask whether to go ahead (unattended: do not ask, take the subagent path) —
**with `AskUserQuestion`**: enrich the incremental concepts only, leaving first-time builds for later
(recommended); include the first-time builds too; or stop after the graph refresh. Nothing is
enriched before the answer. **Without it** (subagent): enrich only the incremental concepts, within
the 20-target cap below, and list the first-time builds and the total in the report.

Then enrich each concept going ahead, **incrementally by default**
(the procedure lives in the `scribe` skill, "Incremental path"):

1. Decide with `cg enrich targets <concept> --summary --json`: it lists what needs enriching,
   lazily by default: changed and stale vertices, plus never-enriched ones that are core or that
   this run's `extract` → `apply` saw as new, changed or renamed. Never-enriched, untouched,
   non-core vertices are not listed; `core.leftOut` counts them. Nothing listed: stop for this
   concept. `core.size`, `core.leftOut`, `core.thin` and `core.message` say how much was left out
   and whether the core is thin. A thin core goes to `update-single-concept-skill` to deepen the
   skill (run it from the main session; from a subagent, report it with `core.message`, do not run
   it). Each batch reads full details (signature, edges without a reason) for its own targets only:
   `cg enrich targets <concept> --json --vertex <key>...`.
2. **Main session (Agent tool):** fan the targets out in small batches to **Haiku** subagents,
   launched by you. Each returns a partial enrichment file.
   **Subagent (no Agent tool):** enrich **up to 20** targets yourself (purpose, tags, edge reason,
   same partial format), in this order: changed and stale, then vertices the SKILL.md names, then
   hubs, then the rest. List the remainder under "left to enrich" in the final report (names,
   filepaths, reasons) for a main session to fan out; they keep `agent.touched_at`, so they stay
   targets on the next run. Never skip the inline part because the list is long.
3. `cg enrich merge <concept> <partial>` for each, spot-check a few descriptions against the code
   (re-ask or drop bad ones), then `cg apply <concept>` to ingest.

A concept whose SKILL.md you **revised** is the exception: its tags and invariants feed every
description, so re-enrich the **whole concept** (the scribe skill's "Whole-concept path"): the
vertices already enriched plus the core, not every vertex; never-enriched non-core vertices stay
lazy. Then merge and apply the same way. `--all` is only for a full pass the user explicitly asks
for. Concepts with only code drift and no skill revision never need that.
With no tsconfig this whole step is skipped.

## Report

Four counts — added, deleted, revised, untouched — and the concept ids behind each; which concepts
were re-extracted and re-enriched (or that the graph step was skipped for lack of a tsconfig); the
enrichment total sized before the fan-out and the user's answer; the first-time builds (never-applied
concepts given the graph build, enrichment left for later); any
skill that needs a deep pass (including any thin core); the "left to enrich" list when a subagent
had more than 20 targets; "core grew from N to M with this run's skill edit" when a SKILL.md revised
in this run grew a concept's core (`core.size` before and after the edit); and what the repo-level
version moved to.

Unattended, add: the concepts in scope and whether the run was claimed (or why not); the concepts
added and removed with the reason for each (and where `--keep-enriched` moved the enrichment); "ambiguous
renames left for a person" (each `ambiguous:` line, with `enrich prune <concept>` or a re-enrich to
settle it; `--finish-update` prints every unsettled one, from this run or an earlier one); every `note:`
line about enrichment entries `apply` could not remap; the files the inline large-diff read left
unread; the proposed `agents` list changes; and one closing line. In the hook's run:
"the runner commits the files of the concepts it finished; its report names the commit or why not". In a session's
own run: "changes left uncommitted; review the working-tree diff".
