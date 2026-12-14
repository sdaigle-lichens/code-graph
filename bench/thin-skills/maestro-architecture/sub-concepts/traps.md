> Moved verbatim from this skill's SKILL.md. Relative paths below are as written there: relative to the
> skill folder, not to `sub-concepts/`.

## Things that bite

Each sub-concept carries the traps specific to it. These cut across all of them:

- **`maestro.json` is the single source of truth.** Hand-edit it then run `/maestro-update` to
  re-render the orchestrator.
- **`maestro/SKILL.md` has managed regions, and they _do_ get overwritten.** `Maestro:STEPS` and
  `Maestro:PRINCIPLES` are plugin-owned: `/maestro-install` and `/maestro-update` re-sync them from
  `templates/maestro/SKILL.md` on every run, which is how template improvements reach existing
  installs. `Maestro:HANDOFFS` is rendered from `maestro.json` and carried across a sync.
  **Everything outside the markers is yours and never touched** — put customisations there, not
  inside a region. The corollary: content the template adds **outside** a managed region reaches new
  installs only. The region list is `MANAGED_REGIONS` in `scripts/lib/maestro-skill-regions.cjs`;
  widening a region shrinks the space users can customise, so add regions rather than swallowing the
  whole file.
- **Pre-regions installs get migrated, not synced.** A `SKILL.md` with no `Maestro:STEPS` marker
  can't be synced in place (there's nothing to anchor to), so the installer backs it up to
  `SKILL.md.bak` and writes the template, reporting `orchestratorSkill.action === "migrated"`. Both
  install skills are told to surface that and offer to re-apply prose from the `.bak`. This happens
  once per project.
- **A task's own `Skills to use` name can name a skill outside the repository root's
  `.claude/skills`, and the Skill tool won't find it (`061`).** The orchestrator template's Step 3
  falls back to `node .claude/scripts/maestro-resolve-skill-path.cjs "<name>"`
  when the Skill tool answers "Unknown skill" — it prints the `SKILL.md` path when the id is a
  project skill living elsewhere in the tree, or nothing when it isn't a project skill at all (a
  typo, a plugin skill), and the orchestrator is told to `Read` a printed path directly rather than
  treat empty output as an error. Same resolver `maestro-inject-agent-context.js` uses for
  `loaded_skills`/`referenced_skills` — see `installing-maestro`'s manifest sub-concept for the
  shared `skill-resolve.ts` walk behind both.
