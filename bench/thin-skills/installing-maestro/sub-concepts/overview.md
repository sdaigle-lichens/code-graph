> Moved verbatim from this skill's SKILL.md, except that relative link targets are rewritten to work from
> `sub-concepts/`. Other paths are as written there: relative to the skill folder.

# Installing Maestro

Getting Maestro's runtime half into a project is a **deterministic node operation with no Claude
session involved** — which is what separates it from `maestro-architecture`, the runtime that only
exists _inside_ a session. The two meet at the files this pipeline writes.

**Two implementations produce the same result, and a differential test holds them to it.** Neither
is the fallback for the other:

|             | The app                                                  | The terminal                                 |
| ----------- | -------------------------------------------------------- | -------------------------------------------- |
| Entry point | `installRuntime()` in `apps/maestro/src/core/install.ts` | `plugins/maestro/scripts/maestro-install.js` |
| Reached by  | the `/maestro` route                                     | the `/maestro-install` skill                 |
| For         | a machine with the desktop app                           | a machine without it                         |

The manifests are mirrored by hand in both files — **if the two lists diverge, that is a bug in one
of them**. A third rendering, `maestro-install/SKILL.md`'s step 2 (step 1 is now the committed-or-ignored question), restates `detect.ts`'s
classification rules in prose and has **no test at all** (`053`). See the two-implementations
sub-concept for what each test pins and what nothing pins.

## Sub-concepts

- [The manifest](manifest.md) — every file and hook an install writes, and why each is
  where it is.
- [Two implementations](two-implementations.md) — what the app and the terminal path
  each do that the other doesn't, and what the differential and parity tests pin.
- [Staleness and refresh](staleness.md) — three different answers to "is this project
  current", and which one runs where.
- [Uninstall and purge](uninstall-and-purge.md) — the two levels, and why the
  asymmetry with install is deliberate.
- [Hook arbitration](hook-arbitration.md) — which copy of a hook runs when both
  delivery paths are live, and the three decisions behind the rule.
- [Skill discovery and resolution](skill-discovery.md) — which skill ids a fresh seed
  finds, and why a discovered id can still get "Unknown skill" from the Skill tool.

## Relationships

- `[[agent-fork-sync]]` (in `apps/maestro/.claude/skills`) — what the two runtime assets
  `031` added to the manifest actually do, and why they are copied into the project rather
  than run from `${CLAUDE_PLUGIN_ROOT}`.
- `maestro-architecture` — what the installed files then _do_ inside a session. It links here for
  the pipeline rather than describing it.
- `updating-maestro` — the debugging companion: why a change to a script or hook isn't reaching a
  project. This skill is what an install writes; that one is why a copy is stale.
- `task-queue` — `.claude/maestro-tasks/` is user-authored content that a purge reports on and
  **never deletes** without its own second opt-in.
- [`maestro-config-model`](../../../../apps/maestro/.claude/skills/maestro-config-model/SKILL.md) —
  `defaultV3Config` is what a first install seeds, and `runtimeVersion` is the field it stamps.
