# Report r012: 088-make-code-graph-work-on-the-worktree-it-runs-in-skip-the-unattended-update-there-and-refuse-to-overwrite-a-graph-written-by-a-newer-build.md

- Task: 088-make-code-graph-work-on-the-worktree-it-runs-in-skip-the-unattended-update-there-and-refuse-to-overwrite-a-graph-written-by-a-newer-build.md
- Written: 2026-12-01T01:54:22.756Z
- From session: concept-skills-auto-update-088

Round 2 for r011. Verified commit: 964bd6b5cd96dfaa6b772c966d2798df3ab61710 on task-088 (clean tree, not merged).

1. Red suite, now first-hand. Baseline = a clean `git archive 9f61392` export (main never written), main's node_modules copied in, dist built with tsc in the copy, main's gitignored scribe-output copied in.
- Baseline commands: `pnpm --dir <copy>/packages/code-graph exec node --import tsx --test src/skills/cli.test.ts src/scout/scout-cli-exits.test.ts src/scribe/update-run.test.ts` -> 170 run, 165 pass, 5 fail. `pnpm --dir <copy>/apps/desktop exec vitest run test/graph.test.ts` -> 22 run, 20 pass, 2 fail.
- On 964bd6b: `pnpm --dir <worktree> --filter code-graph test` -> 1333 run, 1328 pass, 5 fail; `pnpm --dir <worktree> --filter code-graph-desktop test` -> 115 run, 113 pass, 2 fail. Just build passes.
- The 7 are the same on both: skills cli list --json x2 (/private/tmp vs /tmp), update-run staging-dir case (claude was never started), scout clean-up x2 (ENOTEMPTY vs EACCES), desktop graph.test.ts x2 (/proc/self/fd missing on macOS). None passes on the baseline, so no regression; nothing else fails on 964bd6b. They are environmental (sandbox permissions, macOS). The suite stays red on this machine; just test exits 1.
- Earlier "reproduced on main" was run against main's stale dist; the clean-baseline run above replaces it.

2. Graph refresh: NOT confirmed done, handed to the user as an explicit step. The extract needs ts-morph, which the sandbox cannot read. The user ran `extract scribe-pipeline` outside the sandbox. Still to run by the user: `extract concept-skills-layer`, then `apply` for scribe-pipeline and concept-skills-layer (both with `--root <task-088 worktree>`). It writes only the gitignored scribe-output, so the commit does not depend on it.
