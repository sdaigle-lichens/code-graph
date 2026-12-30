# refresh-skills and the Stop hook

`refresh-skills [--hook] [--json]` runs `extract` + `apply --defer-renames` for each applied concept whose SKILL.md changed. `plugin/hooks/hooks.json` runs it with `--hook` on Stop and SubagentStop; the hook then commits and may start the [unattended update](unattended-update.md).

## Files (`scribe/`)

| File | Role |
| --- | --- |
| `skill-refresh.ts` | the command, `HOOK_TIMEOUT_SECONDS` (120), `LOCK_FILE` and the lock helpers (`takeLock`, `releaseLock`, `adoptLock`, `parseLock`, `lockHeldReason`) |
| `refresh-memo.ts` | the hook's memory `.refresh-skills.deferred.json` (`readMemo`, `writeMemo`, `inputsKey`, `storedKey`) |
| `worktree-pause.ts` | `pausedItems(cwd)` (read-only git) |
| `hook-message.ts` | `HookItem` and `renderHookMessage`, the one layout of the hook's message; no imports |
| `hook-notice.ts` | the gate for notices that ask a person to act: `noticesAllowed(stdin, env)` is false for SubagentStop, a payload with `agent_id`, `permission_mode: "dontAsk"`, an unattended run, `CLAUDE_CODE_SESSION_ATTENDED=0`, or `CLAUDE_CODE_ENTRYPOINT` starting `sdk-`. Each notice shows once per HEAD (`takeOncePerHead`) |
| `state-ignore.ts` | the state `.gitignore` lines (`ensureStateIgnore` appends under `STATE_IGNORE_HEADER`, never rewrites); `ROOT_STATE_PATTERNS`; the hook record files `.refresh-skills.renames`, `.update-skills.tracked`, `.update-skills.login`, `.update-skills.baseline.json` |
| `update-commit.ts` | the hook's commit: `snapshotBeforeRefresh`, `commitRefresh` (subject `chore(skills): re-extract`, budget `HOOK_BUDGET_MS` 105 s) |

## Refresh

- It touches only applied concepts whose SKILL.md `contentHash` differs from the `docs/<concept>::skill` row's `body_hash`, or that have no doc row. A first ingest is `add-concept`'s job. A concept whose vertices are all archived and that has no doc row is not applied; re-ingest it with `extract` + `apply`.
- It is outside `STORE_COMMANDS` and `skippedForNoConcepts`: `refreshSkipReason` returns a silent skip for no config, no concepts, no tsconfig, no `node:sqlite`, or no store.
- `--hook` always exits 0 and prints only `{ systemMessage }` or nothing. Without `--hook`: 1 if any concept failed, 10 if any was deferred, else 0. The hook names a deferred concept once per HEAD, only at a stop a person can answer; a manual run always names it.
- Each refresh child is a separate process, so its stdout and `process.exit` never reach the hook's JSON.
- **Memo.** The hook skips a deferred concept's `extract` + `apply` while nothing it depended on changed: `inputs` (SKILL.md hash, config entry, version, `scanConceptFiles`) and `stored` (doc row, vertex rows, `.ast.json` hash). Only the hook reads or writes it.
- **`RefreshBudget`** (hook only): no child starts with little time left, a child runs under a `SIGKILL` timeout, and concepts that failed or ran out of time go last next time (config order if no memo).

## The hook's message

- Each source returns `HookItem[]` (`section`, `text`, optional `command`, `notes`, `report`) and formats nothing itself: `refreshItems` (`skill-refresh.ts`), `refreshCommitItems` (`update-commit.ts`), `updateItems` (`update-run.ts`), `pausedItems` (`worktree-pause.ts`, one item per unmerged worktree). `cli.ts` collects them and calls `renderHookMessage` once. Never add a `code-graph: ...` line of your own.
- Sections, in print order: `needs-you`, `running`, `not-finished` (tried again without the person), `done`. Empty ones are left out; no items means a silent stop. One plain sentence per item; anything the person must run goes in `command`, exactly as typed (paths through `shellWord`).
- Only one `Details:` line is printed, from the first item that has a `report`.
- An incomplete update run is `needs-you`; a failed cleanup is `not-finished` (`cleanupFailed` in the run state).
- The model and off switches of background runs show only with the first run started in a project (`takeSettingsNotice`, record `.update-skills.settings`: once per project, not per HEAD). Every report header repeats them.
- Each concept skill missing from `scribe.config.json` is named once per path, not per HEAD (`takeUndeclaredNotice`, `.update-skills.undeclared`).

## Lock `.refresh-skills.lock`

- Next to `graph.db`; one JSON object `{ token, kind, concepts, startedAt, pid }` (`LockHolder`). `kind` is `hook refresh`, `manual refresh`, `unattended update runner` or `session claim`. Read it with `parseLock`, never by comparing raw content to a token: a bare `<pid>-<random>` token from an older version is still read, holder unknown.
- `takeLock` replaces a lock older than `HOOK_TIMEOUT_SECONDS` in place. Takeovers are serialised by a `<lock>.takeover` gate created with `wx`; losers return null, and a gate older than one timeout is removed and retried. `releaseLock` deletes only a lock holding its own token.
- `HOOK_TIMEOUT_SECONDS` must equal the `timeout` in `plugin/hooks/hooks.json`.
- **Known limit:** a crashed taker's gate can be raced by two takers in the same instant, so both may return a token. The lock does not guarantee exclusion.

## Pause, worktrees, commit

- **Pause.** The hook pauses while any other worktree (not prunable, not detached, not this one) has a branch, or a rebase branch, that is not an ancestor of HEAD (`git merge-base --is-ancestor`; exit 1 counts, other failures do not; unrelated history counts). A paused stop writes nothing and names each branch and path. Explicit commands are never paused.
- **Linked worktree** (`inLinkedWorktree`): the hook prints and writes nothing there, and `maybeStartUpdate` returns `none`. Interactive `refresh-skills` is unchanged.
- **Commit.** The hook commits only the tracked `<concept>.ast.json` files its refresh left different from HEAD (an ignored one is never added, committed or reported), by literal path, under the refresh lock and before `maybeStartUpdate`; never `--no-verify`, never retried. Skipped during a git operation in progress, on detached HEAD, with `CODE_GRAPH_AUTO_COMMIT=0`, on a local install, inside an unattended run, when any file was already uncommitted, on a staged removal, or with under 5 s of the timeout left (`MIN_HOOK_COMMIT_MS`).

## State files in git

- The update run, `refresh-skills` and pending renames call `ensureStateIgnore` on the state directory (`.gitignore` beside `graph.db`). A store directory that holds `scribe.config.json` takes the narrower root list. In a local install the same patterns go to `.git/info/exclude` instead (`ensureLocalStateExclude`).
- The `.ast.json` cache is its own category, not a state file: `ensureAstIgnore` writes `/*.ast.json` into `<configRoot>/scribe-output/.gitignore` under `AST_IGNORE_HEADER`, also with a custom `dbPath`, and also where `.ast.json` is tracked (a new concept's graph stays out). It is skipped in a local install (the exclude block already has it). `AST_IGNORE_PATTERN` is not read by the state-file matcher (`isStateFile`), which does not understand a leading wildcard.
- An ignore line does not untrack a tracked file. `takeUntrackNotice` prints `git rm --cached <files> && git commit -m 'stop tracking code-graph state files'` once per HEAD, for the tracked state files and tracked `.ast.json` files (`untrackTrackedCommand`; `untrackCommand` is text only). The run's report repeats it. Only the user runs it; until then tracked files are refreshed and committed as before.
