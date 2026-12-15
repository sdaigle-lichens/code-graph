# Report r044: 110-slim-this-repo-s-four-concept-skills-with-the-new-lean-rules.md

- Task: 110-slim-this-repo-s-four-concept-skills-with-the-new-lean-rules.md
- Written: 2026-12-15T13:06:39.500Z
- From session: haiku-subagents-with-graph-110

Task 110 done. Commit 968dae8 on task-110: three concept skills slimmed (Markdown only).

Sizes (bytes, before -> after): scribe-pipeline 50409 -> 28107, code-graph-search 21182 -> 11701, concept-skills-layer 12366 -> 9461. plugin-skills checked and left alone (contract text restated per flow). No cost saving claimed beyond the smaller files.

Run on it: `just eval` 8/8 (twice, the second after the restored line), on the stripped store. No pre-edit eval baseline exists (eval/results-*.json is gitignored and absent at HEAD). `just store-fresh` run in the worktree. No type check or other tests (Markdown only). Full verification left to the landing.

core.size before -> after: scribe-pipeline 168 -> 129, code-graph-search 32 -> 25, concept-skills-layer 58 -> 51. The scribe-pipeline drop comes from removing function-name lists from its file map: decision for the user, whether to restore names for key files.

Reviewer found one dropped trap (crosses_concept is set at edge insert in scribe/apply.ts, not at query time); restored as one Invariants line in code-graph-search, verified against apply.ts 713-754.

Stamps: `skills stamp` hit a read-only-filesystem error, so the printed marker lines were applied by hand with Edit (scribe-pipeline 1.33, code-graph-search 1.7, concept-skills-layer 1.9, last-update cbd57a09). Re-run `skills status` at the landing.

Review brief with every removed item and its reason: .claude/maestro-tasks/notes/110-brief.md (worktree, uncommitted by design). Two gitignored eval/results-*.json files exist only in the worktree; `merge` will ask what to do with them.

Awaiting the merge turn (base SHA) for `tested` and the merge approval.
