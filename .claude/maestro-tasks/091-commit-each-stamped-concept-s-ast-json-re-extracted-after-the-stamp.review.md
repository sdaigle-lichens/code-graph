## Goal

Every concept the update runner stamps has its ast.json re-extracted after the stamp and before the runner's commit, so the committed ast.json matches the committed SKILL.md.

## Deviations

The assumed cause was only partly right. Revised, created and self-stamped concepts were already extracted after their stamp. The stale one was the stamp-only concept (manifest action `stamp-only`, `--reviewed`): it was stamped but never extracted or applied. Fix: stamp-only concepts join the post-stamp extract + apply list. If the refresh fails, the SKILL.md is restored and the concept stays at step `reviewed`, as for a self-stamped one.

Not handled: with no graph.db the install still skips extract, as before, so a committed ast.json could stay stale there.

## Decisions

- Apply stays directly after extract, in the same batch (extract of all stamped concepts, then `apply --approve-unambiguous-renames`), both after every stamp and before the repo-level stamp and the commit. The store's docs row then matches the committed SKILL.md, so the next refresh-skills hook has nothing to do.
- An apply failure restores the SKILL.md and makes the run incomplete, so nothing is committed with a stamp over a failed refresh.
- commitRun and the 082 commit rules are untouched.

## Touches

- `packages/code-graph/src/scribe/update-staging.ts`
- `packages/code-graph/src/scribe/update-commit-ast.test.ts` (new)
- `plugin/skills/update-concept-skills/SKILL.md`
- `docs/usage.md`
- `plugin/scripts/code-graph.cjs` (regenerated)
- Versions not bumped (the merger bumps to 0.3.59).

## Sibling impact

- `.claude/skills/scribe-pipeline/SKILL.md` was read-only for the backend agent, so the concept skill text is not updated yet. The @scribe step must do it and re-extract and re-apply.
- `just test` fails only in code-graph-desktop (sandbox, "unable to open database file"). `pnpm --filter code-graph test` passes 1353/1353.

## Questions

None.
