# Report r026: 097-make-the-unattended-update-s-complete-run-commit-include-only-its-own-files-and-report-its-commit-truthfully.md

- Task: 097-make-the-unattended-update-s-complete-run-commit-include-only-its-own-files-and-report-its-commit-truthfully.md
- Written: 2026-12-08T00:21:47.187Z
- From session: concept-skills-auto-update-097

Outcome: task 097 done on branch task-097, tip 19e8b636dc0ef431d99d66260b69a46901228dcc (commits 6b910dc feature, 19e8b63 version bump 0.3.65 + bundle), rebased onto main 43aa6b0.

Delivered: a complete unattended run commits only the files it wrote or installed (by name); sub-concepts files edited by others and concepts added during the run stay uncommitted and are named in the report; scribe.config.json only when every difference is the run's (declarationOwnership ownSkillsRecord). madeAnyway claims HEAD only when its parent is the pre-commit HEAD and it holds exactly the runner's files, else the commit is reported failed; git's trimmed error text is kept in the report (CommitOutcome.trouble). Real-git tests in update-complete-commit.test.ts (new), two existing tests adapted. Docs: docs/usage.md, plugin/skills/scribe/refresh-hook.md, scribe-pipeline SKILL.md (extract + apply run; skills stamp not run).

Verification, stated plainly: the suite only PARTLY ran in the container. TURBO_FORCE=true just verify is NOT green here.
- just check, just typecheck: pass. just eval: 7/7 (rebased tree).
- just test (rebased tree): code-graph package fails only 3 cases, all proven identical on a base snapshot (task-097/qa.1.md): update-pause-cases "an orphan branch with no commit yet..." and "a branch with no merge base with HEAD (unrelated history)..." (container git 2.39.5 lacks worktree --orphan), update-command-guardrails "a different node on PATH..." (one node on PATH). Turbo stopped at code-graph, so apps/desktop graph.test.ts (no graph.db in a fresh worktree) and the deps/sandbox/scout group did not run on the rebased tree; they failed identically on base before the rebase. The 45 acceptance tests in the three commit-test files passed before the rebase; the rebased code-graph run shows no new failure. Host verify is needed: please run TURBO_FORCE=true just verify on the host after merge.

Findings: reviewer warnings left unfixed (style only): two bare { } blocks in update-run.ts where the if (!install.complete) used to be; the trouble? doc comment is on one line; "trimmed" error text is asserted by regex, not exactly. Stop hook's commit uses the stricter madeAnyway too.

Post-mortem notes: @test ended with a nonconforming HANDOFF label (answered by q001); the channel write was denied twice in the worktree (written by the orchestrator); the approval was recorded for the pre-rebase SHA so the post-rebase bump needed a second approval.

Merge on the host: ! CLAUDE_PROJECT_DIR='/home/superadmin/gits/code-graph' node '/home/superadmin/gits/code-graph/.claude/scripts/maestro-task-status.cjs' merge '097-make-the-unattended-update-s-complete-run-commit-include-only-its-own-files-and-report-its-commit-truthfully.md'
