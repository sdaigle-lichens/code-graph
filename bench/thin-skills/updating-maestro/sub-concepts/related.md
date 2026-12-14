> Moved verbatim from this skill's SKILL.md, except that relative link targets are rewritten to work from
> `sub-concepts/`. Other paths are as written there: relative to the skill folder.

## Sub-concepts

- [Version bump precedent](version-bump-examples.md) — every bump this repo has
  argued about and the reasoning that settled it, for when a change feels like a minor.
- [What recent changes did to the copied set](copied-asset-manifest.md) — the path-1
  asset manifest: what each new copied file is for, the ~23 `033` removed, the two mirrored
  manifests and the tests that pin them.
- [The frontmatter trap](frontmatter-trap.md) — why a template change outside a
  managed region is not deliverable by an update, and the two ways to force it through.

## Related

- `[[agent-fork-sync]]` (in `apps/maestro/.claude/skills`) — the other consumer of the
  version-string rule: a forked agent's staleness is a plugin `version` inequality, so a plugin
  edit shipped without a bump correctly reports *no update available*.
- `[[installing-maestro]]` — what an install actually writes into a project, and why the
  project-local copies exist at all. Its **hook arbitration** sub-concept is the full rule for which
  copy of a hook runs, and the three decisions behind it.
- `[[maestro-architecture]]` — what those hooks and scripts do at runtime once they are present.
- `/maestro-update` refreshes the project copies from the **currently installed plugin** — so if the
  plugin cache itself is stale, it faithfully propagates the stale copy. Fix the cache first.
- Config repair rides along with a re-install (`092`): a missing `start_skills`/`end_skills` is
  seeded once and `gates` removed. The stale-refs report suggests `/maestro-install` when authored
  config lacks `start_skills`; `/maestro-update` relays that suggestion and tells the user to adjust
  the seeded lists on the app's `/maestro` page.
