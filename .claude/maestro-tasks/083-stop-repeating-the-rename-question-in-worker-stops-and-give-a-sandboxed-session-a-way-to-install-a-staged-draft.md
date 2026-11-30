# Stop repeating the rename question in worker stops, and give a sandboxed session a way to install a staged draft

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Two smaller snags from the Maestro worker trials. First: the Stop/SubagentStop `refresh-skills --hook` message "<concept> NOT applied, N rename candidate(s) ... Run `code-graph apply …` in a terminal and answer the rename prompts" appears at every stop of every Maestro worker session, which cannot answer it. Show it at most once per HEAD (a record in scribe-output, which the runner's .gitignore already covers once task 082 lands, or add it there), and never in a SubagentStop or in a session whose hook input marks it as a subagent or a non-interactive run; a later stop at a new HEAD may show it again. The refresh itself is unchanged. Second: a session under the Bash sandbox cannot write .claude/skills, so `skills stamp` exits 9 and prints the lines to set by hand, but a staged draft (scribe-output/update-staging/<id>/SKILL.md) has no such path and the user had to replay each hunk with Edit. Give it one: a command (for example `code-graph refresh-skills --install-staged <id> --print`, or the existing install step in a print mode) that, when the write is refused, prints the target path and says to install the staged file with the Write tool, then names the stamp, extract and apply to run after it. The report's "To finish" section from task 081 points to it. Includes tests, docs (docs/usage.md, the hook and skill text), regenerating the bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] The rename message shows once per HEAD in an interactive Stop, and not at all in a SubagentStop or a non-interactive session; tests cover each case and a new HEAD showing it again
- [ ] Installing a staged draft whose target write is refused (EROFS/EPERM/EACCES) exits with the stamp's not-written code, prints the target and staged paths and the follow-up commands, and writes nothing
- [ ] The incomplete-run report's "To finish" section names that command
- [ ] Version bumped to 0.3.52 in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/skill-refresh.ts, update-staging.ts, cli.ts and their tests
- plugin/skills/scribe/refresh-hook.md, plugin/skills/update-concept-skills/SKILL.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

- `082-commit-a-complete-unattended-update-run-s-own-files-and-keep-the-run-s-state-files-out-of-git.md`
- `084-make-the-code-graph-test-suite-run-at-least-twice-as-fast-and-give-workers-a-quick-test-command.md`

## Notes from 081 (merged in d3ca29a)

- "To finish" is built by `toFinishSection` in update-staging.ts: name the new install-staged command there.
- If `installStaged` throws part-way (for example the rmSync of the staging directory after the record advanced), "To finish" can list a concept that was already stamped, which costs one extra minor bump. Consider wrapping that rmSync.

## Notes from 082

- 082 adds a second hook notice: the `git rm --cached …` untrack command, shown once per HEAD (recorded in `.update-skills.tracked`) and suppressed in a SubagentStop. Put it and the rename question behind one shared gate (once per HEAD; never in a SubagentStop, a non-interactive session, or one the hook input marks as a subagent), reusing 082's once-per-HEAD record pattern.
- In 082 the suppression is the `deps.hookEvent === "SubagentStop"` condition in `maybeStartUpdate` (update-run.ts), fed by `hookEventName` from cli.ts. Replace it with the shared gate, and make sure a suppressed stop does not consume the once-per-HEAD record.
- Small fixes left open by 082's review, to take here:
  - `finishSessionRun` (the `--finish-update` report) still calls `pendingRenamesSection` without its own try;
  - `runGit` in update-commit.ts appends output chunks without utf8 decoding, so a non-ASCII path split across chunks can be corrupted;
  - `gitText` in state-ignore.ts has no timeout.

## Notes from 084

- The commit tests are now three files (update-commit, update-commit-refused, update-commit-state) with helpers in `scribe/update-commit-fixture.ts`.
- `buildBehindProject` (update-fixture.ts) caches by its whole options object (`BehindOptions`): put any new fixture input there.
- New fixtures declare `"lib": ["ES2022"]` in their tsconfig.json and use `nextSecond()` (`src/test-clock.ts`) instead of sleeps.
- While iterating, use `just test-changed`; run the full suite once before reporting done. 083 touches cli.ts, so test-changed may still pick the full suite.
