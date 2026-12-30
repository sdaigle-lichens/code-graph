# Report r039: 114-check-the-update-run-against-real-claude-output-and-close-the-test-gaps-left-by-task-113.md

- Task: 114-check-the-update-run-against-real-claude-output-and-close-the-test-gaps-left-by-task-113.md
- Written: 2026-12-30T22:33:41.183Z
- From session: concept-skills-auto-update-114

Task 114 is committed and asks for its merge turn.

- Commit: 8dda7a6 on task-114 (version 0.3.82, bundle regenerated).
- Result: real claude captures match the parser and logged-out check; no source fix there. Tests added for the skill-text rules (each shown failing once on a temporary edit) and for the stored SKILL.md. The desktop graph test skips store tests when there is no store. The unattended "Add a concept" step no longer asks the hook's run for a graph build. Capture mode drops credential_expires_at.
- Run on the committed files before the commit: typecheck, check, affected tests green. Desktop package test script with the store built: 130 passed, 2 skipped (no /proc on macOS, not the store). Store absent: graph.test.ts 8 passed, 14 skipped.
- full verification left to the landing.
