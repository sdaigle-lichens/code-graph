# Cut the plugin's always-on context by about 40% and stop loading unattended-only text

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The plugin's 11 model-visible skills plus the /graph command put about 3,150 characters (about 790 tokens at 4 characters per token, an estimate) in the skill listing of every session. Reduce that, and the body text a normal run loads, while keeping every flow as autonomous as today: the user wants the flow to remain as autonomous as possible and uses code-graph with agents mostly for its concept skills. This changes plugin skill Markdown, the /graph command's frontmatter, tests in the package that pin skill text, new tests, docs, the project's plugin-skills concept skill and rule file, a version bump and a bundle regenerate.

Expected saving (estimates): about 340 tokens per session and per subagent that gets the listing; about 2,500 tokens per normal update-concept-skills run; nothing on an unattended run, which still reads the moved rules.

1. /graph becomes user-only (disable-model-invocation: true), like code-graph-retrieval. No other skill or command becomes user-only: Claude Code does not let another skill or a subagent invoke a user-only skill, so hiding a flow that others call would break the chain. The design steps also stop running graph search: drop the `search` and `query concept` block from the explore-concept-skills text. Decision: `query impact` and `query cross` stay in code-architecture-design and use-code-architecture-design-check, because they answer what depends on what rather than search. Graph use in the maintenance flows (update-single-concept-skill, write-concept-overview and the like) stays.

2. load-concept-skills is removed as a skill. Its callers (update-concept-skills, update-single-concept-skill, use-code-architecture-design-check and the explore text) run the CLI's `skills list` themselves and treat an empty list, `No concept skills found.` or a blocked command as NO LIST. explore-concept-skills becomes a reference file inside code-architecture-design's directory, its only caller. A file that is Read is not expanded like an invoked skill, so a reference file holds no `!` injection, no `$ARGUMENTS` and no plugin-root variable; the calling SKILL.md gives the command form. In the unattended run the exact `command:` form still applies.

3. Nine skills stay model-invocable under the same names, with shorter descriptions that keep their trigger situations: scribe, use-code-architecture-design-check, refactor-scout (maestro configs name these three), update-concept-skills, update-single-concept-skill, cleanup-skill, code-architecture-design, create-concept-skills, add-concept.

4. The "Unattended mode" section of update-concept-skills (about 10 KB of 30 KB) moves to a reference file in its directory, read before anything else when the run is unattended. The mode decision and the rule "Never advance the record over a failure" stay in SKILL.md, because normal runs use them too. "Finishing an earlier incomplete run" is for normal sessions: it goes to its own reference file with a pointer that normal sessions see, and scribe's refresh-hook.md points at it. The unattended-only paragraph at the end of the Report section and the unattended `apply` note in step 6 may move too. Move rules, do not drop them to meet the size limit.

The release note tells maestro that load-concept-skills and explore-concept-skills are no longer skills; no maestro config or plugin source checked on this machine uses them.

## Acceptance criteria

- [ ] The listing (name plus description of every model-invocable plugin skill and command) is at most 1,800 characters, and a test fails above that budget
- [ ] Every flow that Claude or a subagent can start or chain today without the user typing a command still can, except /graph (user-run, same treatment as code-graph-retrieval)
- [ ] A test fails when a plugin skill or reference file tells Claude to run a plugin skill that is user-only or does not exist
- [ ] Nothing in plugin/, docs/, the plugin-skills concept skill or the tests refers to load-concept-skills or explore-concept-skills as skills (release history and past eval records excepted)
- [ ] No design step runs `search` or `query concept`; `query impact` and `query cross` remain in the two design skills
- [ ] The nine remaining model-invocable skills keep their names, and their descriptions keep the trigger situations they have today
- [ ] update-concept-skills/SKILL.md is at most 21,000 bytes and no rule is lost: each rule of the old file is found in SKILL.md or one of its reference files
- [ ] The new reference files are in the existing test scan for plain `git diff|log|show`, and the tests that pin moved text read it from its new location with their assertions unchanged
- [ ] `node packages/code-graph/scripts/e2e-update-run.mjs` (without --sim) completes against the checkout, and the session transcript shows a Read of the unattended file; if the worker cannot run it, the done report gives the user the exact command and how to check the transcript for that Read
- [ ] docs/usage.md, docs/installation.md, docs/development.md, the plugin-skills concept skill and .claude/rules/plugin-skills.md match the new surface, and the release note names the two removed skills for maestro
- [ ] The done report gives the listing characters and the update-concept-skills/SKILL.md bytes before and after
- [ ] The three version files are bumped together, the bundle is regenerated by `just build`, and `just verify` is green at landing

## Touched surfaces

- plugin/skills/** (load-concept-skills and explore-concept-skills directories removed; new reference files under code-architecture-design and update-concept-skills)
- plugin/commands/graph.md
- packages/code-graph/src/**/*.test.ts (pinned skill text, new listing-budget and skill-reference tests)
- packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version; this task bumps)
- plugin/scripts/code-graph.cjs (generated bundle)
- docs/usage.md, docs/installation.md, docs/development.md
- .claude/skills/plugin-skills/SKILL.md
- .claude/rules/plugin-skills.md

## Blocked by

None — can start immediately
