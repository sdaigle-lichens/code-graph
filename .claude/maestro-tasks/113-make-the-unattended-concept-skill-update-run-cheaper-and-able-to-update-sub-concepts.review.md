## Commit for task 113 (branch task-113, on ed656d4)

Proposed message:

    feat(scribe): make the unattended update run cheaper and update sub-concepts (0.3.81)

    - enrichment runs on demand only; the headless session writes skill text only
    - a run can revise and add sub-concepts, installed and committed like SKILL.md
    - hook-started runs default to every 240 minutes (session claims stay at 60)
    - the report shows tokens, cost and model for both claude sessions
    - skills stamp by directory name keeps the existing version
    Task: 113

Files: 34 (scribe and skills source and tests, plugin skills, two concept skills, docs/usage.md, package CLAUDE.md, three version files, bundle).

## Verified
Uncommitted tree: build, typecheck, `just check` pass; 359 affected tests pass; review passed after one fix round. Full verification and `just eval` left to the landing.

## Open
- No real `claude` output was captured, so the usage field names and logged-out text are assumed. To replace the made-up test data before committing, run in the worker session:
  `! node /Users/samuel-d/Documents/gits/code-graph-task-113/packages/code-graph/scripts/e2e-update-run.mjs --capture /tmp/claude-501/task-113-capture`
  Approving the commit without it means it stays a host check for you.
- No direct test for the instruction texts (enrich on demand; no extract/apply) or that the store holds installed sub-concept text.
- `main` has 4 newer commits (concept skill updates); I rebase after the commit, so conflicts are possible.
