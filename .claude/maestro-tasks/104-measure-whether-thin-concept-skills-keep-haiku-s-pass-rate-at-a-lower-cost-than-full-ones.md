# Measure whether thin concept skills keep Haiku's pass rate at a lower cost than full ones

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

Context: the bench verdicts in docs/evals.md (042, 044, 051) suggest concept skills may help Haiku subagents, but 042 found that the cost of loading a skill sits in its text (cache-create tokens exceed the calls it saves). The proposed fix (option A, agreed with the user) is to keep each concept SKILL.md as a short map of at most about 3,000 tokens (chars / 4): what the concept is, the invariants and traps, and one line per sub-concept saying when to read `sub-concepts/<name>.md`, with the detail moved into those files and read only on demand. Before anything is built, this task measures whether that shape keeps Haiku's pass rate at a lower cost.

Bench changes (bench/ only, nothing in the maestro repo):
1. A strip variant that hides concept skills from skill loading but keeps the files on disk, so a task that edits a concept SKILL.md still finds it. 051 recorded this as missing: its noskills strip deleted the files the scribe tasks edit, which confounded the scribe group. The existing delete-strip stays for the old arms.
2. A `skills-thin` arm: hand-thinned copies of the maestro concept skills the chosen tasks load, built inside the bench workspace by applying the option-A rule (map of about 2,000 tokens or less in SKILL.md, detail moved verbatim into sub-concepts/*.md, nothing deleted). Store the thinned copies under bench/ so a rerun uses the same files. If none of those maestro skills is over 3,000 tokens, stop and report: there is nothing to measure.
3. Arms on Haiku 5.5: skills-full (today's skills), skills-thin, and skills-hidden (the new strip), on task-set cases with real headroom: 051's d2-scribe and t3-test and 042's s2/s3 questions are the starting candidates; the worker proposes the final set from what the cases cover.
4. Report per run: cost, cache-create and cache-read tokens, pass points, which skill and sub-concept files were loaded or read.

Pre-registration: write the question, the arms, the cases, the run count, the spend cap (about $4 in all) and a decision rule into a new ticket section of docs/evals.md before any paid run, in the style of 043/051 (the rule fixed before any result). The rule must say what counts as thin keeping the pass rate (for example no more than N points under full over the set) and what saving in cost or cache-create tokens counts as worth building. Ask the user to approve the rule before the paid run.

The paid run uses the user's login and is run by the user from a plain terminal (`node bench/run.mjs ...`), as in earlier tickets: give the exact preflight (--init-check) and paid commands and wait for the user to run them. Then record the results and a plain verdict against the rule (with confidence at the n used) in docs/evals.md. Tests: bench unit tests for the new strip (files kept, skills not listed in the init event) and for the thin arm's setup, in the existing bench/*.test.mjs style.

## Acceptance criteria

- [ ] A strip variant hides every `metadata.type: concept-skill` skill from the init event's skill list while the SKILL.md and sub-concepts files remain on disk; a bench unit test proves both halves, and the existing delete-strip and its tests are unchanged
- [ ] A skills-thin arm runs on hand-thinned copies, stored under bench/, of the maestro concept skills the chosen cases load; each thinned SKILL.md is at most 3,000 tokens (chars / 4) and its moved text is present verbatim in its sub-concepts files
- [ ] docs/evals.md has a new ticket section with the question, arms, cases, run count, spend cap and decision rule, committed before any paid run and approved by the user
- [ ] The validity checks reject a skills-hidden run that loads a concept skill through the Skill tool and a skills-thin run whose init event lists the full skills
- [ ] After the user's paid run, docs/evals.md records per case and arm cost, cache-create tokens and pass points, plus a plain verdict against the pre-registered rule with its confidence
- [ ] The bench test files pass (node --test on the changed bench/*.test.mjs)

## Touched surfaces

- bench/strip-concept-skills.mjs or a new sibling strip script
- bench/run.mjs, bench/lib.mjs (arms, validity checks, report columns)
- bench/maestro-setup.sh
- bench/cases.json or the set's case file
- bench/<new dir for thinned skill copies>
- bench/*.test.mjs
- bench/README.md
- docs/evals.md (new ticket section)

## Blocked by

None — can start immediately
