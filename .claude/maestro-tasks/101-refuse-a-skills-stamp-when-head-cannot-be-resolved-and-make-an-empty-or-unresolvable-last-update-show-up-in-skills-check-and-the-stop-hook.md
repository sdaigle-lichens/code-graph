# Refuse a skills stamp when HEAD cannot be resolved, and make an empty or unresolvable last-update show up in skills check and the Stop hook

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Reported 2026-12-13 by a session in the maestro repo (where code-graph is installed): a host worker in a git worktree ran skills stamp while git rev-parse HEAD failed (cause unconfirmed, possibly the sandbox), and its commit 7480fbf7 stamped two concept skills with a blank last-update. Both then read commits: null in skills status and stayed out of freshness tracking until someone re-stamped them by hand. Verified in this repo's code:
- The skills module's headSha helper returns an empty string when git fails, and the stamp command uses `--sha` or that value, so it writes an empty last-update and exits 0. The per-skill single target, the per-skill batch and the repo-level stamp (scribe.config.json skills.last_update) all share this path.
- The update runner's conceptsBehindHead filter treats an uncountable window (commitsSince null) as 0 commits behind, so the Stop hook never picks such a concept up. The update-concept-skills plugin skill documents the opposite (commits: null = treat as stale).
- skills check (checkConceptSkills) reports missing skills, path mismatches, unmarked and docs-only skills, but never looks at last-update, so it returned ok: true with both blank stamps present.

Build three fixes in one change:
1. skills stamp refuses, writing nothing, when no commit resolves (no --sha given and HEAD cannot be read, or a given --sha does not resolve to a commit): a non-zero exit with one line saying git could not resolve HEAD and naming --sha as the way out. This applies to every stamp form (single, batch, repo-level). Pick the exit code consistently with the existing skills exit codes and document it in docs/usage.md.
2. The Stop hook's behind list counts a marked concept skill whose last-update is empty or does not resolve to a commit as behind. Keep the limit: an uncountable window for any other reason (not a git repository, a concept with no stamp at all) must not start a run, or the hook would run at every stop outside git. A not-a-git-repo project must still start none.
3. skills check reports a marked skill (and the repo-level record) whose last-update is empty or unresolvable, in the text and the --json output (a new list beside unmarked, naming the concept, the path and the reason: empty or unresolvable), and that makes ok false.
Update the concept-skills-layer SKILL.md (freshness and stamp sections) and packages/code-graph/CLAUDE.md where they describe stamp exit codes and skills check, and the code-graph-update / update-concept-skills plugin skills only if they describe skills check's output fields. Version bump of the three version files together (the package, the plugin manifest, the marketplace manifest) and a regenerated plugin bundle via just build. The skills module must stay layer-1 safe (no node:sqlite, typescript or ts-morph).

## Acceptance criteria

- [ ] A test runs skills stamp (single, batch and repo-level) where HEAD cannot be resolved and asserts a non-zero exit, the error line, and that no SKILL.md or scribe.config.json changed; a test with an unresolvable --sha asserts the same.
- [ ] A test pins that a marked skill with an empty last-update, and one with a sha unknown to the repository, appear in the Stop hook's behind list, and that a project outside a git repository yields an empty list.
- [ ] skills check --json lists a marked skill with an empty or unresolvable last-update (and an empty repo-level last_update) and returns ok: false; the text output names them too; a test pins both.
- [ ] Existing skills tests and the update-run tests pass; the full suite runs once at landing, by whoever lands.
- [ ] docs/usage.md names the new stamp exit code; the concept-skills-layer SKILL.md and packages/code-graph/CLAUDE.md describe the new behaviour; the three version files carry the same new version and the plugin bundle is regenerated.

## Touched surfaces

- packages/code-graph/src/skills/report.ts (headSha, checkConceptSkills)
- packages/code-graph/src/skills/commands.ts (stamp, check output)
- packages/code-graph/src/scribe/update-run.ts (conceptsBehindHead)
- packages/code-graph/src/skills/*.test.ts and scribe update-run tests (new cases)
- docs/usage.md (exit codes)
- .claude/skills/concept-skills-layer/SKILL.md
- packages/code-graph/CLAUDE.md
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/code-graph-update/SKILL.md (only if they name skills check fields)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version, this task bumps)
- parallel OK with 100 (shared: version files, plugin bundle, packages/code-graph/CLAUDE.md, .claude/skills/concept-skills-layer/SKILL.md): whichever merges second rebases, re-bumps the version above the first and regenerates the bundle

## Blocked by

None — can start immediately
