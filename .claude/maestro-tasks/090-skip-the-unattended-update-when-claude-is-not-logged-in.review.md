# Review brief: task 090 (direction check)

## Goal

A hook-started unattended update whose `claude -p` is not logged in ends as a clean skip (not incomplete), with one short notice at most once per HEAD.

## Deviations

- No auth pre-check: `claude auth status` could not be verified (sandbox refused running claude). Detection is after the fact on `claude -p`'s own output: non-zero non-null exit, output at most 500 chars, matching /not logged in/i. A not-logged-in `claude -p` fails immediately, so nothing extra is spent.
- Only the English "Not logged in" text is matched.
- The 60-minute minimum interval still counts from the skipped run's start, so a mid-interval login retries after the interval.

## Decisions

- Skip state is `skipped: "not-logged-in"` with `complete` unset; the report says `result: SKIPPED`; staging is removed; the lock is released; `.update-skills.head` is not written.
- Notice is one line (log in, `claude setup-token` for a container, or `CODE_GRAPH_AUTO_UPDATE=0`), tracked per HEAD in a new `.update-skills.login` record, never shown at a SubagentStop.
- A token in the environment counts as logged in because claude decides; no credential file is read and nothing is stored or printed.
- A session's own run (`--claim-update`) is unchanged.

## Touches

- `packages/code-graph/src/scribe`: `update-run.ts`, `hook-notice.ts`, `state-ignore.ts`, `update-staging.ts` (exports `removeStaging`), new `update-login.test.ts`
- `docs/usage.md`, `plugin/skills/update-concept-skills/SKILL.md`
- Still to do: the scribe-pipeline concept skill (@scribe); the merger bumps versions and regenerates the bundle.

## Sibling impact

None known. Maestro can drop its `CODE_GRAPH_AUTO_UPDATE=0` worker workaround once this ships.

## Questions

- Is after-the-fact detection acceptable without a pre-check, given the pre-check could not be verified here?
