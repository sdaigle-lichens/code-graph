# Task 096 direction brief

## Goal
Eval's store-fresh rebuilds present-but-stale concepts (not only missing); regraph/apply never silently skips a concept without a terminal.

## Deviations
- Archived-vertex claim confirmed: rebuildSearchIndex indexed archived vertices. Index is now live-only, FTS_FORMAT 3; one existing assertion in delete-concept.test.ts pinned the old behavior and was changed.
- regraph recipe itself unchanged: apply now exits 1 (naming `code-graph apply <concept>`) when stdin hits EOF and a rename decision is needed, so regraph stops there.
- Known gaps: open never-closing stdin pipe still waits; SKILL.md-only change to a docs-only concept not detected as behind.

## Decisions
- "Behind" = source hashes differ from .ast.json (reuses unextractedChanges), ast.json missing/no meta.files, or store live vertices differ from ast.json.
- Rebuild runs `apply --defer-renames`; rename need -> exit 3 naming just regraph / code-graph apply, no score.

## Touches
packages/code-graph/scripts/ensure-store.mjs, src/scribe/apply.ts, src/scribe/bootstrap.ts, src/cli.ts (status row count), justfile comments, tests (ensure-store*, index-format, delete-concept), CLAUDE.md, docs/usage.md, code-graph-search and scribe-pipeline skills, versions 0.3.64, bundle.

## Sibling impact
Search now never returns archived vertices; eval tasks, expected results and ranking untouched. just eval 7/7.

## Questions
None.
