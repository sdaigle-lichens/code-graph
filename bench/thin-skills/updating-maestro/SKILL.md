---
name: updating-maestro
description: "How a change to Maestro's runtime actually reaches a project — there are now two delivery paths with different failure modes. Hooks registered project-locally (by the desktop app's /maestro route or /maestro-install) run from copies in <project>/.claude/scripts/ and are stale until someone re-installs. Hooks registered by the maestro plugin run from a per-VERSION marketplace cache that autoUpdate only re-pulls when plugin.json `version` changes, so any edit to hooks/ or scripts/ shipped without a version bump is invisible. Use when a hook or script change isn't taking effect in another project, a SubagentStart/PreToolUse hook 'isn't firing', both copies seem to be firing at once, or before shipping any plugin change. Also carries which component of the version to bump (major/minor/patch, and why nothing reads its magnitude), why both copies firing at once is now arbitrated rather than warned about and which path wins, and why a change to the orchestrator template's FRONTMATTER reaches an existing project only through a purge-and-reinstall."
metadata:
  type: concept-skill
  version: "2.3"
  last-update: 863ff60fdbcc76a204b05bc079a3e20da3b937f4
---

# Getting a Maestro runtime change to actually land

There are **two** ways a project has Maestro's hooks, with different staleness rules. Establish first
which one you are looking at:

- **Project-local** (wins per hook): copies in `<project>/.claude/scripts/`, registered in the
  project's `settings.json`; refreshed by re-running the app's Update or `/maestro-update`.
- **Plugin-global** (fallback): the per-version marketplace cache; refreshed **only by a
  `plugin.json` `version` bump**.

## Invariants and traps

- Any change under `plugins/<plugin>/` must bump that plugin's `plugin.json` `version`, else it is invisible.
- A stale cache still resolves skills, while hooks and scripts silently never fire.
- Both copies live is arbitrated (the plugin's stands down), except the channel write guard.
- Copied scripts are `.cjs`, never `.js`.
- Neither path refreshes a project down (`087`): a newer project means "update the plugin".
- `/maestro-update` re-syncs managed regions and never rewrites the orchestrator's frontmatter.
- `scripts/lib/*.cjs` (except `maestro-tasks.cjs`) are generated: edit the TypeScript, run
  `pnpm --filter maestro build:plugin-libs`, and copy into `.claude/scripts/lib/`.

## Sub-concepts (read only the one the task needs)

- [delivery-paths](sub-concepts/delivery-paths.md): read for both delivery paths, their precedence and the project-local copies.
- [plugin-version](sub-concepts/plugin-version.md): read before shipping a plugin change: version trap, which component to bump, how to verify.
- [build-and-diagnose](sub-concepts/build-and-diagnose.md): read when a hook or script change is not taking effect, or a generated lib must be rebuilt.
- [related](sub-concepts/related.md): read for related skills and the original index.
- [copied-asset-manifest](sub-concepts/copied-asset-manifest.md): read for what each copied file is for.
- [frontmatter-trap](sub-concepts/frontmatter-trap.md): read when a template change outside a managed region does not arrive.
- [version-bump-examples](sub-concepts/version-bump-examples.md): read when a change might be a minor bump.
