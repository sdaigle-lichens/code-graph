# Report r010: 087-hold-back-an-unattended-update-for-a-concept-an-open-task-worktree-s-branch-is-changing.md

- Task: 087-hold-back-an-unattended-update-for-a-concept-an-open-task-worktree-s-branch-is-changing.md
- Written: 2026-11-30T23:43:07.866Z
- From session: concept-skills-auto-update-087

Outcome: task 087 done and committed on task-087, not merged.

Commit verified: 9a83269a6feedff56e9b96d10a3f015b1b88f948. Full test suite green on it: `just test` passed on the committed tree (Turbo replayed all 5 packages from cache, identical inputs). Earlier on the same content: `just check`, `just typecheck`, `just eval` 7/7 (build 0.3.55), and 135/135 in 8 update test files run directly by the reviewer.

Delivered: both parts of the ticket and both m010 additions (once-per-HEAD held-back notice when every concept is held; staged drafts of held-back concepts are neither installed nor stamped).

Findings (non-blocking, from the reviewer):
1. If the install is never attempted (e.g. claude exits non-zero), a held concept's draft stays in staging with no report line; "To finish" does not list it and the next run resets staging.
2. installStaged skips held concepts by manifest id only: a renamed id, or scribe.config.json edits for a held concept, are guarded only by the skill text.
3. The all-held notice is once per HEAD even if the held set or the git note changes.
4. holdBackConcepts runs one git diff per concept per other worktree, each with a 10 s timeout and no overall bound inside the 120 s hook timeout.
5. Cosmetic: comment typo "incomplete.A" in update-staging.ts (~line 235); the TriggerDeps.noticesAllowed comment in update-run.ts mentions only tracked state files.
6. Unpinned hints include --bump initial in the refusal for a created concept.

Deferred: concept skill stamps for scribe-pipeline and concept-skills-layer (to be done after the merge).

Post-mortem notes: none.

Suggested ticket changes: none required; findings 1 and 4 could be a follow-up task.
