# Unattended update run

The hook-started `claude -p` run of update-concept-skills: claim → session writes drafts to staging → runner installs, stamps, extracts, applies → report → commit.

## Files (`scribe/`)

| File | Role |
| --- | --- |
| `update-run.ts` | trigger `maybeStartUpdate` (`refresh-skills --hook`); runner `runUpdate` (`--run-update <token>`); `claimUpdateRun`/`finishUpdateRun`/`finishSessionRun` (`--claim-update`, `--finish-update`). State `.update-skills.json`, `.update-skills.head`; report `update-skills-report.md`. `CODE_GRAPH_UPDATE_MODEL` / `CODE_GRAPH_UPDATE_PLUGIN_DIR` pass `--model` / `--plugin-dir` to `claude -p` |
| `update-staging.ts` | `installStaged` (drafts `scribe-output/update-staging/<concept>/SKILL.md` + `manifest.json`); `installStagedDraft` (`refresh-skills --install-staged <concept> [--print]`: installs one draft, prints the next commands, stamps nothing); `rollbackDeclarations`; `refusedWriteIn` (reads EPERM/EROFS/EACCES from child output); `toFinishSection`. Stale-draft record `.update-skills.baseline.json` (`baselinePathFor`, beside `update-staging/`), written before and after the session |
| `update-commit.ts` | `snapshotBeforeRun`, `commitRun` (subject `docs(skills): unattended update (<concept> <version>, ...)`); `restoreFailedArtifacts` puts a failed concept's files back; `keepAsideCopy` copies changed ones to `scribe-output/deleted/`. Also the hook's commit ([refresh-hook.md](refresh-hook.md)) |
| `staged-skill.ts` | a skill's staged text (`SkillText`: SKILL.md and `sub-concepts/*.md`, `readSubFiles`) and the link problems a staged set would add; no store, ts-morph or typescript |
| `claude-output.ts` | parses `claude -p --output-format json` (no imports): the session's text, and tokens, cost and models for the usage line |
| `pending-renames.ts` | ambiguous renames in `scribe-output/ambiguous-renames.json`, listed in each report |
| `read-only-git.ts` | `code-graph git diff\|log\|show`: refuses `--output`; `gitSafeEnv` strips the program-running `GIT_*` variables |
| `unattended-guard.ts` | CLI refusals under `CODE_GRAPH_UNATTENDED`: `enrich prune --yes`, `delete-concept --yes` without `--keep-enriched`, `refresh-skills --install-staged` without `--print`, a `--root` outside `CODE_GRAPH_UNATTENDED_ROOT` |
| `update-fixture.ts`, `update-commit-fixture.ts` | test-only helpers |

## Start and session

- **Claim and interval.** `claimUpdateRun` (`--claim-update`, and the hook trigger) refuses with exit 14 while the lock is held, while an unfinished run is younger than `MAX_UPDATE_RUN_MINUTES` (120), or within the interval (`DEFAULT_UPDATE_INTERVAL_MINUTES` 240 for the hook trigger, `DEFAULT_CLAIM_INTERVAL_MINUTES` 60 for `--claim-update`; `CODE_GRAPH_UPDATE_INTERVAL_MINUTES` or `--update-interval` sets both). Exit 14 is not a failure: report the reason and stop. The runner heartbeats the lock every 30 s (`HEARTBEAT_MS`), so a long `claude -p` is not taken over at `HOOK_TIMEOUT_SECONDS`. A session claim releases the lock at once. `CODE_GRAPH_AUTO_UPDATE=0` turns the trigger off.
- **Environment.** The runner sets `CODE_GRAPH_UNATTENDED=1` (a stop inside it starts nothing), `CODE_GRAPH_UNATTENDED_ROOT` (the project) and, for the session, `CODE_GRAPH_AST_STAGING_DIR`.
- **One command text.** `unattendedCommand(cliScript, context)` is used in the prompt, the report and "To finish" (`withCommand` in failure details): plain `node` when PATH's `node` is the runner's binary, else its absolute path. A Claude Code Bash allow rule matches the text as typed, so the quoted `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"` fails a `Bash(node <cli>:*)` rule. `finishSessionRun` has no chosen form and keeps bare `code-graph`.
- **Headless session writes skill text only.** It stages SKILL.md and `sub-concepts/*.md` plus a manifest and enriches nothing; it runs no `extract`, `apply` or `drift`. The runner extracts and applies. Its `--output-format json` result is read by `claude-output.ts`, so the report shows the text, not the JSON.
- **Read-only history.** The session has no Bash rule for `git diff|log|show`, since `--output=<file>` writes any file; it uses `code-graph git diff|log|show`. `READ_ONLY_GIT` keeps only `status`, `rev-parse`, `rev-list`, `ls-files`.
- **Self-stamp before the session.** `runUpdate` runs `selfStampable` over its scope (the passed concepts, else `conceptsBehindHead`) and takes qualifying concepts out of the session's scope; `installStaged` handles them as `selfStamped`. An error in this check sends every concept to the session. When every concept qualifies, no `claude -p` starts, no manifest is expected, and the report says `claude exit: not started` with no "Session report". The `concepts behind HEAD:` line still lists the original scope.
- **Covered concepts in every started run.** `selfStampStep` (`update-run.ts`) runs in every started run, `runCleanupOnly` included, and stamps the covered concepts (`defaultSelfStamp`) whose recorded commit is older than their latest covered commit. It refreshes their graph and makes its own commit before the cleanup, and the repo record advances when it stamps. Covered concepts alone never start a run.

