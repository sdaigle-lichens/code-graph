---
name: installing-maestro
description: "Explains how Maestro's runtime gets into and out of a project: the two implementations that must agree (the app's installRuntime() and the plugin's maestro-install.js), the asset + hook manifest they both write, why the install is project-local rather than global, how staleness is decided, which copy of a hook runs when the plugin and a project-local install are both live, and the two-level uninstall that separates 'stop the hooks' from 'delete my workflow graph'. Use when changing what an install writes, adding a runtime script or a hook, wondering why the plugin's copy of a hook did or didn't fire, wondering why a re-install changed nothing or reported the project stale, why a project's settings.json is hooks-only and never carries a permissions entry, or what --purge actually deletes."
metadata:
  type: concept-skill
  version: "2.4"
  last-update: 1b62cf9055efc9cc71d127180cd8eb07d4956ec2
---

# Installing Maestro

Getting Maestro's runtime half into a project is a **deterministic node operation with no Claude
session involved**. `maestro-architecture` is what the installed files do inside a session;
`updating-maestro` is why a changed script has not reached a project.

**Two implementations must produce the same result**, held to it by a differential test: the app's
`installRuntime()` (`apps/maestro/src/core/install.ts`, the `/maestro` route) and
`plugins/maestro/scripts/maestro-install.js` (the `/maestro-install` skill). Their manifests are
mirrored by hand, so a divergence is a bug in one of them.

## Invariants

- **Project-local, never global.** Every path written is under `projectRoot`.
- **Merge, never clobber** `settings.json`; an unparseable file aborts the install.
- **Idempotent.** A hook counts as registered when its script basename is in the command string.
- Everything that can refuse is checked before the first byte is written.
- An existing `maestro.json` is never overwritten; a corrupt or non-v3 one is refused (`096`), not
  treated as absent.
- The install writes hooks into `settings.json` and nothing else: no `permissions` block, ever.

## Traps

- Hook scripts are renamed `.js` to `.cjs` on copy; a `"type": "module"` project breaks them otherwise.
- A lib that a copied script `require`s must be in `STATIC_ASSETS`, or it fails silently.
- A script dropped from the manifest must be listed in `RETIRED_HOOK_SCRIPTS`.
- A registration also decides which copy of a hook runs; keep `hooks.json` and `HOOK_REGISTRATIONS` identical.
- Changing the asset list makes every installed project stale exactly once. Expected.

## Sub-concepts (read only the one the task needs)

- [overview](sub-concepts/overview.md): read for the two-entry-point table, related skills and the original index.
- [install-rules](sub-concepts/install-rules.md): read for why project-local, list seeding, `--ignore-mode`, and the refusal of an unusable `maestro.json`.
- [file-map](sub-concepts/file-map.md): read to find which source file or plugin script owns a behaviour, and which tests cover it.
- [traps](sub-concepts/traps.md): read before changing the manifest, a registration, a copied script, seeding or purge.
- [manifest](sub-concepts/manifest.md): read for every file and hook an install writes, and why it sits there.
- [two-implementations](sub-concepts/two-implementations.md): read before changing one install path and not the other.
- [staleness](sub-concepts/staleness.md): read when a project is reported stale, current or behind.
- [uninstall-and-purge](sub-concepts/uninstall-and-purge.md): read for what uninstall or `--purge` removes and keeps.
- [hook-arbitration](sub-concepts/hook-arbitration.md): read when a hook fired twice, from the wrong copy, or not at all.
- [skill-discovery](sub-concepts/skill-discovery.md): read when a skill is missing from the seed or gets "Unknown skill".
