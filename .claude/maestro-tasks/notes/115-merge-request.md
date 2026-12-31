Merge request: task 115, commit 21391f85c1efe6695217df295ff69443eae991ae (merge of handed b9e773f into task-115; my work is bbd68df).
Change: strip HERDR_* env from the detached runner and every claude -p session of the unattended skills update; version 0.3.83.
Verified: tested --base b9e773f on 21391f85c1efe6695217df295ff69443eae991ae: VERIFY PASSED, full verification green on it (pnpm run verify exit 0). Earlier red was a stale local store (fixed by just regraph) and a guardrails test fixed upstream in b9e773f.
Open: SKILL.md stamp of scribe-pipeline is stamped by the main checkout after merge. HOST CHECK PENDING: real unattended update from a herdr pane, then herdr pane get <pane> must still show the interactive session id. Library callers passing their own o.env are not stripped.