## Install

- **Staged install.** The session never writes `.claude/skills`. `installStaged` installs and stamps each `revised` and `created` entry it can (a bad entry is a problem, not a stop), stamps `stamp-only` entries with `--reviewed` and `selfStamped` ones with `--bump minor --reviewed` (no readable SKILL.md is a problem), then runs one `extract` + `apply --approve-unambiguous-renames` over every stamped concept. The stamp goes in before that extract, so the store ingests the stamped text.
- **Restore on failure.** When the extract or apply fails, each installed, `stamp-only` or self-stamped SKILL.md gets its prior bytes back (removed if new), so no concept keeps a fresh stamp over a failed refresh. When the install does not complete, a concept the run created is removed from `scribe.config.json` (`configBefore`), and a failed concept's config entry reverts. The draft stays in staging.
- **Stale draft.** Each `revised` and `created` target is checked against the in-memory baseline before copying. A target holding neither the draft nor the recorded bytes is not overwritten: that concept fails at `install`, its draft and record stay, "To finish" names `--install-staged <concept>`, and the run is INCOMPLETE. `installStagedDraft` refuses the same way, and prints `stale-draft check skipped: <why>` when no entry exists. A refused write there exits 9 and writes nothing; the session or user then writes the staged file's whole content over the target.
- The baseline is taken before the session, so a concept first declared during it has no entry. If the runner is killed mid-session the file stays that way, and a SKILL.md edited during the session is compared with its pre-session bytes.

## Outcome

- `isComplete()` (`install.complete` and no run failure) decides the result in one place. INCOMPLETE causes: anything thrown inside the run, a missing manifest (unless `noSession`), an in-scope concept missing from it, a `failed` entry, a non-zero `claude` exit, or a refused write (EPERM, EROFS, EACCES, or `SQLITE_READONLY` for `graph.db`; the report names the path).
- An INCOMPLETE report ends with `## To finish`: per unfinished concept, its staged file and the command that finishes it, then `skills stamp --bump minor` once nothing is left (`--bump initial` for a concept the session created).
- **Trap:** `installStaged` throwing part-way misleads "To finish": the catch lists every in-scope concept as `revise`, even one already stamped. Compare with `skills status <id>` before any `--reviewed` stamp.
- The post-install staging removal is wrapped (its failure is a note), and `pendingRenamesLines` wraps `pendingRenamesSection`, so neither can lose a report.
- **Skipped (not logged in).** A hook-started run whose `claude -p` output says `not logged in` (`claudeNotLoggedIn`; at most 500 characters) ends SKIPPED, not INCOMPLETE: staging is removed, nothing is installed, stamped or committed, no "To finish". The next stop that can answer gets one line, once per HEAD. The interval still counts from the skipped run's start.
- **Usage line.** Each session's report header states its tokens, cost and model. A figure the output lacks is reported as unavailable, never as a failure.
- **`finishSessionRun` (`--finish-update`)** finishes only a state with `by === 'session'`, so a stray call cannot overwrite a hook-started run's report. It never commits.

## Commit

- `snapshotBeforeRun` runs before anything is written. `commitRun` runs when the run was not skipped and did not fail, complete or incomplete. It commits by name only: the files of the concepts the run finished, and the `sub-concepts/` files the runner installed for them (`extraFiles`). A `sub-concepts/` file the runner did not install, and a concept added to `scribe.config.json` during the run, are not committed, and the report names them.
- It leaves everything uncommitted, with the reason in the report, when: `CODE_GRAPH_AUTO_COMMIT` is `0`, `false`, `off` or `no`; a rebase, merge, squash merge, cherry-pick or revert is in progress; HEAD is detached or changed; a finished concept's file (not its `.ast.json`) was uncommitted before the run; a difference in `scribe.config.json` belongs to no finished concept; a concept still declared was not finished; the run changed no file; git refuses (hook, locked index); or the install is local (`readInstallMode`; `blocked: LOCAL_NO_COMMIT_REASON`).
- One pathspec commit (`git commit -- <files>`), never `--no-verify`, never retried, never `git add -A`. New files are `git add`ed first and unstaged when the commit is refused. A dirty tracked `<concept>.ast.json` goes in (it is generated); an ignored one is never added. A staged removal of it, or a staged change to a state `.gitignore`, stays out; the run never undoes what the user staged.
- Accepted limits: a user edit to a run file made during the run is committed with it; a `stamp-only` entry whose SKILL.md was edited during the run is still stamped.

## Tests

- The update tests (`update-*.test.ts`) spawn the built `dist/cli.js`, not the source: rebuild (`just build` or `just dist-fresh`) after changing `src/`.
- They inherit `CLAUDE_CODE_SESSION_ATTENDED` and `CLAUDE_CODE_ENTRYPOINT` from a Claude Code session, which changes whether a notice shows. Delete both from the child's env (`cleanEnv` in `update-fixture.ts` does).
