# Make just eval rebuild a concept whose SKILL.md changed since it was applied

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

`just eval` and `just eval-as-is` run `just store-fresh` (packages/code-graph/scripts/ensure-store.mjs) before scoring. Since task 096 it rebuilds a concept that is missing or behind the code, but "behind" only looks at source-file hashes and vertices: it never compares the concept's SKILL.md with the body the store last applied (the `docs/<concept>::skill` row). So after a commit or merge that changes only a SKILL.md, eval scores the old skill text until a Stop-hook refresh applies it, and task 094 pauses that refresh while task worktrees have unmerged branches. Eval tasks 2 and 6 depend on doc seeds, so this can change the verdict. This applies to every concept, code or docs-only, not only docs-only ones as the 096 report said.

Make ensure-store count a concept as behind when its SKILL.md differs from the body last applied, using the same comparison `refresh-skills` already uses (`changedSkillConcepts` in src/scribe/skill-refresh.ts compares against the docs row's body hash; verified by the manager). Reuse that check instead of writing a second rule, keeping ensure-store sandbox-safe (node only, loading from dist/ the way it already loads unextracted.js). The rebuild for such a concept is the existing one (extract + apply --defer-renames, a rename decision still exits 3 with no score). Its `store:` line names the concept and says its SKILL.md changed. A concept that is current is never rebuilt and its enriched file never rewritten.

Also: tests for both kinds of concept, update the "Known gaps" sentence in CLAUDE.md and the matching text in docs/usage.md (and the scribe-pipeline skill if it states the old rule), bump the version in the three version files to 0.3.66 and regenerate the plugin bundle. Eval tasks, expected results and search ranking must not change.

## Acceptance criteria

- [ ] After a SKILL.md-only edit to a code concept, `just eval` rebuilds that concept before scoring, and its `store:` line names the concept and says its SKILL.md changed
- [ ] The same holds for a docs-only concept
- [ ] The SKILL.md comparison is the one refresh-skills uses (shared code, not a second rule)
- [ ] A concept whose code and SKILL.md match the store is not rebuilt and its scribe-output/<concept>.enriched.json is not rewritten
- [ ] Tests cover a SKILL.md-only edit for a code concept and for a docs-only concept, and the unchanged case
- [ ] `just eval` is 7/7; eval tasks, expected results and ranking are unchanged
- [ ] CLAUDE.md's "Known gaps" sentence and docs/usage.md no longer list the SKILL.md-only gap, and describe the new reason
- [ ] Versions are 0.3.66 in all three version files, the bundle is regenerated, `just check` and `just typecheck` pass
- [ ] TURBO_FORCE=true just verify is green, or the done report lists each failing test and shows it failing the same way on main in the same environment (the Docker worker image has known container-only failures: git 2.39.5 lacks worktree add --orphan, one node on PATH, no graph.db in a fresh worktree)

## Touched surfaces

- packages/code-graph/scripts/ensure-store.mjs
- packages/code-graph/src/scribe/skill-refresh.ts (only if the comparison must be exported or split out)
- packages/code-graph/src/ensure-store.test.ts, ensure-store-cli.test.ts
- CLAUDE.md, docs/usage.md, .claude/skills/scribe-pipeline/SKILL.md (maybe)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version 0.3.66)
- plugin/scripts/code-graph.cjs (generated bundle)

## Blocked by

None — can start immediately
