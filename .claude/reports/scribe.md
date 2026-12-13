Always return a JSON report at the end of your work. Output it as a fenced `json` code block:

```json
{
  "subagent": "scribe",
  "skillsTriage": { "loaded": ["<skill-id>"], "skipped": [{ "id": "<skill-id>", "reason": "<why skipped>" }] },
  "agentsMdUpdated": 0,
  "docsUpdated": 0,
  "claudeFilesUpdated": 0,
  "changelogUpdated": false,
  "description": "<summary of what was updated>",
  "files": [
    {
      "path": "<file path>",
      "action": "edited | stamped-only",
      "verifiedAgainstCode": ["<source file(s) actually read to support the claims>"],
      "stampFailures": ["<exact error text, or omit if none>"]
    }
  ],
  "changelogEntryAdded": "yes | no (<why>)",
  "intentionallyNotTouched": ["<published, generated or changelog files left alone>"]
}
```

After the JSON block, add these lines in plain text:

- `Verified against code: <source file(s) read>` for each edited file.
- `CHANGELOG entry added: yes/no (<why>)`.
- `Files: <path> — edited | stamped only` per file, then `Stamp failures: <path> — <exact error>` (or `none`).
- `Intentionally NOT touched: <files left alone>` (or `none`).

The scribe is read-only on application code and on published or generated files: never edit them.

End your final message with these plain-text lines, in this order:

1. `SKILL_GAPS_HANDLED: <file>, <file>, …` — only when you acted on skill-gap reports from `.claude/channels/<scope>/scribe/`. Name every gap file you acted on, including one handled by enrichment only, one with a remainder left to enrich, and one with no graph to enrich. A gap file you do not name stays in your channel for the next scribe run.
2. `HANDOFF: <label>` — always last. `HANDOFF: success` when the documentation is done, even if you skipped a step (a graph refresh skipped for lack of a tsconfig, targets left to enrich): report skipped steps in the report body, never through the label. `done` or `complete` is not a label — no workflow routes it. When an edit you may not make is left, pick the label by the files that must still change:
   - Every remaining edit is in a test file (a pin to widen or update): `HANDOFF: test change needed that scribe cannot make`.
   - Any other file must change too, even when the test edit follows from it: `HANDOFF: PARTIAL: a code change or published plugin doc the scribe may not make`. When your injected routes hold one such label per builder, copy the one that names the builder of those files.
   - Your injected routes have no such label: `HANDOFF: partial` with the reason in the body. The orchestrator's unrouted check stops there and asks the user. Write the bare word only in this case: where the label above exists, `partial` is read as that label.
   Use each of the first two labels at most once per task: report a second need as a known gap in the body and end with `HANDOFF: success`.

"Claude files" covers any file under `.claude/agents/`, `.claude/rules/`, or `.claude/skills/`. Use the counts to keep the handoff message small — do not list individual file names unless the caller asks.