## Goal
Make the plugin's concept-skill skills keep concept skills as lean and short as possible, and fix the three description-length warnings task 106 left.

## Deviations
- None from the ticket in the implementation. New unit tests are not written yet: the test step owns them.
- The task-109 worktree also holds an uncommitted Maestro runtime update (0.16.74 to 0.16.81) under `.claude/`, run at session start. It is not part of the ticket.

## Decisions
- cleanup-skill holds the full rule and cut list; create-concept-skills and update-concept-skills carry the one-line reason plus cut list; update-single-concept-skill points to cleanup-skill.
- create-concept-skills now runs `skills check` after stamping.
- The comment stripping and escape handling are in `frontmatterDescription`, not in the shared frontmatter parser.
- `longDescriptions` is sorted by path.
- Version 0.3.75.

## Touches
- Plugin skills: cleanup-skill, create-concept-skills, update-concept-skills, update-single-concept-skill, scribe (9022 to 8993 bytes).
- packages/code-graph/src/skills: frontmatter.ts, report.ts.
- docs/usage.md, the three version files, the generated plugin bundle.

## Sibling impact
- Takes version 0.3.75 in the three version files.
- This repo's concept skill `concept-skills-layer` is now stale on long descriptions (only marked skills measured, no comment or escape handling). It is out of scope per the ticket; a later update run covers it.

## Questions
- None.

## Verified
Work is uncommitted on task-109 at base f10b179. Run on it: just build, just typecheck, just check (pass); pnpm --filter code-graph test src/skills/{frontmatter,report,cli}.test.ts: 179 passed. Reviewer: success, no blocking findings. Full verification left to the landing.

## Merge plan
Merge task-109 at 6d57c7a (directly on main f10b179) into main. Full verification (`pnpm run verify`) green on it, recorded after `just store-fresh` built the worktree's graph store (the first run was red only for the missing store). Maestro runtime files are stashed by the user and not part of the merge.

## Proposed commit
Message: `feat(plugin): keep concept skills lean; measure unmarked skill descriptions`, body: cleanup-skill holds the lean rule; create/update carry one line; update-single points to it; description reader strips a trailing comment and unescapes double-quoted escapes; `skills check` measures an unmarked declared SKILL.md; docs/usage.md; version 0.3.75; bundle regenerated.
Files: only the ticket's (docs/usage.md, packages/code-graph/src/skills/{frontmatter,report}.ts and their tests, the five plugin/skills SKILL.md files, the three version files, plugin/scripts/code-graph.cjs). The Maestro runtime update under .claude/ is NOT committed.
