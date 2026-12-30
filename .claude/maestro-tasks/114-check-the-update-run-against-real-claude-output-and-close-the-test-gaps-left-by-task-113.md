# Check the update run against real claude output and close the test gaps left by task 113

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Follow-up to task 113 (merged, 0.3.81). Tests first; source code changes only where the real claude output shows the parser or the logged-out check is wrong, plus one correction of a plugin skill text (part 2).

(1) Real claude output. The unattended update run reads its session's text, tokens, cost and model from `claude -p --output-format json`, and recognises a logged-out claude from the same output. Both were written without a real sample: the parser's unit test uses made-up objects and says so. The user has captured real output (Precondition). Checked by the manager when this task was written: the current parser reads the success capture in full (model, four token counts, cost), and the logged-out capture has exit 1, the text 'Not logged in · Please run /login' and an empty stderr, which matches the logged-out rule. So no code fix is expected here. Use the two captured files as the test's fixtures instead of the made-up objects, keeping the cases the captures cannot give (plain text, JSON that is no result, missing figures) as small hand-written samples labelled as such. If a real field name, the logged-out text, its exit code or its shape differs from what the code expects, fix the parser or the logged-out check, including any message in source code that depends on it, and correct the comments that call the names unverified. The fixtures hold no session id, account detail or local path. The capture mode left one such field in, `credential_expires_at` (removed by hand from the committed capture): make it drop that field too.

(2) Instruction texts. Task 113 changed the update skills so that a pass enriches nothing by itself (only on a person's request or for a reported gap starting with `enrich only:`), and so that the session of the hook's unattended run executes no extract, apply or drift. The one exception: extract, for a concept it adds, only when writing that skill needs the graph; the runner itself extracts and applies every concept it stamps, added ones included. The unattended rules contradict this in one place: their 'Add a concept' step still asks for the first-time graph build (extract and apply) without exempting the hook's run. Correct that line first. Nothing fails if an edit reverts any of these rules. Add tests beside the existing ones that pin the plugin's skill texts, checking the few phrases that carry each rule, in the section that holds it, not whole paragraphs.

(3) Store content. No test shows that after a run that installs a revised skill, the graph store holds the installed text. Add one to the existing update-run tests (real git, the built CLI, only claude injected) that reads the concept's skill document from the store after the run. The store holds a concept's SKILL.md only, never its sub-concept files: that is how it works today, and indexing sub-concepts is out of scope here.

(4) Desktop test in a fresh worktree. The desktop graph test reads this repo's own gitignored graph store when the file loads, so in a fresh worktree the whole file fails until `just eval` has built the store. The sibling real-store canvas test already handles this: it skips when the store is missing and its comment explains why it must not build the store itself (turbo runs packages in parallel and could race it). Do the same here: the tests that need the store skip, those that do not still run, and the skip says how to build the store.

Precondition of part (1) only: success.json and logged-out.json are committed under `.claude/epics/concept-skills-auto-update/captures/`, so a worktree has them. The user made them with the capture mode of the end-to-end update-run script, because a worker's guardrails do not let it start claude; the manager checked them before the commit. Usable means: success.json has exit 0 and a `result` object; logged-out.json has a non-zero exit and shows claude was logged out. If they are missing or unusable, build parts (2) to (4), report part (1) blocked and do not report the task done; never invent a capture.

## Acceptance criteria

- [ ] The parser's unit test reads the success and logged-out samples from the user's captures, and no comment in the parser or its test calls the field names unverified.
- [ ] From the real success capture, the usage line shows a model, input, output, cache read and cache write tokens and a cost, none of them 'unavailable' unless the capture itself lacks that figure (then the done report names it).
- [ ] The real logged-out capture, with its real exit code and stderr, is recognised as logged out; the success capture is not.
- [ ] The committed fixtures hold no session id, account detail or local path, and the capture mode drops `credential_expires_at`.
- [ ] A test fails when the instruction that a pass enriches nothing unprompted is removed from either update skill or from the unattended rules, and another when the rule against extract, apply and drift in the hook's session is removed (each shown failing once on a temporary edit, stated in the done report). The unattended rules no longer ask the hook's session for a first-time graph build of an added concept.
- [ ] A test runs an update that installs a revised SKILL.md together with a sub-concept file, then finds the installed, stamped SKILL.md text in the concept's skill document in the graph store.
- [ ] With no graph store in the checkout, the desktop graph test file passes: store-dependent tests are reported as skipped and the rest run. With the store present, no test is skipped for that reason.
- [ ] The version is bumped in its three files, because skill text shipped in the plugin changes, and the bundle is regenerated.
- [ ] The full verification is green once, at the landing. The done report also states a run of the desktop package's own test script, outside turbo and with the graph store built, in which no test was skipped for a missing store (turbo can replay a cached pass made without the store).

## Touched surfaces

- packages/code-graph/src/scribe/claude-output.test.ts and new fixture files beside it
- packages/code-graph/src/scribe/claude-output.ts, update-run.ts (only if the captures show a mismatch)
- packages/code-graph/src/skills/plugin-surface.test.ts
- packages/code-graph/src/scribe/update-subconcepts.test.ts
- apps/desktop/test/graph.test.ts
- plugin/skills/update-concept-skills/references/unattended.md (one line)
- plugin/scripts/code-graph.cjs (generated), packages/code-graph/package.json, plugin/.claude-plugin/plugin.json, .claude-plugin/marketplace.json (version)
- .claude/epics/concept-skills-auto-update/captures/ (read only)
- packages/code-graph/scripts/e2e-update-run.mjs (the capture's field filter)

## Blocked by

None — can start immediately
