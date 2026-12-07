# Report r021: 095-count-a-concept-as-behind-only-for-commits-that-did-not-update-its-skill-md-and-commit-the-hook-s-own-re-extracted-ast-json-after-a-merge.md

- Task: 095-count-a-concept-as-behind-only-for-commits-that-did-not-update-its-skill-md-and-commit-the-hook-s-own-re-extracted-ast-json-after-a-merge.md
- Written: 2026-12-07T19:28:08.597Z
- From session: concept-skills-auto-update-095

## Outcome
Task 095 done and committed on task-095 as b971ba8 (0.3.63). Not merged.
Verified: TURBO_FORCE=true just verify green (0 of 14 cached) and just eval 7/7, run on the tree that was then committed unchanged as b971ba8.

## Findings
- Behind count ignores commits that really updated the concept's SKILL.md; the hook commits the .ast.json its refresh changed (before the update trigger); the unattended session writes .ast.json to staging; an incomplete run commits what its finished concepts own (named files only).
- maestro leftovers: the hook's refresh writing maestro-architecture.ast.json is proven by file evidence; the unattended session writing plugin-libs-parity.ast.json is inferred, not proven.
- Main can still be left modified: runner crash; hook commit skipped by its rules; a new concept the run cannot show it owns (config stays uncommitted and later runs commit nothing until a person resolves it); others' changes during an incomplete run; a removal not listed as untouched.

## Post-mortem notes
- The incomplete-run commit, added mid-task, failed two reviews and one test pass before passing.
- just eval showed 7/7 against a stale store through the earlier passes; after re-extraction it was 6/7 (new names containing "config") and was fixed by renaming.
- Subagents re-sent finished reports; one repeat raised a false "no payload" warning.
- git commit from the sandbox failed (couldn't set refs/heads/task-095); the user ran it.

## Suggested ticket changes
- Archived vertices still rank in search (rebuildSearchIndex), so an old store can score differently from a fresh one; just eval does not re-extract a present concept.
- just regraph can silently skip a concept without a terminal (rename prompt).
- Eval task 3 is fragile to new short names containing "config".
- A complete run still commits others' sub-concepts/ changes or a concept added during the run.
- madeAnyway can report a concurrent commit's sha as ours (found by reading); the runner report drops the git trouble text.
