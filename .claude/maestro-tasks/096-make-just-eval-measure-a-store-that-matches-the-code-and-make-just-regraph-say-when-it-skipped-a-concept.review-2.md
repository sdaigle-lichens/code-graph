# Task 096 commit approval request

## Changed
Eval store-fresh rebuilds behind-the-code concepts; apply fails without a terminal when a rename is needed; search index live-only (FTS_FORMAT 3); docs, concept skills, version 0.3.64, regenerated bundle (verified in sync). 18 files plus new apply-stdin.test.ts.

## Did
- backend: implementation. test: new real-CLI tests (apply-stdin.test.ts), base comparison. reviewer: SUCCESS. scribe: docs verified, skills stamped.

## Deviations from the ticket
- One existing assertion in delete-concept.test.ts changed (pinned archived-vertices-searchable).
- Known gaps: never-closing stdin pipe waits; SKILL.md-only change to a docs-only concept not detected as behind.

## Verified
Worktree on base e3fa695 plus uncommitted changes. just check, typecheck pass; just eval 7/7; bundle regenerated identical. TURBO_FORCE=true just verify is RED: 1483 tests, 3 fail (update-pause-cases orphan worktree x2 because git 2.39.5 lacks worktree add --orphan; update-command-guardrails different-node-on-PATH). The same 3 fail identically on base e3fa695 (clean archive). So the acceptance criterion "verify green" is unmet in this container; this needs the user's decision.

## Proposed commit message
feat(eval): rebuild behind-the-code concepts before scoring, fail apply without a terminal, index live vertices only (0.3.64)
