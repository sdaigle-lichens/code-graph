---
name: code-graph-update
description: "Checks that this project's code-graph setup is current: the plugin is enabled, any legacy .claude/concept-skills.json is migrated into scribe.config.json, the agents list is up to date, the ts-morph deps dir is readable from the session, and the concept-skill list is not behind HEAD; in a Maestro project, suggests loading code-graph:scribe in the scribe agent and the experimental refactor-scout end_skills.maestro_manager entry. Repairs the setup and points at update-concept-skills for the content. Use when the user runs /code-graph-update or after updating the code-graph plugin."
disable-model-invocation: true
---

# Code Graph Update

Bring the project's code-graph **setup** up to date. This skill never researches or rewrites concept
skills; that is `update-concept-skills`.

Every CLI call is `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" …` (written `cg`), each alone
in its own Bash call.

## User's intention

$ARGUMENTS

## Workflow

0. **Local or shared?** Run `cg skills install-mode`. `local` means nothing of code-graph is
   committed: the plugin entry lives in `.claude/settings.local.json` (use it wherever this skill says
   settings.json), and nothing below may touch a tracked file or `.gitignore`; run
   `cg skills local-exclude` to refresh the `.git/info/exclude` lines. `shared` is today's behaviour.
   Say which one the project is in the report.

1. **Plugin enabled?** Read `${CLAUDE_PROJECT_DIR:-.}/.claude/settings.json`. If `enabledPlugins`
   lacks `"code-graph@code-graph": true` (or the marketplace name the plugin was installed from), say
   so and offer to add it exactly as `code-graph-install` step 1 does.

2. **State.** Run `cg skills state`.
   - `{"present": false}`: no list recorded. Offer `create-concept-skills`. If marked concept skills
     already exist (`cg skills list`), say `cg skills stamp --bump minor` records the list at the right
     version once they are reconciled; never invent a record and never stamp bare.
   - `source` is `.claude/concept-skills.json`: the legacy file is still the only record. Offer the
     migration of `code-graph-install` step 2 (`skills agents-set` with the same agents — version
     carried unchanged).

3. **Agents list.** Compare `cg skills agents` with `cg skills agents-discover`. Show any project
   agent not in the list and any listed agent that no longer exists. Ask before changing; apply with
   `cg skills agents-set <name>...`.

4. **Graph deps readable?** Only for a repo with a `tsconfig`, and before anything runs `extract`
   (`update-concept-skills` does). Run `cg deps status`:
   - `ts-morph: plugin …` or `project …`: fine.
   - `not loadable` (a deps dir `unreadable`) or `not visible`: the sandbox cannot read the deps dir,
     so `extract` would fail even though `deps install` already ran. Tell the user the absolute
     path(s) in the advice line to add to `sandbox.filesystem.allowRead` (offer the edit exactly as
     `code-graph-install` step 7 does), and do not suggest `deps install` for it.
   - `missing`: point at `code-graph-install` step 7 (`deps install` in the user's own shell).

5. **Freshness.** Run `cg skills status --summary`. `list.commits` is how far the list trails HEAD;
   each concept row shows its own `commits` and `files` count. This is a git-diff window over
   the concept globs, so it works with no tsconfig and no graph. A commit that made a real update of the
   concept's own SKILL.md (beyond its version and last-update stamp lines) is not counted, so a concept whose
   skill was updated with its code is not behind. In a local project the SKILL.md files
   are untracked, so a concept row may carry `skillUntracked`/a "not tracked by git" note: the commit
   count is still right, only what needs the SKILL.md's own history (the stamp-without-review check)
   cannot be told; pass that on, never read it as stale or fresh. Offer `update-concept-skills` when
   anything trails. Run `cg skills check --json` and mention concepts with no SKILL.md, path
   mismatches, unmarked skills or bad stamps (`badStamps`).

6. **Refactor scout at epic boundaries?** Only when `${CLAUDE_PROJECT_DIR:-.}/.claude/maestro.json`
   exists. Read it: `end_skills` and `start_skills` are objects keyed by caller, and only their
   `maestro_manager` lists run at epic boundaries. If `end_skills.maestro_manager` (missing counts as
   empty) does not contain `"code-graph:refactor-scout"`, suggest adding it there (and, optionally, to
   `start_skills.maestro_manager`): Maestro then passes the epic's scope file to `refactor-scout` at each
   boundary and saves its advisory `PROPOSALS:` list beside it. Warn against `end_skills.maestro`: that
   list runs at every task end with no scope file, so the scout stops at its own `no scope file given` line. Maestro reads these lists only when `maestro.json` is version 3; on an older file, say so and suggest nothing. Say plainly
   that this is **experimental**: epic-boundary use was never measured, it needs the code-graph index
   and a `tsconfig` key (without them each boundary saves one `refactor-scout not run: ` line), and it
   can repeat findings a person declined earlier, since it remembers nothing. Never edit `maestro.json`
   yourself: the user adds the entry, or the Maestro desktop app does. Record nothing when the user
   declines; the next run suggests it again. Already listed, or no `maestro.json`: say nothing.

7. **Scribe skill in Maestro?** Only when `${CLAUDE_PROJECT_DIR:-.}/.claude/maestro.json` exists
   (local and shared projects alike). Find the scribe agent's instance in `workflow_instances`
   (`agent` or `name` equal to `scribe`) and look at its `loaded_skills` (and `referenced_skills`).
   Maestro lists a plugin skill by its bare name (`scribe`) or its plugin-prefixed name
   (`code-graph:scribe`): either means it is already loaded. If neither is there, suggest adding
   `code-graph:scribe`: it brings the rule for where documentation goes (concept skills, `docs/`, or a
   referenced file), the `extract` + `apply` that must follow every SKILL.md write, and the gap channel
   working agents report skill gaps through. Say where: in the Maestro desktop app, open the workflow
   view, select the scribe instance and add the skill. **Never edit `maestro.json`.** Record nothing
   when the user declines; the next run suggests it again. Already loaded, no scribe agent or no
   `maestro.json`: say nothing.

8. **Report** what was checked, what was changed, and what is left for the user to decide.
