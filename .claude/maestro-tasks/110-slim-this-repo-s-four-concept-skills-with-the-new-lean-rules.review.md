## Changed

- `.claude/skills/scribe-pipeline/SKILL.md` (50409 -> 28107 bytes), stamp 1.33
- `.claude/skills/code-graph-search/SKILL.md` (21182 -> 11701 bytes), stamp 1.7
- `.claude/skills/concept-skills-layer/SKILL.md` (12366 -> 9461 bytes), stamp 1.9
- `plugin-skills` checked and left alone (contract text restated per flow).
- Total of the three edited skills: 83957 -> 49269 bytes.
- Full brief with every removed item and its reason: `.claude/maestro-tasks/notes/110-brief.md` (in the worktree, not committed).

## Did

- @scribe: slimmed the three skills by the lean rules, stamped them by hand after a read-only-filesystem refusal, re-extracted and re-applied the store.
- @reviewer: compared old and new text against the removed list, spot-checked against the code, found one dropped trap (`crosses_concept` set at edge insert in `scribe/apply.ts`), ran `just eval`.
- @scribe: restored that trap as one line under Invariants in code-graph-search.
- @reviewer: re-checked the line, re-ran `just eval`.

## Deviations from the ticket

- No eval score from before the edits exists (`eval/results-*.json` is gitignored and absent at HEAD).
- Stamps were applied by hand with Edit because `skills stamp` hit a read-only-filesystem error.
- `core.size` (before -> after): scribe-pipeline 168 -> 129, code-graph-search 32 -> 25, concept-skills-layer 58 -> 51. The scribe-pipeline drop comes from removing function-name lists in its file map; decision for the user.

## Verified

- Commit under review: `968dae8` (parent `cbd57a0`, the default branch tip, so nothing to merge in).
- `just eval` 8/8 (twice, the second after the restored line), before the commit, on the same skill text.
- `tested --base cbd57a0` (`pnpm run verify`, exit 0, log `/home/superadmin/gits/code-graph/.claude/logs/verify-20261215T130658.log`) was a **full turbo cache replay** ("Cached: 14 cached, 14 total, 208ms"): turbo's test inputs omit `.claude/skills` and the gitignored `scribe-output/graph.db`, so it ran no test against the slimmed skills. It is not evidence on its own.
- Direct runs, outside turbo's cache, in the worktree after `just store-fresh`:
  - `pnpm --filter code-graph run test` (`node --import tsx scripts/run-tests.mjs`): 1624 tests, 1624 pass, 0 fail, 0 skipped. The manager's `--filter code-graph exec vitest run` cannot run: that package has no vitest, so the package's own test script was used.
  - `pnpm --filter code-graph-desktop exec vitest run`: 5 files, 115 tests, 115 pass.
- Merge plan: merge `task-110` into `main` with `--no-ff`; two gitignored `eval/results-*.json` exist only in the worktree (left for the manager to put to the user).

## Removed items, per skill (copied from the working brief)

Reasons: **history** (task, ticket, version tags, or past measurements), **duplicate** (said again elsewhere in the same file), **code shows** (a name or path a grep finds), **speculative** (a caveat without a code or incident basis). Category-level list; the line-by-line record is `git show 968dae8`.

### scribe-pipeline

- Task, ticket and version tags in the file map and invariants (`task 078`, `082`, `097`, `099`, `0.3.49` to `0.3.54`, "plain node since 0.3.53"). Reason: history.
- Function-name lists in each file-map row (update-run, update-staging, update-commit, enrich rows). Reason: code shows. This causes the core.size drop 168 -> 129.
- The repeated "imports no store, ts-morph or typescript" clause in each hook-path row. Reason: duplicate; it now appears once after the file map.
- "Example" wording on `unattendedCommand` / `nodeWord` (what Node is named in the prompt). Reason: code shows (`update-run.ts` `unattendedCommand`).
- The sentence "inferred, not observed" about a second plugin-path cause for the Bash allow-rule trap. Reason: speculative. The `CLAUDE_PLUGIN_ROOT` rule itself is kept (a quoted command fails `Bash(node <cli>:*)`).

### code-graph-search

- The "Common refactor pitfalls" table (7 rows). Reason: duplicate of the invariants and Phase 1 and 4 text. The row "Cross-concept section empty: `crosses_concept` not set in `apply.ts`" was dropped in error and is restored as one Invariants line (verified at `apply.ts` 713-754). The rows "Search results stale after apply" (`rebuildSearchIndex`) and "Missing high-relevance vertices" are covered by the kept Phase 1 text on the FTS index and `exact DESC`.
- Ticket and eval-task history (`ticket 061`, `065`, `100`, `103`; "eval task 2", "maestro eval 2/8 -> 7/8", "task 8" wording). Reason: history; the regression map lives in the root CLAUDE.md, which the skill names.
- The `FTS_FORMAT` 3 history line (`0.3.64`). Reason: history; the meaning (live vertices only) is kept.
- The long explanation of the `--json` trim floor ("was ~405 before gaps were compactable"). Reason: history; the ~150-token floor is kept.
- Ticket numbers in the test-file list. Reason: history; file names kept.

### concept-skills-layer

- Version tags (`0.3.17`, `0.3.56`, `0.3.63`) and task tags (`088`, `092`, `095`). Reason: history.
- The "written before 0.3.17" clause on `meta.files`, reworded to "null when meta.files is absent". Reason: history; meaning unchanged.
- The install-mode table, shortened to one row per file (roles kept). Reason: duplicate of the file names.
- The "(task 095, 0.3.63)" commit-window history. Reason: history; the mechanism (`conceptWindow`, covered commits) is kept.

### plugin-skills

- Left alone (3738 bytes): the flow table and cross-flow rules are contracts each flow restates. Description about 250 characters, under 300.

## Proposed commit message

```
docs(skills): slim scribe-pipeline, code-graph-search, concept-skills-layer (task 110)

Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
```

Files staged by path: the three SKILL.md files only.
