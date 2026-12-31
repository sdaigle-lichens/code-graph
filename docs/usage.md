# Usage

## Quickstart

### 1. Write `scribe.config.json` in your project root

In a Claude Code session with the plugin loaded, the `create-concept-skills` skill does this for you: it runs `code-graph catalog --json`, proposes concepts for
per-concept approval, writes the config and a SKILL.md skeleton per concept, and stamps them at 1.0.
By hand:

```json
{
  "project": "my-app",
  "tsconfig": "tsconfig.app.json",
  "skillsDir": ".claude/skills",
  "concepts": {
    "workorder-store": {
      "globs": ["src/store/workorder.store.ts", "src/utils/workorder-store.ts"],
      "skill": ".claude/skills/workorder-store/SKILL.md"
    }
  }
}
```

### 2. Create the project store

```sh
code-graph bootstrap
```

### 3. Extract AST

```sh
code-graph extract workorder-store
# writes scribe-output/workorder-store.ast.json
```

### 4. Enrich (agent step)

In a Claude Code session with the plugin loaded, ask for enrichment of the concept (the `scribe`
skill's enrichment procedure). Enrichment is on demand only: it runs when you ask for it, or for a gap
that starts with `enrich only:`; no update flow enriches by itself. E.g. "enrich workorder-store". It decides from `enrich targets --summary --json`
(below), adds semantic enrichment (purpose, cross-concept refs, tags) and merges it into
`scribe-output/workorder-store.enriched.json`. The main session fans targets out to subagents in
batches; a flow running as a subagent enriches up to 20 targets inline (changed/stale first, then
SKILL-named, then hubs) and reports the rest as "left to enrich" for a main session.

#### Incremental enrichment (`enrich targets`, `enrich merge`)

Enrichment can build up a few vertices at a time. Run `extract <concept>` first (both commands read
`<concept>.ast.json` and say so if it is missing).

- `code-graph enrich targets <concept> [--json]` lists the vertices that need enrichment: changed,
  stale, and **never-enriched** (`new`) ones. It is lazy (since 0.3.12): a never-enriched vertex is a
  target only when it is in the concept's core, was touched by a task since the previous apply, or is
  named with `--vertex`. The rest are counted in `core.leftOut`. Each entry has `key`, `name`, `type`,
  `filepath`, `start_line`, `end_line`, `signature`, the current `purpose`, `reasons`, `core`
  (`true|false`) and `edgesWithoutReason` (outgoing AST edges with no `reason`). The JSON always has
  a top-level `core { size, leftOut, thin, message? }`. Text output tags each entry
  `core`/`non-core`, shows its count of edges without a reason, and ends with the core/leftOut line.
- The **core** is the vertices whose name appears (as a whole identifier, 3+ characters) in the
  concept's SKILL.md, plus in-concept hubs (3+ inbound `calls`/`mounts` edges from other vertices of
  the same concept).
- **Touched.** After a concept's first apply, `apply` stamps `agent.touched_at` on every vertex with
  no purpose that arrives new, with a changed body, or under a new key through an approved rename
  (`--approve-drift` or `y`, since 0.3.13); the first apply stamps nothing (ingesting a
  concept is not a task). So `extract` → `apply` → `enrich targets` lists a vertex a task added or
  edited even when it is non-core and never enriched. A vertex not yet applied, a body differing
  from the store's, or a pre-0.3.12 `agent.stale` also counts as touched.
- `--all` lists every never-enriched vertex (the pre-0.3.12 listing), for whole-concept enrichment.
  `--core` is still accepted as a no-op: core-first is the default.
- `--vertex <name|key>...` narrows the listing to just those vertices, with full details
  (`enrich targets <c> --json --vertex <k>...` is how a batch reads its targets).
- `--summary` (text, or compact JSON with `--json`) gives the total, counts per reason, the `core`
  block, the total of edges without a reason and one short line per target (`key`, `name`, `type`,
  `loc` = `filepath:start-end`, `reasons`, `core`, `edgesWithoutReason` as a count). No edge arrays,
  so it stays a few KB on a concept of 200+ vertices. It also carries `applied` (`false`: `apply`
  never ingested the concept, i.e. no live vertex and no `docs` row, so enriching it is a first-time
  build).
- `code-graph enrich targets --summary [--json] [--all]` with **no concept** sizes every configured
  concept in one call: `{ total, neverApplied[], notExtracted[], concepts[] }`, each concept with
  `extracted`, `applied`, `total`, `counts` and `core { size, leftOut, thin }` (same selection rules,
  no target lines). A concept with no `.ast.json` is `extracted: false` and counts 0; the text view adds one line,
  `graph not built: <concepts> — run: code-graph extract <concept>, then code-graph apply <concept>`, for them. Without
  `--summary`, or with `--vertex`, a concept is required (exit 1).
- **Thin core.** A concept with 50+ live vertices but fewer than 5 core vertices is `thin`: the
  SKILL.md names too little to enrich from. `enrich targets` reports it (`core.thin`,
  `core.message`) and `gaps` lists it under "thin core"; the flows then route to
  `update-single-concept-skill` to deepen the skill rather than enriching blindly.
- `code-graph enrich merge <concept> <partial.json>` merges a partial enrichment (same entry shapes as
  `.enriched.json`) into `scribe-output/<concept>.enriched.json`. It upserts vertices and edges by
  `_key` (fields merge per entry), keeps every other entry, rejects keys missing from `ast.json`
  (nothing is written), and stamps `sig_seen` and `hash_seen` from the current `ast.json`. The file is
  written sorted by key with stable formatting, so merging N vertices changes about N entries, and
  merging the same partial twice changes nothing. Then run `apply` as usual. (`apply` has no
  `--merge`; use `enrich merge`.)
- **Orphaned entries** (ticket 060): vertex keys include the filepath, so a moved file strands its
  `.enriched.json` entries (key not in `ast.json`). `apply` re-keys an entry onto the moved vertex when
  exactly one vertex without an entry has the same type and name (several same-name vertices are narrowed
  by `contentHash`), or, when no name matches, the same type and `contentHash`; the purpose and every
  other field are kept (`hash_seen` still decides staleness) and the file is rewritten. Entries it cannot
  place (ambiguous, or the store never saw the key) stay in the file, and `apply` prints **one** stderr
  line per concept: `note: <c>.enriched.json has N entries not in ast.json (R remapped, A ambiguous, U
  unmatched; K kept in the file, review with: code-graph enrich prune <c>)`. `apply --dry-run` reports the
  same line without writing. Nothing is deleted by `apply`. `code-graph enrich prune <concept> [--yes]
  [--json]` lists the ambiguous and unmatched entries (key, vertex name when the store knows it, purpose)
  and, only with `--yes`, drops them; it never drops an entry `apply` could remap. `enrich targets` adds
  one line (and `orphans` in `--json`) when the file holds orphans; `gaps` does not mention them.

**Staleness.** `hash_seen` is the vertex `contentHash` the enricher read. After a body edit, `apply`
marks a vertex stale unless its enrichment carries the new hash, so a body-only edit (same signature)
goes stale and `enrich merge` clears it. Entries written before 0.3.6 have only `sig_seen`; for them
the old signature rule still applies, so upgrading does not mass-stale existing enrichment. The
`gaps` completeness check no longer counts a stale description as enriched. The `gaps` ratio is
measured over the core (enriched core / core) when the core is non-empty, else over all live
vertices; the diagnostic then reads "N/M core vertices".

### 5. Apply to graph

```sh
code-graph apply workorder-store
```

Upserts vertices, edges, and skill doc into the store, in one transaction. Shows drift summary.

`apply --dry-run --json` (and `drift --json`) prints the drift as one JSON object instead:
`{ concept, new[], changed[], stale[], missing[], renameCandidates[], doc: { bodyHashChanged } }`.
Vertices are `{ name, type, file }`; a rename candidate is `{ from, to, score }`. `--json` without
`--dry-run` exits 1. `changed` compares `<concept>.ast.json` (the last extract) with the store, so
run `extract <concept>` first, then `drift`, to see pending source edits. The JSON also carries
`unextracted: { changed, new, removed, files[] }`: source files edited, added or deleted since the last
`extract` (counted in files, from `meta.files` in the ast.json); non-zero means run `extract` then
`apply`. It is absent for an ast.json written before 0.3.17. When `<concept>.enriched.json` holds orphans
(ticket 060), it also carries `orphans: { remappable, ambiguous, unmatched }` counts; the key is absent when there are none.

With rename candidates, `apply` asks `y`/`n`/skip-all for each one; `--approve-drift` accepts them all
without asking. Without a terminal (stdin closed, as in a script or a Claude session) and no answer to read, it does not decide: it exits 1 naming `code-graph apply <concept>` and does not write the store (0.3.64; an orphan remap already saved to `.enriched.json` stays), so `just regraph` stops there instead of leaving the concept unapplied. Piped answers (`echo y | code-graph apply <concept>`) still work; a stdin that stays open without an answer still waits. `apply --defer-renames` never prompts: when there are rename candidates it prints the
drift, leaves the store unwritten and exits 10, so a later `apply <concept>` at a terminal sees the same drift. An orphan remap is persisted before that check: when one was, `scribe-output/<concept>.enriched.json` is updated and the message says so. It
cannot be combined with `--approve-drift` (exit 1). In a batch a deferred concept does not stop the
others; the batch exits 10 when any was deferred and none failed (a failure exits 1).

`apply --approve-unambiguous-renames` (the unattended `update-concept-skills` run) never prompts either.
A candidate is **ambiguous** when its old vertex pairs with more than one new one (or the reverse), or
when both keys already carry an entry in `<concept>.enriched.json`. Every unambiguous rename is approved
and its enriched entries are re-keyed onto the new keys (`Renamed: N enriched entries re-keyed ...`). An
ambiguous candidate does not hold back its concept: the concept is applied (exit 0) without that rename
(the old vertex is archived, the new one inserted), and its enriched entry stays in
`<concept>.enriched.json` as an orphan; nothing is deleted. `apply` prints `Not applied: N ambiguous
rename candidate(s) ...`, one `ambiguous: old → new (file, score: x)` line each and a `settle:` line, and
records each in `scribe-output/ambiguous-renames.json` (next to `graph.db`). Every update report lists
them until a person settles each one with `code-graph enrich prune <concept>` or by re-enriching the new
vertex. `drift --json` marks each candidate `ambiguous: true|false`. It cannot be combined with `--approve-drift`, `--defer-renames` or `--dry-run`
(exit 1).

