# Stop task branches from conflicting on skill stamps and generated graph files

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Measured on the maestro repository since 2026-12-08: of 303 merges, 57 conflicted; 38 of those conflicted in a generated scribe-output/<concept>.ast.json, and 24 of the 32 conflicting SKILL.md files conflicted only on the version / last-update stamp lines. Remove both causes. This is a code change with tests, plus user-facing messages in source, docs, plugin skill files, this repository's concept skills, a version bump and a regenerated plugin bundle.

(1) Stamps are written on the main checkout only. In a linked git worktree, `skills stamp` on a concept skill that already has a stamp, and the repo-level `skills stamp` over an existing record, write nothing, exit 0 and say in one line that the main checkout stamps after the merge. A skill with no stamp yet (a concept created on the branch) still gets its initial stamp. An explicit flag stamps in a worktree anyway, for a person who works only in worktrees. The plugin's skill flows and the scribe skill say the same: in a linked worktree, fix only skill and sub-concept text that the task made wrong or that a reported gap names, with no review driven by the behind-HEAD status (main would repeat it), and skip stamp, extract and apply. Two exceptions: a skill created on the branch gets its initial stamp, and an `enrich only:` gap may run extract and apply there, because it needs a graph. That second exception holds only when git does not ignore the .enriched.json file of the concept; where it is ignored the result would vanish with the worktree, so nothing is enriched and the report names the gap as not done, to be enriched on the main checkout. After the merge, main stamps a concept whose commits all updated its skill, with no headless session. That does not happen today: the hook passes only behind concepts to the self-stamp, and a fully covered concept is not behind. So every update run that starts must also self-stamp the covered concepts whose recorded commit is older than their latest covered commit. Covered concepts alone never start a run. The rest is reviewed by the normal update run. Known and accepted: a major bump asked for on a branch becomes a minor one on main.

(2) An edit to a concept's sub-concepts/*.md counts as a real update of that concept skill, exactly as an edit to its SKILL.md does today, when deciding whether a commit leaves the concept behind and whether it can be self-stamped (ordinary commits and merge commits). In maestro since 2026-12-15, 35 merged branch/concept pairs had updated only sub-concepts and were still counted as behind.

(3) Concept .ast.json files are a local cache, like graph.db. Code-graph writes an ignore line for them in <configRoot>/scribe-output/, where they always are, also when dbPath puts the store elsewhere. They are their own category, not runner state files: the state-file matcher does not understand a leading wildcard, and the commit step leaves out every state file, which would stop tracked .ast.json files from being committed. .enriched.json stays tracked: it cannot be regenerated. Where git already tracks .ast.json files, nothing is untracked automatically: the once-per-HEAD notice that names tracked state files names them too with the `git rm --cached` command, which only the user runs, and until then they are refreshed and committed as today, so no project is left with permanently modified files. An ignored .ast.json is never added, committed or reported as left uncommitted. With no .ast.json (a fresh clone or worktree), every command that needs one says the graph is not built and names extract then apply; status and freshness output say not built, never stale. Tracked .ast.json files of eval and test fixtures stay as they are.

Not in scope: the pause of the hook while another worktree has an unmerged branch (user decision 2026-12-30: keep it as it is; if skills on main are seen to fall too far behind, limit it to 24 hours), and any change to a consumer project.

## Direction (manager review m021, round 1)

- Stamps in a linked worktree: only a person's explicit flag overrides the rule. The update runner never supplies it by itself, so a hand-run `--finish-update` in a linked worktree leaves already stamped skills and the repo-level record for the main checkout and says so. A skill with no stamp yet still gets its initial one.
- Every update run that starts self-stamps the covered concepts, a cleanup-only run included. Covered concepts alone still start no run.
- Accepted as is: the ignore line is written also where `.ast.json` files are tracked, so a new concept's graph there stays out of git.

## Acceptance criteria

- [ ] In a real linked worktree, stamping an already stamped concept skill, or the repo-level record, changes no file, exits 0 and prints one line naming the main checkout; an unstamped skill gets its initial stamp; the explicit flag stamps; the main checkout behaves as today
- [ ] A test with real git merges two branches that each edited different text of the same SKILL.md through the worktree flow: no conflict; the next hook-started run, started because another concept is behind, stamps the covered concept without passing it to the claude session; covered concepts alone start no run. The test goes through the hook's trigger, not only the runner
- [ ] A commit that changes a concept's code and only its sub-concepts/*.md does not leave the concept behind and can be self-stamped; a stamp-only edit still does not count; ordinary and merge commits are both tested
- [ ] A project with no tracked .ast.json gets them ignored, also with a custom dbPath outside scribe-output; a hook refresh and an unattended run there leave git status clean of .ast.json files and commit none
- [ ] A project that tracks .ast.json files gets the notice with the git rm --cached command once per HEAD, nothing is untracked for it, and refresh and commit behave as before; after the user untracks them they stay out of git
- [ ] With no .ast.json, apply, enrich, drift, status and the query commands name extract then apply, or report not built; none reports the concept as stale
- [ ] The skill flows, read in a linked worktree, stamp a skill created on the branch, ask for no status-driven review, and let an `enrich only:` gap build the graph it needs; where git ignores .enriched.json they enrich nothing there and report the gap as not done
- [ ] docs/usage.md (including the section on sharing a graph by committing .ast.json), docs/installation.md, the install and uninstall skills, the scribe and update skill flows, and the affected concept skills describe the new rules; nothing still says to share .ast.json through git
- [ ] Version bumped in the three version files together, bundle regenerated; just verify is green at the landing and just eval stays 8/8

## Touched surfaces

- packages/code-graph/src/skills/ (stamp command, report.ts behind and self-stamp rules) and tests
- packages/code-graph/src/scribe/state-ignore.ts, update-commit.ts, freshness and missing-graph messages in apply/enrich/unextracted, and tests
- packages/code-graph/src/cli.ts
- packages/code-graph/src/scribe/update-run.ts (self-stamp of covered concepts)
- plugin/skills/code-graph-install/SKILL.md, plugin/skills/code-graph-uninstall/SKILL.md
- plugin/skills/scribe/SKILL.md, plugin/skills/scribe/refresh-hook.md, plugin/skills/update-concept-skills/, plugin/skills/update-single-concept-skill/
- docs/usage.md, docs/installation.md
- .claude/skills/scribe-pipeline/, .claude/skills/concept-skills-layer/, .claude/skills/plugin-skills/
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)

## Blocked by

None — can start immediately
