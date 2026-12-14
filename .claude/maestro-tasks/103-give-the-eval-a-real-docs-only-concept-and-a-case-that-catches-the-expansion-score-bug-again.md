# Give the eval a real docs-only concept and a case that catches the expansion-score bug again

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

After task 100 the eval (eval/tasks.code-graph.json, run by just eval) tests less than it should:
- Task 3's prompt was reworded ('preflight loads the config or exits, and checks the schema version'), and with it even the search from before task 100 ranks loadConfigOrExit in the top 5. If the expansion-score fix were undone, just eval would still pass; only the unit tests (search-expansion-score.test.ts and the ticket 100 test) would notice.
- Task 6 ('docs-only concept skill resolution skillsDir', expects the concept-skills-layer cluster) no longer runs on a docs-only concept: concept-skills-layer has code vertices since 0.3.69. The eval has no docs-only case left.

Build:
1. A genuine docs-only concept named plugin-skills in scribe.config.json, with globs covering plugin/skills/**/*.md (the plugin's skill flows, all Markdown, no TypeScript) and a lean SKILL.md at .claude/skills/plugin-skills/SKILL.md marked as a concept skill. It describes what the flows are and how they chain (install, create, update, single-concept update, scribe, retrieval, refactor-scout), pointing at .claude/rules/plugin-skills.md for the editing rules instead of copying them. Stamp it with skills stamp --bump initial (exit 9 means the sandbox blocked the write under .claude/skills: apply the printed lines with Edit, or leave them to the lander and say so), extract and apply it, and record the list with a repo-level skills stamp --bump minor.
2. Point task 6 at plugin-skills: a prompt drawn from the new SKILL.md's own words (for example 'plugin skill flows work without a tsconfig'), expecting the plugin-skills cluster and skill_present. Update its provenance note.
3. Add task 8 with task 3's original prompt, 'preflight config and schema version checks', expecting loadConfigOrExit in the top k. Choose k by measurement on the stripped store just eval uses: it must pass with the current search and fail with the search from before task 100 (revert the expansion-score change locally, run just eval, restore it; nothing reverted is committed). Record both ranks in the task's provenance note. If no k separates them (the stripped store no longer has the near-tie), do not add task 8, and say so in the done report with the ranks measured: a check that cannot fail is not kept.
4. Update every place that states the pass count (7/7 becomes 8/8, or stays 7/7 if task 8 was dropped) and the regression map in the root CLAUDE.md eval paragraph (which failing task points at which regression): CLAUDE.md, packages/code-graph/CLAUDE.md, docs/evals.md, docs/development.md, .claude/skills/code-graph-search/SKILL.md. Note in that paragraph that task 8, not task 3, now catches the expansion-score fix.
No change to source under packages/code-graph/src, so no version bump and no bundle.

## Acceptance criteria

- [ ] scribe.config.json declares plugin-skills (globs over plugin/skills Markdown only), its SKILL.md exists, is marked and stamped, and the store holds it as a docs-only concept (0 vertices, a doc row); skills check reports it under docsOnly with no mismatch.
- [ ] Task 6 targets plugin-skills and passes; it fails if plugin-skills' doc row is absent from the store (shown once in the done report, e.g. by running it on a store without that concept).
- [ ] Task 8 exists with the original task 3 prompt and passes with the current search, and the done report shows it failing with the expansion-score change reverted (ranks for both); or task 8 is absent and the done report gives the measured ranks that showed no k separates them.
- [ ] just eval and just eval-as-is both report the full new count (8/8, or 7/7 without task 8).
- [ ] Every doc listed in step 4 states the new count and the root CLAUDE.md regression map names task 8 for the expansion-score fix; no other file still says 7/7 for this eval.

## Touched surfaces

- eval/tasks.code-graph.json
- scribe.config.json (new concept, repo-level stamp)
- .claude/skills/plugin-skills/SKILL.md (new; sandbox-protected path, the lander may have to write or stamp it)
- CLAUDE.md (eval paragraph)
- packages/code-graph/CLAUDE.md
- docs/evals.md, docs/development.md
- .claude/skills/code-graph-search/SKILL.md
- scribe-output (gitignored store and .ast.json, rebuilt by extract/apply)
- parallel OK with 101 and 102 (shared: CLAUDE.md, packages/code-graph/CLAUDE.md; 102 also changes how store-fresh treats docs-only concepts): whichever merges later rebases and re-runs just eval; no version bump here, so no version conflict

## Blocked by

None — can start immediately

## Post-Mortem

- **Problem:** `skills stamp plugin-skills --bump initial` exited 9 (EROFS on .claude/skills), and the backend's follow-up Edit of the stamp lines was denied by the auto-mode classifier. The new concept skill is still unstamped and left to the lander.
  **Fix:** none
- **Problem:** The auto-mode classifier denied the reviewer's Write of its channel payload (.claude/channels/task-103/scribe/reviewer.1.md) as a "destructive or unwanted action", twice, including after the user approved it in the orchestrator session. The orchestrator wrote the file only when the user asked it to directly. The step cost two resumes and two user questions.
  **Fix:** none
- **Problem:** The ticket's suggested prompt for task 6 ('plugin skill flows work without a tsconfig') failed, because "skill" matches the names of code vertices, and the acceptance criterion "skills check reports it under docsOnly" cannot be met for a declared concept without a source change. The ticket was drafted without measuring either.
  **Fix:** none
