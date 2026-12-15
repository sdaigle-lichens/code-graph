# Make the concept-skill skills keep concept skills as lean and short as possible, and fix the description-length warnings task 106 left

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The plugin's concept-skill skills must drive one point hard: a concept skill is as lean and short as possible without losing the content or understanding an agent needs. Its text is paid again by every agent and subagent that loads it, so token use multiplies with subagent runs. Its only reader is a Claude Code agent: token efficiency and agent readability are the criteria; human readability is not.

Where the rule lives:
- The full rule, its reason and what to cut live once, in cleanup-skill.
- create-concept-skills and update-concept-skills each give one line with the reason and the short list of cuts, not only a pointer: neither runs cleanup-skill.
- update-single-concept-skill keeps a pointer, since it runs cleanup-skill before stamping.
- Rewrite the existing passages in place. Do not add paragraphs beside them. These passages are: cleanup-skill's "not documentation for a human", "a volume cut, not a style rewrite" and "don't extract just to shorten the file", and create-concept-skills' "What belongs in a concept skill".
  - Rewording for token efficiency is allowed.
  - The rule against splitting a skill into sub-concepts only to shorten it stays, with its reason: two loads cost more.
- The scribe skill's existing "Cut as much as you add" line is rewritten in place to add the multiplication by subagent runs and "agent readability, not human readability". The scribe SKILL.md must not grow: it sits just under its 9 KB size test.

What to cut:
- narrative and history;
- what the code, a file name or a plain grep already shows;
- illustrative examples that add no rule. Keep an exact command, and keep the example that shows a trap.

Never point at graph search as the reason to cut. Graph search must not steer sessions before grep, and the flows must work with no graph.

The frontmatter description is as short as possible while it keeps one sentence on what the concept covers and its "Use when..." trigger words. The 300-character cap stays a hard ceiling. No fixed token budget on the body (that was task 105, parked). No claim of a measured saving: task 104 on Haiku found thin skills not worth building, and task 107 on Sonnet was inconclusive.

Also fix the three warnings the task 106 reviewer left. These are code changes in the skills command group, with tests:
- (a) Description length is measured in the description-reading helper only, not in the frontmatter parser kept identical to maestro's. It must strip a trailing `# comment` after a closing quote and unescape YAML double-quoted escapes (at least \n, \t, \", \\ and \uXXXX).
- (b) `skills check` also measures the declared SKILL.md of a concept that has no version marker, and lists it under its concept key. It stays a warning: `ok` and `--strict` are unchanged. docs/usage.md and the update-concept-skills passage on `longDescriptions` say so.
- (c) create-concept-skills no longer points to `skills check` before the new skills are listed. Either the check comes after stamping, or the step says what it covers.

This repo's own concept skills (.claude/skills/*) are out of scope; the next update run trims them. Bump the version in the three version files and regenerate the plugin bundle. Follow .claude/rules/plugin-skills.md.

## Acceptance criteria

- [ ] cleanup-skill states the full rule once: a concept skill is as lean and short as possible without losing what an agent needs, because every agent and subagent that loads it pays for its text again; the only reader is a Claude Code agent, so token efficiency and agent readability are the criteria, not human readability.
- [ ] cleanup-skill names what to cut: narrative and history; what the code, a file name or a plain grep already shows; illustrative examples that add no rule. It keeps exact commands and trap examples, and nothing in it points at graph search as a reason to cut.
- [ ] The existing passages in cleanup-skill and create-concept-skills are rewritten in place, with no contradicting passage left beside them. The rule against splitting into sub-concepts only to shorten a skill stays, with its reason.
- [ ] create-concept-skills and update-concept-skills each carry one line with the reason and the short cut list. update-single-concept-skill keeps a pointer to cleanup-skill. The full rule is not repeated in all four.
- [ ] Every flow says the description is as short as possible while it keeps one sentence on what the concept covers and its "Use when..." trigger words. 300 characters stays a hard ceiling. No flow sets a body token budget or claims a measured saving.
- [ ] The scribe skill's "Cut as much as you add" line is rewritten in place to add the subagent multiplication and agent-only readability. plugin/skills/scribe/SKILL.md is no larger than before, and its 9 KB size test passes.
- [ ] The description-reading helper (not the frontmatter parser shared with maestro) strips a trailing `# comment` after a closing quote and unescapes \n, \t, \", \\ and \uXXXX. New unit tests cover both cases, and the existing tests at exactly 300 characters and for emoji still pass.
- [ ] `skills check` also measures the declared SKILL.md of a concept with no version marker and lists it in `longDescriptions` under its concept key. It stays a warning (`ok` and `--strict` unchanged). A unit test covers an unmarked skill, and docs/usage.md and update-concept-skills' passage on `longDescriptions` say so.
- [ ] create-concept-skills no longer points to `skills check` before the new skills are listed.
- [ ] This repo's own concept skills under .claude/skills are not edited.
- [ ] .claude/rules/plugin-skills.md is followed. The version is bumped in the three version files, and the plugin bundle is regenerated with `just build`. The full verification is green at the landing.

## Touched surfaces

- plugin/skills/{create-concept-skills,update-concept-skills,update-single-concept-skill,cleanup-skill,scribe}/SKILL.md
- packages/code-graph/src/skills/ (frontmatter, report and their tests)
- docs/usage.md
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated)

## Blocked by

None — can start immediately
