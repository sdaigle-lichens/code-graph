# Slim this repo's four concept skills with the new lean rules

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Apply the lean rules task 109 shipped to this repository's own concept skills: `scribe-pipeline` (about 50 KB), `code-graph-search` (21 KB), `concept-skills-layer` (12 KB) and `plugin-skills` (under 4 KB, a quick check; leave it alone if nothing is worth cutting). This is an edit of skill Markdown only: no source code, no tests, no plugin files, no version bump, no bundle.

The only reader is a Claude Code agent. Judge each skill on token efficiency and agent readability, not human readability. Make each one as short as possible without losing the content or understanding an agent needs. The user's reason: every subagent that loads a skill pays for its text again, so the cost multiplies with subagent runs.

The rules to follow are the ones in THIS checkout's `plugin/skills/cleanup-skill/SKILL.md` (0.3.75): read that file and follow it for each skill. An installed `cleanup-skill` older than 0.3.75 does not have the lean rule, so do not rely on the installed copy. `skills check` and `skills status` report these skills as fine; that is not a reason to skip them, because neither measures the body.

Cut: narrative and history (ticket numbers and how something came to be, unless the number is the only pointer to a reason an agent needs); what the code, a file name or a plain grep already shows; the same point made twice, within a skill or across the four; illustrative examples that add no rule; speculative caveats. Then reword what stays so fewer tokens say the same thing.

Keep: every trap, invariant and hard-won reason that the code does not show by itself, every exact command, and the example that shows a trap. When it is unclear whether something is a trap or only a description, check the code; if it is still unclear, keep it. Do not cut a passage because graph search could find it. If a statement turns out to be wrong against the code, correct it and say so.

Do not split a section out only to shorten a file. A split to `sub-concepts/` is allowed only for a genuine sub-part under the cleanup-skill rule. Weigh that the graph stores the SKILL.md body: assumed, unverified, that text moved to `sub-concepts/` is no longer found by `code-graph search`; check this before any split and state the result.

There is no size target and no token budget: report the sizes reached. Claim no cost saving beyond the smaller files: the benchmarks (104 on Haiku, 107 on Sonnet) did not show that thinner skills make a task cheaper.

The search gate reads these skills too, so prove retrieval did not get worse. A fresh worktree has no graph store; build it with `just store-fresh` before measuring and before the landing's full verification (its absence made task 109's first full run fail in the desktop tests).

## Acceptance criteria

- [ ] `scribe-pipeline`, `code-graph-search` and `concept-skills-layer` have each been through the cleanup-skill rules of this checkout and are smaller than before; `plugin-skills` has been checked, and is either smaller or reported as left alone with the reason.
- [ ] The review brief has a table with each skill's size in bytes before and after.
- [ ] The review brief (or a file it points to) lists every removed fact, trap, invariant or command per skill with the reason it was safe to cut: duplicate, shown by the code (naming where), history, or speculative. Pure rewording is not listed.
- [ ] The reviewer compares the old and new text of each skill against that list and confirms that no trap, invariant or exact command disappeared without being listed, and spot-checks the 'shown by the code' reasons against the code.
- [ ] Each frontmatter description is unchanged or shorter, at most 300 characters, and still has one sentence on what the concept covers plus its trigger ('Use when...' or 'Read before...').
- [ ] Each edited skill has its concept marker stamped once after the cleanup; if the sandbox or a permission check refuses the stamp, the printed marker lines are left in the report for the lander.
- [ ] `just eval` scores 8/8 on a store that holds the new skill text, and the report gives the score from before the edits for comparison. A lower score is fixed by restoring the text the failing task needs, never by editing an eval task.
- [ ] The report gives each edited concept's `core.size` from `enrich targets <concept> --summary --json` before and after the edit, because names dropped from a skill can leave the core. No enrichment is run in this task.
- [ ] Only files under `.claude/skills/{scribe-pipeline,code-graph-search,concept-skills-layer,plugin-skills}/` and, if stamping changes it, `scribe.config.json` are committed.
- [ ] The full verification is green at the landing.

## Touched surfaces

- .claude/skills/scribe-pipeline/
- .claude/skills/code-graph-search/
- .claude/skills/concept-skills-layer/
- .claude/skills/plugin-skills/
- scribe.config.json (only if stamping changes it)
- No version files, no bundle, no source. The unattended skill update on main can edit the same skills when a concept's code changes; no such change is planned while this task runs.

## Blocked by

None — can start immediately
