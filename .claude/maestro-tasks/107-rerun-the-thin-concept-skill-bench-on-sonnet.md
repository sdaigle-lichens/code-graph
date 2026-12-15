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

## Manager direction

**Latest user decision (2026-12-14, made in the worker session and confirmed to the manager). It replaces everything below
where they conflict.**

- The paid run's control is `sonnet-skills-full`: full skills, loaded as they are today. It is compared with short (thin)
  documents served over MCP, whose tool description lists the concept names only. Each cell gets 6 runs. (Corrected from
  "both served over MCP", which was the manager's misreading. Worker 107 reports that the user approved this amended rule in
  its session.)
- The cap is $10 of new spend. $2.20 was already spent on the first pilot.
- Thin-as-skills and full-text MCP against full skills are dropped from the paid run. The ticket's original question (thin skills
  against full skills on Sonnet) stays unanswered, and that is accepted.
- The amended rule is approved by the user before any further paid run.
- The bench-only MCP server, the MCP-call count and its validity checks, the `--init-check` on a question case and an edit case,
  and the CLAUDE.md out-of-scope line still apply, as far as they fit this design.

Earlier direction (superseded where it conflicts): user decisions of 2026-12-14, which replaced "$14, MCP separate".

- **One paid Sonnet run with three arms:** `sonnet-skills-full`, `sonnet-skills-thin` and a new `sonnet-skills-mcp`. They run in
  the same invocation, rotated and paired, with per-cell medians. `sonnet-skills-hidden` may stay in the code, but it is not part
  of the paid run. The pilot runs each arm once.
- **Cap:** about $20 in total (about $2 pilot, $18 main). It is pre-registered in docs/evals.md and approved by the user before the
  first paid run, together with the rule.
- **The MCP arm, bench-only.** Nothing goes in `packages/` or `plugin/`, so there is no version bump and no bundle.
  - A small stdio MCP server under `bench/`, with no new npm dependency. It serves only the pinned maestro concept skills, in
    their **full** text, not the thin one, so the only difference from `sonnet-skills-full` is how the text is delivered. Tools:
    list the concepts, read one concept's SKILL.md, read one sub-concept file.
  - The concept skills are hidden as `skills-hidden` hides them (files kept, not loadable). The server's tool description
    carries the concept list with names and descriptions, so the session sees up front what the skill listing would show. Record
    this choice in the pre-registration.
  - The arm allows the server's tools under both permission setups, question cases and edit cases. A run is invalid when its init
    event lacks the `mcp__<server>__*` tools, lists a concept skill, or reports a model other than Sonnet.
  - `--init-check` for the new arm runs on a question case (`s2`) and on an edit case (`d2`). Both init events must list the
    server's tools.
  - The report counts MCP tool calls per run and the direct reads of skill files in the MCP arm. The rule leaves out, or counts
    as inconclusive, a case where fewer than half of the MCP arm's valid runs call a server tool.
  - Unit tests cover the server's replies (handshake, list and read), the MCP config arguments and the arm's validity checks.
- **Verdicts:** thin vs full (the original question) and MCP vs full. Both are cost-led with a pass-rate floor against full,
  because on Haiku the hidden arm scored as well as full on these cases.
- Update CLAUDE.md's "Out of scope unless asked" line to say a bench-only MCP measurement server exists (user request,
  2026-12-14). The manager updates the epic.
- The new `bench/` server file and its test add to the touched surfaces.

## Blocked by

- `104-measure-whether-thin-concept-skills-keep-haiku-s-pass-rate-at-a-lower-cost-than-full-ones.md`
