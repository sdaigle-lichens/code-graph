# Count a concept as behind only for commits that did not update its SKILL.md, and commit the hook's own re-extracted .ast.json after a merge

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Observed 2026-12-07 in the maestro repo: code-graph-update reported concept skills about 50 commits behind although each task's scribe step had updated the skills it touched. Cause (checked): `skills status` counts every commit touching a concept's globs since the commit in its `last-update` line, and a worker's scribe step stamps before its task commit exists, so the stamp names the commit before. Example: maestro commit ebbce69 (task 250) changed task-queue code and task-queue/SKILL.md together, and its SKILL.md says `last-update: 2384144`, the commit before it, so task-queue showed 1 behind right after being documented. Parallel tasks add up the same way. The unattended runner already detects this case (its report section "Stamped without a session: the SKILL.md moved with the code in every commit below"); whether its check can be shared is assumed, unverified.

Code change plus tests, docs, version bump and bundle regeneration, in two parts:

(1) Behind count. A commit counts toward a concept's `commits` (and `files`) only when it touched the concept's globs WITHOUT a real update of that concept's SKILL.md in the same commit. A real update means the SKILL.md diff of that commit changes more than the `metadata.version` and `metadata.last-update` lines; a stamp-only change does not cover anything. Each concept checks its own SKILL.md (a commit that updates concept A's skill and touches concept B's code still counts for B). Commits that changed code without the skill still count, as today. Every consumer of the count follows the same rule: `skills status` (plain, --json, --summary), the Stop hook's decision to start the unattended update, and the runner's list of concepts behind HEAD, so a concept whose every commit since its stamp updated its skill starts no update run. A local install (SKILL.md untracked) keeps today's count, since the skill's history cannot be read; say so in its output as today.

(2) Clean main after a merge. Today the hook's refresh (extract + apply for a concept whose SKILL.md changed) can leave `scribe-output/<concept>.ast.json` modified in the main checkout after a merge (for example when a rebase kept main's copy), and only a following unattended update commits it. With (1), fewer update runs follow, so the leftover would stay until an unrelated commit sweeps it in. So: when the hook's refresh leaves a concept's `.ast.json` different from HEAD and no unattended update starts at that stop, the hook commits exactly those `.ast.json` files itself, as one commit such as `chore(skills): re-extract <concepts> after merge`. It follows the same rules as the runner's own commit: nothing while a rebase, merge, cherry-pick or revert is in progress, a squash merge waits, or HEAD is detached; nothing with CODE_GRAPH_AUTO_COMMIT=0 or in a local install; nothing when that `.ast.json` already had an uncommitted change before the refresh or its removal is staged; never another file; never --no-verify; a refused commit is reported, not retried. Its hook message names the commit or why nothing was committed. The pause of task 094 (no hook refresh while a linked worktree's branch is unmerged) is unchanged, so this commit never runs while task branches are open.

Docs: docs/usage.md (the count rule, the hook's commit), plugin/skills/scribe/refresh-hook.md, the code-graph-update and update-concept-skills skills where they explain `commits`, and the affected concept skills. Bump the version in the three version files together and regenerate the committed plugin bundle with just bundle.

## Acceptance criteria

- [ ] A commit that changes a concept's code and makes a real (more than version/last-update) change to that concept's SKILL.md is not counted in that concept's commits or files; a commit that changes only the stamp lines of the SKILL.md is counted
- [ ] A commit that changes concept B's code while updating only concept A's SKILL.md still counts for B
- [ ] skills status (plain, --json, --summary), the hook's update trigger and the runner's concepts-behind list use the same count; a concept whose every commit since its stamp updated its skill starts no unattended update
- [ ] A local install (untracked SKILL.md) keeps today's count and its existing note
- [ ] After a merge, when the hook's refresh leaves a concept's .ast.json different from HEAD and no update starts, the hook commits exactly those .ast.json files in one commit and its message names the commit
- [ ] That commit is skipped, with the reason in the hook message, during a rebase, merge, cherry-pick, revert or waiting squash, on a detached HEAD, with CODE_GRAPH_AUTO_COMMIT=0, in a local install, when the .ast.json was already dirty before the refresh or its removal is staged; no other file is ever included and hooks are never bypassed
- [ ] Tests use real git repositories (task-style commits with and without SKILL.md updates, stamp-only commits, a merge leaving a different .ast.json), nothing stubbed; the full suite is green with a forced, uncached run (TURBO_FORCE=true just verify) and just eval stays 7/7
- [ ] docs/usage.md, plugin/skills/scribe/refresh-hook.md, the code-graph-update and update-concept-skills skills and the affected concept skills describe the count rule and the hook's commit
- [ ] Version bumped in packages/code-graph/package.json, plugin/.claude-plugin/plugin.json and .claude-plugin/marketplace.json together; plugin/scripts/code-graph.cjs regenerated with just bundle; just check passes

## Touched surfaces

- packages/code-graph/src/skills/ (report.ts commit and file counts, status output) and tests beside them
- packages/code-graph/src/scribe/ (skill-refresh.ts hook refresh and its new commit, update-run.ts trigger and concepts-behind list, update-commit if its rules are shared) and tests beside them
- docs/usage.md
- plugin/skills/scribe/refresh-hook.md, plugin/skills/code-graph-update/SKILL.md, plugin/skills/update-concept-skills/SKILL.md
- .claude/skills concept skills for the skills layer and the scribe pipeline
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)

