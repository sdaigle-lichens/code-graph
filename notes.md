# Generated files and merges: fewer conflicts, no writes into the main checkout

Observed 2026-12-06 in the maestro repo, where several Docker workers ran in parallel in git worktrees
and their branches were merged into main one after another. Nothing here is measured beyond these
occurrences; it is what one day of an epic showed.

## What happened

| # | Observation | Likely cause |
|---|---|---|
| 1 | Twice, the main checkout gained uncommitted changes nobody made there: concept `SKILL.md` stamps bumped (for example 3.32 -> 3.33 with a new `last-update` commit) and several `scribe-output/*.ast.json` files regenerated. | A worker's scribe step, run in its worktree, stamped and extracted against the main checkout instead (assumed, not proven; the maestro side is tracked as its task 256). |
| 2 | A merge refused after waiting 90 s on `scribe-output/.refresh-skills.lock` in the main checkout. The lock was live (pid + token, created the same minute as the merge) and released a few minutes later. | A refresh-skills run started in the main checkout at merge time, probably triggered by the merge's own bookkeeping commit (not confirmed). |
| 3 | That run left `global-stores.ast.json` (48 lines) and `global-stores.enriched.json` (+206 lines) uncommitted in main, and the merge's automatic bookkeeping commit swept them in. | Same run as 2. |
| 4 | A rebase of a task branch could not combine its `task-queue.ast.json` and `maestro-architecture.ast.json` with main's; it kept main's side, so those files no longer reflect the branch's concept-skill edits until extract/apply runs again. | Two branches regenerated the same generated files. |

## Ideas, most useful first

1. **Keep run-specific values out of tracked files.** A `last-update` commit SHA or a stamp bump in
   `SKILL.md` changes the same lines on every branch that runs scribe, so any two such branches
   conflict. Derive the stamp from a content hash, or keep it out of tracked files.
2. **Do not track what can be rebuilt.** If `*.ast.json` is reproducible from source, gitignore it
   and rebuild on demand; it then cannot conflict. `*.enriched.json` (model work) may still deserve
   tracking.
3. **For generated files that stay tracked, rebuild instead of merging text.** A `.gitattributes`
   merge rule that takes one side, plus a documented rebuild after merge/rebase (maestro already
   does this for its plugin lib bundles: rebuild, copy, parity test).
4. **Never auto-refresh in a checkout that is not the one being worked in.** Resolve the target
   root from the worktree the command runs in, never the main checkout; and do not start an
   automatic refresh in the main checkout on a commit hook while merges may run. A lock that
   blocks a merge should at least name what holds it.

Open question: what exactly started the refresh in 2 (a post-commit hook, the auto-update, or a
session), so the fix targets the right trigger.
