## Goal

Cap concept-skill frontmatter descriptions at 300 characters: state the limit in the create, update-all, update-single and cleanup flows, and warn about longer ones in `skills check` (text and JSON, never failing `--strict`).

## Deviations

- `plugin/skills/scribe/SKILL.md` (not a touched surface): 12 bytes of wording cut. The file was 9227 bytes against a 9216-byte test limit, so the suite was red at base (1339ee2). It is now 9215 and the test file passes. Task 108 owns this limit.
- No description in this repo needed shortening: `skills check` lists none over the limit.

## Decisions

- New `frontmatterDescription` reads the whole YAML value, so `>`, `|` and wrapped descriptions are measured in full. The existing reader takes one line only.
- The unattended runner needs no code change: its prompt only invokes `update-concept-skills unattended`, so the rule is in step 6 of that skill. The hook's run rewrites only concepts in its scope (those behind HEAD).
- The warning is a new JSON field, `longDescriptions: [{ concept, path, length }]`; `ok` is unaffected.
- Version bumped to 0.3.73.

## Touches

- `packages/code-graph/src/skills/`: `report.ts`, `commands.ts`, `frontmatter.ts`, `report.test.ts`, `cli.test.ts`
- `plugin/skills/`: `create-concept-skills`, `update-concept-skills`, `update-single-concept-skill`, `cleanup-skill`, `scribe` (SKILL.md each)
- `docs/usage.md`, the three version files, `plugin/scripts/code-graph.cjs` (regenerated)

## Sibling impact

- Task 108 (uncommitted in its worktree) edits `plugin/skills/scribe/SKILL.md` in another section and also bumps to 0.3.73. Whichever of 106 and 108 lands second must re-bump and regenerate the bundle.

## Questions

- Keep the 12-byte scribe trim in 106, or revert it and land 106 after 108? Recommendation: keep it. It touches different lines from 108's edit and keeps this branch green on its own.
