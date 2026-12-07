# Epic: concept-skills-auto-update

## Goal

Keep concept skills current with no user input after install and the first concept list, from the Stop hook and the Maestro scribe subagent, and run refactor-scout at epic boundaries by configuration alone

## Scope

In:

- 077: refactor-scout from maestro.json end_skills.maestro_manager / start_skills.maestro_manager, with no wrapper skill; one `refactor-scout not run:` line when it is skipped. Done (371543e).
- 078: the unattended update loop started by the Stop/SubagentStop hook, plus the scribe subagent path. Done (2931c14).
- 079: hardening the unattended run. Done (690ed59).
- 080: the runner stamps a concept itself, with no headless session, when its SKILL.md moved with the code. Done (28e3876).
- 081-083, from the Maestro worker trials (snags passed on by maestro-epic-manager on 2026-11-28):
  - 081: the session's code-graph commands match the allowlist after a plugin update; an incomplete run releases its lock and says how to finish. Done (d3ca29a).
  - 082: a complete run commits its own files; the runner's state files are gitignored. Done (58c82af).
  - 083: the rename question once per HEAD and never in worker stops; installing a staged draft under a sandbox (`refresh-skills --install-staged`). Done (04adba4).
- 085: the headless session runs code-graph as `node <script>` when PATH's node is the same binary, because maestro's guardrails hook denied the absolute-path form 081 introduced (run of 2026-11-30: five concepts failed); `--install-staged` refuses a SKILL.md changed since staging. Done (573d015).
- 086: the runner's own install respects the stale-draft record; the pending-rename lines name the run's command form (085's follow-ups). Done (1698024).
- 087: a hook-started run holds back a concept whose SKILL.md or globs a branch checked out in another worktree changes, so an unattended stamp on main no longer collides with a task branch's stamp (085's merge conflict); `--install-staged` refusing a changed SKILL.md names the commands to run after a hand merge (086's follow-up). Done (9680d92).
- 088 (reopened 2026-11-30, from the maestro containerized-workers trial): code-graph run in a linked worktree works on that worktree, not the main checkout `$CLAUDE_PROJECT_DIR` names; the hook-started update skips a linked worktree; `extract` refuses to overwrite an `.ast.json` written by a newer code-graph. Done (fd976e1).
- 089: the 7 tests that fail on main in the macOS sandbox (found during 088; the user accepted 088 with them) are fixed so `just test` is green here. Done (e99444e, 0.3.57 in d2461d7); it also fixed a stale-lock takeover race and a macOS ENOTEMPTY masking in recursive removal.
- 090 (asked by the maestro containerized-workers manager, with the user's agreement relayed on 2026-12-01): a hook-started update whose claude is not logged in ends as a clean skip with one short line, so a session on the main checkout (a Docker worker included) no longer needs CODE_GRAPH_AUTO_UPDATE=0. Done (b23c802, merged 5e66b1a, 0.3.58 in 6967cf6). Detection is after the fact on `claude -p`'s own output (English "Not logged in" only, non-zero exit); verified on 2026-12-01 on a Maestro Docker worker (prints "Not logged in · Please run /login", exits 1), so Maestro drops CODE_GRAPH_AUTO_UPDATE=0 in its own task.
- 091 (asked by the maestro multi-epic-coordination manager; the user agreed here on 2026-12-01 to queue it, not start it): an unattended run re-extracts every concept it stamped before its commit, so the committed `.ast.json` matches the stamped SKILL.md and the next stop leaves nothing modified (maestro repo f1cfb16: 6 stale ast.json blocked a merge). Queued. The 60-minute interval counts from the skipped run. Done on 9810733 (r015): the stale ones were stamp-only concepts, which now join the post-stamp extract + apply. Known limit, not ticketed: with no graph.db the install still skips extract, so a committed ast.json can stay stale there.
- 092 (asked by the user on 2026-12-01): a local install that commits nothing. `/code-graph-install` asks local or shared first; local puts the plugin in `settings.local.json` and every code-graph file in `.git/info/exclude`, the runner never commits or edits a tracked `.gitignore`, freshness says what it cannot tell for untracked SKILL.md files, and the report warns about worktrees and teammates. Converting an existing project between modes is out (user's choice). Blocked by 091. Also: `/code-graph-update` suggests `code-graph:scribe` for Maestro's scribe (accepts bare `scribe` as loaded). Done on a68722e (r016): mode recorded in `<git common dir>/code-graph-install.json` (missing = shared), `skills install-mode` and `skills local-exclude`. Known limit: extract/apply do not refresh the exclude block (the create flow stamps first).
- 093 (user's pick from the epic-end refactor scout, 2026-12-02, items 1 and 2 of `boundary/end-1/code-graph-refactor-scout.md`): one git runner with the env scrub for install-mode, state-ignore, update-commit and the status report; one store-path rule for the status action, local-install and the runner. The other 7 scout items were not ticketed. Done (678f971, merged cd75eaa, 0.3.61); update-commit shares only the env scrub (its git spawn is async), accepted by the user at the merge stop.

Out:

- Remembering declined refactor-scout findings (wait for a trial epic).
- Maestro-side fixes from the 078 post-mortem (the HANDOFF quote parser, scribe leftovers): the maestro manager tickets them.
- Test-defect routes in code-graph's maestro.json: added after 079 (6f6fa14).
- 089's follow-ups, accepted by the user on 2026-12-01 and not ticketed: the stale-lock takeover's narrow leftover race (two takers removing a crashed taker's stale gate at once), no test for a lock released and re-acquired inside the gate window, and the new gate and removeTree tests never shown failing against the old code.
- The store rows a rolled-back concept leaves behind, and diff.external in .git/config: deferred.

## Decisions

- code-graph-update suggests the refactor-scout entry, never edits maestro.json, and records no decline.
- The user's input is needed only at install and for the first concept list. After that, additions and removals are automatic.
- A rename is applied only with a single clear match. An ambiguous one keeps its enriched entry untouched, is listed in every run's report, and never blocks its concept.
- The headless session never writes `.claude/` and never stamps. The runner installs and stamps the staged files, and an incomplete run advances nothing.
- A complete hook-started run whose files were clean before commits them itself (082): the runner, one pathspec commit on the current branch, hooks never bypassed. A dirty `<concept>.ast.json` is generated output: it does not block and goes into the commit. What the user staged is never undone: a staged removal of an `.ast.json`, or any staged change to a state `.gitignore`, stays staged and outside the commit. Otherwise (incomplete, another of its files already dirty, rebase/merge/squash merge/cherry-pick/revert, detached HEAD or a changed branch, a refused commit, `CODE_GRAPH_AUTO_COMMIT=0`) the results are left uncommitted and the report says why. A session's own run never commits. The runner's own commits never put a concept behind. The runner's state files are never run files, and are ignored by a `.gitignore` code-graph appends to in their directory; when git already tracks one, the report and the hook (once per HEAD, not at a SubagentStop) name the `git rm --cached` command, which only the user runs. In the project root only the runner's own file names count as state files.
- `CODE_GRAPH_AUTO_UPDATE=0` turns the trigger off, and the default interval between runs is 60 minutes.
- Sessions that change the runner (079) start with `CODE_GRAPH_AUTO_UPDATE=0`.
- No unattended update run in a linked worktree (088, user's choice): the worker's own scribe step owns its branch's concept skills, and main catches up after the merge.

## Merge plan

| Order | Task                               | Base           | Version bump | Shared surfaces                                                                                                                                                                                                |
| ----- | ---------------------------------- | -------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 077                                | main           | 077 (0.3.45) | bundle, version files: merged                                                                                                                                                                                  |
| 2     | 078                                | main after 077 | 078 (0.3.46) | bundle, version files, skill-refresh/update-run: merged                                                                                                                                                        |
| 3     | 079                                | main after 078 | 079 (0.3.47) | bundle, version files, update-run/update-staging, cli.ts: merged                                                                                                                                               |
| 4     | 080                                | main after 079 | 080 (0.3.48) | bundle, version files, update-run/update-staging, update-concept-skills skill, docs/usage.md: merged                                                                                                           |
| 5     | 081                                | main after 080 | 081 (0.3.49) | bundle, version files, update-run/update-staging, update-concept-skills skill, docs/usage.md: merged                                                                                                           |
| 6     | 082                                | main after 081 | 082 (0.3.50) | same, plus skill-refresh.ts and this file's decisions: merged                                                                                                                                                  |
| -     | 084 (standalone, not in this epic) | main after 082 | 084 (0.3.51) | test files, update-fixture.ts, package.json, justfile: merged (eca991c)                                                                                                                                        |
| 7     | 083                                | main after 084 | 083 (0.3.52) | same as 082, plus cli.ts: merged                                                                                                                                                                               |
| 8     | 085                                | main after 083 | 085 (0.3.53) | bundle, version files, update-run/update-staging, update-concept-skills skill, docs/usage.md: merged                                                                                                           |
| 9     | 086                                | main after 085 | 086 (0.3.54) | bundle, version files, update-staging/pending-renames/update-run, update-concept-skills skill, docs/usage.md: merged                                                                                           |
| 10    | 087                                | main after 086 | 087 (0.3.55) | bundle, version files, update-run, update-concept-skills skill, docs/usage.md: merged                                                                                                                          |
| 11    | 088                                | main after 087 | 088 (0.3.56) | bundle, version files, chooseStartDir, skill-refresh/update-run, ast-output, cli.ts, docs/usage.md: merged                                                                                                     |
| 12    | 089                                | main after 088 | 089 (0.3.57) | test files, apps/desktop/test/graph.test.ts, remove-tree, skill-refresh (lock), bundle, version files: merged                                                                                                  |
| 13    | 090                                | main after 089 | 090 (0.3.58) | bundle, version files, update-run (+ tests, shared with 089), skill-refresh, update-concept-skills skill, docs/usage.md: merged                                                                                |
| 14    | 091                                | main after 090 | 091 (0.3.59) | bundle, version files, update-run (+ tests), update-concept-skills skill, docs/usage.md: merged (597815f, 0.3.59 in 261cf46)                                                                                   |
| 15    | 092                                | main after 091 | 092 (0.3.60) | bundle, version files, update-run/skill-refresh (+ tests), install/update/uninstall skills, docs/usage.md, docs/installation.md: merged (53589da, 0.3.60)                                                      |
| 16    | 093                                | main after 092 | 093 (0.3.61) | bundle, version files, install-mode, state-ignore, update-commit, update-run, skills report/local-install, config.ts (+ tests): merged (cd75eaa, 0.3.61)                                                       |
| 17    | 094                                | main after 093 | 094 (0.3.62) | bundle, version files, skill-refresh (lock, hook refresh), update-run (start, claim), cli.ts messages, scribe refresh-hook doc, docs/usage.md, concept skills; 087 hold-back removed: merged (6f42403, 0.3.62) |

Work lands directly on main and nothing is pushed until the user says so. 081-083 all change the runner, so they run one at a time, as the user asked. The user moved 084 ahead of 083 so 083's test runs are shorter; 083 starts only at the user's call.
