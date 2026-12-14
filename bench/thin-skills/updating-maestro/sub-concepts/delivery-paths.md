> Moved verbatim from this skill's SKILL.md, except that relative link targets are rewritten to work from
> `sub-concepts/`. Other paths are as written there: relative to the skill folder.

# Getting a Maestro runtime change to actually land

There are **two** ways a project ends up with Maestro's hooks, they have different staleness
rules, and the first thing to establish is which one you are looking at.

```
project-local (wins per hook)                 plugin-global (fallback / no-install)
  <project>/.claude/settings.json                ~/.claude/plugins/cache/maestro/
    hooks → $CLAUDE_PROJECT_DIR/                    maestro/<version>/hooks/hooks.json
            .claude/scripts/*.cjs                 scripts run from that cache dir
  written by: the desktop app's /install,        written by: installing the plugin
              or /maestro-install
  refreshed by: re-running either                refreshed by: a plugin.json VERSION bump
```

**Both being live is no longer a bug — it is a precedence rule.** The plugin's copy of a hook
stands down when the project registers that same hook itself, arbitrated at runtime by
`projectOwnsHook` in `apps/maestro/src/core/hook-arbitration.ts` and called by eight
of the nine plugin hook scripts that have a project twin (`HOOK_SCRIPTS`). The ninth,
`maestro-channel-write-guard.js`, is **exempt** (`122`): a confinement hook must fail closed, and
standing down would fail open when the project copy can't run, so both copies always run. So the left column wins per hook, the right column covers any hook the project
did not register, and neither the app nor this repo touches the user's global configuration to make
that happen. `InstallStatus.pluginHooksActive` and its warnings are gone.

**The guard reaches a machine only through path 2's version bump**, because it lives in the plugin's
copy of the scripts. It shipped in `plugin.json` `0.3.3`; a project still on an older cached version
keeps double-firing until it re-pulls. The fix for the version trap is itself subject to the version
trap.

## Path 1 — project-local copies

`installRuntime()` (desktop app) and `maestro-install.js` (terminal) both **copy** scripts into
`<project>/.claude/scripts/` and register them in the project's own `settings.json`. That is why
this path exists at all: `${CLAUDE_PLUGIN_ROOT}` resolves into the version-keyed cache below, so
runtime fixes shipped without a version bump never reached an installed project.

The trade is that a copy is a snapshot. A project picks up a newer runtime only when someone
re-runs the install:

- desktop app → `/maestro` route → **Update** (the badge is driven by
  `installedRuntimeId` vs `shippedRuntimeId`, both sha-256 over the runtime manifest — **content,
  never mtime**, because a `git clone` rewrites every mtime and an mtime comparison would report a
  fresh checkout as stale),
- terminal → `/maestro-update`, which re-copies the scripts and then re-renders the orchestrator.

**Neither path refreshes a project down (`087`).** A project stamped newer than the plugin or the
app is reported as the *plugin/app* being behind (`pluginBehind` notice at Step 0, `appBehind` in
the app), and `maestro-install.js` refuses with `refused:"downgrade"` unless re-run with
`--allow-downgrade` on the user's explicit request. In this repo the project is often ahead of the
installed plugin cache, so "update the plugin" is the usual fix. See `installing-maestro`'s
staleness sub-concept.

**Copied scripts are `.cjs`, never `.js`.** The plugin can run them as `.js` because its directory
has no `package.json` declaring a module type; a project's does, and `"type": "module"` makes node
parse their `require()` as ESM — the hook then fails on _every tool call_ with "require is not
defined in ES module scope".

Which files ride this path, and what the recent changes did to that set (including the ~23 handoff
templates `033` removed, the two mirrored manifests, and how Step 0 now reaches a project):
[what recent changes did to the copied set](copied-asset-manifest.md).
