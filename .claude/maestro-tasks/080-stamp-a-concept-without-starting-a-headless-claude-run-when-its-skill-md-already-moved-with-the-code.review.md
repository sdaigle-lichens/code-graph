# Review brief: task 080 (direction check, round 1)

## Goal
The unattended update runner stamps, by itself and with no `claude -p` session, every behind-HEAD concept whose SKILL.md moved in every commit that touched its mapped files (working tree clean there). Other concepts go to the headless run as before.

## Deviations
- No new tests yet (the @test step owns them).
- Backend reported `just eval` at 6/7 (`task-3-preflight-exit-codes`: vertex `checkSchemaVersion` not in top 5). The symbol is absent from `src`, so this is probably an eval-task or store issue, not this change. @test must check whether it also fails on main.
- Backend reported full `pnpm test` red on `code-graph-desktop` `test/graph.test.ts:70` (`DatabaseSync`), which looks sandbox-related. @test must confirm.

## Decisions
- `selfStampable(root, concepts)` is in `skills/report.ts`. It is the blind-stamp window logic reused, and returns the justifying commits `{sha, subject}`.
- `installStaged` takes `selfStamped` and `noSession`. It stamps with `--bump minor --reviewed`, then runs extract and apply. A failed refresh restores the SKILL.md. The repo-level record advances last and only when nothing failed.
- `runUpdate` calls an injectable `o.selfStamp` before the session. If the check throws, every concept goes to the session as before.
- The report has a "Stamped without a session" section listing the commits.
- Version is 0.3.48 in the three version files (per the epic's merge plan).

## Touches
`packages/code-graph/src/skills/report.ts`, `packages/code-graph/src/scribe/update-staging.ts`, `packages/code-graph/src/scribe/update-run.ts`, `docs/usage.md`, `plugin/skills/scribe/refresh-hook.md`, `plugin/skills/update-concept-skills/SKILL.md`, the generated `plugin/scripts/code-graph.cjs`, and the three version files.

## Sibling impact
Builds on 079 (the hardened unattended run). The merge plan has 080 landing after 079.

## Questions
None.
