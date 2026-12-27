---
paths:
  - "plugin/skills/**"
---

# plugin/skills

Concept-skill flows shipped with the plugin. Each calls only
`node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"`, except `refactor-scout`, which also spawns its
read-only agent (`plugin/agents/refactor-scout.md`). Rules when editing them:

- Every flow must work with no tsconfig: graph steps (`catalog`, `extract`, `apply`, `drift`) are
  skipped and staleness comes from `skills status`' git-diff window. Exception: `refactor-scout` stops
  with exit 12 and no proposals when there is no `tsconfig` key, no index or no ts-morph; its one stderr
  line starts `refactor-scout not run: `. The bench never measured a scout without its metrics primer.
  Its SKILL.md says so.
- Repo-level `skills stamp` without `--bump` **refuses** over an existing version (1.0 only when none exists). Create = `--bump initial`,
  update = `--bump minor`, single-skill deepening = `--bump major`; install's migration of
  `.claude/concept-skills.json` uses `skills agents-set` (seeds the block, version untouched).
- `scribe` is the only scribe skill (enrichment lives in it). Keep its gap-channel contract
  (`.claude/channels/scribe/<agent>.1.md` with `{ "skill_gaps": [{ "skill", "missing" }] }`) verbatim:
  maestro depends on it. The format is pinned by `plugin/contracts/skill-gaps.example.json` and a test.
  Maestro vendors `plugin/contracts/skill-gaps.{example,schema}.json` into its test fixtures (copied at
  0.3.20) and never reads them from here. Any change under `plugin/contracts/` must be called out in
  that version's release note to maestro's manager, with the old and new shape. A breaking change (a
  renamed or removed field, or a new required one) keeps accepting the old shape for one version so
  maestro can follow.
- The plugin adds no session context (the graph-context SessionStart hook was removed in 0.3.29,
  ticket 054). `code-graph-retrieval` and `/graph` stay user-run (`disable-model-invocation: true`). Do not
  reintroduce anything that steers sessions to the graph before grep.
- No other skill or command becomes user-only: Claude Code does not let another skill or a subagent invoke a
  user-only one, so a flow that a skill or subagent starts stays model-invocable.
- The listing (name + description of every model-invocable plugin skill and command) totals at most 1,800
  characters (`LISTING_BUDGET` in `packages/code-graph/src/skills/plugin-surface.test.ts`). Quote a description
  that contains a colon followed by a space.
- A reference file a skill Reads (`references/*.md`) is not expanded like an invoked skill: no `!` injection,
  no `$ARGUMENTS` and no plugin-root variable in it. The calling SKILL.md gives the command form.
- `update-concept-skills/SKILL.md` stays at most 21,000 bytes (`UPDATE_SKILL_MAX_BYTES`, same test). Unattended-only
  rules go in `references/unattended.md`; move a rule, never drop it to meet the size.
- A test fails when a plugin skill or reference file tells Claude to run a plugin skill that is user-only or does
  not exist.
- Design steps (`code-architecture-design`, `use-code-architecture-design-check`, `references/explore-concepts.md`)
  run `query impact` and `query cross`, never `search` or `query concept`.
- The only hooks allowed in `plugin/hooks/` are maintenance hooks: they keep the store current and
  report only through `systemMessage` (Stop/SubagentStop `refresh-skills`, ticket 045). A hook must
  never inject `additionalContext`, block a stop, or suggest retrieval, and it always exits 0.
- Nothing developer-facing (`CLAUDE.md`, `.claude/`) may live under `plugin/`; `pnpm check` fails on it.
