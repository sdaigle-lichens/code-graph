# The refresh-skills hook

Loaded from the scribe skill when the hook's `code-graph` system message has an item under "Needs you" or
names an update run, and at the end of a task (the scribe flows' step 4).

The message is one list by section: "Needs you" (each item with the command to run after `→`), "Running in
the background", "Not finished" (tried again without the user) and "Done".

**The plugin's Stop/SubagentStop hook enforces the extract + apply rule** (`refresh-skills --hook`):
when a session or subagent stops, every already-applied concept whose SKILL.md changed is extracted and
applied. Running the two commands yourself still works and makes the doc searchable before the stop.

**The hook pauses while a task branch is unmerged.** When another worktree of the checkout has a branch
not merged into HEAD, the hook refreshes and starts nothing and writes nothing; its message names each
worktree path and branch. Merging the branch or removing the worktree resumes it. Commands you run
yourself are not paused.

**`.ast.json` files are a local cache, like `graph.db`:** code-graph has git ignore them
(`scribe-output/.gitignore`). Where git already tracks them, nothing is untracked: the hook names the
`git rm --cached` command once per HEAD (only the user runs it), and until then:

**The hook commits the tracked `.ast.json` files its refresh left different (0.3.63).** When the refresh leaves a
concept's `<concept>.ast.json` different from HEAD, the hook commits exactly those files, in one commit
`chore(skills): re-extract <concepts> after merge`, under the refresh lock and before it starts any update
run (so it also commits when a run starts). Its message names the commit, or the reason nothing was
committed for each concept. It is skipped, with the reason, during a rebase, merge, squash merge,
cherry-pick, revert or on a detached HEAD; with `CODE_GRAPH_AUTO_COMMIT=0`; in a local install; inside an
unattended run; when the file already had an uncommitted change before the refresh, or its removal is
staged; when its SKILL.md or mapped files had uncommitted changes (the extract read them); when git does
not track the file yet (an ignored one is never added or reported); or when less than 5 s of the hook's budget is left. The budget is 105 s of the
hook's 120 s timeout, and the commit gets at most 60 s. A refused commit is reported, not retried, and
hooks are never bypassed (no `--no-verify`). No other file goes into it.

**The hook never decides a rename.** A concept with rename candidates is left unapplied and named under
"Needs you". Have the user run `code-graph apply <concept>` in a terminal to answer
the rename prompts; never `--approve-drift` (it records a rename as an insert plus an archive and loses
enrichment). The concept stays unapplied until then, but the hook asks once per HEAD, and never at a
SubagentStop, in a subagent or in a non-interactive session: hooks never block and always exit 0.

**The hook also starts the update when concepts are behind HEAD.** When `skills status` shows concepts
with commits since their `last-update`, the hook starts one background `claude -p` run of
`update-concept-skills` in its unattended mode for those concepts, and says so in its message. A commit counts
toward a concept only when it did not make a real update of that concept's own SKILL.md (a change beyond the
`metadata.version` and `metadata.last-update` lines; a stamp-only change does not count as an update). So a
task whose commits updated its skills starts no run for them. A merge commit counts only for its own change
under the globs (a conflict resolution). A local install, whose SKILL.md is untracked, counts every commit. The run
is detached (the stop is not delayed) and holds the refresh-skills lock while it works; its report is
`scribe-output/update-skills-report.md`, announced at the next stop after it ends. The run commits the files
of the concepts it finished (`docs(skills): unattended update (...)`), complete or incomplete; an incomplete run commits by name only: a `sub-concepts/` file the runner did not install, or a concept added to `scribe.config.json` during the run, stays uncommitted and the report names it. The report and that message name the commit (with git's error text, trimmed, when git refused), or say why nothing was
committed (a file of a finished concept, other than its `.ast.json`, already uncommitted before the run; a
rebase, merge, squash merge, cherry-pick, revert or detached HEAD; a refused commit; or `CODE_GRAPH_AUTO_COMMIT=0`).
A modified `<concept>.ast.json` does not block: the runner re-extracts each concept it stamps and commits it,
unless the user staged its removal, which stays staged. The session's own extracts go to
`scribe-output/update-staging/.ast/`, so the checkout's `.ast.json` files do not change during the run. The
runner's state files are never committed; when git tracks one, the report and the hook (under the rename question's once-per-HEAD rule)
name the `git rm --cached` command. Only the user runs it. No run starts while the lock is held (the
message names its holder: kind of run, pid, start time, concepts), while another update (hook- or session-started) is
unfinished, or within the minimum interval since the last one started (240 minutes before a hook-started
run, 60 before a session's own claim; `CODE_GRAPH_UPDATE_INTERVAL_MINUTES` or `--update-interval` sets both). `CODE_GRAPH_AUTO_UPDATE=0` turns the trigger off;
`CODE_GRAPH_UPDATE_MODEL` picks the run's model (the `claude` CLI's default otherwise). The run is
`--permission-mode dontAsk`: it may edit only its staging directory and `scribe.config.json`, and
anything else is denied. Its prompt names the one code-graph command it may run (`command:`, `node`
(or the runner's Node by absolute path when `PATH`'s `node` is missing or another binary) and the CLI
path): the session types that text in place of the quoted `${CLAUDE_PLUGIN_ROOT}` form, which fails the
allow rule. The headless run cannot write `.claude/`, so it
stages its SKILL.md and `sub-concepts/*.md` files and a manifest in `scribe-output/update-staging/`; it
writes skill text only and enriches nothing. The runner installs, stamps, extracts and applies them
afterwards, and reports the run as incomplete (repo-level record untouched) when any concept failed, one of
its files was edited during the run (the runner does not overwrite it), or its staged set added a broken
sub-concept link. No sub-concept file is deleted: the report lists the obsolete ones for the user. Each
session's tokens, cost and model are in the report. An incomplete run's report ends with "To finish": each
unfinished concept, its staged files and the command or skill that finishes it; the lock is released
however the run ends. A staged set is installed with `refresh-skills --install-staged <concept>` (it
refuses a set whose target changed since it was staged): first Read `../update-concept-skills/references/finish-incomplete-run.md`, relative to this
file's directory. Before starting `claude`, the runner stamps by itself (no session) every concept whose SKILL.md
already moved with its code (every commit since its `last-update` that touched its files made a real update
of its SKILL.md, and no uncommitted change to them), among the concepts it was given, or those behind HEAD when
it was given none; with none left, no `claude -p` session starts. Its prompt carries `claimed: by the runner`: the runner already holds the claim and the lock,
so that session runs neither `--claim-update` nor `--finish-update` (the headless session cannot read
its environment, so the prompt line is the only signal). A session's own update claims the same lock and
interval (`refresh-skills --claim-update`), so a scribe run followed by its SubagentStop does the work
once.

