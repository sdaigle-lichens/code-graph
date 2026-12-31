# Report r003: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md

- Task: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md
- Written: 2026-12-31T13:40:53.159Z
- From session: task-115

Outcome: blocked (red suite in merge turn, not done)
Commit: bbd68df286051ced868316564e3069a83ba93ccb. Handed 0f83677 already ancestor ("Already up to date"); version 0.3.83 > 0.3.82, no extra commit.
tested --base 0f83677: VERIFY FAILED. Only code-graph-desktop#test red: 8 of 132 (test/graph.test.ts, test/graph-canvas-real-store.test.ts). 11/14 turbo tasks passed incl. code-graph package tests.
Messages point at the worktree's gitignored local store ("local store has no crosses_concept=1 edge ... run just regraph", "expected 724 to be 771"). Likely missing/stale store in this worktree, not my change (I touched only scribe source, a doc, versions, bundle). NOT confirmed: not rerun on base.
Log: /Users/samuel-d/Documents/gits/code-graph/.claude/logs/verify-20261231T134032.log ; note: /Users/samuel-d/Documents/gits/code-graph/.claude/maestro-tasks/notes/115-tested-red.md
Proposed: I run just regraph in the worktree, then tested again (or route as you see fit). Waiting; approving nothing.
Pending host check unchanged (herdr pane get after a real unattended update).
