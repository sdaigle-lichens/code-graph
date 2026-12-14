---
name: plugin-skills
description: "The plugin's skill flows under plugin/skills (Markdown only, no TypeScript) and how they chain: install, create, update, single-concept update, scribe, retrieval, refactor-scout. Use when editing plugin/skills or a flow's steps; the editing rules are in .claude/rules/plugin-skills.md."
metadata:
  type: concept-skill
  version: "1.3"
  last-update: f90a417361f965c8e64393006caf291bc2b4cfdc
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
| `update-concept-skills` | reconciles the list with what changed since its last update (added, removed, outdated); repo-level stamp `--bump minor` | `update-single-concept-skill`, `scribe` (enrich) |
| `update-single-concept-skill` | deepens one skill from skeleton to useful; `--bump major` | `cleanup-skill` |
| `code-graph-update` | user-run: checks the setup is current after a plugin update | `update-concept-skills` |
| `code-graph-uninstall` | user-run: turns the plugin off, one consent per artefact | |
| `scribe` | where docs go, extract + apply after a SKILL.md edit, the skill-gap channel (an `enrich only:` gap is handed to `update-single-concept-skill`), enrichment (`enrichment.md`, `refresh-hook.md`) | |
| `code-graph-retrieval` | user-run graph search for `@file:line` pointers | |
| `refactor-scout` | advisory PROPOSALS scan through its read-only agent; the one flow that needs a tsconfig | |
| `load-concept-skills`, `explore-concept-skills` | helpers called from another flow's step | |
| `code-architecture-design`, `use-code-architecture-design-check` | design gate and design flow before implementation | |
| `cleanup-skill` | trims a skill, splits it into `sub-concepts/` or `references/` | |

## Rules repeated across flows

- **Concept-skill description cap (300 characters)**: one sentence on what the concept covers, then
  "Use when..." with trigger words; dropped detail moves to the body. Stated in `create-concept-skills`,
  `update-concept-skills` (step 4.3 and step 6), `update-single-concept-skill` (step 3) and
  `cleanup-skill` (concept skills only); `cg skills check` reports offenders as `longDescriptions`
  without failing `ok`. Change the limit or its wording in all of them together.
