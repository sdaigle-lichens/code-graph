# Offer a local install of code-graph that commits nothing

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Let a user install code-graph in a project without anything landing in git. At the very start, /code-graph-install asks whether to install code-graph locally (nothing committed) or shared (today's behaviour, the default). The answer is recorded in the project so every later run knows the project is local: code-graph-update, code-graph-uninstall, the Stop/SubagentStop hook-started unattended update run, and the CLI itself.

In a local install:
- the plugin is enabled in .claude/settings.local.json instead of .claude/settings.json;
- the graph store ignore line and every code-graph file (scribe.config.json, the concept SKILL.md files and their sub-files, scribe-output/*.ast.json and *.enriched.json, and the runner's state files) are listed in .git/info/exclude instead of .gitignore, so no tracked file is touched;
- the unattended update run never commits (as if CODE_GRAPH_AUTO_COMMIT=0) and never appends to a tracked .gitignore: its state-file ignore lines go to .git/info/exclude; its report says the project is local and that is why nothing was committed;
- skills status and the other freshness checks keep working when the SKILL.md files are untracked; where a check needs git history of a SKILL.md it cannot have, it says plainly what it cannot tell instead of reporting a wrong state (how the git-diff freshness window behaves with untracked SKILL.md files is assumed, unverified: check it first);
- the install report warns that new git worktrees (including Maestro task worktrees) and teammates will not see the config, the concept skills or the graph.

Uninstall in a local project removes the .git/info/exclude lines it added (offered, default no, like the other artefacts) and the settings.local.json entry. Converting an existing project between local and shared is out of scope: re-running /code-graph-install with the other answer is enough for now, and the task need not migrate files.

Also (added 2026-12-01, user's request, in both local and shared projects): /code-graph-update suggests loading code-graph:scribe in Maestro's scribe agent, as /code-graph-install already offers in its Maestro step. Only when .claude/maestro.json exists and its scribe agent does not already load code-graph:scribe: say what the skill brings (documentation placement, extract + apply after a SKILL.md write, the gap channel) and where to add it (the Maestro desktop app's workflow view). Like the refactor-scout suggestion: never edit maestro.json, record nothing when the user declines, say nothing when it is already loaded or there is no maestro.json. How maestro.json names a plugin skill in an agent's loaded skills (with or without the `code-graph:` prefix) is assumed, unverified: check it first so an already-loaded skill is recognised.

This touches the install, update and uninstall plugin skills, CLI code (the recorded mode, the runner's commit and .gitignore logic, freshness reporting) with tests, docs/usage.md and docs/installation.md, the regenerated plugin bundle, and a version bump.

## Acceptance criteria

- [ ] /code-graph-install asks local or shared before it writes anything; shared behaves exactly as today
- [ ] After a local install, git status shows no modified or untracked file caused by code-graph, before and after create-concept-skills, extract, apply and a hook-started update run
- [ ] The local choice is recorded in one place and read by code-graph-update, code-graph-uninstall and the update runner
- [ ] A hook-started update run in a local project commits nothing, writes no tracked .gitignore, and its report says why
- [ ] skills status in a local project either reports correct freshness for untracked SKILL.md files or says explicitly what it cannot determine; covered by tests
- [ ] The install report warns that worktrees and teammates will not see the code-graph files
- [ ] Uninstall offers to remove the .git/info/exclude lines and the settings.local.json entry it added
- [ ] In a Maestro project whose scribe agent does not load code-graph:scribe, /code-graph-update suggests adding it (never edits maestro.json, records nothing on a decline); silent when already loaded or with no maestro.json
- [ ] docs/usage.md and docs/installation.md describe the local install; bundle regenerated; version bumped in the three version files; just verify green

## Touched surfaces

- plugin/skills/code-graph-install/SKILL.md, code-graph-update, code-graph-uninstall skills
- packages/code-graph/src/skills (freshness, recorded mode), update-run / skill-refresh (commit and .gitignore logic) + tests
- docs/usage.md, docs/installation.md
- plugin/scripts/code-graph.cjs (generated bundle, shared)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version, shared; this task bumps)
- shares update-run, bundle, version files and docs/usage.md with 091: merge after 091, rebase onto it

## Blocked by

- `091-commit-each-stamped-concept-s-ast-json-re-extracted-after-the-stamp.md`
