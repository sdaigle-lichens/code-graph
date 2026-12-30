# Report r033: 112-stop-task-branches-from-conflicting-on-skill-stamps-and-generated-graph-files.md

- Task: 112-stop-task-branches-from-conflicting-on-skill-stamps-and-generated-graph-files.md
- Written: 2026-12-30T17:08:12.117Z
- From session: concept-skills-auto-update-112

Outcome: task 112 done, committed 784ba8a on task-112 (base 7e81654), not merged.
Run on the same tree as 784ba8a: typecheck, build, 400 affected tests pass (after last fix); just eval 8/8 (before last fix); full test 1690/1690 and check pass (before the redirect fixes). full verification left to the landing.
Findings: skills stamp --print on a stamped skill in a worktree prints "not stamped"; where .ast.json is tracked a new concept graph stays uncommitted; main-checkout stamp by a dir name differing from frontmatter name resets version (pre-existing, from reading); hook in a linked worktree starts no run (checked, 088).
Post-mortem items: p005, p006, p007.
Suggested follow-up: packages/code-graph/CLAUDE.md still says behind/selfStampable look at SKILL.md only.
Ignored, worktree only: 3 eval/results-2026-12-30T*.json, throwaway eval output (merge needs them deleted or --accept-ignored).
Merge: awaiting merge turn.
