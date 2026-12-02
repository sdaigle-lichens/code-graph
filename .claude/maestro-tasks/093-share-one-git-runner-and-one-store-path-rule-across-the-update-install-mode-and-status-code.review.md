## Goal
One git runner (env scrub) and one store-path rule shared by install-mode, state-ignore, update-commit and the skills status report.

## Deviations
- update-commit.ts spawns git asynchronously (heartbeat), so it shares only `gitEnv()`, not the sync `gitRead`.
- worktree-holdback.ts also takes `gitEnv()` (same scrub, not in the ticket's list).
- Status report git now runs scrubbed with a 10s timeout (the ticket's deliberate change).

## Decisions
- New `git-run.ts` (Node builtins only): `gitEnv()`, `gitRead(cwd, args, timeout)`.
- `dbPathFor` in config.ts takes `Pick<ScribeConfig,'configRoot'|'dbPath'>`; config.ts stays graph-free, so local-install can use it.
- Version 0.3.60 -> 0.3.61; bundle regenerated.

## Touches
git-run.ts (new), install-mode.ts, config.ts, scribe/state-ignore.ts, scribe/update-commit.ts, scribe/worktree-holdback.ts, skills/report.ts, skills/commands.ts, skills/local-install.ts, skills/report-git-env.test.ts (new), version files, plugin bundle.

## Sibling impact
None known; no other consumers of the inline git spawns.

## Questions
None.
