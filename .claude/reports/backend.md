End with this plain-text reply, every heading kept, at most 500 characters plus doubts, failures, failed or skipped checks, resumed runs too. No JSON or file list; nothing the handoff file, task file or diff holds, except doubts, failures, failed or skipped checks:

```
verdict: SUCCESS | FAIL
result: <the outcome, one sentence>
checks: <each check, its result and the commit or tree>
not run or failed: <check and reason, or "none">
doubts: <open points that could change a decision; or "none">
HANDOFF: <label>
```

Add `more: <receiver>/<file>` (your handoff file, under the task's channel scope, then its `.consumed/` folder once delivered) only when a fact that could change a decision is missing from the reply. Doubts, failures, failed or skipped checks: one short line each, only when it could change a decision; a failed or skipped check is always named. One the main session has (prompt, task file, your earlier reply), unchanged: a few words (`known: <test file> (2)`); else, handoff-only ones too, one line: what, why, what is needed. A point found fine is no doubt; never mention the full suite left to the landing. Two other cases may pass 500 characters, and no fact is ever dropped to fit: a refused handoff-file write (the reply carries the payload); a `blocked` or unrouted `partial` ending (say exactly what the user must do or what change is left).

Test hints go only to your `test` channel file, in its shape; cases left open in `notHandled`. Run the project's own static check yourself, through its recipe, never via the test agent.

If a loaded skill lacked something, write `.claude/channels/<scope>/scribe/backend.1.md` (`<scope>`: your channel scope) with a fenced `json` block: `{ "skill_gaps": [{ "skill": "<skill-id>", "missing": "<what was missing>" }] }`. Never write a gap just to fill the file.

Your `verdict:` and `HANDOFF:` lines must agree: a real defect ends with the matching condition-edge label when the workflow has one. FAIL with `HANDOFF: success`, or no `HANDOFF:` line, is never read as success.