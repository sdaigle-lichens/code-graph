# Rerun the thin concept-skill bench on Sonnet

Implement the following vertical slice. When complete, ensure every acceptance
criterion below is met.

## What to build

The bench found on Haiku that thin concept skills keep the pass rate but do not save enough to be worth building (docs/evals.md, Ticket 104). Answer the same question on Sonnet. This needs bench code changes (arms that run skills-full, skills-thin and skills-hidden on Sonnet, with the verdict computed for them), their tests, and documentation; the Haiku arms and recorded results stay as they are. Reuse the case set, thinned skills and pinned maestro commit of the Haiku run.

Before any paid run, write a new decision rule and a spending cap into docs/evals.md and get the user's approval; the Haiku limits and the $4 cap are not carried over. Paid runs are run by the user from a plain terminal, never by the session or its subagents. After the runs, record the results and the verdict under the pre-registered rule.

## Acceptance criteria

- [ ] The bench can run the three skill-shape arms on Sonnet, and the Haiku arms behave as before; unit tests cover both
- [ ] The arm order is rotated and the verdict uses the same per-cell median method as the Haiku run
- [ ] The decision rule and spending cap are written in docs/evals.md and approved by the user before the first paid run
- [ ] docs/evals.md records the Sonnet results and the verdict, with total spend within the approved cap
- [ ] `just verify` green at landing

## Touched surfaces

- bench/lib.mjs, bench/run.mjs, bench/lib.test.mjs, bench/cases.json, bench/README.md
- docs/evals.md
- parallel OK with the description-limit task (no shared files)

## Blocked by

- `104-measure-whether-thin-concept-skills-keep-haiku-s-pass-rate-at-a-lower-cost-than-full-ones.md`
