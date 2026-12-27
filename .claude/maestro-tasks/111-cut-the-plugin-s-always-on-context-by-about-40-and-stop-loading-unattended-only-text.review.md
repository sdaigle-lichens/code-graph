# Direction review, task 111 (round 1)

## Goal

Cut the text the plugin adds to every session by about 40%, and stop normal runs from loading rules that only the unattended run needs. Every flow stays as autonomous as today.

## Changed

- Skill listing: 2,955 to 1,743 characters (limit 1,800).
- `update-concept-skills/SKILL.md`: 29,907 to 19,623 bytes (limit 21,000).

## Did

- @backend: skill text, new tests, version bump to 0.3.79.
- User: removed the two skill directories and ran the build, which regenerated the bundle.

## Deviations

- The listing saving is about 300 tokens per session, not the 340 estimated: the start was 2,955 characters, not 3,150.
- One added rule: an unattended run that cannot read its rules file stops and reports `incomplete:`.
- One extra test: unquoted descriptions containing ": " fail, because the one in `add-concept` was invalid YAML.

## Decisions

- `/graph` is user-only. Claude no longer starts it on its own.
- `load-concept-skills` is removed. Its callers run `skills list` themselves.
- `explore-concept-skills` is now `code-architecture-design/references/explore-concepts.md`.
- Unattended rules are in `update-concept-skills/references/unattended.md`; finishing an incomplete run is in `finish-incomplete-run.md` beside it.
- Design steps no longer run `search` or `query concept`. `query impact` and `query cross` stay.

## Touches

- `plugin/`: nine skills, `scribe/refresh-hook.md`, `commands/graph.md`, three new reference files, the bundle.
- `packages/code-graph`: new `plugin-surface.test.ts`; `update-run.test.ts` and `update-recovery.test.ts` read moved text from its new file.
- The three version files.

## Sibling impact

- Maestro: the two removed skills must be named in the release note. The task found no Maestro config or plugin source on this machine that uses them.

## Verified

- Commit: none yet. The changes are uncommitted, on top of `8883851`.
- `just check` passed: the user pasted its last lines. It was given as the last command of `just build && just typecheck && just test-changed && just check`. No output from the type check or the tests was seen.
- No known failing test.
- Not run: the end-to-end update run, which needs a signed-in Claude session.
- full verification left to the landing

## Fallback to human review

The task is in no epic, so there is no manager to ask.

## Questions

- None open.
