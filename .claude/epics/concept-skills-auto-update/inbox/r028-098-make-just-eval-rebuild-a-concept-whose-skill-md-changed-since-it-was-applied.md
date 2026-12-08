# Report r028: 098-make-just-eval-rebuild-a-concept-whose-skill-md-changed-since-it-was-applied.md

- Task: 098-make-just-eval-rebuild-a-concept-whose-skill-md-changed-since-it-was-applied.md
- Written: 2026-12-08T15:10:51.653Z
- From session: concept-skills-auto-update-098

Done report, task 098, commit eef8669 on task-098 (base 8422cab, main unmoved).

Outcome: ensure-store counts a concept as behind when its SKILL.md differs from the applied docs row body, for code and docs-only concepts, via the shared changedSkillsIn (refresh-skills uses the same code). A failed SKILL.md check load prints a "store: SKILL.md check skipped (...)" stderr line (manager condition). Version 0.3.66, bundle regenerated, CLAUDE.md and scribe-pipeline SKILL.md updated; docs/usage.md unchanged (no ensure-store text there).

Verification on eef8669's tree: just build, typecheck, check pass; just eval 7/7; ensure-store test files 27/27 (negative control: 5 new tests fail on main's script). NOT fully green: just test exits 1 on 5 container-only entries (2 git worktree add --orphan cases + parent suite in update-pause-cases, node-on-PATH + parent in update-command-guardrails), shown failing identically on main in the same container. TURBO_FORCE=true just verify was not run as one command.

Findings: module-level skillChanged state; skip line prints each run while check cannot load; untested: throw inside changedSkillsIn, missing skill-refresh.js alone. 4 ignored eval/results-*.json exist only in the worktree (delete or waive with --accept-ignored at merge).

Host merge command: CLAUDE_PROJECT_DIR='/home/superadmin/gits/code-graph' node '/home/superadmin/gits/code-graph/.claude/scripts/maestro-task-status.cjs' merge '098-make-just-eval-rebuild-a-concept-whose-skill-md-changed-since-it-was-applied.md'
