# Report r004: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md

- Task: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md
- Written: 2026-12-31T13:45:30.051Z
- From session: task-115

Outcome: blocked (still red after the one routed rerun)
Commit: bbd68df286051ced868316564e3069a83ba93ccb (tip unchanged; git status clean after regraph).
(1) just regraph exit 0: 4 concepts applied, eval 8/8. (2) no tracked file changed. (3) tested --base 0f83677: VERIFY FAILED, but not the desktop tests: code-graph-desktop#test now passes (13/14 turbo tasks ok).
Single failing test: packages/code-graph code-graph#test, src/scribe/update-command-guardrails.test.ts:85 "a different node on PATH: the absolute form is what the mirror denies" - AssertionError: expected the mirror to deny '/usr/local/bin/node /Users/samuel-d/Documents/gits/code-graph-task-115/packages/code-graph/dist/cli.js' (actual false, expected true).
Assessment (not confirmed): that test and the guardrails code are not touched by my diff (update-run.ts withoutHerdrEnv/spawnDetachedRunner, cli.ts --run-update branch, new test file); it looks tied to this container's node at /usr/local/bin/node and the worktree path. I did not run it on base. The earlier targeted runs of update-run/update-cleanup/update-herdr-env passed.
Log: /Users/samuel-d/Documents/gits/code-graph/.claude/logs/verify-20261231T134523.log
Per instruction: no further rerun, no test or code changed. Waiting for routing (likely the user). Merge approval NOT requested.
Host check (herdr pane get) still pending.
