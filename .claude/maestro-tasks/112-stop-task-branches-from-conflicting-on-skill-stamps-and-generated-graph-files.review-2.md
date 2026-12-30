## Commit task 112 on branch `task-112`

Proposed message:

```
feat: stop task branches conflicting on skill stamps and graph files (task 112)

- skills stamp writes on the main checkout only (--in-worktree overrides)
- sub-concept edits count as updates of a concept skill
- concept .ast.json files are a local, ignored cache
- every update run self-stamps covered concepts
- version 0.3.80, bundle regenerated
```

Files: the task's 45 changed files (code, tests, plugin skills, docs, concept skills, versions, bundle).

## Verified

On 7e81654 + uncommitted changes:
- After the last fix: typecheck, build, 400 affected tests pass.
- `just eval` 8/8, run before the last fix.
- Full `just test` and `just check` last passed before the redirect fixes.
- Full verification left to the landing.

## Worth knowing
- `skills stamp --print` on a stamped skill in a worktree prints "not stamped".
- Where `.ast.json` files are tracked, a new concept's graph stays uncommitted.
- `packages/code-graph/CLAUDE.md` still says only SKILL.md counts for "behind". Not changed.
