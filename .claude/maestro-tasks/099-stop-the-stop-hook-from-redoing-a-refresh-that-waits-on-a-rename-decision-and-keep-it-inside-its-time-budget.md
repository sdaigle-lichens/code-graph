# Stop the Stop hook from redoing a refresh that waits on a rename decision, and keep it inside its time budget

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Code change in the CLI's refresh of changed concept skills (the Stop/SubagentStop hook run of `refresh-skills`), with tests, package docs, a version bump and a regenerated plugin bundle.

Problem 1, repeated work (confirmed in code). A concept counts as changed while the SKILL.md hash stored at its last apply differs from the file. The hook then runs `extract` and `apply --defer-renames`. With an undecided rename, that apply writes nothing, so the stored hash never catches up and the same work runs again at every stop. Task 083 limited only the rename message to once per HEAD; that gate runs after the refresh. Reported from the maestro checkout with plugin 0.3.67: three concepts were stuck this way, `extract` alone took 22 to 26 seconds on two of them, and the user saw the Stop hook running with the turn timer at 2m 3s.

Problem 2, no time limit (confirmed in code). The loop over changed concepts never checks the time left, and its child processes have no timeout. Only the commit step after the loop uses the hook budget (105 s, under the 120 s hook timeout). Several changed concepts, or one slow one, can pass the timeout even with no rename. In the report a lock was still there about 6 minutes after its hook refresh started. That the hook timeout killed that run is likely but unproven.

Wanted behaviour. When a hook refresh ends with a concept deferred, remember it together with what the result depended on, and skip its extract and apply at later stops until one of those inputs changes: its SKILL.md, the source files its globs match (including added and removed files), its entry in the config, its stored data, or the code-graph version. Checking this must be cheap: no ts-morph load and no extract. Reuse the existing source-hash scan that detects unextracted changes if it fits. The record is local state beside the store: kept out of git like the other run state files, and a missing or unreadable record means the refresh runs. Only the hook skips. A manual `refresh-skills` and a manual `apply` always do the work, and a decided rename leaves no record that could hide a later change.

The rename question keeps its task 083 rule (once per HEAD, only in a session that can answer), also when the work itself was skipped: a new HEAD with the rename still pending asks again without redoing the extract.

The hook also works within its budget: it starts no concept without enough time left, stops a child process that would overrun, leaves time for the commit step, and always releases its lock. What it did not reach waits for the next stop. A stopped child must leave the store and the concept's extracted file usable. One concept that is always too slow must not keep the others from being refreshed at later stops.

Out of scope: a concept whose extract or apply fails is still retried at every stop, on purpose, because some failures are temporary; the time limit applies to it too. The hook rules stay: exit 0 always, report only through `systemMessage`, never block a stop or inject context. The order of lock, commit and update trigger in the hook stays as it is.

## Acceptance criteria

- [ ] With a rename pending and nothing changed, a second hook stop runs neither `extract` nor `apply` for that concept; a test proves it by observing the child runs, not only the message.
- [ ] The hook tries the deferred concept again after a change to any of these, each covered by a test: its SKILL.md, a mapped source file edited, added or removed, its config entry, its stored data, the code-graph version.
- [ ] A manual `refresh-skills` and a manual `apply` always do the work, whatever the record says. After the rename is decided, a later SKILL.md edit is refreshed by the hook as usual.
- [ ] The rename question still appears at most once per HEAD and only in a session that can answer it, and it appears on a new HEAD even when the work was skipped.
- [ ] A missing, corrupt or unwritable record never fails the hook: the refresh runs and the hook exits 0. The record file is ignored by git.
- [ ] The hook starts no concept without enough time left and stops a child that would overrun; the lock is released in both cases, the commit step still gets its time, and the store and the extracted file stay usable. Tests use a small injected budget, not real waiting.
- [ ] Concepts not reached are refreshed at a later stop, and one concept that always runs out of time does not keep the others from being refreshed (tested).
- [ ] A refresh with no rename pending and enough time behaves as before; the existing refresh, commit and update-trigger tests pass.
- [ ] `packages/code-graph/CLAUDE.md` and `docs/usage.md` describe the skip rule and the time limit where they describe `refresh-skills`. The scribe-pipeline concept skill is updated if it describes this flow.
- [ ] The version is 0.3.68 in all three version files, the plugin bundle is regenerated, and `just verify` passes. A failure that comes only from the worker container is named in the done report for the manager to check on the host.

## Touched surfaces

- packages/code-graph/src/scribe/skill-refresh.ts and its tests
- packages/code-graph/src/cli.ts (refresh-skills command)
- packages/code-graph/src/scribe/update-commit.ts (HOOK_BUDGET_MS), possibly unextracted.ts and the state-file ignore helper
- packages/code-graph/CLAUDE.md, docs/usage.md, .claude/skills/scribe-pipeline/
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version 0.3.68)
- plugin/scripts/code-graph.cjs (generated)

## Blocked by

None — can start immediately

## Post-Mortem

## Post-Mortem

- **Problem:** The task worktree carried runtime 0.16.53 while the plugin was 0.16.61; the approval guard refused the project epic script until the update was committed and the branch fast-forwarded (p001).
  **Fix:** none
- **Problem:** The first test round passed although two slow concepts could starve another for ever; review found it (p002).
  **Fix:** none
- **Problem:** The first full verification in the fresh worktree failed because graph.db did not exist (p003).
  **Fix:** none
- **Problem:** Finished test subagents kept re-sending reports and were wrongly judged missing_payload (p004).
  **Fix:** none
