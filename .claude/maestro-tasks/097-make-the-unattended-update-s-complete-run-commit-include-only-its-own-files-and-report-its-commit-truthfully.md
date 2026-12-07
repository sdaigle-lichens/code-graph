# Make the unattended update's complete-run commit include only its own files, and report its commit truthfully

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Found in task 095 (report r021), as reported by the worker (not re-checked):

(1) A complete unattended update run (every concept finished) still commits each concept's whole folder, including `sub-concepts/` files someone else edited during the run, and a concept added to `scribe.config.json` during the run. Example: you edit `.claude/skills/task-queue/sub-concepts/claims.md` in a session while the background update runs; its `docs(skills): unattended update` commit takes your unfinished edit. Task 095 already made an incomplete run commit by name only (`commitRun` gets `finished` and passes no directories; `scribe.config.json` only when `declarationOwnership` in `update-staging.ts` says every difference is a finished concept's). Change: a complete run follows the same rule: it commits only the files the run itself wrote or installed (its SKILL.md files, stamps, `.ast.json`, sub-concept files it wrote, and `scribe.config.json` only when every difference is the run's), and leaves anything else it did not write uncommitted and named in its report.

(2) `madeAnyway` (`scribe/update-commit.ts`): when `git commit` reports a failure but HEAD moved, the runner reports the new HEAD as its own commit. If another process committed at that moment (a task merge, a person), it names that commit instead. Also the runner's report drops git's error text. Change: the runner treats HEAD as its commit only when that commit contains exactly its own files (or otherwise proves it is the runner's), else reports the commit as failed; the report keeps git's error output (trimmed) on any refused or failed commit.

The existing no-commit rules (rebase/merge/cherry-pick/revert in progress, waiting squash, detached HEAD, CODE_GRAPH_AUTO_COMMIT=0, local install, never --no-verify) and task 094's pause are unchanged. Tests use real git repositories (a concurrent edit under sub-concepts during a run, a concept added during a run, a concurrent commit at the moment of a refused commit), nothing stubbed. Docs: docs/usage.md, plugin/skills/scribe/refresh-hook.md, the scribe-pipeline concept skill. Bump the three version files together and regenerate the bundle with just bundle.

## Acceptance criteria

- [ ] A complete run commits only the files it wrote or installed; a sub-concepts file edited by someone else during the run stays uncommitted and is named in the report
- [ ] A concept added to scribe.config.json during a complete run is not committed by it; scribe.config.json is committed only when every difference is the run's
- [ ] When git commit fails and HEAD moved because of another commit, the runner does not report that commit as its own; it reports the failure
- [ ] Any refused or failed commit's report includes git's error text (trimmed)
- [ ] Existing no-commit rules and task 094's pause are unchanged
- [ ] Tests use real git repositories, nothing stubbed; TURBO_FORCE=true just verify is green and just eval stays 7/7
- [ ] docs/usage.md, plugin/skills/scribe/refresh-hook.md and the scribe-pipeline concept skill describe the behaviour; versions bumped together, bundle regenerated, just check passes

## Touched surfaces

- packages/code-graph/src/scribe/update-commit.ts (commitRun, madeAnyway) and its tests
- packages/code-graph/src/scribe/update-staging.ts (ownership of written files) and update-run.ts (report)
- docs/usage.md, plugin/skills/scribe/refresh-hook.md
- .claude/skills scribe-pipeline concept skill
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)

## Blocked by

None — can start immediately
