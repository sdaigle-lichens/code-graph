# Pause code-graph's automatic skill refresh while task worktrees have unmerged branches, and make the refresh lock say who holds it

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Observed 2026-12-06 in the maestro repo: the manager session works in the main checkout while Docker workers build tasks in linked worktrees. Each time the manager session stopped, code-graph's Stop/SubagentStop hook (refresh-skills --hook) ran in the main checkout: it re-extracted changed concepts and started the unattended update (stamping SKILL.md version and last-update, regenerating scribe-output/*.ast.json, committing `docs(skills): unattended update`). That run held .refresh-skills.lock while a worker merge started, so maestro's merge waited 90 s and refused; when a merge was in progress the run left its files uncommitted and maestro's bookkeeping commit swept them in; and worker branches that regenerated the same .ast.json files then conflicted on rebase. Confirmed from maestro's scribe-output/update-skills-report.md (`started by: the code-graph Stop/SubagentStop hook`) and its unattended-update commits on main (cf9e01f, 0409851, 684df05). Task 087's per-concept hold-back did not prevent it.

Wanted, code change plus tests, docs, version bump and bundle regeneration:

(1) Pause. When the hook runs in a checkout that has linked worktrees, and any of those worktrees has a branch not yet merged into the current HEAD, the hook starts neither its extract+apply refresh nor the unattended update. It writes nothing (no SKILL.md, .ast.json, store, state record or commit) and says so in one line naming the blocking worktree path(s) and branch(es), so a person can clean up an abandoned one. A worktree whose branch is already merged into HEAD does not count (maestro removes a task's worktree after merging it, so normally none remain). When no unmerged worktree branch remains, the next stop behaves exactly as today. Commands a person or session runs explicitly (extract, apply, skills stamp, refresh-skills without --hook, --claim-update) are never paused. The hook inside a linked worktree already stays silent (task 088) and is unchanged.

(2) Lock holder. The refresh-skills lock (today only `<pid>-<random>`, written by takeLock in the scribe code) also records what holds it: the kind of run (hook refresh, unattended update runner, session claim), its concepts, its start time and its pid. Every message about a held lock prints the holder: the refresh-skills skip reason, the exit-14 `update run not claimed: <reason>` line and its --json reason. A lock written by an older version (bare pid-token) is still read, taken over when stale and released as today. Messages in source code are in scope.

Docs: docs/usage.md and plugin/skills/scribe/refresh-hook.md describe the pause and the lock contents; update the concept skills that document the hook and the lock. Bump the version in the three version files together and regenerate the committed plugin bundle with just bundle.

Not in scope: removing the last-update stamp, untracking .ast.json, a .gitattributes merge recipe.

## Acceptance criteria

- [ ] With a linked worktree on a branch not merged into HEAD, a Stop or SubagentStop in the main checkout writes no SKILL.md, .ast.json, store, state record or commit and starts no claude -p run; its message names the blocking worktree(s) and branch(es)
- [ ] A worktree whose branch is already merged into HEAD, or a removed worktree, does not pause anything
- [ ] Once no unmerged worktree branch remains, the next stop refreshes and starts the update exactly as today (one run)
- [ ] extract, apply, skills stamp, refresh-skills without --hook and --claim-update are never paused
- [ ] The lock records the kind of run, its concepts, start time and pid; the refresh-skills skip message, the exit-14 line and its --json reason print the holder; a lock in the old bare pid-token form still works (read, stale takeover, release)
- [ ] Tests use real git with a real main checkout and linked worktrees (merged and unmerged branches), nothing stubbed; the full suite is green and just eval stays 7/7
- [ ] docs/usage.md, plugin/skills/scribe/refresh-hook.md and the affected concept skills describe the pause and the lock contents
- [ ] Version bumped in packages/code-graph/package.json, plugin/.claude-plugin/plugin.json and .claude-plugin/marketplace.json together; plugin/scripts/code-graph.cjs regenerated with just bundle; just check passes

## Touched surfaces

- packages/code-graph/src/scribe/ (skill-refresh.ts lock and hook refresh, update-run.ts update start and claim) and new tests beside them
- packages/code-graph/src/cli.ts (refresh-skills messages), if the messages live there
- docs/usage.md
- plugin/skills/scribe/refresh-hook.md
- .claude/skills concept skills for the scribe pipeline and the skills layer
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)

## Manager direction

- 2026-12-06 (user decision, relayed by the manager): remove task 087's per-concept hold-back in this task. The whole-checkout pause makes it effectively unreachable through the hook, and the user wants no dead code. Remove the hold-back module and its call in the update start, its report and hook output (held-back lines, note and notice), its state record if nothing else uses it, its tests, and its mentions in docs/usage.md, plugin/skills/scribe/refresh-hook.md, the update-concept-skills skill and the concept skills. Check first that nothing else (a session's --claim-update, status output) still depends on it; if something does, keep only that part and say why in the report. Behaviour covered by the pause stays tested by the pause tests.

## Blocked by

None — can start immediately

## Post-Mortem

- **Problem:** The PreToolUse guard refused `maestro-epic.cjs review-request` (twice) and `approval-check` with its manager-only `approve` message, so the manager review fell back to a human review.
  **Fix:** none
- **Problem:** The first test round added no tests of its own and left three lock kinds unasserted; the reviewer sent it back.
  **Fix:** none
- **Problem:** @test's reviewer payload went to the wrong channel, and the retry's write to the main checkout was denied.
  **Fix:** none
- **Problem:** The hold-back removal was added mid-task by manager direction, while the reviewer was running.
  **Fix:** none
- **Problem (manager):** The worker wrote its direction brief (`094-....review.md`) into the main checkout's `.claude/maestro-tasks/`, not its worktree, for a host worker that the read-only mount of maestro task 256 (Docker only) will not cover.
  **Fix:** none
- **Problem (manager):** The worker's git could not update `refs/heads/task-094` despite the commit grant `worker-worktree` wrote into the worktree's `settings.local.json`, so the user ran the commit by hand.
  **Fix:** none
- **Problem (manager):** The first `just verify` the worker reported replayed cached turbo results, so no test actually ran on the reported tree; the done report needed `TURBO_FORCE=true just verify`.
  **Fix:** none
- **Problem (manager):** `maestro-epic.cjs note` refuses a sending epic from another repository, so the 256 finding for maestro's containerized-workers manager went as a direct message, with no inbox record on maestro's side.
  **Fix:** none
