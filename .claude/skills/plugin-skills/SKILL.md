---
name: plugin-skills
description: "The plugin's skill flows under plugin/skills (Markdown only, no TypeScript) and how they chain: install, create, update, single-concept update, scribe, retrieval, refactor-scout. Use when editing plugin/skills or a flow's steps; the editing rules are in .claude/rules/plugin-skills.md."
metadata:
  type: concept-skill
  version: "1.8"
  last-update: 58468718357dc4ae313a01497e9f16fe3a6bb587
---

# Plugin skills

`plugin/skills/<flow>/SKILL.md` are the flows the plugin ships to consumer projects. They are
Markdown only: each drives the bundled CLI (`node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"`),
never project code. This concept is docs-only (no vertices, one doc row).

Editing rules (no-tsconfig behaviour, stamp bumps, the scribe gap-channel contract, hooks, nothing
developer-facing under `plugin/`): `.claude/rules/plugin-skills.md`. Do not copy them here.

## The flows and how they chain

| Flow | Role | Leads to |
| --- | --- | --- |
| `code-graph-install` | user-run: enables the plugin (shared or local install), migrates a legacy list, records agents | `create-concept-skills` |
| `create-concept-skills` | builds the concept list from scratch: config, skeleton skills, graph; repo-level stamp `--bump initial` | `update-single-concept-skill` per thin skill |
| `add-concept` | adds one concept to an existing config, then extract + apply | |
| `update-concept-skills` | reconciles the list with what changed since its last update (added, removed, outdated); repo-level stamp `--bump minor`; has an unattended mode (Stop hook), whose rules are `references/unattended.md`; finishing an earlier run is `references/finish-incomplete-run.md` | `update-single-concept-skill`, `scribe` (enrich, only when asked), `cleanup-skill` (offered for `oversized` skills, not unattended) |
| `update-single-concept-skill` | deepens one skill from skeleton to useful; `--bump major` | `cleanup-skill` |
| `write-concept-overview` | writes or updates a concept's human page, `docs/concepts/<concept>.md`; its frontmatter, box numbers and box-to-files table are a format the desktop app will parse; no stamp, no extract | |
| `code-graph-update` | user-run: checks the setup is current after a plugin update | `update-concept-skills` |
| `code-graph-uninstall` | user-run: turns the plugin off, one consent per artefact | |
| `scribe` | where docs go, extract + apply after a SKILL.md edit, the skill-gap channel (an `enrich only:` gap is handed to `update-single-concept-skill`), enrichment (`enrichment.md`, `refresh-hook.md`) | `add-concept` (offered for a concept skill missing from the config) |
| `code-graph-retrieval`, `/graph` | user-only (`disable-model-invocation`): graph search for `@file:line` pointers | |
| `refactor-scout` | advisory PROPOSALS scan through its read-only agent; the one flow that needs a tsconfig | |
| `code-architecture-design`, `use-code-architecture-design-check` | design gate and design flow before implementation; explore is `code-architecture-design/references/explore-concepts.md`; design steps run `query impact` and `query cross`, never `search` or `query concept` | |
| `cleanup-skill` | trims a skill, splits it into `sub-concepts/` or `references/`; on a concept skill ends with `cg skills cleaned <skill>`, which records the size the next cleanup is measured from; has an unattended mode (Stop hook) | |

**`cleanup-skill`'s unattended mode is a contract with the runner** (`draftProblem` and `cleanupPrompt`
in `scribe/update-cleanup.ts`): the session edits a copy, runs no code-graph command, keeps `name` and
`metadata:` as they are, empties a sub-concept file to remove it, links every remaining one, and keeps
at least 30% of the size. Change the skill and those checks together.

## Rules repeated across flows

Change the wording of any of these rules in all the flows that state it together.

- **Lean concept skills**: as lean and short as possible without losing what an agent needs, because
  every agent and subagent that loads one pays for its text again. `cleanup-skill` holds the full rule
  (what to cut, what to keep, never split only to shorten); `create-concept-skills` ("What belongs in a
  concept skill") and `update-concept-skills` (step 6) restate it, `scribe` has one line of it, and
  `update-single-concept-skill` (step 3) points to `cleanup-skill`.
- **Concept-skill description**: as short as possible while it keeps one sentence on what the concept
  covers and its "Use when..." trigger words; 300 characters is a hard ceiling, not a target. Dropped
  detail moves to the body. Stated in `create-concept-skills`, `update-concept-skills` (step 4.3 and
  step 6), `update-single-concept-skill` (step 3) and `cleanup-skill` (concept skills only).
  `cg skills check` reports offenders as `longDescriptions`, a declared SKILL.md with no marker
  included, without failing `ok`.
- **Linked git worktree**: no `skills stamp`, `extract` or `apply` there, and no status-driven review; fix only text the task made wrong or a reported gap names. Exceptions: a skill created on the branch gets its initial stamp; an `enrich only:` gap extracts and applies only where `.enriched.json` is not git-ignored. Stated in the "In a linked git worktree" sections of `scribe`, `update-concept-skills` and `update-single-concept-skill`.
- **`.ast.json` is a local cache**: never shared through git; `extract` writes its ignore line, and a fresh clone or worktree runs `extract` then `apply` before the graph answers. Stated in `code-graph-install` (ignore lines), `scribe/refresh-hook.md` ("State files in git") and `update-concept-skills` (`notBuilt`).
- **When a skill is due for a cleanup** (20 KB, 25% growth from 10 KB up, `sub-concepts/` 60 KB): the
  numbers are stated in `scribe/refresh-hook.md` and `docs/usage.md`, and defined in
  `skills/skill-size.ts`.
