# Stamp a concept without starting a headless Claude run when its SKILL.md already moved with the code

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The unattended update loop (078/079) starts a full headless claude -p session whenever a concept is behind HEAD. Workers usually edit a concept's SKILL.md in the same commit as its code, so many runs only conclude "stamp only". The first such run in this repo, after 079, spent a whole session to do that. Add a cheap pre-check in the runner (code, no model involved): for each concept behind HEAD, when every commit since its last-update that touched the concept's mapped files also touched its SKILL.md, and the working tree has no uncommitted change to those files, the runner stamps that concept itself (the same stamp, extract and apply steps it already runs after a staged install) and leaves it out of the headless run. When every behind concept qualifies, no claude -p session starts at all; the repo-level record still advances last, and only when every concept succeeded. The run report names each concept stamped this way, under its own heading, with the commits that justified it. Any concept that does not qualify goes to the headless run as today. The rule must not hide a concept whose code changed in a commit that left its SKILL.md alone: that one still gets the full run. The blind-stamp check in `skills stamp` (the existing warning when mapped files changed but the SKILL.md did not) is the reference for what counts as touched. Includes tests, docs (docs/usage.md and the scribe-pipeline / update-concept-skills text that describes the runner), rebuilding the committed plugin bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] A concept whose every behind commit touching its files also touched its SKILL.md is stamped by the runner with no claude -p session; a test with an injected runner shows the session is not started
- [ ] A concept with at least one behind commit that changed its files but not its SKILL.md still goes to the headless run; a test covers a mix of both in one run
- [ ] An uncommitted change to a concept's mapped files makes it go to the headless run
- [ ] The run report lists the concepts stamped without a session and the commits that justified each
- [ ] A failure while stamping one concept leaves the repo-level record unadvanced, as for a staged install
- [ ] Version bumped in the three version files together; pnpm build, pnpm check and pnpm test are green, plugin/scripts/code-graph.cjs regenerated, just eval stays 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts, update-staging.ts and their tests
- packages/code-graph/src/skills/ (reuse of the blind-stamp window logic, if shared)
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/scribe/refresh-hook.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

None — can start immediately
