# Share one git runner and one store-path rule across the update, install-mode and status code

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

A small cleanup from the concept-skills-auto-update epic-end refactor scout (items 1 and 2), with no change in behaviour except where noted.

1. One git runner. The install-mode code, the state-ignore code and the update commit code each repeat the same git spawn with the GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE environment scrub. Move that into one helper (Node builtins only, so the hook path stays graph-free) and use it in all three. The skills status report runs git without the scrub or a timeout: switch it to the same helper so hook-path and report-path git calls behave the same. That last part is a deliberate behaviour change (scrubbed env, timeout) for the report; say so in the commit and docs only if user-visible.

2. One store-path rule. The `skills status` action resolves the graph.db location inline instead of calling the existing store-path helper in config (`dbPathFor`), and the local-install exclude code derives the state directory on its own while the update runner uses that helper. Make both use the one rule. The local-install code reads raw config to stay graph-free; check that the helper can be used there without loading the graph (assumed, unverified: config's helper is already used on the hook path), else extract the rule into something both can import.

Code and tests only, plus the regenerated plugin bundle and a version bump; the `just eval` gate must stay 7/7.

## Acceptance criteria

- [ ] Exactly one git-spawn helper with the env scrub is used by install-mode, state-ignore, update-commit and the skills status report
- [ ] The graph.db / state-directory location is computed by one rule, used by the skills status action, the local-install exclude code and the update runner
- [ ] No other behaviour changes; existing tests pass unchanged, and a test pins that the status report's git calls ignore an inherited GIT_DIR
- [ ] Bundle regenerated; version bumped to the next patch in the three version files; just verify green; just eval 7/7

## Touched surfaces

- packages/code-graph/src/install-mode.ts, scribe/state-ignore.ts, scribe/update-commit.ts, scribe/update-run.ts, skills/report.ts, skills/local-install.ts, skills/commands.ts, config.ts (+ tests)
- plugin/scripts/code-graph.cjs (generated bundle, shared)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version, shared; this task bumps)

## Blocked by

- `092-offer-a-local-install-of-code-graph-that-commits-nothing.md`
