# Direction brief: task 095

## Goal

A commit that really updates a concept's SKILL.md no longer counts that concept as behind, and the hook commits the `.ast.json` files its own refresh changed, so main is clean after a merge.

## Deviations

- **Scope added by the user** (task file, `## User direction`): main is clean after a merge also when an unattended update starts, prompted by a leftover seen in the maestro repo.
- So the hook commits **before** the update trigger, whether or not a run starts (the ticket said only when none starts).
- Inside the runner's headless session, `.ast.json` files are now written to and read from the staging directory, so tracked files do not change during the session.
- When the runner's extract or apply fails and it restores a SKILL.md, it restores the `.ast.json` too.

## Decisions

- The hook also skips its commit when the `.ast.json` came from uncommitted files, is not yet tracked, or the stop is inside an unattended run.
- A merge commit counts only if it has its own changes under the concept's globs.
- Stamping without a session now happens only for explicitly named concepts, since a concept that qualified for it is no longer behind.
- Expectations in existing tests that relied on the old count were updated.
- Version 0.3.63, bundle regenerated.

## Touches

- `packages/code-graph/src/skills/`: `report.ts`, `commands.ts` and their tests
- `packages/code-graph/src/scribe/`: `update-commit.ts`, `update-run.ts`, `update-staging.ts`, `skill-refresh.ts`, `apply.ts`, `enrich.ts`, `freshness.ts`, `ast-output.ts`, `unextracted.ts`, new `ast-path.ts`, new `update-clean-main.test.ts`
- `packages/code-graph/src/cli.ts`
- The three version files and `plugin/scripts/code-graph.cjs`
- Docs and concept skills are not written yet (scribe step)

## Sibling impact

- The behind count changes for every consumer of `skills status`.
- Task 094's pause is unchanged.

## Questions

- An incomplete unattended run that installed some SKILL.md files still leaves them and their `.ast.json` uncommitted, because "an incomplete run commits nothing" was kept. Is that acceptable, or must main be clean there too (the user's call)?
- Traced cause in maestro: the hook's refresh wrote `maestro-architecture.ast.json` (from its timestamp and content). That the unattended session's own extract wrote `plugin-libs-parity.ast.json` is inferred, not proven.
