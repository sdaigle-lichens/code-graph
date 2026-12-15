# Keep concept-skill SKILL.md files to a 3,000-token map that stays searchable with its sub-concepts

> **Parked (user, 2026-12-14). Do not run.** This task was gated on a positive Sonnet verdict for thin concept skills. Task
> 104 (Haiku) found thin skills not worth building, and task 107 (Sonnet) ended inconclusive after its pilots. The task is
> unlinked from the epic `haiku-subagents-with-graph`. Revive it only with a new measurement that supports it.

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Gate: start only after the user has accepted a positive verdict from the Sonnet rerun of the thin-skill bench (task 107). The Haiku verdict (task 104) was "not worth building" on the saving, so it does not open this gate; the user chose to wait for the Sonnet one. If the Sonnet verdict is negative too, this task is closed without work. The concept-skill description limit (task 106) lands first: both change the same skill flows and `skills check`.

Build option A: a concept skill's SKILL.md stays a short map (what the concept is, the invariants and traps a change must not break, one line per sub-concept saying when to read it), and the detail lives in sub-concepts/*.md that a session reads only when needed. The budget is 3,000 tokens, estimated as chars / 4; cleanup aims for about 2,000 so the next small update does not trip it. This needs code changes in packages/code-graph (scribe and skills), Markdown changes in the plugin skill flows and in this repo's own concept skills, tests, a version bump and a bundle regenerate.

1. Searchable sub-concepts (code). Today the graph's doc row for a concept is its SKILL.md body only, and sub-concepts are only listed, not ingested (checked: readConceptSkill in the scribe reads the SKILL.md alone). Make the doc row the SKILL.md body followed by each sub-concepts/*.md in a stable order, as one row per concept, so moving text into sub-concepts keeps it searchable and leaves the ranking unchanged (same words, same length; the doc-seed reserve, DOC_CONCEPT_MATCH_CAP and expandDoc keep assuming one doc row per concept). The skill content hash must cover the sub-concepts too, so an edit to a sub-concept counts as a SKILL.md change everywhere that comparison is used (`changedSkillsIn` for refresh-skills and just store-fresh). Assumed, unverified: that one hash covers all of those uses; check them.
2. Oversized report (code). `skills check` reports each concept skill whose SKILL.md body exceeds the budget (`oversized: <concept> <tokens>`, and in the JSON output), makes `ok` false so `--strict` exits 1, and is otherwise informational. Sub-concept files do not count toward the budget.
3. Flows (plugin Markdown). cleanup-skill gets the budget: above 3,000 tokens it must split an explainer (concept) skill into sub-concepts until the body is about 2,000 or less, keeping the invariants and traps in the body; its "don't extract just to shorten" rule stays for skills under the budget. update-concept-skills runs cleanup-skill on every revised concept skill that ends over the budget, before stamping, as update-single-concept-skill already does. The unattended update runner's session instructions do the same. Assumed, unverified: where the runner's session prompt lives (start from scribe/update-run.ts and skill-refresh.ts). Follow .claude/rules/plugin-skills.md for the stamp and editing rules.
4. One-time cleanup in this repo. Run the updated cleanup-skill on the scribe-pipeline and code-graph-search concept skills (about 12,600 and 5,300 tokens today), then extract + apply. Move text verbatim, delete nothing. `just eval` must stay 8/8 (task 6 depends on the plugin-skills doc row; tasks 2 and 6 on doc seeds) and `just eval-as-is` must not drop; CLAUDE.md's eval notes still hold.
5. Release: bump the version in the three version files together, `just build` (which bundles), and update docs/usage.md for the new skills check output.

## Acceptance criteria

- [ ] Not started unless the user has accepted a positive verdict from the Sonnet bench task (107); if that verdict is negative, the task is closed with a note naming it
- [ ] After extract + apply, a search for a term that appears only in a concept's sub-concepts/*.md returns that concept; a unit test pins it
- [ ] Editing only a sub-concepts/*.md file makes that concept count as changed for refresh-skills and just store-fresh; a unit test pins it
- [ ] `skills check` lists `oversized: <concept> <tokens>` for a SKILL.md body over 3,000 tokens (chars / 4), not for one at exactly 3,000, sets ok false, and `--strict` exits 1; unit tests cover the boundary and the JSON field
- [ ] cleanup-skill, update-concept-skills and the unattended runner's session instructions all apply the budget as described, and the plugin skills follow .claude/rules/plugin-skills.md
- [ ] The scribe-pipeline and code-graph-search SKILL.md bodies are each at most 3,000 tokens, their moved text exists verbatim in sub-concepts files, and `skills check` reports no oversized concept in this repo
- [ ] `just eval` is 8/8 and `just eval-as-is` does not drop compared to before the change
- [ ] Version bumped together in the three version files, plugin bundle regenerated by `just build`, docs/usage.md updated, and `just verify` green at landing

## Touched surfaces

- packages/code-graph/src/scribe/ast-output.ts (doc body, content hash)
- packages/code-graph/src/scribe/skill-refresh.ts, update-run.ts (runner session instructions, changedSkillsIn)
- packages/code-graph/src/skills/ (check, concept-skills.ts)
- packages/code-graph/src/**/*.test.ts (new tests)
- plugin/skills/cleanup-skill/SKILL.md, plugin/skills/update-concept-skills/SKILL.md, plugin/skills/update-single-concept-skill/SKILL.md
- .claude/skills/scribe-pipeline/ and .claude/skills/code-graph-search/ (SKILL.md plus new sub-concepts/)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- docs/usage.md

## Blocked by

- `104-measure-whether-thin-concept-skills-keep-haiku-s-pass-rate-at-a-lower-cost-than-full-ones.md`
- `106-keep-concept-skill-descriptions-at-300-characters-or-less.md`
- `107-rerun-the-thin-concept-skill-bench-on-sonnet.md`
