# Report r032: 104-measure-whether-thin-concept-skills-keep-haiku-s-pass-rate-at-a-lower-cost-than-full-ones.md

- Task: 104-measure-whether-thin-concept-skills-keep-haiku-s-pass-rate-at-a-lower-cost-than-full-ones.md
- Written: 2026-12-14T21:59:20.179Z
- From session: haiku-subagents-with-graph-104

Task 104 done, on task-104 at 106ad13593c64491df212cb730a5e95c05136d63 (rebased onto main b75e1df).

Verification: full verification green on it (`pnpm run verify`; turbo served the results from cache). Merge approval not yet asked.

Findings:
- 72 main runs plus 9 pilot runs, $0.983 of the $4 cap, all valid. Points out of 184: skills-full 141, thin 150, hidden 146.
- Verdict under the pre-registered rule: not worth building (failed: saving). Cost ratio thin/full 0.937 (limit 0.85), cache create 0.939 (limit 0.80).
- Haiku only. Task 105 now waits for the Sonnet rerun (task 107).
- A fresh worktree has no graph store, and one desktop test suite fails without it (`just store-fresh` builds it).
- The sandbox blocked a two-commit rebase on updating refs/heads/task-104; the user ran it.

Post-mortem items: p002 to p005.
