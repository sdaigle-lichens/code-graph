# Report r017: 093-share-one-git-runner-and-one-store-path-rule-across-the-update-install-mode-and-status-code.md

- Task: 093-share-one-git-runner-and-one-store-path-rule-across-the-update-install-mode-and-status-code.md
- Written: 2026-12-02T13:01:36.255Z
- From session: concept-skills-auto-update-093

Task 093 done, commit 678f971 on task-093. Full suite green on this work: just verify exit 0, just eval 7/7 (run before the commit on the identical tree).

Outcome: new git-run.ts (gitEnv, gitRead); install-mode, state-ignore and the skills status report use gitRead (report now scrubbed env + 10s timeout); one dbPathFor rule used by skills status, local-install and update-run. Version 0.3.61, bundle regenerated. Scribe updated concept-skills-layer and scribe-pipeline skills.

Findings / deviations:
- Criterion 1 wording: update-commit.ts shares only gitEnv() (its spawn is async for the heartbeat); worktree-holdback also uses gitEnv. Manager accepted in m015.
- Three cosmetic reviewer nits left unfixed (orphaned comment in state-ignore.ts ~l30, git-run import order in update-commit/worktree-holdback, GIT_DIR: undefined in report-git-env.test.ts); backend agent could not be resumed.
- Test gaps: no direct update-runner dbPath test; no negative-control run of the GIT_DIR tests.
- Ignored eval/results-*.json files exist only in the worktree.
- Post-mortem: the first commit attempt failed on the sandbox ref write; the user committed it by hand.
