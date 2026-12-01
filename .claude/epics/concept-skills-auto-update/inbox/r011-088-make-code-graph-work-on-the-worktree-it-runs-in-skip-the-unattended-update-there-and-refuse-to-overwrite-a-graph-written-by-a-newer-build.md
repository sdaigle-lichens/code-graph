# Report r011: 088-make-code-graph-work-on-the-worktree-it-runs-in-skip-the-unattended-update-there-and-refuse-to-overwrite-a-graph-written-by-a-newer-build.md

- Task: 088-make-code-graph-work-on-the-worktree-it-runs-in-skip-the-unattended-update-there-and-refuse-to-overwrite-a-graph-written-by-a-newer-build.md
- Written: 2026-12-01T01:51:05.647Z
- From session: concept-skills-auto-update-088

Outcome: task 088 done on branch task-088, commit 964bd6b5cd96dfaa6b772c966d2798df3ab61710 (not merged).

Verified on that work (the same changes, before the commit): just build, just check, just typecheck and just eval (7/7) pass; worktree-cwd.test.ts 24/24. The full suite is NOT green: just test exits 1 on 7 failures that the test step reports also fail on the untouched main checkout (environmental): 5 in code-graph (skills cli list --json /tmp vs /private/tmp x2, update-run staging-dir case, scout-cli-exits clean-up x2, ENOTEMPTY instead of EACCES) and 2 in desktop graph.test.ts (/proc/self/fd on macOS). The code-graph package run directly: 1333 run, 1328 pass, 5 fail. I did not verify the main-checkout reproduction myself.

What changed: cwd in a linked worktree of the same repo beats $CLAUDE_PROJECT_DIR (--root still first, shared by graph and skills commands); refresh-skills --hook in a linked worktree starts no run, prints nothing, writes nothing (the whole hook is skipped, manager confirmed in m011); extract refuses an .ast.json recorded by a newer extractor (exit 15, EXIT_AST_WRITTEN_BY_NEWER, documented in docs/usage.md; a batch extracts the others first). Version 0.3.56, bundle regenerated. scribe-pipeline stamped 1.20, concept-skills-layer 1.4.

Findings (reviewer: PASS, no blockers): a mixed batch (one refusal plus another failure) exits 15, documented but not pinned by a test; pre-release suffixes in extractor_version are ignored; apply is not guarded against a newer .ast.json (spec scoped to extract).

Open: the graph refresh for the two skills (extract + apply) is pending; extract scribe-pipeline was run by the user outside the sandbox, concept-skills-layer and the applies are not confirmed. Four git-ignored files exist only in the worktree (two tsbuildinfo, two eval results); none are needed.

Post-mortem: none. The only friction was sandbox limits (channel writes, git commit in the worktree, ts-morph read) handled by hand-offs to the user.

Suggested ticket changes: none. Optionally a follow-up test pinning exit 15 over 1 in a mixed batch.