## Blocked by

None — can start immediately

## User direction

Added 2026-12-07: the user agreed, in the worker session, with a request from the maestro repo's manager session.

- Main is clean after a merge: every `.ast.json` write code-graph makes there is either committed by code-graph or not left behind, also when an unattended update starts.
- Observed in /home/superadmin/gits/maestro with code-graph 0.3.62: after merge 0ae151f (task-258, 09:08), `scribe-output/maestro-architecture.ast.json` and `scribe-output/plugin-libs-parity.ast.json` were modified and uncommitted; committed by hand in fc88cbf (09:14); code-graph's unattended commit b553e6d (09:17) touched them again. Which write left them is not traced: trace it first.
- Maestro will not commit code-graph's files.

## Manager post-mortem notes

- Guardrails hook missing in the worktree: `.claude/hooks/guardrails.mjs` is excluded in `.git/info/exclude`, so `git worktree add` does not copy it and every worker Bash call failed the PreToolUse hook (and ran unchecked) until the user copied it in. Same gap in 094.
- `just eval` showed 7/7 on a stale store through review; after re-extraction it was 6/7 (new short names containing "config" beat eval task 3), fixed by renaming. Eval does not re-extract a concept already in the store.
- Merge refused on 8 uncommitted Maestro runtime files (0.16.27 -> 0.16.31, written 09:41 by an unknown session); the user chose to commit them separately (217ce7a).
- The post-merge verify was a full turbo cache replay; the manager re-ran `TURBO_FORCE=true just verify` on main a4cc73e: green, 0 of 14 cached.
- The worker's sandboxed `git commit` failed again (refs/heads/task-095), as in 094; the user ran it.
- A test agent's `just eval` prompted because the worker session blocks reads of `/tmp/claude-1000`.

## Manager direction

- 2026-12-07 (user's answer to the brief's question, asked in the manager session): an incomplete unattended run commits the concepts that finished (their SKILL.md, stamp and `.ast.json`) and leaves nothing of the failed concepts in tracked files: a failed concept's draft stays only in the staging folder and is named in the report's "To finish" list. Main stays clean. The repo-level record is still not advanced by an incomplete run. The existing reasons not to commit (rebase/merge in progress, detached HEAD, CODE_GRAPH_AUTO_COMMIT=0, local install, a refused commit) still apply.

## Post-Mortem

- **Problem:** The incomplete-run commit, added to the ticket mid-task, failed two reviews and one test pass (concept deletion, deleted `.ast.json`, commits of files no finished concept owned) before passing.
  **Fix:** none
- **Problem:** `just eval` reported 7/7 through every backend, test and review pass while the store was stale; the final run after re-extraction was 6/7 (new names containing "config" displaced the expected result) and needed a rename.
  **Fix:** none
- **Problem:** Subagents re-sent finished reports several times, and one repeat raised a false "no payload" handoff warning.
  **Fix:** none
