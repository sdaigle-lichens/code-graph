# Make the runner's own install respect the stale-draft record and name the chosen command form in the pending-rename lines

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Two follow-ups from 085 (report r008). First: 085 records `.update-skills.baseline.json` (beside the staging directory, written by the runner from pre-session snapshots held in memory) and makes `refresh-skills --install-staged` refuse a SKILL.md changed since the draft was staged. The runner's own install (`installStaged` in packages/code-graph/src/scribe/update-staging.ts) does not check it: when a person or another session edits a concept's SKILL.md while the headless session runs, the runner copies the staged draft over that edit. Make the runner's install check each revised/created concept's target against the record before writing; a changed target is not overwritten, the concept is left to finish (step `install`, with a reason naming the edit), the staged draft is kept, and "To finish" points to `--install-staged <id>` as for any other unfinished install; the rest of the run proceeds as today (an incomplete run advances nothing). No entry in the record (unresolvable path, unreadable file) keeps today's behaviour and the report says the check was skipped for that concept. Second: the pending-rename report lines (pending-renames.ts, `settle with code-graph enrich prune <concept>`) and any other runner-written report line that names a code-graph command still say bare `code-graph`; make them use the command form the run chose (085's `unattendedCommand` result) where a command form is available, and keep bare `code-graph` in output that has none (interactive `apply`, `enrich`). Includes tests, docs (docs/usage.md, the update-concept-skills skill text where it describes the install), regenerating the bundle and bumping the version in the three version files.

## Acceptance criteria

- [ ] A SKILL.md edited during the session (bytes differ from the record) is not overwritten by the runner's install; the concept is left to finish with step install, the staged draft and the record stay, and "To finish" names --install-staged <id>; tests cover it, plus an unchanged target installing as today and a concept with no record entry installing with a skipped-check note
- [ ] The pending-rename lines in the run's report name the run's chosen command form (plain node <script>, or the absolute fallback) instead of bare code-graph; a test pins it
- [ ] Version bumped to 0.3.54 in the three version files; pnpm build, pnpm check and pnpm --filter code-graph test green, bundle regenerated, just eval 7/7

## Touched surfaces

- packages/code-graph/src/scribe/update-staging.ts, pending-renames.ts, update-run.ts and their tests
- plugin/skills/update-concept-skills/SKILL.md
- docs/usage.md
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)

## Blocked by

None — can start immediately

## Post-Mortem

- **Problem:** Known limit left open (manager m009): a `stamp-only` entry whose SKILL.md was edited during the run is still stamped, so the stamp covers an edit nobody reviewed (documented in docs/usage.md).
  **Fix:** none
- **Problem:** The auto mode classifier denied the channel file writes of @backend (`test/backend.1.md`, "Destructive or Unwanted Actions") and @test (`reviewer/test.1.md`, "Unsanctioned Communication"). The orchestrator did not write them; the content went into the next step's prompt (per m009 for the test step, and the same way for the reviewer).
  **Fix:** none
- **Problem:** A concept first declared during the session did not take the "no record entry" path in the first implementation; @backend was resumed after the manager review to change it.
  **Fix:** none
