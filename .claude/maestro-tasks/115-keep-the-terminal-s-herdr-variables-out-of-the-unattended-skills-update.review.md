## Goal
Strip HERDR_* env vars from the detached runner and every claude -p session of an unattended skills update.

## Deviations
- SKILL.md stamp of scribe-pipeline not bumped (linked worktree: main checkout stamps after merge). Extract/apply done on local store.
- Library callers passing their own o.env to runUpdate/runCleanupOnly are not stripped; only spawnDetachedRunner and the cli --run-update branch strip.

## Decisions
- One helper withoutHerdrEnv (prefix HERDR_, copy, never mutates process.env) in update-run.ts.
- cli --run-update strips once and hands the env to runUpdate and runCleanupOnly (covers --cleanup-only).
- Version 0.3.83 in the three files; bundle via just build.

## Touches
packages/code-graph/src/scribe/update-run.ts, src/cli.ts, new scribe/update-herdr-env.test.ts, .claude/skills/scribe-pipeline/sub-concepts/unattended-update.md, three version files, plugin/scripts/code-graph.cjs (generated).

## Sibling impact
None known. Herdr hook assumption unverified; host check (real herdr pane, herdr pane get) pending.

## Questions
None.
