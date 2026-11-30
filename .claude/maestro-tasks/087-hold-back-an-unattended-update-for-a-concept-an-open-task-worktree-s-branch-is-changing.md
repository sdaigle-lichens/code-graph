# Hold back an unattended update for a concept an open task worktree's branch is changing

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Follow-up #3 from 085 (report r008, post-mortem note 2). The unattended runner revised and committed scribe-pipeline on main (7780aa5, stamp 1.16) while task-085's branch, in its worktree, revised and stamped the same SKILL.md (also 1.16); the merge conflicted on the body and the stamp and the user had to resolve it by hand. Make the runner hold such a concept back. Before a hook-started run claims its concepts (maybeStartUpdate / conceptsBehindHead in packages/code-graph/src/scribe/update-run.ts), list the repository's worktrees (`git worktree list --porcelain`, read-only); for every worktree other than the current one that has a branch checked out, take the files that branch changed since its merge base with HEAD (`git diff --name-only HEAD...<branch>`). A behind concept is held back when any of those files is its SKILL.md or matches its globs from scribe.config.json (reuse the existing glob matching, do not add a second matcher). Held-back concepts are dropped from the run's concepts; when every behind concept is held back no run starts, and the trigger's reason says so. The hook message and the run's report each carry one line per held-back concept naming the branch and the worktree path, e.g. `scribe-pipeline held back: task-085 (../code-graph-task-085) changes it`. Only branches checked out in a worktree count (a plain local branch never holds anything back); a detached worktree, the current worktree, a branch with no merge base, and any git failure hold nothing back and never fail the trigger (a git failure adds one note line). Nothing is lost: after the branch merges, its `last-update` commit does not have main's own commits as ancestors, so the concept is still behind and the next run picks main's changes up on the merged skill; a test pins that a held-back concept is selected again once the worktree is gone. The session's own run (`--claim-update`, the scribe subagent path) and interactive commands are unchanged. Use the read-only git list the runner already allows (READ_ONLY_GIT) and add `worktree list` to it only if the headless session needs it (it should not: the check runs in the runner). Includes tests (real git repos with a real `git worktree add` in a temp dir, per the project's no-mocks rule), docs (docs/usage.md, the update-concept-skills skill text describing what starts a run), the scribe-pipeline concept skill if its runner section names the selection, regenerating the bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] A behind concept whose SKILL.md or globs are changed by a branch checked out in another worktree is left out of the hook-started run; the hook message and the report name the concept, branch and worktree path; tests cover a glob match, a SKILL.md-only match and an untouched concept that still runs
- [ ] When every behind concept is held back, no run starts and the trigger reason says why; a plain local branch with no worktree, a detached worktree and a git failure hold nothing back (the failure adds one note), each pinned by a test
- [ ] Once the worktree is removed (branch merged or not), the concept is selected again by the next trigger; a test pins it
- [ ] Version bumped to 0.3.55 in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts and its tests (possibly a new worktree-holdback module beside it)
- packages/code-graph/src/skills/report.ts if the glob matching is shared from there
- plugin/skills/update-concept-skills/SKILL.md
- docs/usage.md
- .claude/skills/scribe-pipeline/SKILL.md (if its runner section describes concept selection)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

- `086-make-the-runner-s-own-install-respect-the-stale-draft-record-and-name-the-chosen-command-form-in-the-pending-rename-lines.md`
