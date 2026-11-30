## Goal

The headless update session runs code-graph as `node <real script path>` when the session PATH's `node` is the same binary as `process.execPath`, so a guardrails PreToolUse hook allows it. The absolute execPath form stays only as the fallback.

## Deviations

- `--install-staged` (cli.ts) resolves the command from the PATH of the invoking shell, since no headless session exists there.
- `plugin/skills/scribe/refresh-hook.md` was updated in addition to the docs named in the ticket.
- 083 leftover (a) taken: the runner records `<staging>/baseline.json`; `--install-staged` (also with `--print`) exits 1 when the target SKILL.md changed since the draft was staged. Drafts staged without a record are not checked.

## Decisions

- New exported `nodeOnPath()` resolves PATH with no shell and no `which`; `unattendedCommand(cliScript, {env, cwd, node})` replaces `unattendedCommand(cliScript, node)`.
- `runUpdate` computes the command once from the session env and reuses it for the prompt, the report header and "To finish".
- `--allowedTools` rules unchanged.
- No new tests yet: acceptance-criteria tests and 083 test-only leftovers (b, c) go to the test step. Existing suite 1216/1216, build, check, typecheck, eval 7/7 pass on the uncommitted tree.
- Smoke check: maestro's guardrails hook allowed `node <script> skills state` and denied the absolute nvm node form (so the fallback form stays denied there; accepted limitation of the ticket).

## Touches

- packages/code-graph/src/scribe: update-run.ts, update-staging.ts
- packages/code-graph/src/cli.ts
- docs/usage.md
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/scribe/refresh-hook.md
- plugin/scripts/code-graph.cjs (generated)
- Version 0.3.53: packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json

## Sibling impact

- Signature change of `unattendedCommand` affects any later task calling it.
- Staging directory gains `baseline.json`.
- .claude/skills/scribe-pipeline/SKILL.md is now out of date; the scribe step updates it (a .claude/ change, so the merge goes to the user in a plain terminal).

## Questions

None.