**The hook's run also cleans up a skill that grew too long.** After its update, or alone when no concept is
behind HEAD, the run shortens at most one concept skill with `cleanup-skill` in its unattended mode, the one
furthest over its limit first, and commits it apart (`docs(skills): unattended cleanup (...)`). A skill is due
when its SKILL.md body is over 20 KB and was never cleaned, or grew 25% since its last cleanup and is at
least 10 KB; `sub-concepts/` counts apart, against 60 KB. The project sets the limits, or turns this off, in
`skills.cleanup` of `scribe.config.json`. A result that fails the runner's checks is dropped, the skill stays
as it was, and the hook tries it again after 24 hours at the earliest. The report's "Skill cleanup" section says why.

**The hook names a concept skill missing from `scribe.config.json`.** Such a skill has the
`type: concept-skill` marker but no concept, so no update or refresh ever covers it. It is named once.
Offer the user to declare it with `add-concept`; do not edit the config unasked.

**At the end of a task, update the concepts it touched.** Not in a linked git worktree: there, follow the
scribe skill's "In a linked git worktree" rules instead (no status-driven review, no stamp). On the main
checkout, run
`node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" skills status --summary`. When a concept the task
touched (its globs cover a file the task changed, or its SKILL.md was the subject) shows `commits > 0`
or a non-zero `unextracted` count, run `update-concept-skills` with
`unattended; concepts: <those ids>; report: <what the task changed>`, for **those concepts only**, never
the whole list: the Stop hook's background run catches the others. The flow claims the run first
(`refresh-skills --claim-update`); exit 14 means another update is running or ran within the minimum
interval, so skip it and say so. Nothing touched is behind: skip it. The unattended run applies
revisions, additions and removals, and leaves its changes uncommitted (only the hook's runner commits),
with no relay to the main session. An ambiguous rename does not block its concept: the concept is applied without it, the old
entry stays in `<concept>.enriched.json` as an orphan, and every update report (hook run or
`--finish-update`) lists it under "Ambiguous renames left for a person" until someone runs
`code-graph enrich prune <concept>` or re-enriches the new vertex. Never settle one yourself.
