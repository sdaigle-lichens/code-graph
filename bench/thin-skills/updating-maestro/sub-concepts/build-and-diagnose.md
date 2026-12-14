> Moved verbatim from this skill's SKILL.md, except that relative link targets are rewritten to work from
> `sub-concepts/`. Other paths are as written there: relative to the skill folder.

## Generated files that need a build, not just an edit

Every `scripts/lib/*.cjs` except `maestro-tasks.cjs` (`maestro-session`, `maestro-seed`,
`maestro-skill-regions`, `maestro-agent-sync`, `maestro-epic`, and so on — one per file under
`apps/maestro/src/core/plugin-entries/`, seventeen) is **generated** from that directory by
`pnpm --filter maestro build:plugin-libs`. Editing the
`.cjs` directly is overwritten on the next build; edit the TypeScript source and rebuild. They are
committed because a project installs them by file copy, so they must exist in the repo. A rebuilt
lib that is in `STATIC_ASSETS` must also be copied over this repo's own `.claude/scripts/lib/`
mirror (`parity.test.ts` names the `cp`; see `.claude/rules/plugin-publishing.md`) — a second place
a change can go stale.

**`032` is the worked example of forgetting.** It changed `seed.ts` to emit a `gates` block, but
`seed.ts` is a `plugin-entries` source, so until `build:plugin-libs` was re-run the terminal
installer went on seeding a config with **no `gates` field** from the stale
`lib/maestro-seed.cjs` — which resolves to "both gates off" and therefore looked correct. No test
caught it; installing into a real fixture project did. Anything under `src/core/plugin-entries`'
import graph needs the rebuild **and** a `git diff plugins/maestro/scripts/lib/` afterwards.

## Diagnosing "my hook/script change isn't taking effect"

| Check                                     | Command                                                                                               |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Which path is this project on?            | `cat <project>/.claude/settings.json` — Maestro hooks present ⇒ project-local; absent ⇒ plugin-global |
| Project-local and stale?                  | the `/maestro` route's badge, or just re-run `/maestro-update`                                        |
| What plugin version is installed?         | `cat ~/.claude/plugins/installed_plugins.json` (`installPath` + `version` + `installedAt`)            |
| Does the cached copy even have the files? | `ls ~/.claude/plugins/cache/maestro/<plugin>/<version>/{hooks,scripts}`                  |
| Is the cache older than the change?       | compare `installedAt` / dir mtime against the commit that added the file                              |
| Everything logged twice?                  | the cached plugin version predates `0.3.3` — it has no arbitration guard. Bump/re-pull (above)        |
| Hook fires from **neither** copy?         | a runtime older than `0.4.0` on a project reached through a **symlinked** ancestor. `projectOwnsHook` compared `path.resolve`d paths, so the project's own copy failed to recognise itself (`/tmp/p` vs `/private/tmp/p`), stood down, and the plugin's copy stood down too — no error, no output, nothing in the log. Fixed by `samePath` (realpath both sides). Subject to the same double version trap as `0.3.3`'s guard: re-install (path 1) **and** re-pull (path 2). |
| An agent gets **no** output format, or the shipped handoff protocol instead of the customized one | the project is on a runtime older than `0.4.4`, so its `.claude/scripts/lib/` has no `maestro-report-defaults.cjs` / `maestro-handoff-defaults.cjs` and the global sqlite tier silently does not exist for its copy of the hook. Confirm with `ls <project>/.claude/scripts/lib/`; fix by re-installing (path 1). Note this only shows up where the project's copy **wins** the arbitration — the plugin's copy resolves the tier fine |
| `/maestro` aborts instead of running, right after an update | the orchestrator's frontmatter is missing the `allowed-tools` grant Step 1's injected command needs — an update never rewrites frontmatter. Delete `.claude/skills/maestro/SKILL.md` and re-install, or purge and reinstall (see [the frontmatter trap](frontmatter-trap.md)) |

If skills work but `hooks/`/`scripts/` are absent from the cache → **stale cache, version was never
bumped.**
