## Goal
Task 081: the unattended update session's code-graph commands always match its allowlist; an incomplete run releases its lock and its report ends with "To finish". Round 1, after @backend; uncommitted on branch task-081.

## Deviations
- Cause differs in part from the ticket's "likely" one. The report shows `cg skills state`, `status` and `check` denied. The skill's quoted `node "<path>"` form alone fails the rule, even for the same folder as the hook script. A differing plugin root or version folder is a second possible cause, inferred and not proven. No real `claude -p` permission run was made (temporary prefix-rule script only).
- The two required tests (differing CLAUDE_PLUGIN_ROOT vs cliScript; lock gone after an incomplete run) are not written yet: left to @test.
- "Lock is gone" exceptions: a read-only state directory (existing behaviour) and a killed runner.
- If building "To finish" itself threw, no report would be written (stderr only).

## Decisions
- The prompt carries `command:` = this Node binary (`process.execPath`) plus the script's real path, quoted only when needed; it tells the session to pass the same rule to subagents.
- Allow rules cover `execPath` and `node`, real and as-given script path, plain and double-quoted. Other plugin roots and the variable form stay refused by design. Bare `node` stays unallowed.
- The skill's unattended mode uses `command:`; a prompt without it (older runner) keeps the old meaning.
- The report gains a "code-graph command" line.
- `runUpdate` is one outer try/finally; a runner or install error still writes an INCOMPLETE report.
- "To finish" lists per failed concept the reason, the staged file or `none` (files from an earlier run are not offered) and the finishing command, then the repo-level `skills stamp --bump minor`.

## Touches
- packages/code-graph/src/scribe/update-run.ts, update-staging.ts
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/scribe/refresh-hook.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (regenerated)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (0.3.49)
- Reported by @backend: build, check, code-graph tests (1097/1097) pass, just eval 7/7.

## Sibling impact
- 082 edits update-run.ts, update-staging.ts, both skill files and usage.md: it builds on the new outer try/finally and the report layout. Its commit step must run only for a complete run.
- 083 changes the "To finish" section (`toFinishSection` in update-staging.ts) to name its install-staged command.

## Questions
- Is the allowlist widening (two interpreters, quoted and unquoted spellings of the one script) acceptable?
