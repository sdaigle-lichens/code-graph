> Moved verbatim from this skill's SKILL.md. Relative paths below are as written there: relative to the
> skill folder, not to `sub-concepts/`.

## Things that bite

- **The hook scripts are renamed `.js` → `.cjs` on copy**, and it is load-bearing: inside a project
  under `"type": "module"` node parses their `require()` as ESM and **fails the hook on every tool
  call**. Adding a script to `HOOK_SCRIPTS` gets the rename; adding one to `STATIC_ASSETS` does not.
  See the manifest sub-concept.
- **A registration decides which copy of the hook runs**, not just whether the project is installed.
  The plugin's copy stands down for exactly the hooks the project registers, so removing a
  registration hands that hook back to the plugin rather than turning it off. Read the
  hook-arbitration sub-concept before changing `HOOK_REGISTRATIONS` or how `hasHook()` matches. A
  hook the plugin registers that is not in `HOOK_REGISTRATIONS` would have no project copy to
  arbitrate and always run from the plugin; none exists today — `maestro-channel-write-guard.js` was
  the last, closed by `121`. (It is also registered by the install, but deliberately never stands
  down — `122`.) Keep `hooks.json` and `HOOK_REGISTRATIONS` identical.
- **The install writes HOOKS into `settings.json` and nothing else — no `permissions` block, ever.**
  `032` needed a permission grant and still didn't break this, putting it in the orchestrator
  template's frontmatter as `allowed-tools`. A permissions entry is a claim on the user's
  project-wide configuration that a hook registration is not. See the manifest sub-concept.
- **The skills must run `maestro-install.js` unquoted, on one line:**
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/maestro-install.js . …` (`127`). The allow-list's
  `excludedCommands` entry (`node <plugin>/scripts/maestro-install.js *`) matches the literal command
  text, so the old quoted `"${CLAUDE_SKILL_DIR}/../../scripts/…"` form, or a `\` line break, runs
  sandboxed and fails with `EPERM` on `.claude/settings.json` / `.claude/skills/`.
- **A script dropped from the manifest must be listed in `RETIRED_HOOK_SCRIPTS`.** Removing it from
  `HOOK_REGISTRATIONS`/`runtimeAssets` only stops new installs getting it; an already-installed
  project keeps the `settings.json` entry and the file, firing at a script nothing refreshes. Install
  removes both (`hooksRemoved`, `retiredScriptsRemoved`) and uninstall still recognises the name.
  `bash-validation.sh` (the old secrets-file read guard) is the first entry.
- **Handoff templates are no longer copied assets at all (`033`).** `handoffAssets()` is gone;
  `.claude/templates/handoffs/` is dead. What an install produces is
  `.claude/handoffs/<sender>/<receiver>.md` via `syncProjectHandoffs()` — a sync, not a blind copy,
  so a hand-edit is detected and preserved. Uninstall still sweeps the old directory purely to clear
  pre-`0.4.2` orphans. See the manifest sub-concept.
- **Rendering is a separate step from scaffolding**, always. The renderer _consumes_ `maestro.json`
  and writes into `maestro/SKILL.md`, so both must already exist — hence
  `maestro-render-orchestrator.cjs` runs afterwards, and `/maestro-update` is just those two steps
  standalone.
- **The seed is guarded on absence.** An existing `maestro.json` is the user's authored graph and is
  never overwritten — by install, re-install, or refresh. An existing but corrupt or non-v3 one is
  *refused* (`096`), not treated as absent: do not "fix" that by falling back to the seed.
- **A lib a copied script `require`s must be in `STATIC_ASSETS`, and forgetting one fails silently
  (`035`).** Every sqlite `require` sits inside a try/catch, so a missing lib is swallowed and the
  tier it backed stops existing — for projects on their own copy only, while the plugin's copy keeps
  answering from the marketplace cache. `install.test.ts` now scans for this. See the manifest
  sub-concept.
- **Changing the asset list makes every installed project stale exactly once.** `031` added two,
  `032` one, `033` **removed ~23**, `035` two, `046` one, and more since (`063`, `084`, `089`, `113`;
  the manifest is 31 files now, 12 scripts + 9 libs + the cleanup + 9 hook scripts; `121` added the channel guard) — `shippedRuntimeId` moved each time and
  every project reported stale on its next check and re-copied. Expected, and the only way a runtime
  file ever arrives or leaves, but worth saying out loud because "everything went stale after my
  change" reads like a bug. The digest is over the **manifest**, so this fires whether or not any
  *existing* file changed.
- **`refreshStaleRuntime` never installs fresh**, because it fires on project _selection_ —
  auto-installing would put Maestro into every repo the user happens to open. See the staleness
  sub-concept for that and the other two answers to "is this project current".
- **A `--purge` used to freeze `.claude/reports/` and `.claude/handoffs/` forever, silently
  (`059`).** Purge deletes `maestro.json` and with it every tracking entry, but never those two
  directories, so their files looked `untracked` to `decideSync` and stayed `unchanged` on every
  reinstall after that. Fixed with a sixth verdict, `adopt`. See the uninstall-and-purge sub-concept.
- **A skill id an install discovers is not necessarily one the Skill tool can invoke (`061`)**, and
  before `056` a monorepo could be seeded with no skills at all and never know it. See the
  skill-discovery sub-concept.
