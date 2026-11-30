# Commit a complete unattended update run's own files, and keep the run's state files out of git

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

In maestro, the hook-started update run left its results uncommitted on main, and Maestro's merge refused on the dirty tree until the user cleared it by hand (three times). And `scribe-output/.update-skills.head` records HEAD, so committing it makes it dirty again at once. The user decided that a complete run should commit its own result. Do this in the runner (code, not the session): before starting the session, the runner records which files it may write (each in-scope concept's SKILL.md and sub-concepts, scribe.config.json, the concept's .ast.json and .enriched.json) and whether any of them already has an uncommitted change. When the run is complete and none of them was dirty beforehand, it commits exactly the files the run changed, and nothing else (pathspec commit, never `git add -A`), on the current branch, with the message `docs(skills): unattended update (<concept> <version>, ...)` and the run's summary in the body. It commits nothing when the run is incomplete, when any of those files was dirty before the run (the result is left uncommitted as today, and the report says why), during a rebase, merge or cherry-pick, on a detached HEAD, or when `CODE_GRAPH_AUTO_COMMIT=0`. A failed commit (a hook, a locked index) leaves the files uncommitted and says so in the report; it never retries or bypasses hooks. The report names the commit sha. Separately, the files that only track the run (`.update-skills.head`, `.update-skills.json`, `.refresh-skills.lock`, `update-staging/`, `update-skills-report.md`, `ambiguous-renames.json`, and any other runner state file) are kept out of git with a `scribe-output/.gitignore` that code-graph writes when missing (append only, never rewriting the user's lines). The folder itself stays tracked, since consumers such as maestro commit their .ast.json and .enriched.json. Update the epic decision (results left uncommitted) in .claude/epics/concept-skills-auto-update/EPIC.md. Includes tests (a real git fixture: commit made with only the run's files; nothing committed when a file was dirty before or when the run is incomplete; state files ignored), docs (docs/usage.md, the skill text, the hook message), regenerating the bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] A complete run whose files were clean beforehand produces exactly one commit containing only the files it changed; a test on a real git fixture checks the commit's file list and that other uncommitted files stay uncommitted
- [ ] No commit when the run is incomplete, when one of its files was dirty before the run, during a rebase/merge/cherry-pick, on a detached HEAD, or with CODE_GRAPH_AUTO_COMMIT=0; each case is tested and the report says why
- [ ] A failed git commit leaves the files uncommitted, does not use --no-verify, and is reported
- [ ] scribe-output/.gitignore lists the runner's state files, is created when missing and only appended to; after a run and its commit, git status shows nothing from scribe-output
- [ ] The report and the hook message name the commit sha, or say the result was left uncommitted and why
- [ ] Version bumped to 0.3.50 in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts, update-staging.ts, skill-refresh.ts and their tests
- plugin/skills/update-concept-skills/SKILL.md, plugin/skills/scribe/refresh-hook.md
- docs/usage.md
- .claude/epics/concept-skills-auto-update/EPIC.md (the uncommitted-results decision)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

- `081-make-the-unattended-update-session-able-to-run-code-graph-after-a-plugin-update-and-leave-an-incomplete-run-finishable.md`

## Notes from 081 (merged in d3ca29a)

- Since 081, `runUpdate` (update-run.ts) is one outer try/finally, and the run's result is decided only in `isComplete()`. Gate the commit on that function, not on a second copy of the rule.
- "To finish" (`toFinishSection` in update-staging.ts) is the report's last section; the commit line or the "left uncommitted because …" line goes before it.
- A throw in `pendingRenamesSection` still loses the whole report: give it its own try while you are in that code.
- `state.refused` now also holds runner and install errors, and its doc comment is stale: fix the comment if you touch it.

## Post-Mortem

- **Problem:** Manager redirect: a `.gitignore` alone did nothing for a consumer that already tracks the state files, and a dirty tracked `.ast.json` would have blocked almost every commit there.
  **Fix:** none
- **Problem:** The reviewer found three defects in how the run commit handled a state `.gitignore` (user lines in a root `.gitignore` committed, code-graph's own root lines never committed, staged changes not protected); the build and test rounds before it had passed.
  **Fix:** none
- **Problem:** Two further review failures came from the test step: a handoff without `test_origin.independent` and per-criterion coverage, then a Prettier violation from a late test edit made without rerunning `pnpm check`.
  **Fix:** none
- **Problem:** Full-suite runs take 7 to 13 minutes; several background runs died without a summary (cause not established), and subagents waiting on background work lost reports or needed repeated messages.
  **Fix:** none
- **Problem:** The handoff hook recorded `FAIL: backend code` for a test run whose report said success; the agent said it wrote no such line.
  **Fix:** none
- **Problem:** The epic record names a manager session that does not exist (`maestro-mgr-000d35f2`), so review requests pointed at the wrong session.
  **Fix:** none
