# Make the unattended concept-skill update run cheaper and able to update sub-concepts

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The Stop hook's unattended update run should cost less and keep whole concept skills current. Measured in maestro: 11 of 24 runs since 2026-12-22 changed no skill text, and a run reported a sub-concept file naming a removed function that it was not able to fix. This is a code change with tests, plus user-facing messages in source, docs, plugin skill files, this repository's concept skills, a version bump and a regenerated plugin bundle.

(1) Enrichment is on demand only. The unattended run, the interactive update flow and update-single-concept-skill no longer enrich by themselves, whether whole-concept or incremental; that includes an ordinary skill gap. Enrichment runs only when a person asks for it, or for a reported `enrich only:` gap, whose channel contract stays word for word. Existing .enriched.json entries are kept and still re-keyed by apply when code moves.

(2) The headless session writes skill text only. It runs no extract and no apply, except where a concept it adds needs them; the runner already extracts and applies every concept it stamps.

(3) A run can revise and add sub-concepts/*.md. The session stages them beside the concept's staged SKILL.md, and the runner installs, stamps, restores on failure and commits them under the same rules as a SKILL.md, including the refusal to overwrite a file edited since the session started. A concept may be revised through its sub-concepts alone. A staged set is refused, for that concept and with the reason, only for a link problem it introduces: a new link to a missing file of its own sub-concepts, or a new file nothing links to. Problems the skill already had, and links to another skill's sub-concepts, are allowed. An update run never deletes a sub-concept file: the session names an obsolete one, and the run's report lists it for a person to remove. The command that installs a kept draft by hand (refresh-skills --install-staged) installs the whole staged set with the same checks, including a set with sub-concepts only.

(4) A hook-started run starts at most once every 240 minutes by default. A session's own claim (--claim-update) keeps the 60-minute default. The existing environment variable and option still override both.

(5) Each run's report states, for each headless session it started (the update and the skill cleanup), the input, output and cache tokens, the cost and the model, taken from the claude CLI's own structured output; when they are missing the report says so and the run is not failed. Both sessions' own reports still show readable text, never raw JSON. Detection of a logged-out claude keeps working with that output format. The exact field names and the logged-out output are assumed, unverified: check them against the real CLI.

(6) Added by the user on 2026-12-30, found during 112: `skills stamp` given a skill's directory name, when its frontmatter `name` differs, treats a stamped skill as unstamped and resets its version to 1.0 on the main checkout. Confirmed in the code: `planSkillStamp` (packages/code-graph/src/skills/commands.ts) looks the skill up by the given name only, while `alreadyStamped` in the same file also resolves the path. The existing stamp must be found whichever way the skill is named (id, directory or SKILL.md path).

Not in scope: choosing a cheaper default model (CODE_GRAPH_UPDATE_MODEL exists; decide from the recorded usage), skipping reviews by a line count or name check, and the pause while another worktree has an unmerged branch (user decision 2026-12-30: keep it; limit it to 24 hours later if it proves a problem).

## Acceptance criteria

- [ ] No instruction read by an unattended run, an interactive update or update-single-concept-skill enriches unless a person asked for it or the gap starts with `enrich only:`; both of those still enrich, and the gap contract file is unchanged
- [ ] The unattended instructions ask for no extract or apply on a revised or stamp-only concept, and after a run the store holds the installed text
- [ ] A run that stages a revised sub-concept, with or without a new SKILL.md, installs, stamps and commits it; a sub-concept edited during the session is not overwritten and is named under To finish; a failed extract or apply puts every installed file back; tests use real git
- [ ] A staged set that adds a broken sub-concept link or an unlinked file is refused for that concept only, with the reason in the report; one with a link to another skill's sub-concept, and one with a broken link it already had, are installed
- [ ] Hook-started runs default to 240 minutes and session claims to 60; the override applies to both; tests pin each
- [ ] The report shows tokens, cost and model for the update session and the cleanup session, says when they are unavailable, and shows both sessions' text readably; a logged-out claude still ends as SKIPPED. The tests use one captured real success output and one real logged-out output; whichever could not be captured is listed in the done report as a host check with scripts/e2e-update-run.mjs
- [ ] An obsolete sub-concept named by the session is listed in the run's report and not deleted
- [ ] refresh-skills --install-staged installs a whole staged set, and a sub-concepts-only set, and refuses it when any target changed since it was staged; tests cover each
- [ ] update-concept-skills/SKILL.md stays under its size limit; docs/usage.md, the scribe and update skill flows and the affected concept skills describe the new behaviour
- [ ] Stamping a stamped skill by its directory name, when the frontmatter name differs, bumps the existing version as stamping by its id does, and never resets it to 1.0 without `--bump initial`; an unstamped skill still gets its initial stamp; tests cover one skill and several in one call
- [ ] Version bumped in the three version files together, bundle regenerated; just verify is green at the landing and just eval stays 8/8

## Touched surfaces

- packages/code-graph/src/scribe/update-run.ts, update-staging.ts, update-commit.ts, update-cleanup.ts (link checks reused) and tests
- packages/code-graph/src/cli.ts
- packages/code-graph/src/skills/commands.ts (stamp lookup) and tests
- plugin/skills/update-concept-skills/ (SKILL.md, references/unattended.md, references/finish-incomplete-run.md), plugin/skills/update-single-concept-skill/, plugin/skills/scribe/
- docs/usage.md
- .claude/skills/scribe-pipeline/, .claude/skills/plugin-skills/
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)
- packages/code-graph/scripts/e2e-update-run.mjs

## Blocked by

- `112-stop-task-branches-from-conflicting-on-skill-stamps-and-generated-graph-files.md`
