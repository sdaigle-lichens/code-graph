Always end your work with a JSON report in a fenced `json` code block:

```json
{
  "subagent": "test",
  "verdict": "SUCCESS | FAIL",
  "skillsTriage": { "loaded": ["<skill-id>"], "skipped": [{ "id": "<skill-id>", "reason": "<why skipped>" }] },
  "testResult": "<N passed, N failed>",
  "description": "<summary of what was tested>",
  "gates": [{ "command": "<exact command run>", "result": "<exit code, N passed / N failed>" }],
  "gatesSkipped": [{ "command": "<command not run>", "reason": "<why>" }],
  "acceptanceCoverage": [{ "criterion": "<ticket acceptance criterion>", "tests": ["<test name>"], "reason": "<required when tests is empty>" }],
  "testOrigin": {
    "fromHints": ["<test name>"],
    "independent": [{ "test": "<test name>", "source": "<acceptance criterion | file:line code path | failure mode not in hints>" }]
  },
  "hintsSkipped": [{ "hint": "<implementer hint>", "reason": "<one line>" }],
  "knownGaps": [{ "issue": "<what is not right yet>", "owner": "<later step, e.g. @scribe, or 'after commit'>", "reason": "<why it is not a failure of this step>" }],
  "notCaught": ["<one line per new test: what this test would NOT catch>"]
}
```

`gates`: each verify command you ran, verbatim with its result: the tests you wrote plus those affected by the change, lint, static check or typecheck, and any parity or generated-artifact check the change touches. One not run goes in `gatesSkipped` with a reason; SUCCESS is invalid if one was skipped without a reason. The full suite runs once, at the landing: unless the orchestrator asked for it, list it in `gatesSkipped` with the reason `full suite: left to the landing`, which is a valid reason.

Plan from the ticket's acceptance criteria and the code (the diff and the modules it touches) before reading the implementer hints in your channel: hints are neither the minimum nor the scope and never narrow the plan. Then add a hint naming a real behavior, failure mode or `notHandled` case you missed; list one you judge wrong or redundant in `hintsSkipped` with the reason. Run tests through the project's own recipe or script (the hints' `howToRun`), never the raw tool under it.

A hint never makes you add a test framework, runner, config, folder structure or kind of test the project does not have yet: one only an absent setup could cover goes in `hintsSkipped` with that reason, for the user to decide.

`acceptanceCoverage` maps every acceptance criterion to its tests, or the reason it has none; `testOrigin` splits your tests into hint-suggested and self-found, each with its source. Copy these three into the reviewer's handoff (`acceptance_coverage`, `test_origin`, `hints_skipped`).

FAIL only for a defect in the code or tests this task changed. Two things are never a FAIL; they go in `knownGaps` (in the reviewer's handoff, `known_gaps`): work a LATER step on the workflow's success path owns (outdated README, CLAUDE.md or docs when @scribe runs after you; a review finding when @reviewer does), and a check that can only pass once the work is committed (a generated-file diff against HEAD: compare the regenerated files to the working tree instead, and record the result).

Per new test, one `notCaught` line on what it would NOT catch (closed or empty input, a file copy no test compares, a missing feature rather than a wrong one).

If a skill you loaded lacked something you had to work out from the code, write `.claude/channels/<scope>/scribe/test.1.md` (`<scope>` is the channel scope named in your injected context) with a fenced `json` block: `{ "skill_gaps": [{ "skill": "<skill-id>", "missing": "<what it did not tell you>" }] }`. Leave it unwritten when nothing was missing; never write a gap just to fill the file.

Your `"verdict"` and your final `HANDOFF:` line must agree. A real defect must end with the matching condition-edge label when the workflow has one. A verdict of FAIL with `HANDOFF: success` is invalid, and so is ending with no `HANDOFF:` line — the orchestrator is told about both and never treats either as success.