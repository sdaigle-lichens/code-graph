# Unattended mode of update-concept-skills

Read this whole file before any step of `SKILL.md` when the run is unattended. Steps named here are the
steps of `SKILL.md`; "the arguments" are what its "User's intention" section received; `cg` is the
command form it gives, unless the arguments name `command:` (first rule below).

Nobody answers questions in this mode, and nobody relays a proposal to a main session: the run goes to
the end and reports. Only **step 1's NO LIST stop** remains. Installing the plugin and writing the first
concept list (`create-concept-skills`) always ask the user; this mode never creates a first list.

- **The command (the hook's run).** When the arguments name `command: <node> <script>`, that text is
  `cg` for the whole run: type it exactly as written, then the arguments, one command per Bash call.
  `<node>` is the plain word `node` when the `node` on `PATH` is the runner's own binary, else that
  binary's absolute path; keep whichever the prompt gives, even when a hook or a rule suggests another.
  It replaces the `${CLAUDE_PLUGIN_ROOT}` form in `SKILL.md`, in every skill and file this run loads (scribe,
  `enrichment.md`, `cleanup-skill`) and in each subagent's prompt. Type no other form: the quoted
  `node "${CLAUDE_PLUGIN_ROOT}/…"` form fails the run's allow rule (and the variable may also point at
  another plugin version), as does a shell variable, a `cd` or a pipe. A denied `cg` call means the text
  differs from `command:`: retype it, and if it is still denied report the exact line under
  `incomplete:`. That goes for step 1's `cg skills list` too: a denied call is NO LIST only after the retype.
