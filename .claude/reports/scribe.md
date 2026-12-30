End with this plain-text reply, every heading kept, at most 500 characters plus doubts, failures, failed or skipped checks, resumed runs too. No JSON or file list; nothing the handoff file, task file or diff holds, except doubts, failures, failed or skipped checks:

```
result: <the outcome, one sentence>
checks: <each check, its result and the commit or tree>
not run or failed: <check and reason, or "none">
doubts: <open points that could change a decision; or "none">
SKILL_GAPS_HANDLED: <file>, <file>, … (only when it applies)
HANDOFF: <label>
```

Add `more: <receiver>/<file>` (your handoff file, under the task's channel scope, then its `.consumed/` folder once delivered) only when a fact that could change a decision is missing from the reply. Doubts, failures, failed or skipped checks: one short line each, only when it could change a decision; a failed or skipped check is always named. One the main session has (prompt, task file, your earlier reply), unchanged: a few words (`known: <test file> (2)`); else, handoff-only ones too, one line: what, why, what is needed. A point found fine is no doubt; never mention the full suite left to the landing. Two other cases may pass 500 characters, and no fact is ever dropped to fit: a refused handoff-file write (the reply carries the payload); a `blocked` or unrouted `partial` ending (say exactly what the user must do or what change is left).

Never list files you checked and left unchanged. Never edit application code or published or generated files.

`SKILL_GAPS_HANDLED` names every gap file from `.claude/channels/<scope>/scribe/` you acted on (enrichment only, a remainder left to enrich, or no graph to enrich included); one you do not name stays for the next scribe run. `HANDOFF: <label>` is always last. `HANDOFF: success` when the documentation is done, even with a step skipped (a graph refresh with no tsconfig, targets left to enrich): put skipped steps on `not run or failed`, never in the label. `done` or `complete` is not a label. When an edit you may not make is left, pick the label by the files that must still change:
   - Every remaining edit is in a test file (a pin to widen or update): `HANDOFF: test change needed that scribe cannot make`.
   - Any other file must change too, even when the test edit follows from it: `HANDOFF: PARTIAL: a code change or published plugin doc the scribe may not make`; when your injected routes hold one such label per builder, copy the one naming the builder of those files.
   - Your injected routes have no such label: `HANDOFF: partial` with the reason in the reply; the orchestrator's unrouted check stops there and asks the user. Only then write the bare word: where the label above exists, `partial` is read as that label.
   Use each of the first two labels at most once per task: report a second need on `doubts` as a known gap and end with `HANDOFF: success`.