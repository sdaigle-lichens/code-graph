Round 2

Redirect note (m004): "redirect, but only on limits 2 and 3. Everything else stands."

- "A state file must never count as a run file or as 'dirty beforehand', and must never go into the run's commit." Done: `isStateFile` (state-ignore.ts) is excluded from both in `commitRun`.
- "When git tracks any state file, the report and the hook message name the one exact command ... once per HEAD, not at every stop." Done: every run report (including `--finish-update`) names it; the hook names it at the first stop on each HEAD, recorded in `.update-skills.tracked`.
- "The runner never runs `git rm` itself." Done: only the command string is built; tests assert the files stay tracked.
- "Test it on a fixture that tracks .update-skills.head." Done: "state files git already tracks > are left out of the commit, and the report names the command without running it", and "are named by the hook once per HEAD, until the user runs the command".
- "A dirty `<concept>.ast.json` ... does not block the commit; it goes in." Done, tested: "commits a .ast.json that was already modified: one commit, nothing left".
- ".enriched.json, SKILL.md, sub-concepts and scribe.config.json still block." Done, one test each.
- "Test: a dirty .ast.json before the run still gives one commit." Done (above).
- Limits 1 and 5 documented in docs/usage.md. Limit 4 unchanged. Limit 7: loop fix kept.
- Limit 6 (no loop): concepts, "does not leave a concept whose globs match its own SKILL.md behind its own commit"; repo-level record, "starts no run at the stop right after its commit, though the skill-list record is one commit behind".
- Requested tests added: linked worktree, revert in progress, throwing `pendingRenamesSection`, `dbPath` override. Nested project root (optional) not added.

## Goal

A complete unattended update run commits exactly the files it changed, or says why not; state files stay out of git, with the untrack command named when git already tracks them. Version 0.3.50.

## Deviations

New since round 1:

- The untrack command is `git rm --cached <files> && git commit -m 'stop tracking code-graph state files'`. The plain commit also commits whatever the user already has staged (documented); a pathspec commit would re-add the files.
- `git rm --cached` can refuse a file whose staged content differs from both HEAD and the worktree; not handled.
- The hook notice is silent with `CODE_GRAPH_AUTO_UPDATE=0`, in an unattended session, with no concepts, or when the HEAD record cannot be written (reports still name the command).
- Any tracked path matching the ignore list counts, including `graph.db*` and `deleted/`.
- The `.ast.json` of a concept the run removes is also non-blocking.

## Decisions

Round 1 decisions stand. New: state-file test derived from the ignore pattern list; the hook runs up to two `git ls-files` per stop that reaches the trigger.

## Touches

Same files as round 1 (state-ignore.ts, update-commit.ts and its test, update-run.ts, update-staging.ts, skill-refresh.ts, pending-renames.ts, update-fixture.ts, skills/report.ts, e2e-update-run.mjs, docs/usage.md, two plugin skill files, EPIC.md, version files, bundle). Backend reports build, check, tests 1140/1140 and eval 7/7 passing; nothing committed. No dedicated test for the untrack line in the `--finish-update` report.

## Sibling impact

083 shares update-run.ts and update-staging.ts. `UpdateTrigger` gained `untrack`, and the once-per-HEAD record is a pattern 083's rename question could reuse.

## Questions

1. With `dbPath` in the project root, a user's own tracked root `deleted/` or `update-staging/` would be named in the untrack command. Narrow it, or leave it?
2. Should untrack notices be suppressed in worker stops, as 083 plans for the rename question?
