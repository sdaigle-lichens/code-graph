# Report r009: 086-make-the-runner-s-own-install-respect-the-stale-draft-record-and-name-the-chosen-command-form-in-the-pending-rename-lines.md

- Task: 086-make-the-runner-s-own-install-respect-the-stale-draft-record-and-name-the-chosen-command-form-in-the-pending-rename-lines.md
- Written: 2026-11-30T21:59:32.305Z
- From session: concept-skills-auto-update-086

Task 086: done. Commit cc79f4b on task-086, not merged.

Verified: full suite green via `just verify` on the working tree that cc79f4b commits (run after the last edit, before the commit; Turbo replayed cached results for identical inputs; worktree clean after the commit). @reviewer PASS, no blockers; just eval 7/7 on build 0.3.54.

Findings
- The runner's install no longer overwrites a SKILL.md edited during the run (step install, draft and record kept, To finish names --install-staged). A concept with no record entry, including one first declared during the session, installs with the skipped-check note.
- Pending-rename lines, the permissions header and quoted failed-step commands name the run's command form; --finish-update, apply and enrich keep bare code-graph.
- Reviewer warnings: for an edited target --install-staged exits 1 until the file holds the recorded bytes or the draft, also after a hand merge; an unreadable target is treated as absent, so a SKILL.md with a record entry that becomes write-only during the run would be overwritten (same rule as 0.3.53's --install-staged); no negative control against a reverted build.
- scribe-pipeline concept skill was edited and not stamped; the next update run stamps it.
- The task worktree could not be committed from the sandbox (.git/worktrees read-only); the user ran the commit.

Post-mortem notes
- Known limit: a stamp-only entry whose SKILL.md was edited during the run is still stamped (documented in docs/usage.md); the stamp then covers an edit nobody reviewed. No test pins it.
- The auto mode classifier denied the channel file writes of @backend (test/backend.1.md) and @test (reviewer/test.1.md); neither was written, the content went into the next step's prompt.
- A concept first declared during the session did not take the no-record-entry path at first; fixed after m009.

Suggested ticket changes: none required. Possible follow-up: treat an unreadable install target as changed.
