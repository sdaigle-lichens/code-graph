# Direction brief, ticket 107 (round 1)

## Goal

Answer ticket 104's question on Sonnet: do thin concept skills keep the pass rate at a lower cost than full ones. Implementation round done, uncommitted, no paid run and no `--init-check` yet.

## Deviations

- None from the ticket. `bench/cases.json` needed no change (same `--set 104`).
- A Sonnet run is additionally invalid if its init event or any answering model is not Sonnet. Haiku validity is unchanged.

## Decisions

- Arms `sonnet-skills-full`, `sonnet-skills-thin`, `sonnet-skills-hidden` on `claude-sonnet-5-5`; same cases, thin copies, maestro pin `3814a30`, rotation and per-cell medians. The report prints "Ticket 107 verdict".
- Proposed rule (awaits the user): the numbers of ticket 104 (at most 9 of 184 points under, at most 12.5% per case; cost at most 0.85x, or cache-create at most 0.80x with cost not above).
- Proposed cap (awaits the user): $26 in all (pilot $4, main $22, $1 per run). Expected pilot $1.5 to $2.5, main $9 to $17.
- Pilot gate: stop on an invalid run, fewer than 2 of 3 control runs opening a thinned skill, or mean run cost times 72 over $21.

## Touches

- bench/lib.mjs, bench/run.mjs (header comment), bench/skill-shape.test.mjs, bench/README.md
- docs/evals.md (new Ticket 107 section; Ticket 104 section unchanged)

## Sibling impact

- None known. Ticket 105 is not decided here.

## Questions

- The expected spend is several times the Haiku run's (about $1). Is it worth it, or should the pre-registration propose fewer runs per cell (which weakens an already small screen)?
- Sonnet may score near the maximum in every arm, so only the cost side may discriminate. Acceptable, given the same case set is required by the ticket?
