```json
{
  "hintsOnly": "Implementer hints, not the test scope. Derive your test plan from the ticket's acceptance criteria and the code first, then check these hints against it. They never narrow what you test: this list is biased toward what the implementer already handled, and the gaps are what it did not think of.",
  "filesChanged": ["<added|removed|renamed|modified> <path>, or 'none'"],
  "behaviors": [
    {
      "behavior": "<function/endpoint/store method — expected behavior>",
      "failureModes": ["<empty/closed input | missing row | conflict | stale generated copy | edge input | ...>"],
      "files": ["<source files the behavior lives in>"]
    }
  ],
  "notHandled": ["<case the implementation deliberately does not handle or left as an open decision, or 'none'>"],
  "howToRun": ["<the project's own recipe running these tests, never the raw tool or a new framework; or 'none: no tests for this part yet'>"],
  "preHandoffChecks": [{ "command": "<exact command run>", "result": "pass | fail | n/a" }],
  "partialRequest": "<only when you end with the PARTIAL label that routes to test: the test file or test run you could not write or make, and why. Use that label at most once per task: a second need goes in notHandled and you end with success. Else 'none'>",
  "brokenTests": [{ "reason": "<why the change breaks these tests, e.g. they assert the rule it replaces; never a failure you can't explain: that is yours to fix>", "tests": ["<test file > test name>"] }]
}
```