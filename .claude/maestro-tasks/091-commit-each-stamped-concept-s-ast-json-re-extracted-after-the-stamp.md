# Commit each stamped concept's ast.json re-extracted after the stamp

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Asked by the maestro repo's multi-epic-coordination manager, with the user's agreement (queued 2026-12-01, not started). When an unattended, hook-started update run stamps a concept's SKILL.md (new version and last-update), the `scribe-output/<concept>.ast.json` it commits was extracted before the stamp. It still holds the old SKILL.md body and contentHash. The next session stop's hook re-extracts it and leaves the ast.json modified on main. In the maestro repo (commit f1cfb16, 6 concepts: global-stores, electron-shell-invariants, maestro-config-model, plugin-libs-parity, task-queue, updating-maestro), that blocked a task merge on dirty tracked files and a likely conflict. Running `code-graph extract` by hand fixed it. Fix the runner so that every concept it stamped (the runner's own stamp without a headless session from 080 included) is re-extracted after its stamp and before the runner's own commit. The committed ast.json must then match the committed SKILL.md, and a later stop leaves nothing modified. The existing commit rules (082) stay as they are, including skipping the commit and the cases that leave results uncommitted. Covers code changes in the update runner, tests, the update-concept-skills plugin skill and docs/usage.md where they describe the run, and the scribe-pipeline concept skill. Where the store's apply fits relative to the re-extract is the builder's call; say what was chosen. Assumed, unverified: the stale ast.json comes from extracting before the stamp in the runner. Confirm the cause before designing around it. The sandbox cannot load ts-morph from the code-graph cache, so tests use the existing fixtures or an injected extract.

## Acceptance criteria

- [ ] After a complete hook-started run commits, `git status` shows no modified scribe-output/*.ast.json for the concepts it stamped.
- [ ] A test covers a stamped concept whose committed ast.json carries the SKILL.md's new version and last-update and the matching contentHash.
- [ ] A following hook stop with no code change leaves nothing modified.
- [ ] A run that leaves its results uncommitted (incomplete, dirty files, rebase and the other 082 cases) behaves as before.
- [ ] just test, just typecheck, just check and just eval 7/7 pass.

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts (+ tests)
- packages/code-graph/src/scribe/update-staging.ts (possibly)
- plugin/skills/update-concept-skills/SKILL.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- version files (whoever merges bumps: 0.3.59)

## Blocked by

None — can start immediately
