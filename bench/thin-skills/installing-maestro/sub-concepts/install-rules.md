> Moved verbatim from this skill's SKILL.md. Relative paths below are as written there: relative to the
> skill folder, not to `sub-concepts/`.

## Why the install is project-local

The plugin's `hooks.json` registers the session hooks from `${CLAUDE_PLUGIN_ROOT}`, which resolves
into the **marketplace cache — a copy keyed by `plugin.json`'s version**. Any edit to `hooks/` or
`scripts/` shipped without a version bump is invisible to every installed project. Registering the
same hooks in the _project's_ own `.claude/settings.json`, pointing at
`$CLAUDE_PROJECT_DIR/.claude/scripts/`, makes "update this project's runtime" a file copy the app
can do and the user can see. That is the whole reason the copies exist. `updating-maestro` covers
the consequences when a change doesn't land.

**The flip side used to be double registration**, and it is now arbitrated at runtime rather than
warned about — the plugin's copy of a hook stands down when the project registers that same hook
itself. `InstallStatus.pluginHooksActive` and the warnings it drove are gone; the app still never
writes `~/.claude`, it just no longer needs to ask the user to. See the hook-arbitration sub-concept.

## Three rules the code exists to enforce

1. **Project-local, never global.** Every path written is under `projectRoot`. An installer that
   registered hooks globally would silently change every other repo on the machine.
2. **Merge, never clobber.** `settings.json` is a file users hand-edit. Unknown keys, unrelated
   hooks and other matchers survive. An unparseable file **aborts the install** rather than being
   replaced with `{}` — which is what the legacy script did, losing the user's content.
3. **Idempotent.** A second run adds no hook entry and rewrites no identical file. The presence
   test keys on the script's **basename inside the command string**, not an exact match, so a user
   who re-quoted a path by hand doesn't get a duplicate that fires twice. `hasHook()` delegates to
   `settingsRegisterScript` in `hook-arbitration.ts` so this test and the runtime guard can never
   disagree about what "registered" means.

**Re-install repairs an old config once (`092`).** `seedMissingSkillLists` (`seed.ts`) parses
`maestro.json` raw (not `readConfig`), fills a missing `start_skills`/`end_skills` with the
fresh-install defaults, removes a leftover `gates` key, and rewrites the file only if something
changed. A list already present, even empty, is left alone. `InstallReport.skillListsSeeded`
(`{start_skills, end_skills, gatesRemoved}` or `null`) and the `maestro-install.js` JSON summary
carry it so the skill can tell the user what was seeded. `maestro-seed` is not in `STATIC_ASSETS`,
so it needs no `.claude/scripts/lib` mirror.

**Terminal-only: `--ignore-mode committed|ignored`.** `ignored` writes `.claude/` into the
clone-local `git rev-parse --git-path info/exclude` (first write of the run) instead of the
committed `.gitignore` `# Maestro` block. The app's `installRuntime()` has no ignore mode and always
writes the block. The exclude line is preceded by a `# Maestro (added by maestro-install)` marker;
`maestro-uninstall.js --purge` (only purge, since a plain uninstall keeps the `maestro.json` and
orchestrator skill the line hides) removes that marker+line pair, never a user's own `.claude/`
line. Uninstall never removes the `.gitignore` block. See the manifest, two-implementations and
uninstall-and-purge sub-concepts.

Ordering enforces a fourth: **everything that can refuse is checked before the first byte is
written**, so a rejected install leaves the project exactly as it was. Past that point every step
is a copy or an append that re-running completes.

**An unusable `maestro.json` is refused, never blanked or stamped over (`096`).** An existing file
that is not parseable JSON, or not `version: 3`, is the user's authored graph. Both paths call
`maestroConfigRefusal(raw)` from `apps/maestro/src/core/config-usable.ts` (pure, text in, verdict
out; reaches the plugin through the `maestro-seed` bundle) — the single definition of "unusable" and
of the wording. It returns `{kind: "unparseable" | "unsupported-version", file, problem, message}`
or `null`; a missing file is not its business.

| | App | Terminal |
| --- | --- | --- |
| Refusal | `installRuntime()` returns a report with `configRefusal` set (`InstallReport.configRefusal`, `null` otherwise); every other field is the empty/unchanged value | JSON `{ok:false, refused:"config", kind, file, problem, reason}`, exit 1 (a non-`ENOENT` read error gives `refused:"config"` with just `reason`) |
| Shown by | `install-report-card.tsx` renders an alert instead of "What changed on disk"; `maestro.tsx` and `install-context.tsx` skip the tags offer and the auto-refresh follow-ups when it is set | the `maestro-install` skill relays `reason` |

**Known edge:** an *unreadable* `maestro.json` (e.g. a directory at that path) makes the app's
`installRuntime()` **throw** from `readFileSync` rather than return a refusal, while the plugin
refuses cleanly. Both write nothing; only the shape differs.