A concept **never applied** (no live vertex and no doc row in the store) is reported in one line
instead of every vertex listed as new: text
`Concept: <c>  never applied, <n> vertices to insert — run: code-graph apply <c>`, JSON
`{ concept, neverApplied: true, vertices }`. Exit 0.

**Several concepts.** `extract`, `apply` and `drift` take several names, or `--all` (every concept in
`scribe.config.json`, in config order). One name runs exactly as before (the first error exits 1).
Names together with `--all`, or neither, exits 1. A batch runs each concept in turn and goes on past a
failing one (`<command> <concept> failed: <message>` on stderr, unless the error was already printed),
then prints `<command>: N of M concept(s) failed: a, b` and exits 1 (`extract` exits 15 instead when a
concept's `.ast.json` was written by a newer code-graph, see exit 15 below). Batch `extract` prefixes each
concept's stderr summary with `<concept>: `; batch `apply`/`drift` text separates concepts with a blank
line. Batch `drift --json` (and `apply --dry-run --json`) prints one object
`{ concepts: [<per-concept report>], failed: [{ concept, error }] }`, also when some failed.

### Automatic refresh after a SKILL.md edit (`refresh-skills`, plugin hook)

```sh
code-graph refresh-skills [--json]
```

Runs `extract` then `apply --defer-renames` for every concept whose SKILL.md differs from the body last
applied to the store (its `docs/<concept>::skill` row). A concept never applied is left to
`add-concept`. Exit codes: 1 if any concept failed, 10 if any was deferred, 3 if the store was written by a newer code-graph (left unchanged), else 0. A lock file
`.refresh-skills.lock` next to `graph.db` stops two runs at once; a lock older than 120 s is taken over.
Since 0.3.62 the lock records its holder, as JSON: the token, the kind of run (`hook refresh`,
`manual refresh`, `unattended update runner` or `session claim`), the concepts, the start time and the pid.
Every message about a held lock names it, for example
`held by unattended update runner, pid 4242, started 2026-01-05T10:00:00.000Z, concepts: scribe-pipeline`
(the `refresh-skills` skip reason, and the `update run not claimed:` line and `--json` `reason` of exit 14).
An older lock file holding only a token is still read, taken over when stale and released.

The plugin runs `refresh-skills --hook` on **Stop** and **SubagentStop** (`plugin/hooks/hooks.json`,
timeout 120 s), so the "extract + apply after a SKILL.md" rule no longer depends on an agent
remembering it. The hook reports through a `systemMessage` (see **The hook's message**) and
always exits 0. It is silent when there is no `scribe.config.json`, no concepts, no tsconfig, no store,
no `node:sqlite`, or no changed SKILL.md. It is also silent, and starts no refresh and no unattended
update run, when the session works in a **linked git worktree** (the working directory of the stdin
payload `cwd` is inside one): the worker's own scribe step owns that branch's concept skills and the
main checkout catches up after the merge. Nothing is printed or written, in the worktree or in the
main checkout; on the main checkout the hook behaves as described here. A deferred concept is named with the command to run
(`code-graph apply <concept>` in a terminal, never `--approve-drift`). The concept stays unapplied until
someone applies it, but the hook asks only once per HEAD, and only a stop somebody can answer (see
**Notices for a person**); `refresh-skills` run by hand names it every time. Measured on a copy of a 16-concept repo (0.3.30): 0.07 s with no change,
about 15 s to refresh 11 concepts (about 1.4 s per concept).

**The hook's message.** One short list per stop, by section, with what needs you first. A section with nothing in
it is left out, and a stop with nothing to say prints nothing. A line that starts with `→` is what to run:

```
code-graph

Needs you
  • The graph of billing waits for your answer on 1 possible rename. Run this in a terminal (do not use --approve-drift).
    → code-graph apply billing

Running in the background
  • Updating 2 skills whose code changed: api, auth.

Done
  • Skill text changed, graph refreshed for guide.

Details: scribe-output/update-skills-report.md (written when the run ends)
```

| Section | What can be in it |
| --- | --- |
| Needs you | a rename to decide, a refresh or update that failed or ended incomplete, a pause for an unmerged worktree, a concept skill missing from the config, tracked state files, `claude` not logged in |
| Running in the background | an update of skills whose code changed, or a cleanup of one that grew too long |
| Not finished | a refresh stopped for time or a cleanup that failed; both are tried again without you |
| Done | refreshed graphs, commits, finished updates and cleanups |

**A deferred concept is not redone (0.3.68).** An apply left waiting on a rename decision writes nothing, so its SKILL.md still
counts as changed at every stop. The hook remembers such a concept, with what the result depended on, in
`.refresh-skills.deferred.json` next to `graph.db`, and does not run its `extract` or `apply` again until one of these changes: its
SKILL.md, a source file its globs match (edited, added or removed), its entry in `scribe.config.json`, its stored data (the store's rows
for it or its `.ast.json`), or the code-graph version. The check hashes the SKILL.md and every code file its globs match, and reads the
concept's doc row, all its vertex rows and its `.ast.json`; it loads no ts-morph and extracts nothing. The rename question is unchanged: once per HEAD, and again at a new HEAD even though the work was skipped. A missing or unreadable
record means the refresh runs. `refresh-skills` and `apply` run by hand always do the work, and once the rename is decided the next
SKILL.md edit is refreshed by the hook as usual. A concept whose `extract` or `apply` fails is still retried at later stops.

**Time limit (0.3.68).** The hook ends its own work within 105 s of its start (the timeout is 120 s) and keeps 15 s of that for its
`.ast.json` commit. It starts no concept with under 10 s left, stops a child that would overrun (the store write is one transaction and
`.ast.json` / `.enriched.json` are written by rename, so a stopped child leaves both usable), and always releases the lock. It names a stopped
or unstarted concept (under "Not finished") and tries it at a later stop; a concept that failed or was stopped for time goes last the next time,
so one that uses up the time at every stop does not keep the others from being refreshed. A refresh by hand has no limit.

**Paused while a task branch is unmerged (0.3.62).** When the checkout the hook runs in has another
worktree whose branch is not merged into the current HEAD, the hook starts neither the refresh nor the
unattended update and writes nothing (no SKILL.md, `.ast.json`, store, state record or commit). It says so
at every such stop, SubagentStop included, with one item per worktree:

```
code-graph

Needs you
  • Skill updates are paused until task-094 (/path/to/repo-task-094) is merged. Merge it, or if you no longer need it:
    → git worktree remove /path/to/repo-task-094
```

A worktree whose branch is already merged (or has no commit of its own) does not pause, nor does a
prunable worktree or a detached one, except during a rebase, when the rebased branch counts. A
squash-merged branch is not an ancestor of HEAD, so it pauses until its worktree is removed. A worktree on a branch
with unrelated history (a `gh-pages` checkout, say) pauses the hook too, until that worktree is removed. A failing git
command pauses nothing. The next stop after the last such branch is merged or removed behaves as usual,
including the announcement of a finished run and the other notices a paused stop did not show. Commands you
run (`extract`, `apply`, `skills stamp`, `refresh-skills` without `--hook`, `--claim-update`) are never
paused. A background run already started is not stopped and may still commit.

**The hook's own commit (0.3.63).** When the refresh leaves a concept's `<concept>.ast.json` different from HEAD
(after a merge, say, when a rebase kept main's copy), the hook commits exactly those files, one commit
`chore(skills): re-extract <concepts> after merge`, under the refresh lock and before the update trigger, so
it also commits when an update starts. Its message names the commit, or the reason each file was left
uncommitted. It is skipped, with that reason, during a rebase, merge, squash merge, cherry-pick or revert, on a
detached HEAD, with `CODE_GRAPH_AUTO_COMMIT=0` (`false`, `off`, `no`), in a local install, inside an unattended run,
when the file already had an uncommitted change before the refresh or its removal is staged, when the concept's
SKILL.md or mapped files had uncommitted changes (its extract read them), when git does not track the file yet,
and when less than 5 s of the hook's budget is left (105 s of its 120 s timeout; the commit gets at most 60 s).
A refused commit is reported, not retried, and hooks are never bypassed. No other file goes into it. The pause
above stops it too.

**Notices for a person (0.3.52).** Three items under "Needs you" are limited further: the rename question above, the
command that untracks state files, and the skip of a run whose claude is not logged in (all below). Each is shown at most **once per HEAD** (a later stop at a new commit may show it again;
the records are `.refresh-skills.renames`, `.update-skills.tracked` and `.update-skills.login` beside the
lock) and never at a stop nobody can answer: a **SubagentStop**; a hook input with an `agent_id` (a
subagent) or `permission_mode: "dontAsk"`; an unattended update run; or a non-interactive session
(`CLAUDE_CODE_SESSION_ATTENDED=0`, or a `CLAUDE_CODE_ENTRYPOINT` starting `sdk-`, as for `claude -p`; Claude
Code sets these two without documenting them, so a session that sets neither counts as interactive). Such a
stop does not use up the HEAD's one notice. When the record cannot be written, the notice is not shown. The
refresh itself, and its refreshed and failed lines, are the same at every stop.

**Unattended update trigger (0.3.46).** After the refresh, the hook checks whether concept skills are
behind HEAD (`skills status`: commits since a skill's `last-update`). If any are, it starts **one**
detached background run (`claude -p "/code-graph:update-concept-skills unattended ..."`,
`--permission-mode dontAsk`: any tool call the allowlist does not approve is denied) for those
concepts. Its `--allowedTools` are `Read`, `Glob`, `Grep`, `Skill`, `Agent`, the task tools, read-only
git (`status`, `rev-parse`, `rev-list`, `ls-files`), Bash rules for the bundled CLI the runner runs
from only (no `node -e`; see "The command" below), and two absolute `Edit(//...)` rules, which also cover `Write`:
`Edit(//<staging dir>/**)` and `Edit(//<config root>/scribe.config.json)`. So the session can edit
no other project file. Paths are resolved when the run starts, each as given and as its real path.
`git diff`, `log` and `show` are not allowed directly: they take `--output=<file>`, which writes any
file, and a prefix rule cannot refuse it. The session reads history with `code-graph git diff|log|show
[args...]`, which refuses `--output` (exit 1, nothing written) and otherwise runs git with the arguments
as given, with no shell (put a global `--root` before `git`). It runs git without the program-running `GIT_*`
variables (`GIT_EXTERNAL_DIFF`, `GIT_PAGER`, `GIT_CONFIG_*`, `GIT_SSH*`, `GIT_ASKPASS`, `GIT_EDITOR`).
The runner sets `CODE_GRAPH_UNATTENDED=1` and `CODE_GRAPH_UNATTENDED_ROOT` (the project). Under that marker,
`enrich prune --yes`, `delete-concept --yes` (without `--keep-enriched`), `refresh-skills --install-staged`
(without `--print`) and a `--root` outside that project exit 1
with one stderr line and change no file; the same commands work in a normal session.
The runner and every session it starts get no `HERDR_*` variable (herdr pane link; a prefix match, `withoutHerdrEnv`); the hook's own process env is unchanged.
The hook returns at once; the message lists the run under "Running in the background".

**The command (0.3.49, plain `node` since 0.3.53).** A Bash rule matches the command text as the session types it, so the quoted
form the skills give, `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"`, fails a `node <script>` rule.
A second possible cause, inferred and not observed: `CLAUDE_PLUGIN_ROOT` points at another script than
the runner's (another version folder). The prompt therefore names the one command,
`command: <node> <script>` (the runner's Node and the real path of its CLI script, quoted only
when the path needs it), and the update-concept-skills unattended mode uses it wherever a skill says
`cg`. `<node>` is the plain word `node` when the `node` found on the `PATH` the session is started with
resolves (real paths compared, no shell and no `which`) to the runner's own Node binary: a PreToolUse
guardrails hook may refuse a program named by an absolute path outside the project (`~/.nvm/.../bin/node`).
With no `node` on that `PATH`, or a different one, it is the runner's binary by absolute path, which such a
hook still refuses; put the runner's Node first on `PATH` then. The allow rules are
`Bash(<command prefix>:*)` for either text, plus the double-quoted and as-given-path spellings of the same
script. Any other script path is still denied. The report header's `code-graph command:` line, its "To
finish" commands (the repo-level stamp included) and the commands `--install-staged` prints use the same
form (`--install-staged` reads the `PATH` of the shell that runs it). Since 0.3.54 so do the other lines of
that report that name a code-graph command: the `settle with ... enrich prune` lines of "Ambiguous renames
left for a person", the header's `git` command on the `permissions:` line and a command quoted from a failed
step's output. A session's `--finish-update` report has no chosen form and keeps bare `code-graph`, as the
output of `apply` and `enrich` does. The header line `code-graph command
form:` says which one was picked and why (`plain node: ...`, `absolute path: no node on PATH`, or
`absolute path: node on PATH is a different binary: ...` with both paths), to diagnose a denial.

**It spends tokens.** Once concept skills are behind HEAD, a stop in any session in the project can
start one, at most one per interval (240 minutes by default). The model is the `claude` CLI's default (your configured model)
unless `CODE_GRAPH_UPDATE_MODEL` names one (e.g. `haiku`). Turn the trigger off with
`CODE_GRAPH_AUTO_UPDATE=0` in the environment Claude Code starts from. The hook message gives the model and the
off switches the first time a run starts in a project (record `.update-skills.settings`); the header of every
report repeats them.

The run writes its report to `scribe-output/update-skills-report.md` (next to
`graph.db`); the next stop after it ends announces it once, naming the commit the run made or why its result
was left uncommitted (see "The commit" below). No run starts when:

- a worktree branch is unmerged (the whole hook is paused, above);
- the refresh-skills lock is held (the background run holds it, with a heartbeat, until it ends);
- another update run, hook- or session-started, has not finished (an unfinished run older than 2 h is
  treated as dead);
- the last run started less than the minimum interval ago (240 min before a hook-started run, 60 min before a
  session's own `--claim-update`; `CODE_GRAPH_UPDATE_INTERVAL_MINUTES` or `--update-interval <minutes>` sets
  both);
- HEAD is the one already checked, the repo is not a git repository, or `claude` is not on `PATH`;
- `CODE_GRAPH_AUTO_UPDATE=0` (also `false`, `off`, `no`), or the hook runs inside an unattended run
  (`CODE_GRAPH_UNATTENDED=1`).

**`claude` is not logged in.** A hook-started run whose `claude -p` exits non-zero with the short output
`Not logged in` (a Docker worker, a machine never logged in) ends as a **skip**, not an incomplete run: the
runner removes its staging directory and installs, stamps and commits nothing, the report says
`result: SKIPPED`, the lock is released and there is no "To finish" section. The detection is made on the
finished `claude -p` (the result text of its `--output-format json` output, and stderr, are matched and never stored or printed; no credential file is read, and a
token in the environment such as `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` counts as logged in because
`claude` decides). The next stop that can answer says one line: the run was skipped because claude is not
logged in, with the fixes (log in, `claude setup-token` for a container, or `CODE_GRAPH_AUTO_UPDATE=0`), at
most once per HEAD (record `.update-skills.login`, never at a SubagentStop). The minimum interval still
counts from the skipped run's start. A missing `claude` CLI, a linked worktree and a session's own run
behave as before.

**Cleanup of a skill that grew too long.** Updates add text and rarely remove any, so the background run also
shortens concept skills, at most **one per run**, the one furthest over its limit first. It does so after the
update's own commit, or in a run of its own when no concept is behind HEAD (same minimum interval, same
`CODE_GRAPH_AUTO_UPDATE=0` switch; it is a `claude -p` session, so it spends tokens). A skill is due when:

- its SKILL.md body is over 20 KB and it was never cleaned;
- or it is at least 25% bigger than after its last cleanup, and at least 10 KB;
- or its `sub-concepts/` files together pass 60 KB (once cleaned: 25% growth, from 30 KB up).

A run that self-stamps covered concepts makes its own commit for those stamps before the cleanup, and advances the
repo-level record when it does. The check compares file sizes, so growth from any commit counts. The size after a cleanup is kept in the
skill's `metadata:` (`cleaned-size`, `cleaned-sub-size`). Change the limits in `scribe.config.json`, or set
`"cleanup": false` to turn cleanups off:

```json
"skills": { "cleanup": { "max_kb": 20, "min_kb": 10, "growth_percent": 25, "sub_concepts_max_kb": 60 } }
```

The session edits a copy in `scribe-output/cleanup-staging/`. The runner installs it only when the name and
`metadata:` are unchanged, a description remains, at least 30% of the size is left and every `sub-concepts/`
link resolves; then it runs `extract` + `apply` and makes one commit, `docs(skills): unattended cleanup
(<concept> <before> KB -> <after> KB)`. A copy that is not smaller is dropped and only the size is recorded. When
any step fails, every file is put back, the report's "Skill cleanup" section says why, and that skill is not
tried again for 24 hours. A skill is not cleaned while it has uncommitted changes, nor where the run could not
commit (`CODE_GRAPH_AUTO_COMMIT=0`, a local install, a detached HEAD, a rebase or merge in progress).

**Concept skills missing from the config.** A SKILL.md marked `type: concept-skill` that no concept in
`scribe.config.json` declares is never updated or refreshed. The hook names each such skill once (record
`.update-skills.undeclared`), at a stop a person can answer. Declare it with `/code-graph:add-concept`.

Before it starts `claude`, the runner checks each concept in its scope with plain git (no model): the concepts
it was given, or those behind HEAD when it was given none. When every commit since its `last-update` that
touched the concept's mapped files made a real update of its skill (its SKILL.md beyond the stamp lines, or a
`sub-concepts/*.md` file), and the mapped files have no uncommitted change, the runner stamps that concept itself
(`skills stamp --bump minor --reviewed`, then `extract` + `apply` when a store exists) and leaves it out of the session.
When every behind concept qualifies, no `claude -p` session starts. A concept with a commit that changed
its files but neither its SKILL.md nor a `sub-concepts/*.md` file still goes to the session.
Every update run that starts also self-stamps the covered concepts of its scope whose recorded commit is older than
their latest covered commit, including a cleanup-only run (see "Cleanup of a skill that grew too long" below). Covered concepts alone start no run. The report's section "Stamped without a
session" lists each such concept with the commits that justified it; a failure there leaves the
repo-level record unadvanced, like a failed install.

The session's `extract` and `apply` write and read its `.ast.json` files under `scribe-output/update-staging/.ast/`
(an environment variable, `CODE_GRAPH_AST_STAGING_DIR`, names it for that process only), so the checkout's
`<concept>.ast.json` changes only when the runner extracts an installed concept.

A headless session cannot write under the project's `.claude/` (the sandbox and Claude Code's own
protection refuse it in every permission mode), so the hook's run writes no SKILL.md itself. The
prompt names a staging directory, `scribe-output/update-staging/` (emptied before each run). The session
writes each revised or created SKILL.md there as `<concept>/SKILL.md`, plus a `manifest.json` with one
`{ id, action: revised|created|stamp-only|untouched|failed, reason? }` entry per concept. After
`claude` exits 0, the runner (a plain node process) does the rest. A revised or new `sub-concepts/*.md`
file is staged as `<concept>/sub-concepts/<name>.md`, and a concept may be revised through its sub-concept
files alone. The session writes skill text only: it enriches nothing, and runs `extract` and `apply` only
where a concept it adds needs them. A sub-concept file it finds obsolete is named in the manifest entry
(`obsolete: ["<name>.md"]`); the report's "Obsolete sub-concepts" section lists it for a person to remove,
and no run deletes it.

- copies the staged files into place, except over a file edited during the run (below, **A stale draft**);
- refuses a concept's whole staged set when it adds a link to a missing file of the skill's own
  `sub-concepts/`, or a new sub-concept file that nothing links to (broken links the skill already had, and
  links to another skill's sub-concepts, are allowed);
- stamps them (`--bump minor`; `--bump initial` for a created one; `stamp-only` with `--reviewed`);
- runs `extract` + `apply --approve-unambiguous-renames` on every concept it stamped (revised, created, `stamp-only` and the runner's own stamps) when a store exists, after the stamps, so the `scribe-output/<concept>.ast.json` the run commits holds the stamped SKILL.md (body, hash) and a later stop leaves it unmodified; apply follows extract so the store ingests the same stamped file;
- runs the repo-level `skills stamp --bump minor` only when nothing failed.

The report states, for each headless session the run started (the update and the skill cleanup), its model,
input, output and cache tokens and cost, as the `claude` CLI's JSON output gives them, or that they are
unavailable; missing figures do not fail the run.

The prompt also carries `claimed: by the runner; do not run --claim-update or --finish-update`. The
runner holds the claim and the lock, and the allowlist gives the session no way to read its
environment, so the session learns this from the prompt. A session-started run has no such line and
claims and finishes itself.

A missing manifest, a missing in-scope entry, a `failed` entry, a SKILL.md or sub-concept file edited during the run, a refused staged set or a failed command makes the run
**incomplete**: the repo-level record is not advanced, the staging directory is kept, and the report
(section "Installed by the runner", line `result: INCOMPLETE`) and the next stop's message say so.
The runner is meant to run outside the sandbox (Claude Code sandboxes Bash tool commands, not hooks).
If any of its own writes is refused with `EPERM`, `EROFS` or `EACCES` (resetting the staging directory,
copying a SKILL.md, a stamp's exit 9, `extract`/`apply`, or a read-only `graph.db`), the run is
incomplete, the report header has a `sandboxed:` line naming each refused path, and nothing more is
advanced. When the staging directory itself is refused, `claude` is not started. When the report
itself cannot be written, the refused path goes to the state file (`refused`) and the runner's stderr,
and the run still ends incomplete. A failed `extract` or `apply` after the install puts each installed
file back as it was (a new sub-concept file is removed), so no concept keeps a fresh stamp over a failed refresh. When the install does not
complete, a concept the run created is also removed from `scribe.config.json` (its staged SKILL.md stays in
staging), so the config ends as it started. The runner reloads
`scribe.config.json` after the session, so a concept the session added is installed like the others.

**The commit (0.3.50; an incomplete run too from 0.3.63).** The run commits its own result. The runner does it
(plain git, never the session). Before the session starts it records the files each concept's update may write
(the SKILL.md and its `sub-concepts/`, `scribe.config.json`, `scribe-output/<concept>.ast.json` and `.enriched.json`)
and what is already uncommitted. It commits exactly those files, for the concepts it finished (including added and
removed ones), that the run changed: one pathspec commit on the current branch, never `git add -A`. Every run,
complete or incomplete, commits by name only: a finished concept's SKILL.md, its `.enriched.json` and its
`.ast.json`, never a whole concept folder. A file under a `sub-concepts/` folder is committed only when the runner
installed it, so a `sub-concepts/` file someone else edited during the run stays uncommitted,
and so does a concept someone else added to `scribe.config.json` during the run; the report names both.
`scribe.config.json` is committed only when every difference in it is a finished concept's entry (a difference that
belongs to no finished concept leaves the file uncommitted, and the report names what it holds). An incomplete run does
not advance the repo-level record. A failed concept's generated files are put back: a file the session removed is
restored; an `.enriched.json` it changed, or any `.ast.json` it created, is kept as a copy under
`scribe-output/deleted/` (where git shows it) and put back, or removed when it did not exist before. Its draft stays
in the staging folder and the report's "To finish" lists it. Ignored files are skipped, and other changes, staged or not, stay as they are. The
subject is `docs(skills): unattended update (<concept> <version>, ...)` (`<concept> removed` for a removed
one) and the body is the report's "Installed by the runner" section. Nothing is committed, and the report
and the next stop's message say why, when:

- one of the files of a finished concept, other than a `<concept>.ast.json`, had an uncommitted change before the run
  (all of the run's results stay uncommitted). A dirty `.ast.json` is generated output that the run re-extracts
  (`refresh-skills` leaves it modified after a merge), so it does not block and goes into the commit when git tracks it (an ignored one never does);
- a rebase, merge, cherry-pick or revert is in progress, a `git merge --squash` waits to be committed
  (`.git/SQUASH_MSG` exists, and any commit would delete it), HEAD is detached, or the checked-out branch
  changed during the run;
- `CODE_GRAPH_AUTO_COMMIT=0` (also `false`, `off`, `no`);
- the project is a local install (`code-graph skills install-mode` prints `local`): nothing is committed, and the
  report's commit line says `local install: nothing was committed because ...`;
- git refuses the commit (a hook, a locked index, a signing failure, 10 minutes without an answer). The
  files stay uncommitted; the commit is not retried and hooks are never bypassed (no `--no-verify`). If git reports a failure but HEAD moved, the new commit counts as the run's only when its parent is the HEAD from before the commit and it holds exactly the run's files; another process's commit is reported as a failure. The report keeps git's error text, trimmed.

A removal you staged of a `.ast.json` (`git rm --cached`) is not undone: that file stays out of the commit,
your removal stays staged, and the rest is committed. The runner's state files (below) are never run files: they do not block a commit and never go into one,
whether or not git tracks them. An edit you make to one of the run's files while a run is in progress cannot
be told apart from the run's own, and goes into its commit. A session's own update (`--claim-update` /
`--finish-update`) never commits.
A run's own commit does not start the next run: a concept whose only counted commits are code-graph's (subjects
starting `docs(skills): unattended update` or `chore(skills): re-extract`) is not behind.

**Where main can still be left modified.** The hook's commit and the runner's commit cover what they name, and
nothing else. These leave tracked files modified in the checkout:

- a runner that crashes, or fails before the commit step: nothing is committed or put back;
- an unowned change in `scribe.config.json`, such as a concept added by hand that no finished concept owns: the file
  stays uncommitted, and every later run commits nothing until a person commits or reverts it (the run's report
  names it);
- a change made by someone else during the run (named in the report as `changed during the run`);
- a removal that the session's manifest does not list as `untouched`, in an incomplete run.

**State files stay out of git.** code-graph writes a `.gitignore` in the directory that holds its state
(next to `graph.db`) listing `.update-skills.head`, `.update-skills.json`, `.update-skills.baseline.json`, `.refresh-skills.lock*`,
`.update-skills.tracked`, `.refresh-skills.renames`, `.refresh-skills.deferred.json`, `update-staging/`, `update-skills-report.md`, `ambiguous-renames.json`,
`deleted/` and `graph.db*`. It is created when missing and only appended to; your own lines are kept. The
folder itself stays tracked, so `.enriched.json` can be committed. The `.ast.json` cache has its own header and
line (`/*.ast.json`) in the same file, written even where `.ast.json` files are tracked (see "Sharing a graph").
It is not a state file: a tracked `.ast.json` is still committed by the hook and the runner, and an ignored one never. The new `.gitignore` goes
into the next run's commit when code-graph's lines for that directory are its only change and you have
nothing staged for it (a staged change or removal is left as you staged it). If `dbPath` puts `graph.db` in the
project root, the state files live there and the lines are appended to the project's own root `.gitignore`.
In the root, where any other name may be yours, only the runner's own file names count as state files
(`.update-skills.head`, `.update-skills.json`, `.update-skills.baseline.json`, `.update-skills.tracked`,
`.refresh-skills.renames`, `.refresh-skills.deferred.json`, `.refresh-skills.lock`,
`ambiguous-renames.json`, `update-skills-report.md`): no directory and not `graph.db*`, which you ignore
yourself.

In a local install (`skills install-mode` prints `local`) the same lines go to `.git/info/exclude`, anchored to the
repository top, and no `.gitignore` is written. A local install commits nothing.

An ignore line does nothing for a file git already tracks. Each run's report then names the one command
that untracks the state files and the tracked `.ast.json` files, and so does the hook's message, once per HEAD:
`git rm --cached <those files> && git commit -m 'stop tracking code-graph state files'` (run in the project
root; the files stay on disk, and the commit also takes whatever else you have staged). code-graph never runs
it: untracking is your decision. The hook shows it under the rule in **Notices for a person**, and not while
`CODE_GRAPH_AUTO_UPDATE=0`.

**Finishing an incomplete run.** However a run ends (complete, incomplete, `claude` not started, a
runner error), it releases the refresh-skills lock and marks the run finished. The report of an
incomplete run ends with a **"To finish"** section: one entry per concept left undone, with the reason,
the staged files (`scribe-output/update-staging/<concept>/SKILL.md` and `sub-concepts/*.md`, or `none`) and the command or skill
that finishes it (`/code-graph:update-single-concept-skill <concept>`, or
`refresh-skills --install-staged <concept>` for a staged file, then `skills stamp`, `extract` and `apply`,
all with the full command path; `extract` and `apply` only when a store exists), then the repo-level
`skills stamp --bump minor` to run once nothing is left. A concept the session created gets `--bump
initial`, as from the runner (without a manifest entry: one with no SKILL.md yet). A skill that a partly failed batch stamp already stamped is not listed for
another stamp. If the section cannot be built, the rest of the
report is still written, with one line saying so. A later hook-started run empties the staging
directory, so finish first or copy the staged files elsewhere. A runner killed from outside (power loss,
`kill`) writes no report and may leave the lock: it is taken over once stale, and the run counts as dead
after 2 h.

**Installing a staged draft (0.3.52).**

```sh
code-graph refresh-skills --install-staged <concept> [--print]
```

Installs the concept's whole staged set (`SKILL.md` and `sub-concepts/*.md` under
`scribe-output/update-staging/<concept>/`, or sub-concept files only) into the skill's folder, with the link
check of the runner and the stale-draft check on every target file, then prints the commands to run next, each alone: `skills stamp <concept> --bump minor` (`initial`
for a concept the run created, or, without a manifest entry, one with no SKILL.md yet), then `extract` and `apply` when a store exists. It does not stamp, extract or
apply itself. When the write is refused (`EROFS`, `EPERM` or `EACCES`: a session under the Bash sandbox cannot
write `.claude/skills`), it writes nothing, exits **9** like `skills stamp`, prints the target path, the staged
file and the same commands, and says to install the staged file with the Write tool. `--print` prints that
without trying to write (exit 0). Exit 1 when the concept is not declared in `scribe.config.json`, has no
staged draft or no SKILL.md path, the set adds a broken or unlinked sub-concept link, or the write fails another way; 5 with no `scribe.config.json`.

**A stale draft (0.3.53).** Before the session starts, the runner records what each declared concept's
SKILL.md holds in `.update-skills.baseline.json`, next to the staging directory and outside it, where the
headless session cannot edit. When the session ends the runner writes the file again from what it holds in
memory, so a record deleted or changed during the session is not trusted; only a concept the session newly
declared is added to the file then, for a later `--install-staged` (a declared one whose SKILL.md could not be
read before the session, or whose `skill` path moved, stays unchecked). Since 0.3.54 the runner's own install
checks the record taken before the session, as it holds it in memory (without that addition: a concept first
declared during the session has no entry there), before it copies each `revised` or `created` draft: a SKILL.md
that holds neither the recorded bytes nor the draft is not overwritten. That concept is left to finish (step
`install`, the reason names the edit), its staged draft and the record stay, "To finish" names `--install-staged <concept>`, and
the other concepts are installed as usual; the run is incomplete. A concept with no record entry is installed
as before, with a `stale-draft check skipped` line in "Installed by the runner". A successful install
records the installed content, and a run that resets or removes the staging directory removes the record.
When a target file has changed since (a stamp, an edit, a commit, including one made while the session ran)
and differs from the draft, the command exits 1, writes nothing and says so, with `--print` too: compare the
two files and carry over by hand what is still missing, then run the commands the refusal prints (0.3.55):
the same `skills stamp <concept> --bump ...`, `extract` and `apply` lines as after a successful install, in
the same command form, with the "if the stamp exits 9" line. Running `--install-staged` again would refuse
again. "To finish" names both paths for a concept left at step `install`. Without a usable record (missing, not JSON, no entry
for the concept or its skill path: a draft staged by an earlier version, a changed `skill` path) nothing can
be compared: the output has a `stale-draft check skipped: <why>` line and the draft replaces whatever is
there. A runner that cannot write the record says so in the report header (`stale-draft check:`). A runner
killed mid-session leaves the record as it was before the session: a concept the session declared has no entry (its check is skipped), and a SKILL.md edited during the session is compared with its pre-session bytes.
Known limit: a `stamp-only` entry whose SKILL.md was edited during the run is still stamped, so the stamp then
covers an edit nobody reviewed (only metadata lines are rewritten, nothing is lost).

`CODE_GRAPH_UPDATE_MODEL` sets the run's `--model`; `CODE_GRAPH_UPDATE_PLUGIN_DIR` passes
`--plugin-dir` (to run a plugin checkout instead of the installed version). The state lives in
`.update-skills.json` and `.update-skills.head` beside the lock. The report has a section (its last one,
except for "To finish" in an incomplete run)
"Ambiguous renames left for a person" while `ambiguous-renames.json` holds an unsettled one; a record
settled is dropped from the file (one settled before any report listed it is shown once as "already
settled").

A session's own update claims the same lock and interval, so a scribe run followed by its SubagentStop
does not repeat the work:

```sh
code-graph refresh-skills --claim-update [--concepts a,b] [--update-interval <minutes>] [--json]
code-graph refresh-skills --finish-update [--json]
```

`--claim-update` prints `update run claimed` (exit 0) or `update run not claimed: <reason>` (exit 14);
`--json` prints `{ claimed, reason? }`. `--finish-update` marks the run finished, writes
`update-skills-report.md` (a short session header plus the ambiguous-renames section) and prints that
section (`{ finished, pendingRenames }`).
`--run-update <token>` is the background runner's own entry point, not for direct use.

`delete-concept <name> --keep-enriched` moves `scribe-output/<name>.enriched.json` to
`scribe-output/deleted/` instead of deleting it (the unattended removal uses it).

A **docs-only** concept (no `tsconfig`, or globs that name no TypeScript files) needs no compiler:
`extract` writes zero vertices plus its skill block, `apply` stores the doc so the SKILL.md body is
searchable, and `search` finds it.

With **no `concepts`** in `scribe.config.json`, `extract`, `apply` and `drift` print
`no concepts configured in scribe.config.json, skipped` and exit 0, loading neither ts-morph nor the
store.

**Where ts-morph comes from.** The plugin bundle does not ship the TypeScript compiler. Graph
commands (`extract`, `catalog`) resolve `ts-morph` (which carries its own compiler) in this order:

1. the plugin-owned deps directory: `$CLAUDE_PLUGIN_DATA/deps/<key>` when set, and the per-user cache
   `~/.cache/code-graph/deps/<key>` (both are searched). `<key>` names the pinned deps, e.g.
   `ts-morph@28.0.0`, not the code-graph version, so a plugin update reuses the install and a new
   download happens only when a pin changes. After upgrading from 0.3.7 or earlier, run
   `deps install` once more; the old `deps/0.3.*` folders are never searched and can be deleted;
2. the project's own install (`<project>/package.json` resolution) as a fallback.

Populate (1) with the explicit `code-graph deps install` (it runs `npm install` and says so);
`code-graph deps status` shows what resolves from where. When neither has ts-morph, the error names
`deps install`. A deps dir that exists but cannot be read is reported apart from a missing one: the
macOS Seatbelt sandbox lets a denied `~/.cache/code-graph` be stat-ed but not listed, so `deps status`
prints `ts-morph: not loadable — the plugin deps dir exists but cannot be read from this session`
and marks the dir `unreadable (exists, not absent)`. In that case, and when a Linux sandbox hides the
dir entirely (`not visible`), the error and `deps status` name the absolute path(s) to add to
`sandbox.filesystem.allowRead`; re-running `deps install` will not help. A truly absent dir still
says `missing — run code-graph deps install`. `/code-graph-install` and `/code-graph-update` run this
check before anything calls `extract`. The `skills` commands never need any of this.

### 6. Search

```sh
code-graph search "sync sends stale ops"
```

Or from inside Claude Code:

```
/graph sync sends stale ops
```

Plain-text output groups edges between the same two vertices with the same type into one line. Call-site
lines are listed when the edge carries them (`at file:108 (lines 112, 140, 155)`), otherwise a count
(`×3`); distinct edge reasons are all shown. Inbound edges are labelled by their type (`← called by`,
`← mounted by`, `← triggered by` only for `triggers`, ...), outbound ones show the type. `--json`
stays one entry per stored edge. A hit with no purpose ends in ` — _not enriched_` (plain text only;
in `--json` its `purpose` stays absent or null); the `code-graph-retrieval` skill (when run) reports the ones an
answer used as an "enrich only" gap (see the `scribe` skill row below). The `~N tokens`
figure in the totals line is the size of the printed output, after `--max-tokens` trimming. The thin-result enrichment warning is appended after that figure, so
it is not counted in it (~14 tokens).

### Sharing a graph (`.ast.json` is a local cache)

`<concept>.ast.json` is a local cache, like `graph.db`. It is not shared through git: code-graph writes
`/*.ast.json` into `<configRoot>/scribe-output/.gitignore` (under its own header, separate from the state-file
lines), also when `dbPath` puts the store elsewhere, so a new concept's graph stays out of git. Only
`scribe-output/<concept>.enriched.json` is committed, because it cannot be regenerated.

- A fresh clone or worktree has no `.ast.json`: run `extract` then `apply` for each concept. Until then
  `apply`, `enrich`, `drift`, `skills status` and the query commands say the graph is not built and name
  `extract` then `apply`; `status` reports `graph: not built` (JSON `notBuilt: true`), never stale. The query
  commands say `the graph is not built (the store is empty)` only when the store holds no vertex and no doc row.
- A project that already tracks `.ast.json` files keeps them until someone untracks them. Nothing is
  untracked automatically: the hook's notice (once per HEAD) names the tracked files with
  `git rm --cached <files> && git commit -m 'stop tracking code-graph state files'`, which only you run.
  Until then they are refreshed and committed as before. After you untrack them they stay out of git.
- A new concept's `.ast.json` is ignored even in such a project, so it never goes into a commit.

Re-running `extract` on an unchanged concept rewrites its `.ast.json` byte-for-byte identical. Vertices and
edges carry no per-run timestamps (`apply` stamps the store with its own time), both lists are sorted by
`_key`, and the whole `meta` block (`extractor_version` + `extracted_at`) is kept as-is when vertices, edges and
skill are unchanged. Editing one file touches only that file's vertices and edges plus `meta`. `skills status`
reports `meta.extracted_at` as the time of the last real change.

`meta.extractor_version` means "the version that last changed this file's content". The file carries
no per-vertex `extractor_version`; `apply` stamps the store's per-vertex `ast.extractor_version` from
`meta`. Older files that still carry per-vertex values keep applying (the per-vertex value wins).

In a local install nothing here is committed, so `.ast.json` and `.enriched.json` are not shared through git; see
`docs/installation.md`, "Local install".

### Cross-concept edges

`extract` records a call into a file owned by another concept as an edge with `crosses_concept: true`,
so `query cross`, `impact` and `concept` see it with no enrichment (since 0.3.27).

- **Owner rule.** A file matched by several concepts' globs belongs to the first one in
  `scribe.config.json` order, the concept being extracted and docs-only concepts excluded. A file the
  extracting concept matches itself resolves locally: the local match wins.
- **Target not applied yet, or archived.** The edge is kept in the `.ast.json` and the store; the target
  key is deterministic, so the other concept's `.ast.json` is never read. Queries hide an edge whose far
  vertex is missing or archived, and show it once that concept is applied and the vertex is live.

## Plugin surface

Everything a user can invoke from the plugin. `/graph` is the only slash command; the rest are skills
(slash-invocable). `/graph`, `code-graph-retrieval`, `write-concept-overview` and the lifecycle trio are
hidden from the model and must be typed by the user.

- `/graph <query>` — query the graph (user-only; Explore-agent fallback on exit 2/6)
- Concept skills: `create-concept-skills`, `update-concept-skills`, `update-single-concept-skill`,
  `add-concept`, `scribe` (incl. enrichment), `cleanup-skill`
- Human docs (user-run: `/code-graph:write-concept-overview <concept>`; Claude does not load it by itself): writes or updates `docs/concepts/<concept>.md` (diagram, worked
  example, box-to-files table); never referenced from a concept skill, not in the graph
- Design: `code-architecture-design`, `use-code-architecture-design-check` (the explore step is
  `code-architecture-design/references/explore-concepts.md`; design steps run `query impact` and `query cross`, never `search` or `query concept`)
- Retrieval (on demand, user-run: `/code-graph:code-graph-retrieval` or `/graph`; Claude does not load it by itself): `code-graph-retrieval`
- Advisory scan: `refactor-scout <scope-file>` — spawns its own read-only Haiku agents (`code-graph:refactor-scout`) over a list of files and prints a `PROPOSALS:` block for a person to triage; changes no code (see [`scout`](#scout-refactor-scout))
- Lifecycle: `code-graph-install`, `code-graph-update`, `code-graph-uninstall`

## CLI Reference

| Command                               | Example                                                              | Description                                               |
| ------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------- |
| `code-graph status`                   | `code-graph status`                                                  | Show store path, schema version, integrity and row counts |
| `code-graph bootstrap`                | `code-graph bootstrap`                                               | Create the graph store for the current project            |
| `code-graph reindex`                  | `code-graph reindex`                                                 | Rebuild the full-text index from the stored graph         |
| `code-graph extract <concept>...\|--all` | `code-graph extract workorder-store`                              | Extract AST → `scribe-output/<concept>.ast.json`          |
| `code-graph apply <concept>...\|--all`   | `code-graph apply workorder-store`                                | Apply enriched doc to graph (upsert + drift check)        |
| `code-graph drift <concept>...\|--all`   | `code-graph drift --all --json`                                   | Show drift without applying (alias for `apply --dry-run`) |
| `code-graph refresh-skills`           | `code-graph refresh-skills --json`                                   | Extract + apply every applied concept whose SKILL.md changed; renames deferred (exit 10) |
| `code-graph enrich targets <concept>` | `code-graph enrich targets workorder-store --summary --json`         | List vertices that need enrichment (lazy; `--all`: every) |
| `code-graph enrich merge <c> <file>`  | `code-graph enrich merge workorder-store partial.json`               | Merge a partial enrichment into `<c>.enriched.json`       |
| `code-graph enrich prune <c> [--yes]` | `code-graph enrich prune workorder-store`                            | List (dry run) or drop orphaned entries `apply` cannot remap; `--yes` is refused in an unattended run |
| `code-graph search "<query>"`         | `code-graph search "sync sends stale ops"`                           | Hybrid BM25 + multi-hop search                            |
| `code-graph query concept <name>`     | `code-graph query concept workorder-store`                           | Query a concept subgraph                                  |
| `code-graph query impact <symbol>`    | `code-graph query impact setWorkorderIndex`                          | Query impact of a symbol                                  |
| `code-graph query cross <a> <b>`      | `code-graph query cross workorder-store scheduler-store`             | Query cross-concept relationships                         |
| `code-graph query vertex <location>`  | `code-graph query vertex setWorkorderIndex`                          | Query vertex by location, name, or qualified name         |
| `code-graph query file <filepath>`    | `code-graph query file src/store/workorder.store.ts`                 | Query all live vertices in a file with their edges        |
| `code-graph catalog --json`           | `code-graph catalog --json --tsconfig tsconfig.app.json`             | Store-free ts-morph digest: units, exports, imports, fan-in/out, hubs (drives concept proposals) |
| `code-graph deps install`             | `code-graph deps install`                                            | Install pinned ts-morph into the plugin deps directory (`deps status` shows what resolves) |
| `code-graph scout <scope-file>`       | `code-graph scout .claude/epics/my-epic/scope.txt`                   | Prepare the refactor scout's Haiku session prompts for a list of files; calls no model |
| `code-graph scout --proposals [file]` | `code-graph scout --proposals scribe-output/scout/answers.md`        | Print one `PROPOSALS:` block with git-root-relative paths from the sessions' sections in the answers file (stdin without one) |
| `code-graph delete-concept <name>`    | `code-graph delete-concept workorder-store --yes`                    | Archive a concept's vertices/edges, remove it from config and artifacts; `--yes` without `--keep-enriched` is refused in an unattended run |
| `code-graph git <diff\|log\|show> [args...]` | `code-graph git diff --stat HEAD~3..HEAD -- src` | Read-only git for the unattended update run: refuses `--output` (exit 1), else runs git with the arguments as given and without the `GIT_*` program-running variables |
| `code-graph eval [--tasks <path>] [--store <stripped\|as-is>]` | `code-graph eval --store as-is`                      | Run layer-A eval harness; `stripped` (default) measures a temp copy without purposes/tags |

### Choosing the project (`--root`, `$CLAUDE_PROJECT_DIR`)

Every command (`status`, `bootstrap`, `extract`, `apply`, `drift`, `enrich`, `refresh-skills`,
`search`, `query *`, `skills *`, ...) loads `scribe.config.json` and the store of one project. The
starting directory is chosen in this order, then the usual walk up to the nearest
`scribe.config.json` runs from it:

1. `--root <dir>` (global, works before or after the command; must be an existing directory, else
   exit 1; an empty `--root ''` is an error too, exit 1, never a silent fallback)
2. `$CLAUDE_PROJECT_DIR`, which must be an existing directory (a stale or deleted value is ignored
   in every command). Beyond that, two rules:
   - **Read commands** (the graph commands and `skills list|state|check|status|agents|agents-discover`)
     use it only when a `scribe.config.json` sits at or above it, so a foreign value cannot redirect
     a command that needs an existing config.
   - **Create commands** (`skills stamp`, `skills agents-set`, which may write the first config) use
     it even with no config yet, so the first write lands at the project root rather than in
     whatever subdirectory the cwd happens to be.
   - **Exception, a linked worktree** (0.3.56): when the current directory is inside a linked git
     worktree (`git worktree add`) that is a different checkout of the same repository as
     `$CLAUDE_PROJECT_DIR`, the current directory wins. A worker's `$CLAUDE_PROJECT_DIR` is the main
     checkout, so its graph and skills commands act on the worktree it runs in and leave the main
     checkout untouched. `$CLAUDE_PROJECT_DIR` is still used from the same checkout (or a subdirectory
     of it), from a worktree of another repository, and outside any git repository. The graph commands
     and `skills` share this one rule.
3. the current directory

This lets a session whose cwd is the main checkout (and never `cd`s) work in a git worktree:
`code-graph extract --all --root ../wt`. Relative `--root` resolves against the cwd. Without `--root`
and without `$CLAUDE_PROJECT_DIR`, behaviour is the plain cwd walk.

The chosen directory becomes the process's working directory before the command runs (intended: the
config, store, git and tsconfig lookups all key off it). So **relative path arguments** (`eval --tasks`,
`enrich merge <concept> <file>`, `query file <path>`, `catalog --tsconfig`) resolve against the chosen
root, not the directory you invoked from, whether it came from `--root` or from
`$CLAUDE_PROJECT_DIR`. When both the cwd and `$CLAUDE_PROJECT_DIR` hold a config, the env var wins,
except for a cwd in a linked worktree of the same repository (above).
Pass absolute paths if the file lives outside the root. Only `--root` itself is resolved against the
invoking cwd.

### `skills` commands (concept skills, no graph needed)

Layer 1: these read SKILL.md markers (`metadata.type: concept-skill`, `version`, `last-update`) and
the `skills` block of `scribe.config.json`. They work in any repo — no store, no TypeScript, no
`node_modules`. Every one takes `--root <dir>` (default: `$CLAUDE_PROJECT_DIR`, then the nearest
`scribe.config.json`, then cwd).

| Command                                    | Description                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `code-graph skills list [--json]`          | Every concept skill under every nested `.claude/skills`                     |
| `code-graph skills state`                  | Repo-level list record (`{"present": false}` when none yet)                 |
| `code-graph skills stamp [skill...] [--bump minor\|major\|initial] [--sha <sha>] [--reviewed] [--print] [--in-worktree] [--json]` | Stamp skill markers (several share `--bump`/`--sha`); with no skill, the repo-level `skills` block. In a linked worktree an existing stamp is left for the main checkout (see "Linked worktree" below). Warns on a blind stamp (see below); exits 16 when no commit resolves (see exit codes) |
| `code-graph skills check [--json] [--strict]` | Concepts missing a SKILL.md, path mismatches, unmarked and docs-only skills, `badStamps` (a `last-update` that is empty or names no commit; `ok` false, `--strict` exits 1), `longDescriptions` (see "Description length" below; a warning only) and `oversized` (skills due for a cleanup, see "Cleanup of a skill that grew too long" above; a warning only) |
| `code-graph skills cleaned <skill>` | Record the skill's current size as its size after a cleanup, in its `metadata:`; version and last-update stay. `cleanup-skill` runs it. Exits 9 and prints the lines when the file cannot be written |
| `code-graph skills status [skill] [--json\|--summary]` | Per-concept version, last-update and commits since, over its globs, leaving out the commits that updated the concept's own SKILL.md (see "The count" below); with a skill, that concept only, naming each changed file with its commit count and the files only such commits touched (`covered`) |
| `code-graph skills agents`                 | The agents list agent notes may be written for (JSON array)                 |
| `code-graph skills agents-discover`        | Agents the project has (`.claude/agents` + maestro.json), read-only         |
| `code-graph skills agents-set [names...]`  | Replace the agents list (no names empties it)                               |
| `code-graph skills install-mode [local\|shared]` | The recorded install mode (shared by default); with a mode, records it (`local` also writes the `.git/info/exclude` lines). Needs git for `local` |
| `code-graph skills local-exclude [--show\|--remove]` | Local install: add the missing code-graph lines to `.git/info/exclude` (default), list them (`--show`) or remove code-graph's own block (`--remove`) |

Versions are `major.minor`: `initial` writes 1.0, a list-wide update bumps the minor, a single-concept
deep pass bumps the major. **A repo-level `skills stamp` without `--bump` refuses (exit 1, nothing
written) when a version already exists** in `scribe.config.json` or the legacy `.claude/concept-skills.json`;
with none it stamps 1.0. Pass `--bump minor|major` explicitly, or `--bump initial` to reset to 1.0 on purpose.

**Linked worktree.** In a linked git worktree (see the `--root` exception above), `skills stamp` on a skill that already
has a stamp, and the repo-level `skills stamp`, write nothing, exit 0 and print one line:
`not stamped: <skills> (linked worktree: the main checkout stamps after the merge; --in-worktree stamps here)`
(`--json` gives `{ written: false, skipped, reason }`). A skill with no stamp yet (created on the branch) still gets its
initial stamp. `--in-worktree` stamps anyway, for a person who works only in worktrees; the update runner never passes
it. `skills stamp --print` on a stamped skill there prints `not stamped`. Stamping by directory name works as before.
A run's report and `--finish-update` (stdout, `--json` `note`) list what is left to the main checkout under
`linked worktree: not stamped, left for the main checkout to stamp after the merge`.
The main checkout behaves as before.

**Description length.** A concept skill's frontmatter `description` is loaded into every agent's skill
listing, so it is as short as possible while it keeps one sentence on what the concept covers and its
"Use when..." trigger words, and never over 300 characters. `skills check` lists each concept skill over 300
(not one at exactly 300; a `>` / `|` block or a wrapped value is measured whole, a quoted value without its
trailing `# comment` and with its double-quoted escapes read): text `long-description <concept>: <path>: ...
(warning)`, `--json` `longDescriptions: [{ concept, path, length }]`, where `concept` is the concept key or a
docs-only skill's id. A concept's declared SKILL.md that has no version marker yet is measured too, under its
concept key. It never makes `ok` false, so `--strict` still passes. The create, update and cleanup flows write
descriptions within the limit and move dropped detail into the body.

**The count (0.3.63).** A commit counts toward a concept's `commits` and `files` when it touched the concept's
globs and did **not** make a real update of that concept's own skill. A real update is a change to the SKILL.md
of that commit beyond its `metadata.version` and `metadata.last-update` lines, or a change to one of its
`sub-concepts/*.md` files; a commit that changes only the stamp lines still counts. Each concept checks its own
skill: a commit that updates skill A and changes code of concept B still counts for B. A merge commit counts only for a change of its own under the globs (a conflict
resolution); what it brings in is counted on the commits that made it. The same count drives the hook's update
trigger and the runner's list of concepts behind HEAD, so a concept whose commits all updated its skill starts no
run. A local install keeps the old count (its SKILL.md is untracked, so its history cannot be read), and says so
in its output.

`skills status <skill>` (id, directory or SKILL.md path, resolved like `stamp`) shows that concept only: each
changed file in `<last-update>..HEAD` with its commit count, then the unchanged mapped files (capped at 10), under
a `since stamp <sha8> (git):` label (printed only when a stamp exists and the changed or unchanged list is non-empty): that list is committed git state only. When an `.ast.json` with
`meta.files` exists, a second section `unextracted (working tree vs last extract):` lists each file as
`changed`, `new` or `removed` (capped at 10, `+N more`), so uncommitted edits and untracked files show up there.
A file in that section is dropped from the `unchanged` text list (it is not unchanged since the extract);
`--json` `filesUnchanged` stays the raw git list. With no usable `.ast.json` the section is absent.
`--json` adds `filesChangedCounts: [{path, commits}]` per concept (`filesChanged` is unchanged) and, for the
single-skill form, `filesUnchanged`. The full text view lists the first 10 changed files under each concept,
then `+N more`. `--summary` stays counts-only.

**Blind-stamp warning.** `skills stamp <skill>` compares the previous `last-update`..HEAD: when files in the
concept's globs changed and the skill (its SKILL.md or a `sub-concepts/*.md` file) neither changed in that window
nor has an uncommitted change (staged or unstaged), it prints a warning naming the files on stderr, still writes and exits 0; the JSON result gains
`warning: { reason: "mapped-files-changed-skill-unchanged", files[] }`. Changed `version:` and `last-update:` marker
lines do not count as a SKILL.md edit, so a bare re-stamp cannot clear the warning. `--reviewed` silences it, and is for
after you read the SKILL.md against those files. No check for an unstamped skill, a docs-only skill (no
globs) or an unknown or malformed previous sha. A blocked write still exits 9 and prints the lines, plus the
warning. It never refuses a stamp. Known limit: the first re-stamp after a skill is created gives no
warning, because the commit that added the SKILL.md counts as an edit.

**Untracked SKILL.md (local install).** When a concept's SKILL.md exists but git does not track it, `skills status`
sets `skillUntracked: true` on that concept (`--json`) and prints a `note:` line under it. The commit window over the
concept's code globs is still right. Whether the SKILL.md changed with the code cannot be told, so the blind-stamp check
and the stamp-without-session check are skipped and no stale or fresh verdict is given for that part. `skills stamp`
prints the same note on stderr (a `--reviewed` stamp prints none).

**Several skills.** `skills stamp a b c --bump minor` resolves and computes every stamp first; any target
that fails there exits 1 with nothing written (`nothing stamped, N of M skill(s) failed:` and one line
each). Then each is written in turn, and a blocked write does not stop the rest. Text prints
`stamped <path>  v<version>  written|unchanged` per written skill, then every blocked skill under one
header, `N stamp(s) computed, not written; apply these lines by hand with Edit:` (per skill:
`not written: <path>`, `reason:`, the heading and lines as for exit 9 below). `--json` gives
`{ stamped: [{ path, version, lastUpdate, written, warning? }], blocked: [{ path, version, lastUpdate,
reason, heading, lines, warning? }], failed: [{ path, error }] }`. `--print` lists every skill as blocked
(reason `--print: write skipped`) and exits 0. Exit 0, 9 when any write was blocked, 1 when another
write error happened (it wins over 9; the other skills are still written).

### Concept-skill skills (plugin)

The plugin wraps the `skills` commands in skills that call only its bundled CLI
(`plugin/scripts/code-graph.cjs`). All work with no tsconfig; staleness then comes from the git-diff
window of `skills status` and the graph steps are skipped.

| Skill | Use | Version effect |
| --- | --- | --- |
| `create-concept-skills` | No list yet: catalog → proposal → `scribe.config.json` + SKILL.md skeletons → `bootstrap`/`extract`/`apply` | repo and skills stamped `1.0` (`--bump initial`) |
| `update-concept-skills` | List exists, code moved: `skills status --json` / `drift --json`, revise, `extract` + `apply` (no enrichment unless asked). Unattended rules: `references/unattended.md`; finishing an earlier run: `references/finish-incomplete-run.md` | `--bump minor` |
| `update-single-concept-skill` | One thin skill or a reported gap: deepen from `query concept` / `impact`. An "enrich only" gap just enriches the named vertices (`enrich merge` + `apply`), no SKILL.md edit | `--bump major` (none for "enrich only") |
| `scribe` | Skill vs `docs/` placement; extract + apply after a SKILL.md (enforced by the Stop hook); gap channel (incl. "enrich only" gaps for un-enriched search hits); enrichment procedure | none |
| `cleanup-skill` | Building block the flows call | none |
| `code-architecture-design`, `use-code-architecture-design-check` | Design gate and brief; explore is `references/explore-concepts.md`; design steps use `query cross` / `impact` only | none |
| `refactor-scout` | Advisory `PROPOSALS:` block for a scope file, from its own Haiku agents; needs an index and a `tsconfig` key in `scribe.config.json`, else it says so in one line and stops. A person triages the output; it changes no code | none |
| `code-graph-install` / `-update` / `-uninstall` | Enable/check/disable the plugin per project; install first asks local (nothing committed) or shared (default), and migrates `.claude/concept-skills.json` into `scribe.config.json` keeping its version; update suggests `code-graph:scribe` in a Maestro scribe agent that lacks it; uninstall offers to remove the local exclude block | none |
| `add-concept` | Add one concept to an existing config via seed-driven expansion (`/add-concept [seed]`) | none (hands off to `update-single-concept-skill` for the SKILL.md) |

`skills status --summary` is the compact form (implies JSON; about 2 KB for 16 concepts against 30+ KB
for `--json`): `{head, list: {v, at, commits}, concepts: [{id, v, at, commits, files, graph?: {vertices,
enriched, changed, stale}, unextracted?: {changed, new, removed}}]}`. `commits: null` means the window could not be counted. The update flows
use it; reach for `--json` only for one concept's file list.

Search index format: the FTS row format is recorded in the store's `meta` table (`fts_format`). When
`search` finds it missing or older (a store indexed before 0.3.18, e.g. one built by 0.3.15), it rebuilds the
index once; if the store cannot be written it prints one line to stderr saying to run `code-graph reindex`.
That hint only covers lock/busy-type write failures. A truly read-only `graph.db` (file or directory
permissions) fails earlier, in `bootstrapStore`, before `search` reaches the index check, so the hint
never appears for it.

`skills status --json` also carries, per concept, a `graph` block when a store exists:
`{ extracted, extractedAt, enriched, vertices, enrichedVertices, changed, stale }` (`changed` is the
same ast.json-vs-store count as `drift`, so extract first). A recorded `last-update` sha that is
malformed or unknown to git yields `unknownFreshness: true` (`reason: "malformed-sha"` or
`"unknown-commit"`, `commitsSince: null`) instead of an error. Docs-only concepts have no `graph` block.
Each concept also carries `unextracted: { changed, new, removed, files[] }` (text form
`unextracted: N changed, N new, N removed file(s)`): source files changed since the last `extract`,
which `graph.changed` cannot see. Null until the next `extract` records `meta.files` (docs-only concepts included, 0.3.71).

### `scout` (refactor scout)

Two forms: `code-graph scout <scope-file> [--json]` and `code-graph scout --proposals [answers-file]` (below). The
scope file is optional only with `--proposals`; `scout` with neither exits 1. The first form does the part of the `refactor-scout` skill that costs no model
call. The scope file holds one existing file per line, relative to the git root, the nearest directory
at or above `scribe.config.json` that holds `.git` (the config's own directory outside a git repository).
A relative `<scope-file>` resolves against the project. A config in a git subdirectory needs an absolute
`<scope-file>`, and the session started in that subdirectory or `--root`: from the git root the config is not
found (exit 5), and a relative `<scope-file>` does not resolve from the git root (exit 11 if it is not in the
config directory). The command writes one prompt file per session to
`scribe-output/scout/session-<n>.md`, replacing the previous run's, and prints the plan: a `root: <git root>`
line, an `answers: <path>` line (the absolute `scribe-output/scout/answers.md` the skill writes the returned
sections to, printed only when a session is planned) and one `session <n>: <prompt file>: <files>` line per session. The skill spawns the sessions, one
read-only `code-graph:refactor-scout` agent each (`plugin/agents/refactor-scout.md`: Haiku, `Read`, `Grep`,
`Glob`). Every path in the plan and the prompts is relative to the git root, so proposals use the scope's paths.

- **Scope:** blank lines mean nothing. A line that is absolute, leaves the repository, or is not an existing
  file is named under `skipped lines:` with its reason, and the run goes on. So is an existing file outside the
  config root, with `scribe.config.json` in a subdirectory of the repository: no index of this config can hold it.
- **Index:** a file the catalog does not cover (generated, for example) is ignored and counted under `ignored:`.
- **Split:** up to 11 indexed files form one session. A larger scope is cut along its import links into groups
  of at most 11; small groups share a session. A run spends at most 5 sessions (55 files), and the files of
  the smallest sessions past that are named under `not scanned:`.
- **Nothing to scan:** when no session remains the plan ends with one `nothing scanned: <why>` line, exit 0. It
  never prints `PROPOSALS: none`, which means a scan ran and proposed nothing: an empty or unscannable scope
  says nothing about the code.
- **Primer:** per session, fan-in and fan-out, hubs, import cycles, exports no other source file mentions,
  cross-concept import edges and `query cross`. Concepts and cross-concept relations come from the store,
  which holds no import edges; the rest comes from the catalog, so `ts-morph` must resolve (`deps status`).

`--json` prints `{ root, scope, sessions: [{ prompt, files }], answers, notScanned, ignored, skippedLines: [{ line, reason }], nothingScanned }`.
`nothingScanned` is the reason, or `null` when a session was planned; `answers` is `null` when none was.
Exit codes: 0, 1 (an unexpected failure, one `scout failed:` line on stderr), 3 (store written by a newer
code-graph), 5 (no `scribe.config.json`), 8 (no `node:sqlite`), 11 and 12 (see Troubleshooting).

`code-graph scout --proposals [answers-file]` is the skill's last step, and calls no model and opens no store.
The answers file (the plan's `answers:` path, which the skill writes with its Write tool so the step is one plain
command its `allowed-tools` match, with no heredoc) holds the `PROPOSALS:` sections the sessions returned, one
after another; with no file argument they are read from stdin. An answers file that can't be read is exit 1,
one stderr line. It prints one block: `PROPOSALS:` and
every bullet found after a `PROPOSALS:` line, prose or not (`- `, `* `, `1. ` or `1) `, each printed as a `- ` line;
only lines that are not bullets are dropped), or `PROPOSALS: none` when there is none.
Each line's path (the text before the first `: `, an optional `:<line>` or `:<line>-<line>` suffix kept
apart and backticks around the path dropped, whether the suffix sits inside them or after them: `` `a.ts:12` ``
and `` `a.ts`:12 `` both print `a.ts:12`) is made relative to the git root: an absolute path inside the repository
loses the root, `./` and `a/../` are normalised, and with `scribe.config.json` in a subdirectory a relative
path is taken from the git root when it exists there, else from the config root when it exists there (for a
file neither has, the same test runs on its directory; the git root wins a tie). A `../` path is judged from
the config root, so `../shared/x.ts` from `pkg/` prints `shared/x.ts`; the repository root itself prints `.`.
An absolute path outside the repository, or a relative one that leaves the git root from the config root, is kept as given and named before the block on one
`outside the repository: <n> path(s) kept as given: <paths>` line. The rest of each line is kept as returned. There is no realpath: a path written through a symlink or macOS's
`/tmp` (`/private/tmp`) alias does not match the git root's spelling, so it is kept as given and named as outside the repository.
It takes no `--json` (exit 1).
Exit codes: 0, 1 (a scope file or `--json` given), 5 (no `scribe.config.json`), 8 (no `node:sqlite`, as for
every `scout`), 13 (no `PROPOSALS:` line on stdin: no session answered, so nothing is printed on stdout and
never `PROPOSALS: none`).

### `query vertex` calling forms

The `<location>` argument supports four forms. Detection: if the segment after the last `:` is numeric, it's filepath:line. Otherwise it's a name lookup.

| Form | Example | When to use |
|------|---------|-------------|
| `<filepath>:<line>` | `code-graph query vertex src/store/workorder.store.ts:42` | Jump to vertex covering a specific line — e.g. from editor cursor or a stack trace |
| `<name>` | `code-graph query vertex setWorkorderIndex` | Quick lookup by symbol name — exits 4 with candidate list if ambiguous |
| `<concept>::<name>` | `code-graph query vertex workorder-store::setWorkorderIndex` | Disambiguate when the same name exists in multiple concepts |
| `<filepath>:<name>` | `code-graph query vertex src/utils/workorder-store.ts:setWorkorderIndex` | Disambiguate when the same name exists in multiple files of one concept (e.g. util vs store-action) |

### Common options

- `--max-tokens <n>` — truncation budget (default 3000). Applies to `search` (markdown and `--json`);
  `query concept|impact|cross|vertex|file --json` ignore it
- `--json` — emit structured JSON instead of markdown. `search --json` is trimmed to the budget (lowest-ranked
  hits first, then skill bodies, then edge lists) and adds `truncated: true` plus
  `dropped {hits, edges, clusters, skillBodiesTruncated, gaps}` when it trims. The budget bounds the whole
  payload (about 4 bytes per token). `gaps` is compact (`{enriched, enrichable, concepts: ["<concept>: <status>
  <enriched>/<live>", ...]}`, one line per concept with a gap, none listed twice) and is cut first when over
  budget: first to the concepts the results are about, then to the counts alone (`dropped.gaps` = lines cut);
  `strength` is always kept. The remaining fixed floor is the empty result skeleton (roughly 150 tokens);
  under extreme budgets the best hit may be dropped
- `--direction in|out|both` — impact direction (query impact)

## `/graph` Slash Command

User-only: Claude never starts it (`disable-model-invocation: true`). Routing logic (inside `plugin/commands/graph.md`):

- First token is `concept`, `impact`, `cross`, or `vertex` → `code-graph query <args>`
- Otherwise → `code-graph search "<args joined>"`

## `scribe.config.json` Reference

```json
{
  "project": "string", // project name, used in messages and skills
  "dbPath": "string", // optional: store location, default scribe-output/graph.db
  "tsconfig": "string", // optional: path to tsconfig (relative to config root); omit for docs-only repos
  "skillsDir": "string", // optional: base dir for SKILL.md files
  "concepts": {
    "<concept-name>": {
      "globs": ["src/**/*.ts"], // files to include in this concept
      "skill": "path/SKILL.md" // optional: else the marked skill named <concept>, else <skillsDir>/<concept>/SKILL.md
    }
  },
  "skills": {
    // optional: concept-skill list state, written by `code-graph skills stamp` / `agents-set`
    "version": "1.2", // major.minor
    "last_update": "<sha>", // commit the list was last reconciled against
    "agents": [] // agents that may get agent notes
  }
}
```

A legacy `.claude/concept-skills.json` is still read as a per-field fallback for `skills`; it is never
written, and the first write of the block seeds from it. Commit the block — `last_update` describes
the repo's history.

## Troubleshooting

| Exit code | Meaning                 | Fix                                          |
| --------- | ----------------------- | -------------------------------------------- |
| 2         | *retired*               | Was "ArangoDB unreachable"; no longer emitted |
| 3         | Store written by a newer code-graph | Upgrade the CLI. Every store command reads the stored version first and leaves a newer store unchanged |
| 4         | Ambiguous symbol        | Qualify with concept: `impact concept::name` |
| 5         | No `scribe.config.json` | Create one at project root                   |
| 6         | Zero search results     | Rephrase query or use Explore agent          |
| 7         | `search` low confidence | Results are printed, but the top cluster is a weak match or its concept is un-enriched (`LOW_CONFIDENCE_MIN_SCORE`, `LOW_CONFIDENCE_MIN_ENRICHED` in `query/search.ts`). Verify with grep or the concept's SKILL.md. `--json` sets `low_confidence: true` and `low_confidence_reason`. An exact symbol-name hit and a docs-only concept are never low confidence |
| 8         | `node:sqlite` unavailable | Any command that opens the store (`search`, `query *`, `status`, `bootstrap`, `reindex`, `apply`, `drift`, `enrich *`, `eval`, `delete-concept`, `scout`) on a Node without `node:sqlite`. One stderr line names the requirement: Node >=22.5, no `--no-experimental-sqlite`. Check with `node --version`. `skills *`, `deps *`, `extract` and `catalog` never open the store and still run |
| 9         | Computed, not written | `refresh-skills --install-staged`: a write was refused; install each staged file with the Write tool (see **Installing a staged draft**). `skills stamp`: the sandbox blocked the SKILL.md write (EROFS/EPERM/EACCES). Output: `stamp computed, not written: <path>`, `reason:`, then `set exactly these lines in its metadata block:` and the lines (unmarked skill: `replace the metadata block (or add it to the frontmatter) with exactly:` and the whole block). Apply them with Edit, then re-run `skills status`. `--print` computes and prints without writing (exit 0); `--json` gives `{ stamped, version, lastUpdate, written: false, blocked: { reason, lines } }`. With several skills, every blocked skill's lines come back in one result (see **Several skills** above) |
| 10        | Renames deferred        | `apply --defer-renames` (or `refresh-skills`) found rename candidates and left the store unwritten for that concept (when an orphan remap was persisted, `scribe-output/<concept>.enriched.json` was updated). Run `code-graph apply <concept>` in a terminal and answer the prompts; do not use `--approve-drift` |
| 11        | `scout`: no scope file  | The scope file is missing or unreadable. One stderr line names it. Nothing is written |
| 12        | `scout`: no primer      | No `tsconfig` key in `scribe.config.json`, a declared tsconfig missing on disk, no index (no store, or one with no live vertex), or the catalog failed (`ts-morph` missing, broken tsconfig). One stderr line starting `refactor-scout not run: `, no proposals. The key comes first and nothing auto-detects a tsconfig for it: without the key `extract` makes every concept docs-only, so add it, then run `extract` + `apply`. For no index, run `extract` + `apply`; otherwise fix the tsconfig. The scout does not run without its primer, because the bench never measured that form |
| 13        | `scout --proposals`: no section | Stdin held no `PROPOSALS:` line, so no session answered. One stderr line, nothing on stdout. Pass the sessions' returned sections; when every session failed the skill prints its `nothing scanned:` line instead |
| 14        | Update run not claimed  | `refresh-skills --claim-update`: the refresh-skills lock is held, another update run has not finished, or one started within the minimum interval. One line `update run not claimed: <reason>` (`{ claimed: false, reason }` with `--json`). Skip the update; the next stop or task retries |
| 15        | `.ast.json` written by a newer code-graph | `extract` found `scribe-output/<concept>.ast.json` with a `meta.extractor_version` newer than the running code-graph and left it untouched (an older build, such as a stale plugin copy in a worker image, must not replace a newer build's graph). stderr names both versions: update the code-graph plugin (or the plugin copy a worker image carries), then run `extract` again. A same or older recorded version extracts as before. A batch extracts the other concepts and exits 15 when any concept was refused (even if another failed for a different reason) |
| 16        | `skills stamp`: no commit to record | Every stamp form (one skill, several, the repo-level record, `--print`) writes nothing. HEAD does not resolve (no commit yet, or outside git) and no `--sha` was given, or `--sha` is not a hex object name of a commit git confirms (an abbreviated sha is fine; `HEAD~1` and other refs are refused). One stderr line `code-graph skills: nothing stamped: ...`. Pass `--sha <commit>` naming a commit of the repository. Checked before the other stamp errors, so it wins over e.g. a missing `--bump` |

## Zed editor LSP

Surfaces code-graph metadata as hovers, code-lens, and jump-to-definition in TS/TSX/JS/JSX buffers.
