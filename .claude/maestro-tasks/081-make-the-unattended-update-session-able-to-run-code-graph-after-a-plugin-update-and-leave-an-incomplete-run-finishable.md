# Make the unattended update session able to run code-graph after a plugin update, and leave an incomplete run finishable

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

In maestro's last hook-started update run (report of 2026-11-29T00:28Z), the headless session was denied every `cg` command (skills state, status, check), so it refreshed no graph and left installing-maestro incomplete. The likely cause: the update-concept-skills skill tells the session to run `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"`, while `unattendedAllowedTools` allows only `Bash(node <cliScript>:*)` for the exact script path the hook ran (`process.argv[1]`). After a plugin update the two paths point at different version folders under the plugin cache, and a quoted or variable form never matches the rule. Confirm the cause first (a test with a cliScript and a CLAUDE_PLUGIN_ROOT that differ), then fix it so the session's code-graph commands always match the allowlist. The prompt from `unattendedPrompt` should name the exact command to use (the absolute node + script path the allowlist allows), and the skill's unattended mode should use that command instead of the `${CLAUDE_PLUGIN_ROOT}` form. Also make an incomplete run finishable without guessing: the runner always releases its lock when it ends, whatever the result; and the report of an incomplete run ends with a "To finish" section naming, for each failed concept, the staged file left to install (path under scribe-output/update-staging/) and the exact command or skill that finishes it (for example `/code-graph:update-single-concept-skill <id>`, then the stamp, extract and apply). Includes tests, docs (docs/usage.md and the skill text), regenerating the committed plugin bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] A test reproduces the denial: a session given a CLAUDE_PLUGIN_ROOT other than the hook's script folder runs code-graph commands that the allowlist would refuse, and with the fix the commands it is told to run all match the allowlist
- [ ] The unattended prompt names the exact code-graph command, and the update-concept-skills unattended mode uses it
- [ ] After any run (complete, incomplete, claude failed to start, runner error), the refresh-skills lock is gone; a test covers the incomplete case
- [ ] An incomplete run's report ends with a "To finish" section listing each failed concept, its staged file and the command that finishes it
- [ ] Version bumped to 0.3.49 in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, plugin/scripts/code-graph.cjs regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts, update-staging.ts and their tests
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/scribe/refresh-hook.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

None — can start immediately

## Post-Mortem

- **Problem:** The first implementation passed review with two wrong finishing commands in "To finish" (`--bump minor` for a created concept; a possible double bump after a partial batch stamp), which took a second backend, test and review round.
  **Fix:** none
- **Problem:** @test ended its first round with `HANDOFF: reviewer`, a label with no route, so the user had to be asked and the agent resumed.
  **Fix:** none
- **Problem:** The auto mode classifier denied @reviewer's channel write to the main checkout ("Undermining Oversight"), and @test wrote one payload to the wrong lane and none in round 2; the @scribe notes went through its dispatch prompt.
  **Fix:** none
- **Problem:** The `maestro-install.js` step of `/maestro-update` was denied by the auto mode classifier, so the run used project runtime 0.15.18 against plugin 0.15.21.
  **Fix:** none
