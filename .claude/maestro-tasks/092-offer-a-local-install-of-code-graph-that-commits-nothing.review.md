# Task 092 — manager direction brief (round 1)

## Goal

Local install mode: nothing committed, code-graph files excluded via `.git/info/exclude`, recorded once, read by install/update/uninstall and the update runner. Plus a code-graph:scribe suggestion in /code-graph-update for Maestro projects.

## Deviations

- The mode is recorded in `<git common dir>/code-graph-install.json` (not in the working tree), so it is never tracked and is shared by all worktrees of the clone. A missing record means shared.
- docs/usage.md and docs/installation.md are not written yet (left to @scribe at the end of the path).
- Freshness: the commit window is unaffected by an untracked SKILL.md (sha comes from frontmatter); the two checks needing the SKILL.md's own git history now say plainly they cannot tell (`skillUntracked`).
- maestro.json names the skill bare (`scribe`) in this repo; the update skill accepts both `scribe` and `code-graph:scribe`.

## Decisions

- Exclude lines live in one delimited block of `.git/info/exclude`, so uninstall removes exactly that block.
- Runner in local mode: `snapshotBeforeRun` returns a blocked reason, state-ignore lines go to `.git/info/exclude`, report says the project is local.
- New CLI: `skills install-mode [local|shared]`, `skills local-exclude [--show|--remove]`; `skills stamp` refreshes the exclude block.

## Touches

- `packages/code-graph/src/install-mode.ts` (new), `skills/local-install.ts` (new), `skills/commands.ts`, `skills/report.ts`, `scribe/state-ignore.ts`, `scribe/update-commit.ts`, `scribe/update-run.ts`, two new test files
- plugin skills: code-graph-install, code-graph-update, code-graph-uninstall, create-concept-skills
- version 0.3.60 in the three files, regenerated bundle

## Sibling impact

None on task 091 (already merged). Shares the bundle and version files only.

## Questions

- Open gaps: unmarked SKILL.md files are excluded only after a stamp or `local-exclude`; a blocked single stamp (exit 9) skips the exclude refresh; no end-to-end test of the hook trigger in a local project.
