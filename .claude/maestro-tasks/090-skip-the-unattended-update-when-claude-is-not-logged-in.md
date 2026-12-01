# Skip the unattended update when claude is not logged in

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The hook-started unattended update (the Stop/SubagentStop trigger, then the detached runner that starts a headless claude -p on the update-concept-skills skill) fails when the claude CLI it starts is not logged in. A Maestro Docker worker hits this: its nested claude -p prints "Not logged in". The run then ends incomplete, which holds the lock until release, writes an incomplete report and leaves a follow-up for the user. Maestro works around it today by launching every worker with CODE_GRAPH_AUTO_UPDATE=0, and wants to drop that once this ships. 088 already skips the update in a linked worktree; this task covers any session on the main checkout, a Docker worker included.

Wanted: when claude is not logged in, the unattended update is skipped cleanly. No headless session does any work, nothing is staged, installed, stamped or committed, the lock is released, and the next run is not blocked. The outcome is a skip, never an incomplete run. Say it in one short line naming the cause and the fix (log in, run `claude setup-token` for a container, or set CODE_GRAPH_AUTO_UPDATE=0), not once per Stop event: follow the once-per-HEAD rule the hook already uses for its other notices. A session's own run (not hook-started) keeps its current behaviour, unless the same check costs nothing there.

How to detect it is the builder's call. Confirm each of these before relying on it (assumed, unverified): a cheap check before the runner spends anything (for example a claude CLI auth status subcommand, if the installed CLI has one, with a short timeout), and/or recognising claude -p's not-logged-in exit and output after the fact. The check must not print or record any token, must not read ~/.claude.json or .credentials.json, and must not depend on a particular credential source (a token in the environment such as CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY counts as logged in). If the check itself cannot run (CLI missing, timeout), keep today's behaviour for a missing CLI.

Includes code in the runner and/or trigger, tests with an injected claude that reports not logged in (no real claude in tests), the update-concept-skills skill and docs/usage.md where they describe run outcomes, and a scribe-pipeline concept skill update if its documented behaviour changes. The merger bumps the version files and regenerates the bundle.

## Acceptance criteria

- [ ] A hook-started run whose claude is not logged in ends as a skip: nothing staged, installed, stamped or committed, the lock released, no incomplete report and no follow-up asking the user to finish the run
- [ ] The user sees one short line naming the cause and the fix, at most once per HEAD, not on every Stop event
- [ ] A logged-in run, a missing claude CLI and a run in a linked worktree (088) behave as before; tests pin all four cases with an injected claude
- [ ] Nothing prints, logs or stores a token, and nothing reads ~/.claude.json or .credentials.json
- [ ] docs/usage.md and the update-concept-skills skill describe the new outcome; just check, just typecheck, just eval (7/7) and the full code-graph suite pass (the 7 sandbox failures 089 fixes excepted if 089 has not merged)

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts and its tests (update-run.test.ts is shared with 089: blocked by 089)
- packages/code-graph/src/scribe/skill-refresh.ts (trigger) if the check runs there
- plugin/skills/update-concept-skills/SKILL.md, docs/usage.md
- .claude/skills/scribe-pipeline/SKILL.md if documented behaviour changes
- version files (three) and plugin/scripts/code-graph.cjs: whoever merges bumps and regenerates

## Blocked by

- `089-make-the-full-test-suite-green-on-macos-inside-the-claude-code-sandbox.md`