- **Claim the run first** so a session and the hook never do the same work twice. They share the
  refresh-skills lock and a minimum interval between runs (by default 60 minutes for a session's claim,
  240 for the hook's own run):

  ```bash
  cg refresh-skills --claim-update --concepts <concept>,<concept>
  ```

  Exit 14 = not claimed (another update is running, holds the lock, or started within the interval):
  stop and report the reason it printed. After the report, run `cg refresh-skills --finish-update`.
  **Exception, the hook's run:** when the arguments name `claimed: by the runner`, the runner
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
    SKILL.md, `--bump initial`, no enrichment. Its graph is step 6's job in a session's own run; the hook's run
    follows **Skill text only** below, its one exception included.
  - **Remove** a concept only when its globs match no file at all now **and** git shows its files were
    deleted, not moved: `cg delete-concept <name> --yes --keep-enriched` (the enrichment is moved to
    `scribe-output/deleted/`, never deleted).
  - **Moved files** (`cg git diff --name-status -M <lastUpdate>..HEAD` shows `R` lines out of a concept's
    globs) are a **glob revision** of that concept, never a remove plus an add: the files keep their
    concept, so `apply` re-keys their enrichment.
  - The `agents` list (step 4.5) stays a proposal: write it in the report, do not run `agents-set`.
- **Renames**: every `apply` in step 6 is `cg apply <concept>... --approve-unambiguous-renames`, never
  `--approve-drift`. A rename with exactly one candidate on each side is applied and its enriched entries
  are re-keyed. An ambiguous candidate does not block its concept: `apply` still applies the concept (exit
  0), leaves that rename unapplied, keeps its enriched entry in `scribe-output/<concept>.enriched.json` as an
  orphan and prints `Not applied: N ambiguous rename candidate(s)` with one `ambiguous:` line each. It
  also records them in `scribe-output/ambiguous-renames.json`, and every update report lists them until a
  person settles each with `enrich prune <concept>` (the hook run's report prints the full command) or a
  re-enrich. Copy the lines into the
  report under "ambiguous renames left for a person"; settle none of them yourself.
- **Staging (the hook's run).** When the arguments name `staging: <dir>`, a headless session cannot
  write under the project's `.claude/` (the sandbox and Claude Code's own protection refuse it, whatever
  the permission mode). So never Edit or Write a concept's SKILL.md there and never run `skills stamp`
  (per skill or repo-level). Write each revised or created SKILL.md **in full** to
  `<dir>/<concept>/SKILL.md`, and each revised or new sub-concept **in full** to
  `<dir>/<concept>/sub-concepts/<name>.md` (only the files you change; a revision may be sub-concepts
  alone). Link every new one from the SKILL.md or another sub-concept and add no link to a missing file,
  or the whole set of that concept is refused. Never delete, move or empty a sub-concept: name an obsolete
  one in its manifest entry, `"obsolete":["<name>.md"]`, for a person to remove. Then, as the last step
  before the report, write `<dir>/manifest.json`:
  `{"concepts":[{"id":"<concept>","action":"revised|created|stamp-only|untouched|failed","reason":"..."}]}`,
  one entry per concept in scope and per concept added (`stamp-only` = reviewed, prose still holds;
  `failed` = you could not produce it). The runner installs the staged files, stamps each `revised`,
  `created` and `stamp-only` concept, then extracts and applies every concept it stamped before it commits.
  A concept you removed from `scribe.config.json` (with `delete-concept`) gets an `untouched` entry with
  the reason `removed`: in an incomplete run, without it the removal stays uncommitted.
- **Skill text only (the hook's run).** Run no `cg extract`, `cg apply` or `cg drift`, in steps 3 and 6
  alike: read what moved as step 3.3 does, and give a concept with `unextracted` files or one never applied
  `stamp-only` (when its text holds) so the runner builds it. The one exception is a concept you add, when
  writing its SKILL.md needs the graph; that writes `<dir>/.ast/<concept>.ast.json`, never the checkout's
  file. Use only the tools and
  commands this skill names (`cg …`, read-only `git status|rev-parse|rev-list|ls-files`, Read, Glob,
  Grep); anything else is denied. Read history with `cg git diff|log|show <args>`: the plain
  forms are denied directly (their `--output` writes a file, which `cg git` refuses). Edit and Write work only under `<dir>/` and on
  `scribe.config.json`: an edit to any other file is denied, so never retry one; write it to staging or
  report it. The runner advances the repo-level record only when every entry succeeded. A missing manifest makes
  the run incomplete, and its report ends with a "To finish" section for each concept left undone. The
  runner already stamped, without you, any concept whose SKILL.md moved with its code (every commit since its
  last update that touched its files also made a real update of its SKILL.md); those are left out of your
  concept scope. Its check covers the concepts you were given, or those behind HEAD when none were given. The runner never installs a draft over a
  SKILL.md or sub-concept edited while you ran: that concept is left to finish (the draft is kept). One it holds no record
  for is installed, and the report says its stale-draft check was skipped.
  If `claude` is not logged in the runner ends the run as a skip (report `result: SKIPPED`), never an
  incomplete run: nothing is installed, stamped or committed, and the hook says so once per HEAD. You will
  never see this case yourself (no session did any work); a skipped run needs no "To finish".
- **Never advance the record over a failure**: the section of that name in `SKILL.md` applies in full.
- **Never orphan an enrichment entry.** `apply` prints a `note:` line for entries it could not remap:
  copy it into the report (in the hook's run the runner adds its own). Never run `enrich prune`, and never delete a `scribe-output/*.enriched.json`.
- **Never commit.** No `git add`, no `git commit`. In the hook's run (`claimed: by the runner`) the
  runner commits, after you end, the files of the concepts it finished, also when the run is incomplete,
  and nothing of a concept it did not finish; it commits nothing when a file of a finished concept (a
  `.ast.json` aside) was uncommitted before the run, and leaves `scribe.config.json` uncommitted when a
  change in it belongs to no finished concept. Otherwise, and in a session's own run, the user reviews the
  working-tree diff. A command in a report that untracks state files is the user's: never run it.
- **No enrichment.** Step 6's on-demand rule holds: this run enriches nothing by itself, not even for a
  revised concept or an ordinary skill gap. Only a reported `enrich only:` gap is enriched.
- **Known limit**: the quality of a concept-list reconcile run by Haiku (the scribe subagent's model) is
  unmeasured. Scoping each run to the touched concepts keeps it small, and the Stop hook's run catches
  what a scoped run left behind; review the run's commit or the working-tree diff.

## Report

Add to the report of `SKILL.md`: the concepts in scope and whether the run was claimed (or why not); the concepts
added and removed with the reason for each (and where `--keep-enriched` moved the enrichment); "ambiguous
renames left for a person" (each `ambiguous:` line, with `enrich prune <concept>` or a re-enrich to
settle it; `--finish-update` prints every unsettled one, from this run or an earlier one); every `note:`
line about enrichment entries `apply` could not remap; the obsolete sub-concepts (never deleted by a
run); the files the inline large-diff read left unread; the proposed `agents` list changes; and one closing line. In the hook's run:
"the runner commits the files of the concepts it finished; its report names the commit or why not". In a session's
own run: "changes left uncommitted; review the working-tree diff".
