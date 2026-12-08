## Goal

A complete unattended update run commits only files it wrote or installed; the runner's commit report is truthful (HEAD only claimed when it is exactly the runner's commit; git's error text kept).

## Deviations

- Backend left docs (docs/usage.md, plugin/skills/scribe/refresh-hook.md, scribe-pipeline skill) to @scribe, which runs later on the path.
- Two existing tests (sub-concept commit cases in update-commit.test.ts, update-commit-refused.test.ts) were renamed and now expect the commit to go through with the foreign file left out.

## Decisions

- Complete run uses the same by-name path as an incomplete one (`finished` from `installStaged`, no directories passed to `commitRun`).
- `declarationOwnership` gets an `ownSkillsRecord` flag so the run's own repo-level `skills` record counts as its difference.
- A concept removal counts as the run's only when the manifest names it `untouched`.
- `madeAnyway` claims HEAD only if HEAD's parent is the pre-commit HEAD and the commit holds exactly the runner's files; `CommitOutcome.trouble` carries git's trimmed error text. The Stop hook's commit uses the same function.
- Versions bumped to 0.3.64 (three files), bundle regenerated.

## Touches

packages/code-graph/src/scribe: update-commit.ts, update-staging.ts, update-run.ts, new update-complete-commit.test.ts, update-commit.test.ts, update-commit-refused.test.ts; three version files; plugin/scripts/code-graph.cjs.

## Sibling impact

Task 094's pause and the no-commit rules are untouched by design (@test/@reviewer to confirm). Stop hook commit is stricter now.

## Questions

None for direction. Three failures reported as environmental (update-command-guardrails, update-pause-cases orphan cases, apps/desktop graph.test.ts) are unverified against base; @test will check.
