# Report r014: 090-skip-the-unattended-update-when-claude-is-not-logged-in.md

- Task: 090-skip-the-unattended-update-when-claude-is-not-logged-in.md
- Written: 2026-12-01T13:50:57.939Z
- From session: concept-skills-auto-update-090

Task 090 done, commit b23c802d14d1ca240c0d5c6a428c49fe60ab94a8 on task-090 (worktree code-graph-task-090).

Verified on this work: full code-graph suite 1351/1351 (one earlier load flake in update-holdback-edges.test.ts, unrelated, passes alone and on rerun), just typecheck, just check, just eval 7/7. Workflow: backend, manager review m012 on-track, test, reviewer, scribe.

Outcome: a hook-started run whose claude -p is not logged in now ends as a skip. state.skipped "not-logged-in", report result SKIPPED, staging removed, nothing installed/stamped/committed, lock released, no .update-skills.head. The hook says one line at most once per HEAD (.update-skills.login), never at a SubagentStop. Missing CLI, logged-in run and linked worktree (088) behave as before, pinned with an injected claude. No token or credential file is read, printed or stored.

Deviations / findings:
- No claude auth status pre-check (subcommand could not be verified in the sandbox); detection is after the fact: non-zero non-null exit, output at most 500 chars, matching /not logged in/i.
- English-only match.
- The 60-minute interval counts from the skipped run's start, so the first run after login can wait up to an hour.
- Exit-0 "Not logged in" is not a skip (judged by install). The real claude -p exit code is unverified: confirm once on a Docker worker before Maestro drops CODE_GRAPH_AUTO_UPDATE=0.
- A session's own run (--claim-update) is unchanged.

Open for the merger: bump versions to 0.3.58 and regenerate the bundle (the commit includes a build-regenerated plugin/scripts/code-graph.cjs). The scribe-pipeline SKILL.md text is updated, but extract, apply and skills stamp for scribe-pipeline could not run in the sandbox (ts-morph read denied under the code-graph cache directory); run them outside the sandbox.

Post-mortem: none, the session was clean. Two sandbox blocks: backend's channel write and the worktree git index lock, both handled by the orchestrator and the user.
