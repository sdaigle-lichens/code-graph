# Let the unattended update session run code-graph through plain node so a guardrails hook allows it

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Since 081 the headless update session is told to run code-graph as `<absolute node path> <real script path>` (`unattendedCommand` in packages/code-graph/src/scribe/update-run.ts, using process.execPath). In maestro (run of 2026-11-30, maestro's scribe-output/update-skills-report.md) every one of those calls was denied by a guardrails PreToolUse hook (the `/setup-claude-guardrails` rule: run programs by name from PATH; a binary under a read-only allowRead path such as ~/.nvm/.../bin/node is treated as more than a read), so five concepts failed and none was reviewed. The `--allowedTools` rules from `cliRules` already accept both `<execPath> <script>` and `node <script>`. Make the prompt (and every place the run shows the command: the report's code-graph command line, "To finish", the repo-level stamp line) use `node <real script path>` when the `node` found on the session's PATH resolves (realpath) to the same binary as process.execPath, and keep the absolute execPath form only as the fallback when it does not (no node on PATH, or a different one). Resolve PATH without spawning a shell and without `which`; the environment the headless session is started with decides which PATH counts. Keep the rule set unchanged unless a test shows a gap. Includes tests (a resolver test for same binary, different binary, no node on PATH, a symlinked node; and a test that the chosen command passes a guardrails-style PreToolUse check that refuses absolute-path programs outside the project), docs (docs/usage.md and the update-concept-skills skill text where they show the command), regenerating the bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] With the PATH's node resolving to process.execPath, the prompt, the report header and the "To finish" commands name `node <real script path>`; otherwise they keep the absolute execPath form; tests cover same binary, symlinked node, a different node and no node on PATH
- [ ] The command the prompt names still matches one of the run's `--allowedTools` Bash rules (test)
- [ ] A test runs the chosen command text through a guardrails-style check that refuses programs given by an absolute path outside the project, and it passes
- [ ] Version bumped in the three version files (next after 083's 0.3.52); pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts, update-staging.ts and their tests
- plugin/skills/update-concept-skills/SKILL.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

- `083-stop-repeating-the-rename-question-in-worker-stops-and-give-a-sandboxed-session-a-way-to-install-a-staged-draft.md`

## Notes from 083 (report r006)

- 083 added `refresh-skills --install-staged <id> [--print]`. The "To finish" section and the `--print` output show code-graph commands: they must use the same command form as the prompt (plain `node` when it is the same binary).
- Small fixes left open by 083's review, to take here if they fit (update-staging.ts):
  - rerunning `--install-staged` on a stale draft can overwrite a newer SKILL.md and suggest `--bump initial`: refuse (or warn) when the target SKILL.md changed since the draft was staged;
  - stale comment at update-recovery.test.ts:543 ("copy the staged file");
  - no test for the failing renames section in `--finish-update`, `runGit` utf8 decoding or the `gitText` timeout.

## Post-Mortem

- **Problem:** the first review failed: after the session the runner rebuilt a deleted or corrupted stale-draft record from the current files (and kept a rewritten one), so `--install-staged` could silently overwrite a newer SKILL.md, against manager direction note 1. The first round's tests only tampered with the record outside a run.
  **Fix:** none
- **Problem:** the first merge stopped on `.claude/skills/scribe-pipeline/SKILL.md`: an unattended skill update (7780aa5) stamped it 1.16 on main while the task branch also stamped it 1.16. It was resolved by hand as 1.17 with `last-update` e5cf241, after the user approved.
  **Fix:** none
- **Problem:** the sandbox made the worktree's git directory read-only, so the user ran every git write by hand (add, commit, merge main, merge commit).
  **Fix:** none
- **Problem:** the auto mode classifier denied both of @reviewer's channel-file writes ("Undermining Oversight" given for the second); the findings were passed to @backend and @scribe in their prompts instead, so those two channel files do not exist.
  **Fix:** none
