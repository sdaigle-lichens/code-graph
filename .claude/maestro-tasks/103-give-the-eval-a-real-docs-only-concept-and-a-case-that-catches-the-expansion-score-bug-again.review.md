# Task 103: direction review (round 1)

## Fallback to human review

The task is not in an epic: `maestro-epic.cjs of` printed nothing and exited 0. With no manager to ask, this stop runs as a human review.

## Goal

Make the eval test what it claims again:
- a real docs-only concept, `plugin-skills`, for task 6;
- a task 8 that fails if the ticket-100 expansion-score fix is undone.

## Touches

- scribe.config.json: the `plugin-skills` concept (globs `plugin/skills/**/*.md`) and the repo-level stamp, list version 1.19 → 1.20.
- .claude/skills/plugin-skills/SKILL.md: new and marked as a concept skill, but **not stamped yet** (see Questions).
- eval/tasks.code-graph.json: task 6 retargeted at `plugin-skills`; task 8 added (`loadConfigOrExit`, k = 15).
- justfile: `regraph` now also extracts and applies `plugin-skills`. Not on the ticket's list.
- apps/desktop/test/graph.test.ts: two tests that list the repo's concepts exactly, updated to include `plugin-skills`. Not on the ticket's list.
- Count 8/8 and the regression map: CLAUDE.md, packages/code-graph/CLAUDE.md, docs/evals.md, docs/development.md, .claude/skills/code-graph-search/SKILL.md.

## Deviations

- **Task 6 prompt.** The suggested `plugin skill flows work without a tsconfig` fails: "skill" matches the names of code symbols, and that pushes the docs-only cluster to 4th. Task 6 uses `plugin flows and how they chain` instead, taken from the SKILL.md heading.
- **`docsOnly` criterion.** `skills check` only lists under `docsOnly` the marked skills that belong to no declared concept (`skills/report.ts`). A declared docs-only concept never appears there without a source change, which the ticket rules out. Otherwise the check reports no missing, mismatched or unmarked skills. Its one bad stamp, `plugin-skills` (`empty`), comes from the missing stamp lines.
- justfile `regraph` and the desktop test, both noted under Touches.

## Decisions

- **Task 8 measured on the stripped store:**
  - `loadConfigOrExit` is 12th with the current search and 23rd with the expansion score reverted, so k = 15.
  - With the revert in place, task 8 failed ("found at 23").
  - The revert was restored: `git diff packages/code-graph/src` is empty.
- **Task 6 negative check**, on a temp `VACUUM INTO` copy of the store with the `plugin-skills` doc row deleted: FAIL ("concept plugin-skills not in top 3 clusters"). With the row present it passes.

## Sibling impact

- None on source: no version bump, no bundle.
- Tasks 101 and 102 share CLAUDE.md and packages/code-graph/CLAUDE.md. Task 102 is already merged.

## Questions

1. **Stamp lines.** `skills stamp plugin-skills --bump initial` exited 9 (EROFS on `.claude/skills`), and the agent's Edit was then denied. The `metadata:` block of `.claude/skills/plugin-skills/SKILL.md` needs to become:
   ```
   metadata:
     type: concept-skill
     version: "1.0"
     last-update: a900c8188d586d6769d84c0b75fb36ef5d1df959
   ```
   Either you make that edit, or it is left to the lander.
2. Do you accept the reworded task 6 prompt, and the `docsOnly` criterion being unmeetable as written?

## Verified

- **Commit:** none yet. The work is uncommitted on HEAD 5ca9c06.
- **Run:**
  - `just typecheck`: pass
  - `pnpm --filter code-graph-desktop test test/graph.test.ts`: 22/22 pass
  - `just eval`: 8/8
  - `just eval-as-is`: 8/8
- **Full verification:** left to the landing.
