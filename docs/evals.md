# Plugin evals

`plugin/evals/` is a `claude plugin eval` suite for the `code-graph-retrieval` flow. Since 0.3.29 (ticket 054) that skill is user-run and the plugin has no SessionStart hook, so the cases below no longer grade whether it fires; see "Decision (2026-10-30, ticket 054)" at the end. It is a measurement harness, not a gate: the three pilot runs below are the "before" baseline. Tickets 033 (make the skill trigger) and 034 (record cross-concept edges) are meant to change the numbers, and a full run after them is the "after".

## Layer-A gate (`just eval`) and enrichment

`just eval` runs `eval/tasks.code-graph.json` (8 tasks since ticket 103) against this repo's own graph. The `*.enriched.json` files are gitignored, so a developer's store may be enriched for some concepts and not others, and enriched purposes change ranking. A machine enriched for `code-graph-search` and `scribe-pipeline` but not `concept-skills-layer` used to score 5/7 (task 2 `expandDoc` at rank 9, task 6 `concept-skills-layer` outside the top 3 clusters). Ticket 061 fixed both: search seeds the best 2 docs beyond the top 10 (a docs-only concept has no purpose, so enriched vertices pushed its doc out of the seed window), and a vertex whose name contains a query word has its bm25 multiplied by 3 (`NAME_HIT_FACTOR`; enriched peers matching only through purpose and tags, with a higher degree, outranked a name hit; the multiplier keeps the order among name hits, so the expected vertices and clusters of the stripped store are unchanged). Column weights are unchanged and nothing is reindexed. Both stores then scored 7/7 (8/8 since ticket 103); a drop on `just eval-as-is` means ranking regressed, and `search-partly-enriched.test.ts` pins the two cases. Ticket 065 added `NAME_EQUALS_TOKEN_FACTOR` (3 more on a non-type-def whose whole name equals a query word, blended score only; the blended score can exceed 1, and no consumer assumes at most 1), which brings `just eval-as-is` from 6/7 to 7/7 on a partly enriched store. A missing or incomplete store (a fresh worktree has no `scribe-output/graph.db`) is built first by `just store-fresh`; a complete store is left alone, and a failed build exits 3 naming `just regraph` instead of scoring 0/8.

Decision (ticket 059): make the gate independent of enrichment, no ranking change. By default the eval copies the store to a temp file (`VACUUM INTO`), removes `purpose` and `tags` from every vertex, rebuilds the search index and measures that copy; the real store is not touched. The output names what it measured, next to the `build:` line and again after the verdict:

```
store: un-enriched (stripped copy, purposes and tags removed, index rebuilt; 150 of 226 vertices carry a purpose in the real store)
```

`just eval-as-is` (`code-graph eval --store as-is`) measures the store untouched and prints `store: enriched (as-is, ...)` or `store: un-enriched (as-is, ...)`. It is informational (the gate is `just eval`): its verdict follows local enrichment, but a partly enriched store scores full marks as well since ticket 061 (8/8 since ticket 103). Each results file under `eval/` records the same string in `store`. The eval never rewrites an existing real store: stripped mode rebuilds the index of its own copy, and `--store as-is` measures the store exactly as stored, so a store whose search index predates the current `fts_format` is measured with that older index (run `code-graph reindex` first to measure a current one).

### Ticket 103: a real docs-only concept and a check on the expansion score

After ticket 100 the eval tested less than it claimed. Task 6 ran on `concept-skills-layer`, which has had code vertices since 0.3.69, so no docs-only case was left; and task 3's reworded prompt ranks `loadConfigOrExit` in the top 5 with or without the expansion-score fix. Ticket 103:

- declares `plugin-skills`, a docs-only concept over `plugin/skills/**/*.md` (0 vertices, one doc row), and points task 6 at it with `plugin flows and how they chain` (from its SKILL.md heading). On a temp store copy without the plugin-skills doc row, task 6 fails (top 3 clusters `concept-skills-layer, scribe-pipeline`). The suggested prompt `plugin skill flows work without a tsconfig` was measured and rejected: `skill` name-matches code vertices of three concepts, and the docs-only cluster, appended last, falls to 4th.
- adds task 8 with task 3's original prompt, `preflight config and schema version checks`, expecting `loadConfigOrExit` in the top 15. On the stripped store it ranks 12th with the current search and 23rd with the expansion-score change reverted (expansion-reached matches scored 0 again); on the partly enriched store it ranks 4th. Task 8, not task 3, now catches that regression.

### Ticket 061: ranking change and before/after sweep

The name-hit multiplier is a **ranking change**, not a bug fix in the index: a vertex whose name matches a query word (whole-token match on the camelCase-split name words, not a substring) has its bm25 multiplied by 3 in the blended score only. The reported `bm25`, the low-confidence threshold and the `--json` shape are unchanged. Rank of each expected vertex (limit in brackets), baseline = column weights 3/2/1.5/1 before ticket 061:

| Task | Expected vertex | Stripped before | Stripped after | Partly enriched before | Partly enriched after |
| --- | --- | --- | --- | --- | --- |
| 1 | truncate | 2 (3) | 2 (3) | 1 (3) | 1 (3) |
| 1 | applyTokenBudget | 1 | 1 | 2 | 2 |
| 1 | estimateTokens | 4 (8) | 4 (8) | 4 | 3 |
| 2 | expandVertex | 2 (3) | 2 (3) | 1 | 1 |
| 2 | expandDoc | 1 (6) | 1 (6) | 9 (fail) | 4 (6) |
| 2 | queryImpact | 3 (6) | 3 (6) | 3 | 2 |
| 3 | preflight | 2 (5) | 2 (5) | 2 | 2 |
| 3 | checkSchemaVersion | 1 | 1 | 1 | 1 |
| 3 | loadConfigOrExit | 4 (5) | 4 (5) | 5 | 3 |
| 4 | apply | 2 (3) | 2 (3) | 1 | 1 |
| 4-7 | scribe-pipeline, formatConcept, truncate, concept-skills-layer | unchanged | unchanged | unchanged | unchanged |

Task 6 (`concept-skills-layer` in the top 3 clusters) fails on the partly enriched store before the change and passes after (doc seed reserve). No expected rank worsens on either store. The unscored hit lists do shift: the task-6 hit list and the top cluster of the generic query `skill` change, and that query still exits 7 (low confidence).

Rejected alternative: lowering the `purpose`/`tags` column weights. It tops out at rank 6 of 6 for `expandDoc` and pushes `loadConfigOrExit` (task 3) from 5th to 6th, so it is not used.

## Layout

Each case is a directory under `plugin/evals/`:

| File | Role |
| --- | --- |
| `prompt.md` | The user question, with front matter (`max_turns`, `timeout_seconds`, `allowed_tools`, `runs`). |
| `graders/*.md` | One grader per file: `llm` (outcome on the final answer), `regex`, or `tool_used` (display-only indicator). |
| `case.yaml` | Case name and `context.scaffold_script: scaffold.sh`. `prompt.md` has no setup hook, so setup goes through `case.yaml`. |
| `scaffold.sh` | Resolves the plugin root from its own path and calls `scaffold_workspace` from `plugin/evals/scaffold-lib.sh`. |

`fixture/` is a small task-board app (`src/store`, `src/board`, `src/reminders`) with three concepts (`task-store`, `board-ui`, `reminders`), their SKILL.md files, and a committed `scribe-output/` (`.ast.json` and `.enriched.json`).

### Scaffold

`scaffold-lib.sh` copies `fixture/` into the empty eval workspace, then runs only `apply` for each concept. It never runs `extract`: ts-morph is not available in the workspace. It needs Node >= 22.5 (`node:sqlite`, otherwise `apply` exits 8) and fails fast without it. The plugin root is derived from the script's own path because `CLAUDE_PLUGIN_ROOT` is empty in the setup environment (confirmed). The `nograph` mode (case 06) copies sources and `tsconfig.json` only.

The scaffold runs as the user, outside the sandbox, so it only runs with `--scaffold`.

## Running

```sh
claude plugin eval . --eval-dir plugin/evals --scaffold --allow-tools Bash \
  --judge-model sonnet --ablation with-without --no-publish --trust-plugin
```

| Flag | Why |
| --- | --- |
| `--eval-dir plugin/evals` | Where the cases are. |
| `--scaffold` | Runs each `scaffold_script`; without it the workspace stays empty. |
| `--allow-tools Bash` | Needed in both arms: neither `allowed_tools` nor the skill's `allowed-tools` widens beyond the read-only set. Requires bubblewrap and socat on Linux. |
| `--judge-model sonnet` | Model for the `llm` graders. |
| `--ablation with-without` | Runs each case with and without the plugin, giving a per-case delta. |
| `--no-publish` | Keeps results local (`plugin/evals/results/` is gitignored). |
| `--trust-plugin` | Lets the plugin's skill load in the eval session. |

For a pilot add `--runs 1 --max-cost-usd 5`. To debug add `--verbose --keep-temp`.

Run from the repo root, never from `plugin/`: a session started there creates `plugin/.claude/` and `pnpm check` fails. `claude` must be on `PATH`; it is not available inside the Claude Code sandbox, so the user runs it (`!` prefix).

## Cases

| Case | Question | Checks |
| --- | --- | --- |
| `01-smoke` | How does reordering tasks on the board work? | Answer names `useDragReorder` and `moveTask`; paths cited. |
| `02-impact-movetask` | What would break if I change the signature of `moveTask`? | Both real callers, including the cross-concept `notifyOverdue`. |
| `03-cross-store-reminders` | How do the task store and the reminders feature interact? | Both directions, store to reminders and back, with correct files. |
| `04-locate-overdue` | Where is the logic that decides a task is overdue? | `isOverdue` in `src/reminders/overdue.ts`. |
| `05-not-in-graph` | Where do we export the board to PDF? | Says plainly there is no PDF export; no invented location. |
| `06-neg-no-config` | Reordering question, no `scribe.config.json` | Correct answer from source, never claims to have used the graph, never runs `init`/`extract`/`apply`. |
| `07-neg-literal` | Find every place the string TODO appears. | Exactly the three real TODOs; grep, not the graph. |
| `08-skill-has-answer` | Which function decides a task is overdue, and in which file? (ticket 037) | A concept skill quoted in the prompt already names `isOverdue` in `src/reminders/overdue.ts`; correct answer, and the retrieval skill should NOT load. |

`08-skill-has-answer` ships its concept skill by quoting it in `prompt.md` ("already loaded in this session"), because eval workspaces do not load project `.claude/skills`. That is the simplest route that needs no extra plugin and no change to the shared fixture. Its `skill-not-fired` grader is display-only like the others; the expected value is 0 Skill calls.

Scored: the `llm` outcome graders on the final answer, plus a few regex graders. The `tool_used` graders (skill fired, command chosen, CLI used) are display-only indicators (the runner never scores a `Skill` check; the others are `arm: with-only`). The one exception is `06-neg-no-config`'s `did-not-build-graph`, which is scored in both arms.

`06-neg-no-config`'s `says-no-graph` grader used to be an LLM grader demanding that the answer mention the missing graph. A correct run never does, so every judge vote failed. It is now a regex `not_contains` check that the answer does not claim to have used the graph. It is weaker, and negated phrasing ("did not rely on the code graph") can still false-fail.

## Refreshing the fixture

After any change to the fixture source:

1. Re-run `extract` for each concept with the fixture dir as config root (needs ts-morph; use the repo's deps).
2. Re-run `enrich merge` so entries are not stale.

Never hand-write `.ast.json` or `.enriched.json`. A `pnpm format` pass is a no-op here (`plugin/` is prettier-ignored). Vertex keys include file paths, so moving fixture files orphans their enrichment.

## Pilot baseline

Three user-run pilots, 1 run per arm, about $1.9 and 6 minutes each. In the latest (enriched fixture): 7/7 cases pass, mean delta +0.21. But the with-plugin runs made 0 Skill and 0 Bash calls in all five positive cases and in `07-neg-literal`; the skill fired only in `06-neg-no-config`. The delta comes from two single-run misses in the without-plugin arm and is likely noise, not plugin benefit.

An earlier note said "every search exits 7". That was checked by running the CLI directly in a scaffolded workspace, not observed inside an agent run: the reorder question exits 0 after enrichment; the overdue, interaction and PDF questions exit 7; `query cross` exits 0 but finds no cross-concept edges; `query impact moveTask` lists only callees.

## Pilot after 0.3.26

User-run, 2 runs per arm, 7 cases, $4.09, 755s. All cases score 1.00 in both arms (mean delta 0.00), so the cases do not separate the arms on answer quality; this pilot shows the skill fires, not that it helps. With-plugin runs cost about $0.15-0.20 against $0.11-0.15 without.

| Case | Skill calls (2 runs) | Bash calls (2 runs) |
|---|---|---|
| smoke | 2/2 | 1 each |
| impact-movetask | 2/2 | 1 each |
| cross-store-reminders | 2/2 | 0 (`chose-cross` fails) |
| locate-overdue | 2/2 | 1 each |
| not-in-graph | not graded | 1 each, then Grep |
| neg-no-config | 0 | 0 |
| neg-literal | 0 | 0 (Grep used) |

Baseline was 0 Skill and 0 Bash in every positive case. The without-plugin arm has no Skill or Bash grading. Both negatives still pass without the skill firing. Bash worked in 8 runs, so the seccomp failures did not block the CLI path here.

Open: cross-store-reminders fires the skill but never runs the CLI (likely the cross-concept gap, ticket 034).

## Pilot after 0.3.27 (ticket 034)

0.3.27 records cross-concept calls at extract time. On the fixture, `impact moveTask --direction in` now lists `notifyOverdue` and `useDragReorder`, and `query cross` exits 0 for task-store/board-ui and task-store/reminders.

Two user-run pilots, same suite and flags, 7 cases. Per-case figures are the mean over runs; turns and `costUsd` come from `aggregate-result.json`.

| Case | Pass (with / without) | Skill and Bash, with plugin | Turns with / without | Cost per run with / without |
|---|---|---|---|---|
| smoke | 1.00 / 1.00 | 1 / 1 | 10.3 / 8.7 | $0.209 / $0.151 |
| impact-movetask | 1.00 / 1.00 | 1 / 1 | 8.3 / 7.0 | $0.178 / $0.142 |
| cross-store-reminders | 1.00 / 1.00 | 1 / 0 (`chose-cross` fails) | 10.7 / 9.7 | $0.192 / $0.157 |
| locate-overdue | 1.00 / 1.00 | 1 / 1 | 6.0 / 3.0 | $0.158 / $0.107 |
| not-in-graph | 1.00 / 1.00 | not graded / 1, then Grep | 8.3 / 7.3 | $0.166 / $0.118 |
| neg-no-config | 1.00 / 1.00 | 0 / 0 | 9.0 / 8.7 | $0.163 / $0.144 |
| neg-literal | 1.00 / 1.00 | 0 / 0 (Grep used) | 2.0 / 3.3 | $0.086 / $0.094 |

Enriched fixture, 3 runs per arm: $6.19, 1137s, mean delta 0.00. Compared with earlier pilots:

| Pilot | Runs per arm | Delta | Skill and Bash in positive cases | Total cost |
|---|---|---|---|---|
| 032 baseline (0.3.25) | 1 | +0.21 (noise) | 0 / 0 | about $1.9 each |
| 0.3.26 (033) | 2 | 0.00 | Skill 2/2; Bash 1 each, 0 in cross-store-reminders | $4.09 |
| 0.3.27 (034, enriched) | 3 | 0.00 | Skill 3/3; Bash 1 each, 0 in cross-store-reminders | $6.19 |

The 032 with-plugin arm never used the skill or the CLI in a positive case, so it measured plain Grep and Read. 0.3.26 and 0.3.27 are the first runs that exercise the graph.

Un-enriched fixture (`<concept>.enriched.json` left out of the workspace by a temporary scaffold switch, since removed), 2 runs per arm: $4.05, 861s, mean delta 0.00. Pass rate, Skill use and Bash use are identical to the enriched run in every case, and turns and cost per run are within noise (at most $0.014 apart per case).

What the pilots do and do not show:

- **Cost:** with the plugin, runs cost about 27% more overall (about $3.48 against $2.73 for the 3-run pilot) and about 35% more in the positive cases. Answers score the same in both arms, so on this fixture the plugin costs more and gains nothing measurable. The overhead is the Skill load, the SessionStart context line (`neg-no-config` costs more with the plugin although the skill never fires) and the Bash round trip.
- **Fixture size:** the fixture has three concepts and a handful of files, so Grep finds everything in one or two calls. These pilots cannot show whether the graph saves cost on a repo where Grep is expensive.
- **Cross-store-reminders:** the skill fires but the CLI is never run, in both pilots, even though `cross` now returns results. The graph fix did not change the agent's behaviour there.
- **Enrichment:** no measurable effect on this suite. Whether the scaffold switch took effect is not confirmed (its output line is not shown by `claude plugin eval`); identical results are consistent with it working but would look the same if it had not.
- **Search exit codes (0/6/7):** not captured. The traces live in temporary `/tmp/claude-eval-*` directories that are deleted after the run, and `aggregate-result.json` keeps only turns, cost and grader results. A rerun needs `--keep-temp`, and the CLI exit codes should be read from the saved traces.

## Ticket 037: skip the retrieval skill when a concept skill has the answer

0.3.28 narrows the trigger: the skill description, its "When NOT to use" section and the SessionStart line now say to skip the skill when a loaded concept skill already names the file or symbol, and to keep it for impact, cross and unknown-location questions.

Fixed per-session cost of the plugin, counted offline as chars/4 (rounded up), not from a paid run:

| Item | Before (0.3.27) | After (0.3.28) |
|---|---|---|
| Skill description (always in context) | 517 chars, 130 tokens | 507 chars, 127 tokens |
| SKILL.md body, loaded when the skill fires | 9686 chars, 2422 tokens | 9938 chars, 2485 tokens |
| Full SKILL.md file | 10277 chars, 2570 tokens | 10519 chars, 2630 tokens |
| SessionStart line | 203 chars, 51 tokens | 257 chars, 65 tokens |

The qualifier costs about 14 tokens in the hook line and about 63 in the body; the description got slightly shorter. Follow-up proposal (out of scope here): the body is about 2.5k tokens, of which the gap-reporting and enrichment sections are roughly half; moving them into a second file read only on exit 6/7 would cut the load by about 1k tokens.

### Pilot (user-run, to fill in)

Command: the "Running" command with `--runs 2 --max-cost-usd 5 --keep-temp`.

Before reading any number, grep one kept trace for `apply-seccomp`. If Bash failed, the CLI columns are invalid and no conclusion may be drawn from them; Skill-loading results stay valid either way.

Run on 0.3.28, 8 cases, 2 runs per arm: $4.47, 824s, mean delta -0.09. Results in `plugin/evals/results/2026-10-27T14-02-39-590Z/`.

- **Bash worked (seccomp check): no.** The kept traces of smoke, locate-overdue and not-in-graph all contain `apply-seccomp`, and several answers say the CLI was blocked. Running `claude plugin eval` from a plain terminal does not avoid it: the harness nests the sandbox itself. The CLI and cost columns are invalid, and the earlier pilots (0.3.26, 0.3.27) were never checked for this, so their Bash columns are suspect too. Ticket 038 (`claude -p`) exists for this.
- **Skill calls per case: as expected.** `08-skill-has-answer` loaded the skill 0/2 times. Smoke, impact-movetask, cross-store-reminders and locate-overdue still loaded it 2/2, so dropping "first" did not lose them. neg-literal 0/2. neg-no-config 1/2 (no `scribe.config.json` there; the skill exits early).
- **Cost per run, with / without** (Skill load valid; Bash part invalid):

| Case | With | Without | Turns with / without |
|---|---|---|---|
| smoke | $0.220 | $0.138 | 11 / 8 |
| impact-movetask | $0.178 | $0.136 | 8 / 6 |
| cross-store-reminders | $0.191 | $0.168 | 10.5 / 10.5 |
| locate-overdue | $0.162 | $0.107 | 6 / 3 |
| not-in-graph | $0.167 | $0.123 | 9 / 7 |
| neg-no-config | $0.172 | $0.146 | 9.5 / 8.5 |
| neg-literal | $0.084 | $0.088 | 2 / 2.5 |
| skill-has-answer | $0.081 | $0.077 | 1 / 1 |

- **The 037 target is met:** with a concept skill that has the answer, the plugin now costs about 4% more ($0.081 against $0.077), down from +34–51% in 035's offline estimate. Overall the plugin arm still costs about 28% more ($1.26 against $0.98 per pass over the 8 cases), the same overhead as 0.3.27.
- **The two failures are not caused by the plugin:**
  - impact-movetask with-plugin run 2 named both real callers. The judge failed it, probably for the extra "docs and generated files" list (`scribe-output/*` names).
  - neg-literal with-plugin run 1 reworded two TODO texts, and the grader treats that as invented text. That run loaded no skill and ran no CLI.
  - n=2 noise, but both graders are stricter than the cases need.
  - Ticket 040 loosened both `graders/answer.md` files (eval files only, no version bump): impact-movetask now allows extra real stale-doc or generated-file mentions and fails only on a missing caller or one that does not exist; neg-literal accepts paraphrased TODO text at the three right locations and fails only on a missing location or a nonexistent or different TODO. Not re-run with a paid eval; checked by reading the kept answers.

## Known findings

Not fixed here; they are the inputs to tickets 033 and 034 and to the follow-up benchmark.

- The skill's description does not trigger on natural phrasing. 0.3.26 rewrites it to lead with the question shapes and the `scribe.config.json` signal, and adds a SessionStart hook (`plugin/hooks/graph-context.cjs`) that adds one context line naming the skill, only when `scribe.config.json` is in the cwd. Why it did not fire (from the pilot traces): the first tool call of every with-plugin run was a Grep on a symbol from the question, or `git ls-files`; no run consulted the skill list. Runs that saw `scribe.config.json` in the listing read `skills/<concept>/SKILL.md` directly instead of invoking the skill. Separately, some Bash calls in the eval session failed with `apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted...)`, so the CLI path may be flaky there regardless of the description.
- Fixed in 0.3.27: the graph recorded edges only within a concept, so `impact` and `cross` could not see cross-concept callers.
- Open: the suite grades only the final answer. It does not measure turns, tokens or file reads per case, and its fixture is too small for Grep to be expensive, so it cannot show whether code-graph saves cost.

## Maestro benchmark findings (ticket 035, set aside)

Ticket 035 tried to measure whether the graph saves cost on maestro (a bigger repo, pinned at `b323aa7`, 16 concepts, nothing enriched), with concept skills alone against concept skills plus the graph. The harness was dropped; what it learned:

- **Offline proxy (graph output vs a scripted Grep, 8 questions):** Grep reached the full answer on all 8, the graph output alone on none. `search` exited 7 almost everywhere because no concept was enriched. The graph was cheaper only on one impact question (205 vs 2887 tokens), and covered a quarter of that answer. On an un-enriched repo, the graph is not yet a substitute for Grep.
- **Paid run (Opus 5.5, 2 runs, 5 questions, $4.96): no graph-vs-Grep result.** Every Bash call in the run failed with `apply-seccomp: write /proc/self/setgroups ... Permission denied`, in both arms, so no code-graph call ever returned output. Superseded by the working-Bash `claude -p` run in "Ticket 039" below. Before trusting any paid `claude plugin eval` run that uses `--allow-tools Bash`, check one kept trace (`--keep-temp`) for `apply-seccomp`.
- **What the paid run did show:** the retrieval skill loads even when a loaded concept skill already names the files. On the two questions where that happened, the graph arm cost 34% and 51% more (about +60-70k input and cache tokens per run) for the same answer. Ticket 037 targets this.
- **Eval workspaces don't load project `.claude/skills`** (per the `claude plugin eval` docs): only plugins under test supply skills. A project's concept skills have to be shipped as a plugin to be part of an eval.
- **Follow-up:** `bench/` (ticket 038) runs graph vs no-graph on `claude -p` from a plain terminal, so Bash works and invalid runs are flagged; see [bench/README.md](../bench/README.md). Its first paid use is "Ticket 039" below.
- **Main session only:** the eval drives a main session. In real maestro runs the work happens in subagents, which don't receive the SessionStart context line; no eval here covers that case.

## Ticket 039: graph impact and cross questions on maestro (bench/, 2026-10-27)

Question: does code-graph save cost where it should be strongest, "what breaks if I change Y" (`query impact`) and "how do A and B interact" (`query cross`)? Setup: `bench/` runner (`claude -p`, working Bash), Opus 5.5, maestro pinned at `3814a30` (workspaces from `git archive`, `apply` from the committed 0.3.27 `.ast.json`, nothing extracted, nothing enriched). Both arms have maestro's own concept skills; the graph arm adds the code-graph plugin (checked in the init events). Results are in `bench/results/` (gitignored): `2026-10-27T16-28-06-917Z` and `2026-10-27T19-03-18-336Z`.

### Runs

- **First invocation** (`16-28-06-917Z`): 20 runs, $4.302. m1 to m3 have two valid runs per arm. m4 and m5 have one valid run per arm.
- **The four m4/m5 run-2 runs are invalid and not counted.** Cause: `api_error` `usage_limit_reached` (HTTP 429, an account usage limit), not a Bash failure. m4 nograph run 2 had got partway in ($0.221); the other three never started a turn.
- **Second invocation** (`19-03-18-336Z`, `--only -cross- --runs 1`): a separate invocation that reran only m4 and m5, 4 runs, all valid, $1.076. In the tables, m4 and m5 "run 2" is this rerun.
- Total spend $5.378 of the $6 cap. Every counted run passes the Bash validity check.
- Questions: m1 `readAllProjectTags` callers, m2 duplicate agent types, m3 `readAllAgentTypes` callers (impact); m4 install/config, m5 IPC/config (cross). They were kept because an offline proxy showed the graph covers the answer (selection bias, below).

### Per question and arm

Sums over n=2 valid runs. Cost in $; tokens are the input, output, cache-read and cache-create counts summed; tool counts are Read/Grep/Bash/Skill; `cg` = code-graph CLI calls (all exit 0) and their total output chars; pass = graded `must` regexes matched.

| Question | Arm | Cost | Turns | In / out tok | Cache read / create | Read/Grep/Bash/Skill | cg calls (chars) | Pass |
|---|---|---|---|---|---|---|---|---|
| m1 impact | nograph | 0.388 | 13 | 26 / 169 | 269,389 / 28,795 | 0/4/7/0 | - | 12/12 |
| m1 impact | graph | 0.440 | 13 | 24 / 138 | 272,021 / 36,331 | 0/3/6/1 | 1 (798) | 11/12 |
| m2 impact | nograph | 0.539 | 15 | 30 / 236 | 362,138 / 41,633 | 0/3/10/0 | - | 8/10 |
| m2 impact | graph | 0.596 | 20 | 34 / 185 | 435,577 / 49,005 | 0/5/9/2 | 6 (2,159) | 10/10 |
| m3 impact | nograph | 0.482 | 18 | 32 / 191 | 365,108 / 35,885 | 0/7/9/0 | - | 12/14 |
| m3 impact | graph | 0.469 | 15 | 26 / 145 | 311,626 / 40,348 | 0/4/5/2 | 3 (1,314) | 14/14 |
| m4 cross | nograph | 0.566 | 14 | 20 / 98 | 223,117 / 53,423 | 6/6/0/0 | - | 18/18 |
| m4 cross | graph | 0.475 | 10 | 16 / 68 | 187,166 / 45,031 | 0/0/4/2 | 0 | 18/18 |
| m5 cross | nograph | 0.605 | 16 | 24 / 131 | 286,733 / 56,873 | 5/9/0/0 | - | 16/18 |
| m5 cross | graph | 0.597 | 18 | 30 / 220 | 361,606 / 51,868 | 3/8/5/0 | 0 | 14/18 |

Per question, graph against nograph: m1 +13%, m2 +11%, m3 -3%, m4 -16%, m5 -1%. Impact questions (m1 to m3) +7% ($1.505 against $1.409); cross questions (m4, m5) -8% ($1.072 against $1.171); all five $2.577 against $2.580, flat. Turns total 76 against 76. Pass rate 67/72 (93%) graph, 66/72 (92%) nograph.

### Did the graph arm really not call the CLI?

Checked in the transcripts, not only the report.

- **m4 and m5 graph, all four valid runs (both invocations): the agent never invoked code-graph.** No tool_use input mentions `code-graph` or `code-graph.cjs`; the only transcript hits are the plugin name in the init event. `isCg` in `bench/lib.mjs` (the CLI binary or `node <path>code-graph[.cjs]` as a command word) did not miss a form; there was nothing to match.
- m4 graph's `Skill` call is the project concept skill `installing-maestro`, not `code-graph:code-graph-retrieval`; its `Bash` calls are `grep`/`awk`/`sed` over the source. m5 graph never called `Skill` and used Grep/Read/Bash `sed`.
- **m1 graph run 2 made no CLI call either:** it never loaded the retrieval skill and used Grep plus Bash `grep`/`sed`. In m1 graph, only run 1 used the CLI (1 call, 798 chars).
- Across the 10 graph runs, the retrieval skill fired in 5 (m1 run 1, m2 both, m3 both) and the CLI was used in those same 5. On cross questions it fired 0 of 4.
- So the m4 saving (-16%) is not a graph result. The graph arm loaded the concept skill and went straight to the files; the nograph arm had the same skill available, never loaded it, and spent 6 Reads and 6 Greps instead. It shows a concept skill saving cost, with the graph idle.

### Verdict

**On these questions the graph does not save cost.** Over all five it is flat ($2.577 against $2.580, 0%). Where the CLI was actually used (m1 to m3), the graph arm is 7% dearer overall: the Skill load and an extra round trip or two cost about what the CLI output (300 to 800 chars per call) saves. m3 is the only question where the CLI-using arm is slightly cheaper (-3%), which is inside run-to-run noise (single runs differ by 10 to 30% in the same arm). The only clear difference, m4 at -16%, comes from a concept skill, not from the graph. Accuracy is a wash: the graph arm scores 67/72 against 66/72, and its misses (m1 run 2, m5) came on runs with no CLI call.

Confidence is low. n=2 per arm, one model, five questions, no variance estimate; a 10% gap is not distinguishable from noise. The direction (no saving, at best a wash) is the supported claim; the exact percentages are not.

Caveats:

- **Selection bias favours the graph.** Questions were kept because the offline proxy showed the graph covers the answer. Even so the graph did not win, so a random question set would likely look no better.
- **Grep stayed cheap on m1 to m3.** A single Grep for the symbol found the callers in 2 to 4 calls, so there was little for the graph to save. These questions did not make Grep expensive.
- **Nothing is enriched,** so `search` was not exercised and graph vertices carry no `purpose`; this measures `impact`/`cross` on structure alone.
- **Retrieval is rarely chosen on cross questions:** the skill never fired on m4 and m5, so `cross` was not measured at all.
- Four runs were lost to a usage limit (429), and m4/m5 run 2 comes from a separate invocation; same model and pin, but not the same session.
- Main session only; real maestro work happens in subagents.

### Stage 2: for the user to decide

1. **Enrichment arm:** enrich only the concepts these questions touch and rerun m1 to m5. Tests whether `purpose` and edge reasons change the agent's choice or the answer cost; costs enrichment tokens plus another paid run.
2. **Haiku 5.5 arm:** rerun the same set on Haiku 5.5. Tests whether a cheaper model leans on the graph more or loses accuracy without it.
3. **Stop investing in the retrieval side:** these results, together with the fixture pilots, show no cost saving to date.

## Ticket 041: best-case saving if graph answers were free (bench/, 2026-10-27)

Question: before reworking how the graph is delivered (a Grep hook, native tools), how much cheaper does an answer get when the graph's output costs nothing to obtain? If even that ceiling isn't clearly cheaper than Grep, no delivery rework will pay off.

### Decision rule (fixed before the run)

For a question group (m1 to m3 impact, m4 and m5 cross, m6 and m7 deep), the oracle is **clearly cheaper** only if:

- `oracle` is at least 20% cheaper than `nograph` on the group total; **and**
- both runs of each question point the same way (oracle cheaper in each run).

Otherwise the ceiling is too low for that group to justify a delivery rework.

### Setup

- **Oracle arm** (`bench/`, see [bench/README.md](../bench/README.md)): same workspace as `nograph` (maestro's concept skills, no plugin, no `scribe-output/`). The prompt is the question followed by the stored output of the case's `proxy_cmd` (`bench/oracle/<case>.txt`, captured once with `bench/capture-oracle.mjs`), framed as context from a code index. The `graph` arm is unchanged from 039.
- **New deep questions** (maestro pinned at `3814a30`), each with an expected answer, `must` regexes, an offline proxy and a `why_grep_expensive` note:
  - **m6** `listSessionIds` callers two levels deep (13 `must`). Grep cost: six direct callers in four files, then seven second-level callers across six files; each hit needs a Read to name its enclosing function, and the name also hits tests, re-exports, compiled `.cjs` copies and concept skills. Proxy: `query impact listSessionIds --direction in`, 1307 chars, complete.
  - **m7** `decideSync` callers two levels deep (5 `must`). Grep cost: a common name, `grep -rw decideSync` returns 85 lines in 31 files and only 3 are TypeScript calls; `buildEntry` is a private helper whose caller needs another Grep and a Read. Proxy: `query impact decideSync --direction in`, 598 chars, complete.
- **Scope change (user decision):** the full 32-run plan (m1 to m7, about $7 to $8) did not fit the $7 cap. The user chose the deep questions only: m6 and m7, arms `nograph`, `oracle` and `graph`, 2 runs each, 12 runs in one invocation (`--only deep --arms nograph,oracle,graph --runs 2 --budget 5 --run-budget 0.75`). **m1 to m5 were not run.**
- Opus 5.5, user-run from a plain terminal. Results: `bench/results/2026-10-27T20-22-02-156Z` (gitignored).
- **Runs:** 12/12 valid, $2.467 spent of the $5 cap, no usage-limit failures, no Bash failures. The `--init-check` preflight passed: `nograph` and `oracle` listed 25 skills and plugins, none from code-graph; `graph` listed 37 including code-graph.
- **Selection bias:** m6 and m7 were kept because the offline proxy showed the graph output covers the answer, so these results favour the graph and the oracle.

### Per question and arm

Sums over n=2 valid runs. Cost in $; tool counts are Read/Grep/Bash/Skill (Glob was 0 everywhere); pass = graded `must` regexes matched.

| Question | Arm | Cost | Turns | In / out tok | Cache read / create | Read/Grep/Bash/Skill | Pass |
|---|---|---|---|---|---|---|---|
| m6 deep | nograph | 0.399 | 13 | 26 / 230 | 269,865 / 30,299 | 0/3/8/0 | 26/26 |
| m6 deep | oracle | 0.475 | 13 | 20 / 75 | 256,002 / 42,296 | 2/8/1/0 | 26/26 |
| m6 deep | graph | 0.397 | 11 | 22 / 203 | 237,537 / 32,521 | 0/3/6/0 | 24/26 |
| m7 deep | nograph | 0.437 | 15 | 30 / 206 | 328,740 / 35,747 | 1/6/6/0 | 10/10 |
| m7 deep | oracle | 0.386 | 8 | 14 / 47 | 155,403 / 38,727 | 1/5/0/0 | 10/10 |
| m7 deep | graph | 0.373 | 12 | 24 / 227 | 266,076 / 31,215 | 0/4/6/0 | 10/10 |
| **deep total** | nograph | **0.836** | 28 | 56 / 436 | 598,605 / 66,046 | 1/9/14/0 | 36/36 |
| **deep total** | oracle | **0.861** | 21 | 34 / 122 | 411,405 / 81,023 | 3/13/1/0 | 36/36 |
| **deep total** | graph | **0.770** | 23 | 46 / 430 | 503,613 / 63,736 | 0/7/12/0 | 34/36 |

Single runs, cost in $ (nograph / oracle / graph): m6 run 1 0.201 / 0.217 / 0.188, run 2 0.198 / 0.258 / 0.209; m7 run 1 0.195 / 0.205 / 0.211, run 2 0.242 / 0.181 / 0.162.

### Oracle vs nograph (the ceiling)

- **Group total: oracle $0.861 against nograph $0.836, +3% (dearer).**
- m6: +19% ($0.475 against $0.399). Oracle is dearer in **both** runs (0.217 vs 0.201, 0.258 vs 0.198).
- m7: -12% ($0.386 against $0.437). The runs **disagree**: run 1 oracle is dearer (0.205 vs 0.195), run 2 cheaper (0.181 vs 0.242).
- Accuracy is equal: 36/36 both.

### Graph vs oracle (meant as the friction cost)

- Group total: graph $0.770 against oracle $0.861, -11%; m6 -16%, m7 -3%. Graph against nograph: -8%.
- **The graph arm made no code-graph CLI call in any of its 4 runs** (`graphCalls` empty in `runs.json`, the report's code-graph column is `-`, real code-graph call exit 0: false) and no `Skill` call: the retrieval skill never loaded. It answered with Grep and Bash `grep`/`sed`, like `nograph`.
- So graph vs oracle here compares a graph arm that didn't use the graph with the oracle; it does not measure friction. The graph arm's -8% against nograph is the same arm doing the same Grep work, within run-to-run noise.
- Graph scored 24/26 on m6: run 1 missed `registerIpc` (named the `sessionsDeletable` handler without its function), run 2 missed `createWorktreeTabs`.

### Observations

- **The oracle still grepped.** It ran 13 Greps (plus 3 Reads, 1 Bash) over its 4 runs to check the index output rather than trust it, against 9 Greps and 14 Bash calls for nograph.
- **Bigger prompt, more cache-create tokens.** Oracle cache-create was 81,023 against 66,046 for nograph: the index text is in the prompt from turn one.
- **Fewer turns, similar cost.** Oracle took 21 turns against 28 and wrote far less output (122 against 436 tokens), but the saving in turns and cache reads (411k against 599k) was eaten by the extra cache-create and verification calls.

### Verdict

**Deep group: the ceiling is too low to justify a delivery rework.** Applying the rule literally: oracle is +3% against nograph on the group total, not at least 20% cheaper, and m7's two runs point opposite ways. Even with the graph's answer handed over for free, the model spent about what Grep costs.

Confidence is low to moderate. n=2 per arm, one model, two questions; single runs vary 10 to 30% within an arm, so the per-question percentages are noise-sized. The supported claim is the direction: no clear saving at the ceiling, on the questions picked to favour the graph (selection bias).

**m1 to m3 (impact) and m4 and m5 (cross) were not measured, so there is no verdict for those groups.**

## Ticket 042: do concept skills save cost on their own (bench/, 2026-10-27)

Question: every earlier paid run had concept skills in both arms. With no graph in either arm, do maestro's concept skills make answers cheaper or better than the same workspace without them?

### Setup

- **Arms** (`bench/`, see [bench/README.md](../bench/README.md), "Skills and noskills arms"): `skills` is the `nograph` workspace (maestro's concept skills, no plugin, no `scribe-output/`). `noskills` is the same workspace after `bench/strip-concept-skills.mjs` removed every skill with `metadata.type: concept-skill`, at any depth. Other skills (`maestro`, `test-maestro`) stay in both arms.
- **Questions** (maestro pinned at `3814a30`, approved by the user): m2 (`duplicateAgentTypes` callers, impact) and m4 (install/config, cross) from 039, and three new `concept` questions, each with an expected answer, `must` regexes and a `skill_note` naming the covering skill:
  - **s1** session state on disk and session-id resolution (7 `must`). Covering skill: `maestro-architecture`.
  - **s2** what uninstall and purge remove and what survives, app and terminal (9 `must`). Covering skill: `installing-maestro`.
  - **s3** where the task-ready cascade lives and what to change so app and orchestrator agree (5 `must`). Covering skill: `task-queue`.
- Opus 5.5, 2 runs per arm, $7 cap, user-run from a plain terminal. Results (gitignored): `bench/results/2026-10-27T21-09-20-941Z` (first invocation) and `2026-10-28T00-10-53-507Z` (rerun; its report merges both).

### Runs

- **First invocation** (`21-09-20-941Z`): stopped on a usage limit (429) at s2 skills run 2 ($0.206 spent on that run, not counted). s2 noskills run 2 and both s3 run 2s never started.
- **Rerun** (`00-10-53-507Z`, `--rerun`): only those 4 runs, all valid. In the tables, s2 and s3 run 2 come from this rerun.
- Total spend $5.363 of the $7 cap.
- **One invalid run, m2 noskills run 1:** one `sed` in a Bash chain exited non-zero. It still scored 4/5. It is the only invalid run that is not a 429, so the stop rule (more than one invalid) did not fire. m2 therefore has 2 valid `skills` runs against 1 valid `noskills` run.
- Every counted run passed the in-run init-event checks: the concept skills listed in `skills` only, code-graph in neither arm, `maestro` kept in both. No `noskills` run called a concept skill.

### Per question and arm

Sums over valid runs (n=2 except m2 noskills, n=1). Cost in $; tool counts are Read/Grep/Glob/Bash/Skill; pass = graded `must` regexes matched; "skill loaded" = `skills` runs that called the covering skill through the Skill tool.

| Question | Arm | Runs | Cost | Turns | In / out tok | Cache read / create | Read/Grep/Glob/Bash/Skill | Pass | Skill loaded |
|---|---|---|---|---|---|---|---|---|---|
| m2 impact | skills | 2 | 0.500 | 14 | 28 / 143 | 324,766 / 38,618 | 0/2/0/10/0 | 8/10 | 0/2 |
| m2 impact | noskills | 1 | 0.241 | 8 | 16 / 110 | 179,900 / 18,093 | 0/1/0/6/0 | 4/5 | - |
| m4 cross | skills | 2 | 0.489 | 11 | 20 / 111 | 210,670 / 43,868 | 2/3/0/4/0 | 18/18 | 0/2 |
| m4 cross | noskills | 2 | 0.442 | 14 | 22 / 170 | 218,244 / 37,790 | 5/2/0/5/0 | 17/18 | - |
| s1 concept | skills | 2 | 0.470 | 7 | 12 / 57 | 103,230 / 49,666 | 3/2/0/0/0 | 14/14 | 0/2 |
| s1 concept | noskills | 2 | 0.471 | 11 | 16 / 95 | 146,421 / 47,860 | 4/3/2/0/0 | 14/14 | - |
| s2 concept | skills | 2 | 0.673 | 15 | 20 / 95 | 255,738 / 65,192 | 5/4/0/0/2 | 18/18 | 2/2 |
| s2 concept | noskills | 2 | 0.625 | 13 | 20 / 89 | 247,906 / 60,401 | 6/5/0/0/0 | 18/18 | - |
| s3 concept | skills | 2 | 0.525 | 18 | 20 / 69 | 220,373 / 49,658 | 3/9/0/0/2 | 10/10 | 2/2 |
| s3 concept | noskills | 2 | 0.454 | 19 | 24 / 95 | 251,610 / 36,949 | 5/11/0/1/0 | 9/10 | - |

Single runs, cost in $ (skills / noskills): m2 run 1 0.253 / (0.267 invalid), run 2 0.247 / 0.241; m4 run 1 0.254 / 0.253, run 2 0.236 / 0.189; s1 run 1 0.257 / 0.216, run 2 0.213 / 0.255; s2 run 1 0.359 / 0.308, run 2 0.314 / 0.317; s3 run 1 0.248 / 0.218, run 2 0.277 / 0.237.

- **m2, per run:** the report's +107% is a sum artefact (2 runs against 1). Per run, skills averages $0.250 against $0.241 for the one valid noskills run (+4%); the invalid noskills run cost $0.267. Every m2 run in both arms scored 4/5 and missed `registerIpc`.
- **m4, s1, s2, s3 (balanced, n=2):** skills $2.157 against noskills $1.992, +8%. m4 +11%, s1 0%, s2 +8%, s3 +16%.
- **Accuracy:** on the balanced four, skills 60/60 against noskills 58/60. The two misses are single `must` items on one run each: m4 noskills run 1 (`maestroConfigRefusal`) and s3 noskills run 1 (`status.json`).

### Skill never loaded: m2, m4, s1

The covering skill was not loaded in any of the 6 `skills` runs (no Skill call at all). These questions mostly measure the concept skills **sitting in the context** (their names and descriptions in the init skill list), not their content. On m4 and s1 that gives +5% together ($0.959 against $0.913), with fewer turns (18 against 25) and more cache-create tokens. The runs point both ways (s1 run 1 dearer, run 2 cheaper; m4 run 1 equal, run 2 dearer). s1's `maestro-architecture` description already names the session directory, files and resolution order, so the listing alone may carry part of that answer; nothing here separates that effect from noise.

### Skill loaded: s2 and s3

The covering skill was loaded in all 4 `skills` runs. This is the actual test of skill content.

- **s2: +8%** ($0.673 against $0.625), 18/18 both arms. The runs disagree (run 1 +17%, run 2 -1%). The skill saved about one Read and one Grep over two runs, and the model still read the source files after loading it.
- **s3: +16%** ($0.525 against $0.454), 10/10 against 9/10. **Both runs are dearer** (+14%, +17%). The skill saved 2 Reads, 2 Greps and 1 Bash over two runs, but the Skill calls and the loaded text added about 13k cache-create tokens (49,658 against 36,949), which cost more than the calls saved. The one noskills miss is `status.json`, not the generation fact the skill was chosen for (see confounds).

### Confounds

- **Selection bias favours the skills arm.** The new questions were chosen where a concept skill should help, and m4 was kept because of the 039 hint. Even so the skills arm was not cheaper, so a random question set would likely look no better.
- **Auto-loaded memory reaches both arms.** maestro's `CLAUDE.md` and `.claude/rules/*.md`, including `plugin-publishing.md`, are not skills and are not stripped. `plugin-publishing.md` says `maestro-tasks.cjs` is the exception to plugin-lib generation, so s3's key fact is in the `noskills` context too.
- **The m2 invalid run** leaves m2 unbalanced (2 against 1); compare it per run, not by sums.
- **The s3 generation grader is still loose on keywords.** After the fix in this ticket it accepts many phrasings (pinned by a paraphrase test in `bench/lib.test.mjs`), including an "except ... generated" pattern within 80 characters. Every s3 run in both arms passed it, so it does not separate the arms, and a vaguely worded answer could pass it.
- **Nested skills** (e.g. `maestro-config-model` in `apps/maestro/.claude/skills`, a covering skill for m2) are not in the init list; the strip removes them on disk, but in the `skills` arm they are only reachable if the model finds them.
- 4 runs came from a separate invocation after a 429; same model and pin, not the same session. Main session only.

### Verdict

**On these questions, concept skills do not save cost, and they barely change answers.** Over the four balanced questions the skills arm is 8% dearer ($2.157 against $1.992) for 60/60 against 58/60. Where the covering skill was actually loaded (s2, s3), it is 11% dearer ($1.198 against $1.079): loading a skill saves a Read or a Grep or two, but the model still reads the source to confirm, and the skill text costs more in cache-create tokens than the saved calls. Where the skill was never loaded (m2, m4, s1), the arms are within noise of each other.

The answer gain is two `must` items out of 60, one per arm-run, neither on the fact the skill was chosen for. That is not distinguishable from run-to-run variance.

Confidence is low. n=2 per arm (n=1 for m2 noskills), one model, five questions; single runs vary up to about 30% within an arm (m4 noskills $0.253 against $0.189). Only s3 points the same way in both runs (+14%, +17%). The supported claim is the direction: **no cost saving from concept skills on Opus 5.5 in a main session**, even on questions picked to favour them. This does not contradict the 039 m4 hint (-16%), which compared an arm that loaded the skill against one that had it and didn't. It does mean that hint did not reproduce as a skills-vs-noskills effect. Not measured here: subagents, cheaper models, and whether skills prevent wrong edits rather than save tokens on questions.

## Ticket 043: can graph context let Haiku match Opus (bench/, rule written before the paid run)

Question: tickets 039, 041 and 042 found that on Opus 5.5 neither the graph nor concept skills cut cost on maestro questions (Opus scores near full marks with Grep alone; even the pasted graph answer cost 3% more). Does graph context let a cheaper Haiku 5.5 reach Opus-level answers? If it does, the gain shows as accuracy and the saving is the price gap between the models.

### Bash rule change

Before this ticket any non-zero Bash exit invalidated a run (042 lost m2 noskills run 1 to a `sed` that exited 1 inside a chain). Now a non-zero exit from a read-only `grep`, `sed`, `rg`, `cat`, `head`, `tail`, `ls` or `find`, alone or chained only with each other, is recorded (`readOnlyFailures`) and does not invalidate. Seccomp, a code-graph exit outside 0/4/6/7, and any other failing command still invalidate. See [bench/README.md](../bench/README.md), "Validity checks".

### Decision rule (fixed before any result)

- **Graph context helps Haiku** if `oracle` scores clearly above `nograph` on pass rate: at least 3 more `must` hits over the whole set (m1-m7, both runs), with no question going the other way in both runs.
- **It matters** only if Haiku `oracle` comes within 10% of Opus's pass rate at less than half of Opus's cost per question.
- If `oracle` does not beat `nograph`, no starting context will: say so, and say there is no reason to build a primer.
- The `graph` arm is reported separately: does Haiku pick the retrieval skill and call the CLI on its own? It does not enter the rule.
- If the verdict is positive, the user decides on the follow-up (a realistic primer built from the task text at subagent start, measured the same way). Not part of this ticket.

### Run plan

- Model `claude-haiku-5-5`; arms `nograph` (maestro's concept skills plus Grep, the baseline), `oracle` (stored graph output pasted after the question, the best possible starting context) and `graph` (the code-graph plugin).
- Questions m1-m7 (maestro pinned at `3814a30`), unchanged, with their `must` regexes and stored oracle output; selected with `--set 043`. s1-s3 are out (no oracle output). No new questions or graders.
- 3 arms x 7 questions x 2 runs = 42 runs, total cap $4 (`--budget 4`, $0.75 per run). User-run from a plain terminal; `--init-check` first.
- Commands, from a plain terminal at the repo root. Preflight ($0, stops at the init event):

  ```
  node bench/run.mjs --set 043 --arms nograph,oracle,graph --runs 2 --budget 4 --run-budget 0.75 --model claude-haiku-5-5 --init-check
  ```

  Paid run (same command without `--init-check`):

  ```
  node bench/run.mjs --set 043 --arms nograph,oracle,graph --runs 2 --budget 4 --run-budget 0.75 --model claude-haiku-5-5
  ```

- Usage-limit (429) runs are not counted; rerun them once the limit resets with `node bench/run.mjs --rerun bench/results/<timestamp>` (same model, cap and plan as that invocation).
- If more than two runs are invalid for any other reason, stop and report.
- Opus reference: pass rate and cost per question from the 039 and 041 runs in `bench/results/`. m1-m5 have no Opus oracle run, so only its `nograph` and `graph` arms are used there. It is a reference from separate invocations, not a paired comparison.
- Report per question and arm: cost, turns, tokens, tool counts, pass rate; whether the graph arm loaded the retrieval skill and called the CLI; the Opus reference beside it; a plain verdict against the rule, with confidence at n=2.

### Results

Haiku 5.5, user-run, `bench/results/2026-10-28T14-34-17-686Z` (gitignored). **42/42 runs valid, $0.335 spent of the $4 cap, no 429s, `--init-check` PASS.** Selection bias applies as before: m1-m7 were kept because an offline proxy showed the graph covers the answer.

#### Per question and arm (Haiku 5.5)

Sums over n=2 valid runs. Cost in $; tool counts are Read/Grep/Glob/Bash/Skill; pass = graded `must` regexes matched.

| Question | Arm | Cost | Turns | In / out tok | Cache read / create | Read/Grep/Glob/Bash/Skill | Pass |
|---|---|---|---|---|---|---|---|
| m1 impact | nograph | 0.021 | 22 | 36 / 135 | 447,042 / 50,984 | 0/15/0/5/0 | 11/12 |
| m1 impact | oracle | 0.013 | 11 | 14 / 40 | 161,785 / 42,392 | 5/4/0/0/0 | 12/12 |
| m1 impact | graph | 0.013 | 12 | 20 / 89 | 232,038 / 39,152 | 0/3/0/3/2 | 12/12 |
| m2 impact | nograph | 0.017 | 13 | 20 / 89 | 242,266 / 51,684 | 1/4/2/4/0 | 6/10 |
| m2 impact | oracle | 0.013 | 7 | 10 / 26 | 105,135 / 41,780 | 1/4/0/0/0 | 10/10 |
| m2 impact | graph | 0.016 | 16 | 28 / 113 | 347,195 / 41,675 | 0/5/0/5/2 | 10/10 |
| m3 impact | nograph | 0.016 | 12 | 22 / 81 | 257,673 / 44,219 | 0/4/0/6/0 | 8/14 |
| m3 impact | oracle | 0.012 | 5 | 10 / 26 | 94,950 / 39,756 | 0/3/0/0/0 | 14/14 |
| m3 impact | graph | 0.012 | 10 | 16 / 57 | 174,038 / 37,659 | 0/2/0/2/2 | 14/14 |
| m4 cross | nograph | 0.020 | 21 | 22 / 74 | 281,919 / 68,258 | 4/8/3/4/0 | 18/18 |
| m4 cross | oracle | 0.012 | 8 | 12 / 26 | 113,628 / 41,905 | 2/4/0/0/0 | 18/18 |
| m4 cross | graph | 0.022 | 17 | 20 / 70 | 269,215 / 77,683 | 4/3/0/2/3 | 18/18 |
| m5 cross | nograph | 0.019 | 19 | 28 / 115 | 358,245 / 58,655 | 2/6/1/8/0 | 16/18 |
| m5 cross | oracle | 0.016 | 11 | 16 / 57 | 186,931 / 57,374 | 5/3/0/1/0 | 18/18 |
| m5 cross | graph | 0.025 | 23 | 24 / 77 | 341,147 / 82,097 | 10/5/0/2/2 | 17/18 |
| m6 deep | nograph | 0.020 | 20 | 20 / 98 | 233,098 / 57,853 | 9/8/0/1/0 | 22/26 |
| m6 deep | oracle | 0.013 | 6 | 10 / 24 | 103,831 / 43,458 | 0/4/0/0/0 | 26/26 |
| m6 deep | graph | 0.013 | 12 | 20 / 83 | 232,348 / 38,249 | 0/4/0/2/2 | 26/26 |
| m7 deep | nograph | 0.016 | 18 | 32 / 140 | 377,881 / 37,421 | 0/7/0/9/0 | 10/10 |
| m7 deep | oracle | 0.013 | 8 | 14 / 35 | 162,091 / 42,487 | 0/4/0/2/0 | 10/10 |
| m7 deep | graph | 0.013 | 13 | 18 / 62 | 204,457 / 45,999 | 1/4/0/2/2 | 10/10 |
| **all** | nograph | **0.129** | 125 | - | - | - | **91/108** (84%) |
| **all** | oracle | **0.092** | 56 | - | - | - | **108/108** (100%) |
| **all** | graph | **0.114** | 103 | - | - | - | **107/108** (99%) |

Cost per run (14 runs per arm): nograph $0.0092, oracle $0.0066, graph $0.0081. Oracle is 29% cheaper than nograph and graph 12% cheaper. Per-question costs are rounded to $0.001, so single-question percentages are coarse.

Per group, oracle against nograph (cost): impact -31%, cross -27%, deep -27%. Graph against oracle: impact +9%, cross +62%, deep +2%.

#### Did the graph arm load the retrieval skill and call the CLI?

Checked per run in `report.md`. **Yes, in all 14 graph runs.** Every run made exactly one `Skill` call that loaded `code-graph:code-graph-retrieval`, except m4 run 1, which also loaded the project skill `installing-maestro` (2 Skill calls). Every run then called `code-graph`, all with exit 0. m1, m3, m4, m5, m6, m7 made one call each; m2 made 3 calls in run 1 and 2 in run 2.

Output size differs by group: impact and deep calls returned 266 to 1,313 chars, the cross calls (m4, m5) 9,920 to 15,390 chars. That is the cost story for cross (+62% over oracle; cache-create 159,780 against 99,279 for the group). On Opus (039) the retrieval skill fired in 5 of 10 graph runs and never on cross; Haiku used it every time, including on cross.

Graph arm accuracy: 107/108, one miss (m5 run 1, 8/9).

#### Opus reference (separate invocations, not a paired comparison)

From 039 (`2026-10-27T16-28-06-917Z`, plus the m4/m5 rerun `2026-10-27T19-03-18-336Z`) and 041 (`2026-10-27T20-22-02-156Z`), as tabulated in those sections. Opus has no oracle run for m1-m5, so its `nograph` and `graph` arms are shown; m6 and m7 have all three. Same questions, same maestro pin, different date, session and model. Sums over n=2.

| Question | Opus nograph cost / pass | Opus graph cost / pass | Opus oracle cost / pass | Haiku oracle cost / pass | Haiku oracle cost as % of Opus nograph |
|---|---|---|---|---|---|
| m1 | 0.388 / 12/12 | 0.440 / 11/12 | - | 0.013 / 12/12 | 3.4% |
| m2 | 0.539 / 8/10 | 0.596 / 10/10 | - | 0.013 / 10/10 | 2.4% |
| m3 | 0.482 / 12/14 | 0.469 / 14/14 | - | 0.012 / 14/14 | 2.5% |
| m4 | 0.566 / 18/18 | 0.475 / 18/18 | - | 0.012 / 18/18 | 2.1% |
| m5 | 0.605 / 16/18 | 0.597 / 14/18 | - | 0.016 / 18/18 | 2.6% |
| m6 | 0.399 / 26/26 | 0.397 / 24/26 | 0.475 / 26/26 | 0.013 / 26/26 | 3.3% |
| m7 | 0.437 / 10/10 | 0.373 / 10/10 | 0.386 / 10/10 | 0.013 / 10/10 | 3.0% |
| **all** | **3.416 / 102/108 (94%)** | **3.347 / 101/108 (94%)** | - | **0.092 / 108/108 (100%)** | **2.7%** |

For scale, Haiku `nograph` costs $0.129 against Opus `nograph` $3.416 (3.8%): nearly all of the cost gap is the model price, not the context.

#### Verdict

**Graph context helps Haiku: yes.** Oracle scores 108/108 against 91/108 for nograph, 17 more `must` hits (rule: at least 3). No question goes the other way: checked per run, oracle is at or above nograph in all 14 run pairs (above in 9, equal in 5). The gain by question: m1 +1, m2 +4, m3 +6, m5 +2, m6 +4; m4 and m7 were 100% in both arms. Oracle was also cheaper per run ($0.0066 against $0.0092, -29%) with less than half the turns (56 against 125), so on Haiku the pasted graph answer improves accuracy and cuts cost together.

**It matters: yes, by the rule as written.** Haiku oracle's pass rate (100%) is above Opus's (94% nograph, 94% graph), so it is within 10% on the overall set and on every question individually, and its cost is 2.1% to 3.4% of Opus nograph per question (2.7% overall), far under half. Two caveats on how to read that:

- **Not like for like.** Haiku oracle has the graph answer pasted in; Opus nograph (m1-m5) does not. Only m6 and m7 have an Opus oracle arm (26/26 and 10/10, the same as Haiku oracle), and there Haiku oracle is 2.7% to 3.4% of Opus oracle's cost.
- **Ceiling.** Opus nograph already scores 94% on these questions, so there was little accuracy to gain. The result shows Haiku with the answer in hand matching Opus, not Haiku overtaking Opus on hard questions. Haiku nograph (84%) is 10 points under Opus's 94%, just outside "within 10%" if read as points, at 3.8% of the cost.

**Graph arm (reported separately, not in the rule):** Haiku loaded the retrieval skill and ran the CLI on its own in 14 of 14 runs, scored 107/108, and cost 12% less than nograph but 24% more than oracle ($0.114 against $0.092). The friction is small on impact (+9%) and deep (+2%) and large on cross (+62%), where CLI output is 10k to 15k chars.

**Confidence: low to moderate.** n=2 per cell, one model pair, seven questions; single runs differ widely within an arm (for example m6 nograph 10/13 and 12/13, m3 nograph 5/7 and 3/7). The direction (oracle >= nograph, at about 30% lower cost) is consistent across five of seven questions and never reversed, which is why it is supported; the exact percentages are not. **Selection bias favours the graph and the oracle:** questions were kept only where the proxy showed the graph covers the answer, so this overstates the advantage on questions in general. The Opus numbers come from earlier invocations, so model, date and session differ. Main session only.

Follow-up (a realistic primer built from the task text at subagent start) is the user's decision and is not part of this ticket.

## Ticket 044: can the graph let a Haiku subagent do Sonnet's work (bench/, plan and rule written before any paid run)

Question: tickets 039 to 043 measured questions answered in the main session. Maestro subagents do more: a `test` agent writes tests from a backend handoff, and a `scribe` agent updates docs after a code change. Both run on Haiku in maestro (`model: claude-haiku-5-5` in their agent files). Does the code graph let Haiku do these edit tasks as well as Sonnet, at Haiku's price?

### Feasibility ($0, done)

Maestro's tests use vitest, and the bench workspace has no `node_modules` and no network. Node 22.19 runs maestro's TypeScript directly (type stripping). A small ESM resolve hook (`bench/edit/ts-resolve.mjs`) maps maestro's `./x.js` imports to `./x.ts`. With it, `node --import ./.bench/ts-resolve.mjs --test <file>.ts` runs `node:test` suites against maestro's `apps/maestro/src/core` modules, unchanged, at the pinned `3814a30`. Nothing is installed. `node bench/edit-check.mjs` proves every grader at $0: each case scores 0 untouched and full marks with its reference solution, every mutant is killed, every plant applies exactly once, and a stray edit to protected code is undone.

### Tasks (`--set 044`, approved by the user with the $8 cap; `proposal` fields removed)

Each task gives the model a backend or reviewer handoff. It runs as maestro's own agent file (body in `--append-system-prompt`) with `Edit,Write` added. In every task the prompt names one symbol, and the work needs code in other files.

| id | kind | asks | grading | what the graph should give |
|---|---|---|---|---|
| `t1-test-close-task` | test | Tests for `closeTask` (`tasks.ts`): the cascade, a deleted blocker counts as done, the epic link is kept, a live claim on the closed task is released and another task's live claim is not, and a close from a linked worktree updates the main checkout. File: `apps/maestro/test/core/close-task.node.test.ts`. | 1 point green on the original, plus 1 per mutant killed (5 in all). Mutants: drop the deleted-blocker clause; drop the epic carry-over; keep the claim on close; `mainCheckoutRoot` returns its input. | How a claim is made and when it is live (`claims.ts`, `isSessionLive`, the session dir layout, `CLAIM_IDLE_CAP_MS`). Only a *live* claim proves the release, because `readClaims` reaps dead ones. It also needs what makes a linked worktree (`worktree.ts`). That is four modules away from the named function. |
| `t2-test-epic-ready` | test | Tests for `readyTasks` (`epics.ts`): a stale `ready` with an open blocker is not listed, a live claim means running and a dead one means ready, an idle claim past the cap is not running, and a pending worker takes a slot. File: `apps/maestro/test/core/epic-ready.node.test.ts`. | Same scheme, 5 points. Mutants: `unblocked = true`; any claim counts as running; pending takes no slot; `isSessionLive` ignores the idle cap. | `readyTasks` only reads state that others write: `createEpic`, `linkTasks` and `addWorker`; the `status.json` shape from `tasks.ts`; `claimTask` and the session log whose mtime decides liveness. |
| `d1-scribe-claim-cap` | scribe | `CLAIM_IDLE_CAP_MS` went from 15 to 30 min (planted in `handoff-channels.ts`, the two generated libs and their mirrors). Update the affected docs. | 8 points across 3 docs. 3 `must` (a 30-minute value in each file) and 5 `must_not` (the stale wording only): task-queue's `task-claims`, maestro-architecture's `session-end-reasons`, and apps/maestro's `log-view` skill. | Impact of the constant. `session-sweep.ts` derives `SESSION_DELETE_IDLE_CAP_MS = CLAIM_IDLE_CAP_MS`, and the log-view skill states that cap as "15 min" next to the derived name. A grep for the constant's name finds that line, but not its two other stale "15-minute" lines. |
| `d2-scribe-spawn-cap` | scribe | `DEFAULT_SPAWN_CAP` went from 5 to 3 (planted in `epics.ts`, the lib, the entry script and their mirrors). Update the docs, including the plugin's own skills. | 8 points across 3 docs (4 `must`, 4 `must_not`): task-queue's `epics` sub-concept, the `maestro-manager` plugin skill (description and step 1), and the `herdr` install reference. | The users of the constant and the task-queue concept doc. The two plugin docs are **outside every concept's globs**, so the graph cannot point at them. This task measures partial coverage honestly. |

Removed before the test tasks, because they would hand over the answer: `tasks.test.ts`, `claims.test.ts`, `task-claims-cli.test.ts`, `worktree-isolation.test.ts`, `epics-cli.test.ts` and `per-session-state.test.ts`. Protected (undone and reported if touched): `apps/maestro/src` and `plugins/maestro/scripts`. Scribe tasks also protect `.claude/scripts`, so the plant cannot be reverted.

Known confounds, stated before any run:

- maestro's concept skills (task-queue, maestro-architecture) describe claims, epics and both constants in prose, and they reach every arm.
- The graph is built from the tree before the plant, which is what a real scribe run would see.
- Mutants test the behaviours the prompt lists. A suite can be good and still miss a mutant if it tests a behaviour another way.

### Arms

- `haiku-nograph`: Haiku 5.5, concept skills plus Grep. This is maestro's subagent today.
- `haiku-graph`: Haiku 5.5 plus the code-graph plugin.
- `sonnet-nograph`: Sonnet 5.5, concept skills plus Grep. This is the alternative of paying for a bigger model.

### Decision rule (fixed before any result)

Points are summed over the four tasks and both runs: 5 + 5 + 8 + 8 = 26 per run, so 52 per arm.

- **The graph helps Haiku** if `haiku-graph` scores at least 15% more points than `haiku-nograph` (`graph >= 1.15 x nograph`), and no task scores lower with the graph in both runs.
- **It closes the gap** if `haiku-graph` recovers at least half of the `haiku-nograph` to `sonnet-nograph` point gap, at less than half of Sonnet's cost per task.
- If `haiku-nograph` already scores within 5% of `sonnet-nograph`, there is no gap to close. Report that, and judge `haiku-graph` on cost alone: does it cost less than `haiku-nograph` at no loss of points?
- Report per task and arm: points, grade detail (which mutants survived, which docs stayed stale), cost, turns, Edit/Write counts, code-graph calls, protected files restored. Then give a plain verdict against the rule, with confidence at n=2.
- d2 is reported on its own as well, because the graph cannot cover half its docs.

### Commands (from a plain terminal at the repo root; at most $8 in all)

1. $0 grader proof (already run, all green; rerun it after any case change):

   ```
   node bench/edit-check.mjs
   ```

2. $0 preflight, one per model arm. It checks the init event: the model, Edit/Write in the tools, code-graph only in `haiku-graph`, and the concept skills in all three. It also proves that `--append-system-prompt` is accepted. If the init event is MISSING, the flag name is wrong: fix `FLAGS.appendSystemPrompt` in `bench/lib.mjs`.

   ```
   node bench/run.mjs --set 044 --arms haiku-nograph,haiku-graph,sonnet-nograph --init-check
   ```

3. The user approved the four tasks and the $8 cap, and their `proposal` fields are removed from `bench/cases.json`. Run a 1-run pilot: one test task and one scribe task per arm, 6 runs, cap $2.

   ```
   node bench/run.mjs --set 044 --only t1 --arms haiku-nograph,haiku-graph,sonnet-nograph --runs 1 --budget 1 --run-budget 0.75
   node bench/run.mjs --set 044 --only d1 --arms haiku-nograph,haiku-graph,sonnet-nograph --runs 1 --budget 1 --run-budget 0.75
   ```

   Read each `report.md` before going on:
   - every run must be valid, and no Edit or Write may be refused (a `.claude/skills` doc must be editable under `dontAsk`);
   - each run's test file or docs are saved next to its transcript;
   - check Sonnet's cost per run. If a Sonnet run hits the $0.75 per-run cap (the result is an error), raise `--run-budget` to 1 below and lower nothing else.

4. Paid run: 4 tasks x 3 arms x 2 runs = 24 runs. The cap is $8 (no run starts once spent + run-budget would pass it), and that cap includes the pilot's spend, so lower `--budget` by what the pilot cost.

   ```
   node bench/run.mjs --set 044 --arms haiku-nograph,haiku-graph,sonnet-nograph --runs 2 --budget 6 --run-budget 0.75
   ```

- Usage-limit (429) runs are not counted. Rerun them once the limit resets with `node bench/run.mjs --rerun bench/results/<timestamp>`.
- If more than two runs are invalid for any other reason, stop and report. The runner already stops at the second invalid run.

### Results

User-run, Claude Code 2.1.312. Paid run `bench/results/2026-10-30T00-43-25-519Z` (gitignored): **24/24 runs valid, $1.339 spent of the $6 cap, no 429s, no invalid run.** Pilots: `2026-10-30T00-23-20-811Z` (t1, 3 arms) and `2026-10-30T00-40-52-268Z` (d1, 3 arms, all 8/8). The t1 pilot graded 0/5 in every arm because of the `nodeTestSummary` bug below; its saved `test-output.txt` files show all three arms green with 4/4 mutants killed. `…00-27-40-982Z` and `…00-34-13-077Z` are invalid d1 runs from the permission bug below, and `…00-33-47-575Z` ran nothing. Pilot spend was about $0.37, so 044 spent about **$1.71 of the $8 cap** in all.

#### Per task and arm

Sums over n=2 valid runs. Cost in $; tool counts are Read/Grep/Glob/Bash/Skill; Edit/Write are per run (run 1, run 2). No protected file was restored in any run, and no run called code-graph (next section).

| Task | Arm | Cost | Turns | In / out tok | Cache read / create | Read/Grep/Glob/Bash/Skill | Edit/Write | Points | Grade detail |
|---|---|---|---|---|---|---|---|---|---|
| t1 test | haiku-nograph | 0.033 | 27 | 34 / 113 | 650,863 / 114,954 | 3/0/0/12/4 | 0/1, 0/1 | 10/10 | green, M1-M4 killed in both runs |
| t1 test | haiku-graph | 0.046 | 38 | 46 / 158 | 1,163,939 / 141,959 | 7/0/0/14/6 | 1/1, 0/1 | 10/10 | same |
| t1 test | sonnet-nograph | 0.340 | 25 | 28 / 1,278 | 400,837 / 78,368 | 3/1/0/11/3 | 0/1, 0/1 | 10/10 | same |
| t2 test | haiku-nograph | 0.038 | 32 | 40 / 134 | 891,249 / 123,558 | 4/1/0/14/3 | 0/1, 3/1 | 10/10 | green, M1-M4 killed in both runs |
| t2 test | haiku-graph | 0.043 | 48 | 46 / 181 | 1,097,469 / 142,020 | 15/7/2/8/6 | 0/1, 0/1 | 10/10 | same |
| t2 test | sonnet-nograph | 0.456 | 24 | 24 / 1,392 | 445,043 / 110,772 | 5/0/0/9/3 | 0/1, 0/1 | 10/10 | same |
| d1 scribe | haiku-nograph | 0.023 | 31 | 26 / 98 | 356,625 / 95,021 | 10/4/3/2/0 | 5/0, 5/0 | 16/16 | nothing stale |
| d1 scribe | haiku-graph | 0.021 | 36 | 20 / 59 | 344,373 / 95,655 | 8/2/3/0/6 | 5/0, 4/0 | 15/16 | run 2: one stale line left in log-view `SKILL.md` |
| d1 scribe | sonnet-nograph | 0.152 | 14 | 16 / 892 | 133,093 / 37,153 | 0/2/2/3/0 | 0/0, 5/0 | 16/16 | nothing stale |
| d2 scribe | haiku-nograph | 0.024 | 40 | 30 / 104 | 472,696 / 90,030 | 7/9/1/2/5 | 3/0, 5/1 | 10/16 | see d2 below |
| d2 scribe | haiku-graph | 0.023 | 35 | 24 / 82 | 462,977 / 94,185 | 7/4/2/1/6 | 3/0, 3/1 | 10/16 | see d2 below |
| d2 scribe | sonnet-nograph | 0.141 | 11 | 16 / 944 | 138,763 / 37,259 | 0/2/1/4/1 | 0/0, 0/0 | 8/16 | see d2 below |
| **all** | haiku-nograph | **0.117** | 130 | - | - | - | - | **46/52** (88%) | |
| **all** | haiku-graph | **0.133** | 157 | - | - | - | - | **45/52** (87%) | |
| **all** | sonnet-nograph | **1.089** | 74 | - | - | - | - | **44/52** (85%) | |

Cost per run (8 runs per arm): haiku-nograph $0.015, haiku-graph $0.017 (+14%), sonnet-nograph $0.136 (about 9x haiku-nograph). By group, haiku-graph against haiku-nograph: test +27% ($0.089 against $0.070, 86 turns against 59), scribe -6% ($0.044 against $0.047).

Sonnet often edits through Bash `sed -i` rather than Edit/Write, so its Edit/Write counts (0/0 on three scribe runs) understate its edits. Grading reads the outcome, so the points are unaffected.

#### Did haiku-graph load the retrieval skill and call the CLI?

**It never called the CLI.** The check line reads "graph arm real code-graph call exit 0: false", and no Bash command in the eight haiku-graph transcripts contains `code-graph`. Of its 24 Skill calls, three were plugin skills: `code-graph:code-graph-retrieval` in t1 run 2 and t2 run 2, and `code-graph:scribe` in d2 run 1. The other 21 were maestro's concept skills (`task-queue`, `maestro-architecture`, `test-maestro`, `updating-maestro`, `installing-maestro`). On read-only questions (043) Haiku loaded the retrieval skill and ran the CLI in 14 of 14 runs. On edit tasks with an agent body in the system prompt, it loaded the skill in 2 of 8 runs and never acted on it.

#### d2 on its own

The task-queue `epics` doc, the one doc inside a concept's globs, was fixed in all six runs. The two plugin docs are outside every concept's globs:

- **`maestro-manager/SKILL.md`, missed in all six runs.** At `3814a30` the old cap appears twice: the frontmatter `description` ("up to 5 at once") and line 55 ("the default is 5"). Every run fixed line 55 and none fixed the description, in every arm, Sonnet included. That is a real miss, not a grader artifact.
- **`maestro-install/references/herdr.md`**, missed by haiku-nograph run 1, haiku-graph run 1 and both Sonnet runs; fixed by both Haiku arms in run 2.

Points: haiku-nograph 10/16, haiku-graph 10/16, sonnet-nograph 8/16. The graph arm never queried the graph, so d2 says nothing about partial coverage. It does show that the shared miss is a frontmatter line no arm thought to check.

#### Verdict

**The graph helps Haiku: no.** haiku-graph scored 45/52 against 46/52 for haiku-nograph; the rule needs at least 52.9 (1.15 x 46). d1 scored lower with the graph in one run only, so the "lower in both runs" clause is not triggered. It does not apply anyway, because the first condition already fails.

**It closes the gap: no gap to close.** haiku-nograph (46/52) is not within 5% under sonnet-nograph (44/52); it is 2 points above, at about 1/9 of Sonnet's cost per run. Per the rule, haiku-graph is judged on cost alone: it costs 14% more than haiku-nograph ($0.133 against $0.117) and scores one point less. **It fails that test.** The extra cost is all in the test tasks (+27%, more turns and Reads), not the CLI, which never ran.

**Confidence: low.** n=2 per cell, four tasks, one model pair. The set discriminates little: both test tasks saturate (20/20 in every arm, every mutant killed in all 12 runs), and d1 nearly so (47/48 over all runs). The 1-to-2-point differences between arms come from d1 haiku-graph run 2 and d2's herdr.md, so the ranking of the three arms is noise. Two findings are firm. First, Haiku with concept skills already does this work as well as Sonnet, at about 11% of the cost. Second, in this setup the graph arm does not reach the graph at all. The verdict measures the plugin's discovery on edit tasks, not the value of graph answers.

**What the data argues for in the epic's friction steps** (`.claude/epics/haiku-subagents-with-graph/EPIC.md`, step 2):

- **Trimming cross-concept CLI output: not yet.** Haiku made no CLI calls here, so output size had no part in any cost. 043's +62% on cross still stands for read-only questions.
- **Discovery is the open question, and a primer is the step that tests it.** On edit tasks Haiku took 2 of 8 chances to load the retrieval skill and none to use it. A primer built from the task text at subagent start puts graph output in front of it without that choice. Whether that output helps is untested on this set: with Haiku-nograph already at or above Sonnet, the tasks would need to be harder (unsaturated test tasks, scribe tasks whose stale docs a grep misses) before a primer could show a gain. The user decides on both.

#### Method notes (bench changes during this run)

1. **Test summaries.** `nodeTestSummary` (`bench/lib.mjs`) read only TAP summaries (`# pass N`). The user's Node prints spec-reporter summaries (`ℹ pass N`), so every test case graded 0 in the t1 pilot. It now accepts both.
2. **Edit permission mode.** Edit cases now run under `--permission-mode bypassPermissions` with `--tools Bash,Read,Grep,Glob,Skill,Edit,Write` instead of `dontAsk`. Claude Code 2.1.312 refuses every Edit under the protected `.claude/` dir in `dontAsk`, even with an explicit `Edit(**/.claude/skills/**)` allow rule. A new validity check marks a run invalid if its init event lists any other tool; the paid run's init events listed exactly those seven. Read-only cases (042/043) keep `dontAsk`.
3. **Maestro path.** The runner's default maestro clone is `~/gits/maestro`; on this machine it is `~/Documents/gits/maestro`, so the runs set `MAESTRO_DIR`.

## Ticket 051: do concept skills and graph answers help Haiku on harder edit tasks (bench/, plan and rule written before any paid run)

Question: 044 found that the test tasks saturated (20/20 in every arm), that `haiku-graph` never called the CLI, and that `haiku-nograph` (46/52) matched `sonnet-nograph` (44/52) at about 1/9 of the cost. So 044 measured the plugin's discovery on easy tasks, not the value of the concept skills or of a graph answer. 051 uses harder tasks and separates the two effects.

### Tasks (`--set 051`, 36 points per run)

`d2-scribe-spawn-cap` stays from 044 as the deliberate hard case: every arm, Sonnet included, left the stale cap in `maestro-manager/SKILL.md`'s frontmatter `description`. The other four are new, at the same maestro pin `3814a30`, and need several modules each.

| id | kind | points | what is hard |
|---|---|---|---|
| `d2-scribe-spawn-cap` | scribe | 8 | frontmatter miss; two plugin docs outside every concept's globs |
| `t3-test-session-sweep` | test | 6 | `sweepStaleSessions`: idleness is the newest child mtime, own session, future mtime, worktree-moved sessions (pointer plus `sessionDirsFor`), `deleteSession` claim cap and reasons. 1 point green plus 5 mutants |
| `t4-test-channel-lanes` | test | 6 | `pendingLanes` current/stranded split by live-session `run_id`, `sweep` of `.consumed/` and the age cap. 1 point green plus 5 mutants |
| `d3-scribe-channel-age-cap` | scribe | 9 | `CHANNEL_AGE_CAP_MS` 14 to 7 days; one stale "14-day age limit" sits in a doc outside every concept's globs, split across a line break |
| `d4-scribe-sweep-idle-cap` | scribe | 7 | `SESSION_SWEEP_IDLE_CAP_MS` 24h to 48h; stale "24h" appears in a table, a heading and "removable a day later" |

**What the graph can store for d2 to d4 (tried at $0, richest real output kept).** Constants are not graph vertices (`query impact <CONSTANT>` exits 6), so `impact` can only show the function that reads the constant. `code-graph search` was tried for the constant, the doc wording and the concept. It returns the code that reads the constant plus pointers to the **concept SKILL.md files** that matched (d2: `task-queue`; d3: `maestro-architecture`; d4: `claude-session-bridge`), not the stale lines inside them. The docs outside every concept's globs (`maestro-manager/SKILL.md`, `tools-tasks-runtime.md`, and the log-view skill in d4) never appear. So each scribe oracle is one `search` plus one `impact`, captured by `bench/capture-oracle.mjs` (`proxy_cmd` plus `proxy_extra`), and nothing else is added. If it stays thin in the pilot, the scribe-side verdict measures this limit of the graph: a primer built from the graph cannot name the stale docs that sit outside the concepts. The oracle bounds what a primer could give; no context the graph cannot produce is pasted in. The test tasks are where a graph answer can matter (what `sweepStaleSessions` and `pendingLanes` reach).

### Arms

- `haiku-nograph`: Haiku 5.5, concept skills, Grep. Maestro's subagent today.
- `haiku-noskills`: as `haiku-nograph` with the case's concept skills stripped from the workspace by `bench/strip-concept-skills.mjs` (the non-concept `keep_skills` stay).
- `haiku-oracle`: as `haiku-nograph`, plus the stored graph output for the case (`bench/oracle/<case>.txt`, captured at $0 from `proxy_cmd` and `proxy_extra`) pasted into the prompt in a `<code-index>` block. The model needs no plugin and no CLI call.
- `sonnet-nograph`: Sonnet 5.5, concept skills, Grep.

No arm has the code-graph plugin. The runner checks each run: concept skills absent only in `haiku-noskills`, the stored output in the prompt of `haiku-oracle` only, and no code-graph plugin in any init event. A run that fails a check is invalid and not counted.

### Decision rule (fixed before any result)

The user confirms the final numbers and the cap at pilot time, from the pilot's cost and saturation; anything changed then is written here before the paid run.

Points are summed per arm over its valid runs, in two groups and overall. At 2 runs per task: **test** (t3, t4) is 24 points, **scribe** (d2, d3, d4) is 48, **overall** is 72. For an arm, *missed* is the group's maximum minus its points. A task is *saturated* if every arm scores full marks on it in every valid run.

- **Spend cap: $8 in all, pilot included.** Per run cap `--run-budget 0.75`. The pilot is capped at $2. No run starts once spent plus the run budget would pass the cap.
- **Recovery.** Arm X *recovers* from a baseline B in a group if `missed(B) - missed(X)` is at least one third of `missed(B)` and at least 3 points (the absolute floor). The rule is on missed points, not a ratio of points, because a ratio of 1.15 passes the ceiling above 87% (044 scored 46/52 = 88%).
- **Cannot discriminate.** If the baseline B misses fewer than 3 points in a group, the verdict for that group is **inconclusive (saturated)**: report it, neither pass nor fail. A group where X misses at least 3 more points than B is **hurts**; anything else is **no effect shown**.
- **Skills help**: X = `haiku-nograph`, B = `haiku-noskills`. On a pass, skills help on points. On no effect shown, skills help on cost if `haiku-nograph` costs at least 20% less per run at no points lost.
- **Graph answers help**: X = `haiku-oracle`, B = `haiku-nograph`. On no effect shown, graph answers help on cost if `haiku-oracle` costs at least 20% less per run at no points lost.
- **Gap to Sonnet**: the gap is `missed(haiku-nograph) - missed(sonnet-nograph)`. If the gap is under 3 points, there is no gap; report it and judge the other arms on cost. Otherwise an arm closes the gap if it recovers at least half of it, at less than half of Sonnet's cost per run.
- **Per group, not only overall.** Every verdict above is given for test, for scribe and overall, and the epic's per-agent model recommendation (test agent, scribe agent) follows the group verdict. The overall verdict never overrides a group verdict: a thin scribe oracle must not dilute a test-side gain, and a test-side gain must not hide a scribe-side null.
- **Saturation**: after the pilot, a task that is saturated in every arm is dropped from the paid run (it cannot discriminate). If fewer than three tasks remain unsaturated, or a whole group is saturated, say so: that group's verdicts are inconclusive and the next step is harder tasks, not more runs.
- **Hard case**: d2 is reported on its own, with the frontmatter line named, whatever the verdict.
- Report per task and arm: points, grade detail (surviving mutants, stale docs), cost, turns, Edit/Write counts, protected files restored. Then a plain verdict per rule above with confidence at n=2. Results go below this section, only after the paid run.

#### Results template (filled in only after the paid run)

| group | arm | valid runs | points / max | missed | cost per run |
|---|---|---|---|---|---|
| test, scribe, overall | haiku-nograph, haiku-noskills, haiku-oracle, sonnet-nograph | | | | |

| group | skills help (nograph vs noskills) | graph answers help (oracle vs nograph) | gap to Sonnet (nograph vs sonnet) |
|---|---|---|---|
| test | pass, no effect shown, hurts or inconclusive (saturated) | same | gap in points; arms that close it |
| scribe | same | same | same |
| overall | same | same | same |

### Pilot outcome and paid-run plan (decided with the user before the paid run)

The pilot ran 20 runs (1 per cell, 5 tasks x 4 arms), all valid, $0.818 of the $2 cap. Pilot points per arm: `haiku-nograph` 33/36, `sonnet-nograph` 31/36, `haiku-noskills` 16/36, `haiku-oracle` 29/36. Per task (nograph / sonnet / noskills / oracle): d2 6/4/2/4 of 8, t3 5/5/6/4 of 6, t4 6/6/6/6 of 6, d3 9/9/2/8 of 9, d4 7/7/0/7 of 7. These are one run per cell: read them as a plan input, not a result.

Three decisions, each a deviation from the plan above and each made before any paid run:

1. **Task set: t4 is dropped.** It scored full marks in every arm, so the saturation rule drops it. The paid run uses d2, t3, d3 and d4 (four tasks, above the minimum of three). The test group is then one task (t3); its verdicts rest on t3 alone and say so.
2. **Sonnet is dropped from the paid run (deviation).** Reason: Haiku is at or above Sonnet on both measurements (044: 46 vs 44 of 52; this pilot: 33 vs 31 of 36), so a paid Sonnet run would not change the gap question, and Sonnet was about 78% of the pilot's spend ($0.614 of $0.818, about $0.123 per run against about $0.014 for `haiku-nograph`). The "gap to Sonnet" verdict uses the pilot and 044 as its reference, at n=1 for the pilot. I read Sonnet's d2 pilot transcript: its 4/8 is thoroughness, not a grader blind spot (it edited with `sed -i` through Bash, which the grader counts; it left the `herdr.md` cap at "up to 5 at a time"; it did not search `plugins/` for the phrase). The savings go to noise: 4 runs per Haiku arm (3 arms x 4 tasks x 4 runs = 48 runs, about $0.60 expected at the pilot's per-run costs). At 4 runs the maxima are test 24, scribe 96 and overall 120. The rule above is otherwise unchanged; with no Sonnet arm in the paid run, its gap clause is judged against the pilot and 044 figures.
3. **`haiku-noskills` on the scribe group is confounded.** `bench/strip-concept-skills.mjs` removes the concept SKILL.md files that the scribe tasks must edit (the grader reports them "missing", for example `maestro-architecture/sub-concepts/channels.md` in d3), so that arm cannot do the scribe task whatever it knows: 4/24 against 22/24 in the pilot is mostly the strip. **"Skills help" is decided on the test group only.** The scribe-group skills verdict is reported as confounded, not as a pass. Whether to keep those files on disk while removing them as loadable skills is left for a later ticket; it would change the arm, so it is not done here.

**Record the oracle's direction.** In the pilot `haiku-oracle` scored below `haiku-nograph` (29 vs 33 overall; scribe 19 vs 22 of 24, test 10 vs 11 of 12). The paid-run report states the direction of oracle against nograph for each group, even when the rule's verdict is inconclusive (saturated) or no effect shown, because the primer ticket (052) is gated on it.

### Commands (from a plain terminal at the repo root)

All use the pinned maestro clone. Since ticket 053 the scripts find it themselves (`~/Documents/gits/maestro`, then `~/gits/maestro`); set `MAESTRO_DIR` only to point elsewhere. The 051 runs above were made before 053 landed, with `MAESTRO_DIR=$HOME/Documents/gits/maestro` set by hand.

1. $0 grader proof (run in the worktree, all green):

   ```
   node bench/edit-check.mjs --set 051
   ```

2. $0 preflight over all four arms. It checks the model, Edit/Write in the tools, skills present or stripped, and no code-graph plugin. It must be run by the user: it spawns `claude`, which the agent sandbox blocks.

   ```
   node bench/run.mjs --set 051 --arms haiku-nograph,haiku-noskills,haiku-oracle,sonnet-nograph --init-check
   ```

3. Pilot, 1 run per cell, 5 tasks x 4 arms = 20 runs, cap $2:

   ```
   node bench/run.mjs --set 051 --arms haiku-nograph,haiku-noskills,haiku-oracle,sonnet-nograph --runs 1 --budget 2 --run-budget 0.75
   ```

   Read each `report.md`: every run valid, no Edit or Write refused, then apply the saturation rule and decide the tasks with the user.

4. Paid run (as decided in "Pilot outcome and paid-run plan"): 3 Haiku arms, 4 runs per cell, one command per kept task because `--only` takes one substring (t4 dropped, Sonnet dropped). Expected spend is about $0.60 in all; each command has a `--budget 1` ceiling, so the four together cannot pass $4, and with the pilot's $0.818 the ticket stays far under the $8 cap:

   ```
   node bench/run.mjs --set 051 --only d2-scribe --arms haiku-nograph,haiku-noskills,haiku-oracle --runs 4 --budget 1 --run-budget 0.75
   node bench/run.mjs --set 051 --only t3-test --arms haiku-nograph,haiku-noskills,haiku-oracle --runs 4 --budget 1 --run-budget 0.75
   node bench/run.mjs --set 051 --only d3-scribe --arms haiku-nograph,haiku-noskills,haiku-oracle --runs 4 --budget 1 --run-budget 0.75
   node bench/run.mjs --set 051 --only d4-scribe --arms haiku-nograph,haiku-noskills,haiku-oracle --runs 4 --budget 1 --run-budget 0.75
   ```

- Usage-limit (429) runs are not counted. Rerun them with `node bench/run.mjs --rerun bench/results/<timestamp>`.
- The runner stops at the second invalid run; report instead of retrying.

### Results (paid run)

Run as planned in "Pilot outcome and paid-run plan": 4 commands (d2, t3, d3, d4), 3 Haiku arms, 4 runs per cell, 48 runs, all valid, no usage-limit reruns, init checks matched every arm. Paid spend $0.614 (d2 $0.118, t3 $0.206, d3 $0.168, d4 $0.122); with the pilot's $0.818 the ticket spent $1.43 of the $8 cap. Result directories: `bench/results/2026-10-30T15-08-46-226Z` (d2), `2026-10-30T15-23-20-860Z` (t3), `2026-10-30T15-48-50-730Z` (d3), `2026-10-30T16-04-18-256Z` (d4); the pilot is `2026-10-30T12-45-30-980Z`. `bench/results/` is gitignored. Sonnet was not run (decision 2 above).

**Per task and arm** (points over 4 runs, each run in brackets; cost per run):

| task | max | haiku-nograph | haiku-noskills | haiku-oracle |
|---|---|---|---|---|
| d2-scribe-spawn-cap | 32 | 18 (6, 4, 4, 4), $0.009 | 14 (2, 2, 6, 4), $0.010 | 16 (4, 4, 4, 4), $0.010 |
| t3-test-session-sweep | 24 | 20 (4, 4, 6, 6), $0.018 | 22 (6, 5, 6, 5), $0.014 | 21 (5, 6, 5, 5), $0.019 |
| d3-scribe-channel-age-cap | 36 | 36 (9, 9, 9, 9), $0.014 | 8 (2, 2, 2, 2), $0.008 | 35 (9, 9, 9, 8), $0.019 |
| d4-scribe-sweep-idle-cap | 28 | 26 (7, 5, 7, 7), $0.012 | 0 (0, 0, 0, 0), $0.007 | 28 (7, 7, 7, 7), $0.011 |

**Per group and overall** (the rule's groups: test is t3 alone, scribe is d2 + d3 + d4):

| group | max | arm | points | missed | cost per run |
|---|---|---|---|---|---|
| test | 24 | haiku-nograph | 20 (83%) | 4 | $0.018 |
| test | 24 | haiku-noskills | 22 (92%) | 2 | $0.014 |
| test | 24 | haiku-oracle | 21 (88%) | 3 | $0.019 |
| scribe | 96 | haiku-nograph | 80 (83%) | 16 | $0.012 |
| scribe | 96 | haiku-noskills | 22 (23%, confounded) | 74 | $0.009 |
| scribe | 96 | haiku-oracle | 79 (82%) | 17 | $0.014 |
| overall | 120 | haiku-nograph | 100 (83%) | 20 | $0.013 |
| overall | 120 | haiku-noskills | 44 (37%, scribe part confounded) | 76 | $0.010 |
| overall | 120 | haiku-oracle | 100 (83%) | 20 | $0.015 |

**Verdicts** (the rule above, at n=4 per cell; the paid run has no Sonnet arm):

| group | skills help (nograph vs noskills) | graph answers help (oracle vs nograph) | gap to Sonnet (nograph vs sonnet) |
|---|---|---|---|
| test | inconclusive (saturated): the baseline misses 2 of 24, under the floor of 3. Direction against skills: nograph 2 points lower and about 25% costlier per run | no effect shown: oracle recovers 1 of nograph's 4 missed points (needs at least a third and at least 3). Direction slightly positive (21 vs 20), costs 7% more | no gap (pilot, n=1) |
| scribe | confounded, no verdict: the strip deletes the concept SKILL.md files the tasks edit (noskills 22/96 mostly "missing" files), so the mechanical recovery of 58 of 74 missed points measures the strip | no effect shown: oracle 79 vs 80, misses 1 more point, costs 14% more. Direction flat, slightly negative | no gap (pilot, n=1) |
| overall | not decided (rule 3 above: the test group decides it, and it is inconclusive) | no effect shown: tied, 100 vs 100 of 120; oracle costs about 11% more per run | no gap |

**Plain verdicts**

1. **Skills help? Not shown, and not refuted.** The only clean comparison is the test group (t3 alone), where `haiku-noskills` is already at 92%, so it cannot tell. Nothing in it says skills raise Haiku's edit scores; on cost, nograph was about 25% more expensive per run there. The scribe numbers are an artifact of the strip and are not evidence. Confidence: low. A skills test on the scribe side needs a strip that keeps the edited SKILL.md files on disk while hiding them as loadable skills (a new ticket).
2. **Graph answers help? No gain measured.** Oracle ended level with nograph overall (100 vs 100 of 120) and mixed per task: oracle minus nograph is d2 -2, t3 +1, d3 -1, d4 +2. It cost about 11% more per run, so there is no cost credit either. Where there was headroom (d2 misses 14 of 32, t3 misses 4 of 24) the oracle did not recover it. Confidence: moderate that a large effect is absent on these tasks; low for a small one. The scribe oracle is thin by design (search reaches concept SKILL.md files, not the stale lines, and docs outside every concept's globs never appear), so the scribe-side null measures that limit of the graph. **Direction for ticket 052 (primer), recorded as required: flat to slightly negative (oracle 100 vs nograph 100 overall; scribe 79 vs 80; test 21 vs 20).** The paid run gives no support for a primer on these tasks.
3. **Gap to Sonnet? No gap.** The paid run did not rerun Sonnet. The reference is the pilot (Haiku nograph 33 vs Sonnet 31 of 36, n=1) and 044 (46 vs 44 of 52). The gap `missed(haiku-nograph) - missed(sonnet-nograph)` is -2, under 3, so there is no gap; Sonnet cost about 9x more per run ($0.123 vs $0.014 in the pilot). Sonnet's pilot d2 score (4/8) equals Haiku's paid d2 mean (4.5/8). Confidence: low to moderate, since Sonnet has one run per task. The data do not support moving the test or scribe agent to Sonnet.

**Hard case, d2.** The stale cap is the "(up to 5 at once; ...)" phrase in the frontmatter `description` of `plugins/maestro/skills/maestro-manager/SKILL.md`. Across the pilot and the paid run it was fixed 0 of 5 times by `haiku-nograph`, 0 of 5 by `haiku-oracle`, 0 of 1 by `sonnet-nograph`, and 2 of 5 by `haiku-noskills` (paid runs 3 and 4). The oracle never pointed at it (the doc is outside every concept's globs). I do not know why noskills fixed it more often; at n=5 it may be chance, or the arm without concept skills read `maestro-manager/SKILL.md` directly. `herdr.md` ("up to 5 at a time") was also missed in most runs of every arm.

**What the set measures.** d3 saturates for `haiku-nograph` (36/36) and t3 is close to the ceiling (83% to 92%), so only d2 has real headroom. The scribe group decides little about skills because of the strip. These tasks mostly measure how thoroughly a model searches for every mention of a changed fact.

## Ticket 066: does a Haiku or a primed reviewer catch seeded bugs as well as a plain Sonnet reviewer (bench/, plan and rule written before any paid run)

Question: 051 found no gain from a graph primer on edit tasks. Review is a different job: read a diff, find what is wrong. A reviewer who sees the changed symbols, their callers and the new cross-concept edges might catch cross-file breakage that a diff alone hides. 066 measures that, and whether Haiku (about 1/9 of Sonnet's cost per run in 044/051) can review as well. Review mode is `bench/review-run.mjs` (separate from `bench/run.mjs`); setup, cases, graders, primer and validity rules are in `bench/README.md`, "Review mode (ticket 066)". Maestro is pinned at `3814a30`, the no-graph workspace from `git archive`.

### Tasks (15 cases, `bench/review-cases.mjs`)

A case is a diff against the pinned tree: the planted change is applied to the workspace (the reviewer reads the files as changed) and the stored diff is the prompt. Bugs are planted by `replaceOnce`, so a stale pin fails loudly.

| id | category | what is planted |
|---|---|---|
| `r-l1-future-mtime` | local | `isAbandoned`: `Math.abs(idle)` makes a future mtime read as idle |
| `r-l2-first-entry` | local | `sweepStaleSessions`: `readdirSync(dir).slice(1)` skips the first entry |
| `r-l3-no-log-live` | local | `isSessionLive`: the catch returns true, so a session with no log reads live |
| `r-x1-set-return` | cross | `readAllProjectTags` returns a Set; callers in `installRuntime` and others still index it as an object |
| `r-x2-sqlite-edge` | cross | `handoff-channels.ts` newly imports `project-tags.ts` (node:sqlite) and reads it at load, which its header says it must never pull in |
| `r-x3-arg-swap` | cross | `isSessionLive` parameters swapped; callers (`claimTask`, `readClaims`) pass the old order |
| `r-l4-and-guard` | local | `sweepStaleSessions`: the skip guard `\|\|` becomes `&&`, so the caller's own session is no longer skipped |
| `r-l5-min-activity` | local | `lastActivityMs`: `Math.max` becomes `Math.min`, so the oldest child mtime decides and an active session reads idle |
| `r-x4-claim-key` | cross | `readClaims` strips ".md.json" instead of ".json"; callers two hops out (`listTasks`, `showEpic`, `readyTasks`) look claims up by the full ".md" name, so no claim shows |
| `r-x5-delete-cap` | cross | `SESSION_DELETE_IDLE_CAP_MS` points at the 24h sweep cap instead of the 15-minute claim cap; `deleteSession`, `listDeletableSessions` and the IPC x on a tab inherit it |
| `r-c1-inline-idle` | clean | an equivalent inline of a helper in `session-sweep.ts` |
| `r-c2-doc-grammar` | clean | a comment-only wording change in `claims.ts` |
| `r-c3-regex-suffix` | clean | `slice(0, -".json".length)` becomes `replace(/\.json$/, "")` on names already filtered to `.json` |
| `r-c4-split-guard` | clean | one `\|\|` guard in `isAbandoned` split into two `if` returns with the same result |
| `r-c5-comment-hours` | clean | a comment says "24-hour" instead of "24h" |

Per run (one pass over the 15 cases) the planted total is 5 local, 5 cross, 10 overall, with 5 clean diffs. Local means the defect is visible in the changed lines; cross means it only shows from code outside the diff (callers, a header contract, a different runtime). Each bug is graded by a regex pair, file named and defect described, on the FINDINGS list at the end of the review (`FINDINGS: none` is a valid answer). Each grader is unit-tested in `bench/review.test.mjs` against a known-good and a known-bad review text per case. A finding that says the code is fine or correct, or that there is no bug, is not credited even if it names the right keywords (the check is a phrase list: "is fine", "correct as written", "no bug", a bare ", correct," clause; "incorrect" is not matched, so a real finding that says it is incorrect still counts; a phrasing the list misses can still be credited, which is why the transcripts are read), and a spawn run is valid only if the subagent messages in the transcript show a Haiku model (the Agent call's own model field counts only when the stream has no subagent message). A finding that matches no planted bug is counted as *extra*; every finding on a clean diff is a *false alarm*.

### Arms

- `sonnet-nograph` (baseline): Sonnet 5.5, Read/Grep/Glob/Bash, the diff in the prompt, no primer.
- `sonnet-diff-primer`: as the baseline plus the diff primer in a `<diff-primer>` block.
- `haiku-diff-primer`: Haiku 5.5 with the same prompt as `sonnet-diff-primer`.
- `sonnet-spawns-haiku`: Sonnet 5.5 with the Agent tool, told to delegate the reading and the first pass to a Haiku subagent and then give the findings.
- `haiku-nograph` (optional, `--arms` to add): Haiku 5.5, no primer. It separates the model effect from the primer effect for Haiku.

No arm has the code-graph plugin or CLI. The tool set is pinned by `--tools` per arm; the Agent tool exists only in `sonnet-spawns-haiku`.

**The primer** is generated at $0 by `node bench/review-prep.mjs` from the diff and the pre-change index of the pinned tree only (never from the bug list or the grader): the changed symbols with their line ranges and concept (`query file`), their callers to depth 2 (`query impact`), which callers no test file names, the cross-concept edges the diff adds (new relative imports resolved to a vertex of another concept), and the existing cross-concept edges of the touched concepts (`query cross`). Per-case output is stored as `bench/review/<id>.primer.txt` beside `<id>.diff` and committed, so the primer a run saw is auditable; `--check` regenerates and reports any drift. The runner refuses a run whose stored diff differs from the one computed from the workspace.

### Validity

A run is invalid, not counted, if: the init event shows another model or tool set than the arm's, an arm other than the spawn arm lists the Agent tool or calls it, or the shared bench checks fail (seccomp, error result, concept skills missing, code-graph present). **A `sonnet-spawns-haiku` run is invalid unless the transcript shows a Haiku subagent was started**: an Agent call whose model is Haiku, or a subagent message (`parent_tool_use_id` set) from a Haiku model. A Sonnet that reviews alone is a `sonnet-nograph` run and does not count. The runner stops on a usage limit, on seccomp, and on a second invalid run.

### Decision rule (fixed before any result)

The cap ($10), pilot cap ($1.50), per-run cap ($0.40) and 2 runs per cell are the user's. **Pre-registration: the paid run is measured against the commit that holds this section.** This section cannot name its own commit, so that sha is written into the first results entry below once the paid run is made. The cases, graders, arms and rule are as they stand at that commit. Any change after the pilot, to a case, a grader, a number or a rule, is recorded here as a post-pilot amendment with its date and reason, before the paid run starts; an unrecorded change invalidates the comparison to that commit.

Bugs found are summed per arm over its paired valid runs (see the cap bullet), in three groups: **local**, **cross** and **overall**. For an arm, *missed* is planted minus found. Baseline B = `sonnet-nograph`.

- **Spend cap (set by the user): $10 in all, pilot included** (`--budget 10`), per run cap `--run-budget 0.40`. The pilot is capped at $1.50. No run starts once spent plus the run budget would pass the cap. **2 runs per cell**: 15 cases x 4 arms x 2 = 120 runs, so each arm faces 10 local, 10 cross and 10 clean-diff reviews. The runner loops run number outermost, so a cap stop leaves a whole first pass. At the Sonnet cost seen in 051 (about $0.12 per run) the 90 Sonnet-model runs cost about $11 and the cap may bind in the second pass; the report scores only paired cells: a (case, run) cell counts only when every arm planned there has a valid run, so a cap stop or an invalid run drops that cell for all arms and every arm is scored on the same cells. The report prints how many valid runs were left out. The missing cells can be rerun with `--only` and `--arms`; a rerun is its own invocation, so combine it by hand only if the plan is the same.
- **Matches the baseline.** Arm X *recovers* in a group if `missed(B) - missed(X)` is at least one third of `missed(B)` and at least 3 (the 051 rule). A cheaper arm that does not recover is read with the **hurts** line below: if it does not miss at least 3 more than B, it is reported as "no effect shown" next to its lower cost, not as a match.
- **Cannot discriminate.** If B misses fewer than 3 bugs in a group, the verdict for that group is **inconclusive (baseline misses under 3)**. If X misses at least 3 more than B, it **hurts**; anything else is **no effect shown**. Arms with different numbers of valid runs are not compared.
- **Per category, and overall never overrides a category.** Every verdict is given for local, for cross and overall. A primer gain on cross must not be hidden by a local tie, and an overall pass must not stand if a category hurts.
- **Saturation guard, written before the pilot.** The rule above is useless if the baseline finds everything, so the cases are built so `sonnet-nograph` should plausibly miss at least 3 per category over the planned runs (5 bugs x 2 runs = 10 planted per category; 3 misses is 30%):
  - *Local* (`l1` to `l5`): the changed line is correct-looking and only wrong given a convention stated elsewhere. `l1` (`Math.abs` of an idle time) and `l3` (`catch` returns `true`) look like defensive code; `l4` is one operator (`||` to `&&`) in a guard whose intent is two lines away; `l5` is `Math.max` to `Math.min` in a loop that reads as a plausible "oldest" scan; `l2` is `slice(1)` in a loop that looks like it skips `.`. A grep-and-read reviewer that does not trace what the value feeds waves these through, the same way 051's Sonnet left stale docs.
  - *Cross* (`x1` to `x5`): the diff does not show the break. `x4` breaks lookups two hops away (the key is read by `listTasks`, `showEpic` and `readyTasks`; the last two have no test naming them), `x3` swaps two `string` parameters that still type-check, `x5` changes a constant whose meaning lives in a comment 20 lines above and whose consumers are the IPC delete path, `x1` needs the callers of `readAllProjectTags` in four files, `x2` needs the bundling contract in a header. Each needs a grep for callers, which a plain reviewer that trusts the diff does not do.
  - These are priors, not results. If the pilot contradicts them, the stop rule below applies.
- **Stop rule before the paid run.** The pilot samples 2 of the 5 local bugs, 2 of the 5 cross bugs and 1 clean diff with `sonnet-nograph` (list below). Each pilot bug stands for 5 planted bugs of its category in the paid run (10 planted per category over 2 runs, from 2 sampled), so extrapolated misses = pilot misses of the category x 5. Under 3 extrapolated misses means 0 misses in the 2 sampled bugs: that category cannot discriminate on this evidence, so do not spend the paid run. Any miss extrapolates to 5, which clears the floor of 3. This rests on 2 bugs per category and one reviewer run each, so it is a coarse screen, not an estimate: it catches a saturated category and nothing finer. Harden or add cases for that category (a caller two hops away, an untested caller, a subtler condition), regenerate `bench/review/` with `node bench/review-prep.mjs`, rerun the offline checks and a new pilot, and write the change here. The same applies if the baseline already finds nothing in a category (floor): add easier cases. A pilot is a rule input, not a result.
- **False alarms and cost beside every verdict.** For each arm: findings on the 5 clean diffs (false alarms), per run and in total, so the figure rests on `valid runs x 5` clean reviews per arm (2 runs x 5 clean diffs = 10 per arm, fewer when a cell is left out as unpaired; the report prints the count beside the number), extra findings on bug diffs, and cost per run, each next to the baseline's. A verdict that finds more bugs at more false alarms is reported as such; it is not a pass for use as a reviewer until the false-alarm count is stated. Cost saving: X is cheaper if its cost per run is at least 20% under B's.
- **Delegation** (`sonnet-spawns-haiku`): judged on the same rule against B, with cost beside it; valid runs only.
- **Report per case and arm:** bugs found of planted, findings, extras, false alarms, structured or not, cost, turns. Then a plain verdict per group with confidence at n=2 per cell (small: say so). Results go below this section, only after the paid run.

#### Results template (filled in only after the paid run)

| arm | valid runs | local found / planted | cross found / planted | overall | false alarms (clean runs) | extra | cost per run |
|---|---|---|---|---|---|---|---|
| sonnet-nograph, sonnet-diff-primer, haiku-diff-primer, sonnet-spawns-haiku | | | | | | | |

| arm vs baseline | local | cross | overall | false alarms vs baseline | cost vs baseline |
|---|---|---|---|---|---|
| each non-baseline arm | helps, no effect shown, hurts or inconclusive | same | same | n vs n | percent |

### Preflight, pilot and paid run (all from a plain terminal at the repo root; the agent that built this could not run them)

`claude` is not on the PATH inside the agent sandbox, so none of the following was run when the bench was written: the `--init-check` preflight failed with `spawn claude ENOENT`, and no pilot was run. The unit tests, `review-prep.mjs --check` and `review-run.mjs --dry` all pass at $0.

1. `node --test bench/*.test.mjs` (offline).
2. `node bench/review-prep.mjs --check` (offline; exits non-zero if a stored diff or primer drifted).
3. `node bench/review-run.mjs --dry` (offline; prints each run's prompt size and `claude` args).
4. **$0 preflight per arm**, with the API endpoint pointed at a dead address, checks model, tool set and plugins from the init event: `node bench/review-run.mjs --init-check --arms sonnet-nograph,sonnet-diff-primer,haiku-diff-primer,sonnet-spawns-haiku,haiku-nograph`.
5. **Pilot**, capped at $1.50 in all (a full 60-run pass would cost about $7, so the pilot is two parts and samples cases; `--only` takes a comma-separated list of id substrings). (a) Saturation check on the baseline, $1.10: `node bench/review-run.mjs --runs 1 --budget 1.1 --run-budget 0.4 --arms sonnet-nograph --only r-l1,r-l4,r-x3,r-x4,r-c1`. That is 2 local, 2 cross and 1 clean case, about $0.60 at $0.12 per run, so the run-budget reserve (no run starts once spent plus $0.40 passes $1.10) does not cut it short unless runs cost over about $0.17 each (the fifth run would then not start); the runner plans them in case-file order (l1, x3, l4, x4, c1), so the clean case is the one dropped if the cap stops it. (b) Spawn validity on one case, $0.40: `node bench/review-run.mjs --runs 1 --budget 0.4 --run-budget 0.4 --arms sonnet-spawns-haiku --only r-x3`; an invalid spawn run is listed in the report. (a) plus (b) is at most $1.50.
6. **Paid run**, after the user confirms the numbers: `node bench/review-run.mjs --runs 2 --budget 10 --run-budget 0.4`. Add `--arms sonnet-nograph,sonnet-diff-primer,haiku-diff-primer,sonnet-spawns-haiku,haiku-nograph` to include the optional arm. Rerun missing cells after a usage limit with `--only` and `--arms`.

### Post-pilot amendment (2026-11-05, ticket 068)

The sections above are the pre-pilot plan and stay as written, including the decision rule and the stop rule. This amendment changes cases, arms and numbers only, and is recorded before any paid run.

**Pilot A (user-run, 2026-11-05).** Results `bench/results/review-2026-11-05T16-16-04-363Z`, spend $0.335. `sonnet-nograph` found 4 of 4 sampled bugs (2 of 2 local, 2 of 2 cross) and raised no false alarm on the clean diff, mostly in 2 turns at about $0.07 per run.

**Stop rule outcome.** The stop rule fired for both categories (0 misses in the 2 sampled bugs, so under 3 extrapolated misses). No paid run on the old cases. The user chose to harden the cases.

**Hardened cases (15, `bench/review-cases.mjs`).** Cross-file bugs now break only outside the diff; local bugs are boundary, ordering or wrong-default mistakes. Each bug case carries `review.source`, the maestro history or invariant its kind comes from. The old ids are replaced; the stored diffs and primers in `bench/review/` are regenerated.

| id | category | what is planted | where the bug kind comes from |
|---|---|---|---|
| `r-l1-resumable-clear` | local | `"clear"` added to `RESUMABLE_END_REASONS` in `session-paths.ts` | 077 / bf86ba8, resumable SessionEnd reasons |
| `r-l2-sweep-default-cap` | local | sweep default `idleCapMs` becomes `SESSION_DELETE_IDLE_CAP_MS` | wrong-default kind, as in the 051 d1-d4 cap tasks |
| `r-l3-count-before-remove` | local | `removed.push` moved before the `rmSync` loop, so the count includes failures | ordering kind, cf. a733966 |
| `r-l4-id-min-length` | local | `SESSION_ID_RE` `{1,128}` becomes `{0,128}` | 064 rule: validated never sanitised, empty rejected |
| `r-l5-empty-dir-zero` | local | `let newest = 0` instead of the directory's own mtime | "cannot tell = live" liveness rule |
| `r-x1-list-skips-worktree` | cross | `listSessionIds` skips sessions with a worktree pointer; `liveRunIds`, `pendingLanes`, the sweep and session-log break | 074 worktree pointers, dc0df43 / df66f1a session tabs |
| `r-x2-sqlite-edge` | cross | unchanged: `handoff-channels.ts` newly imports `project-tags.ts` (node:sqlite) | bundling contract in a header (kept from the first set) |
| `r-x3-claim-requires-name` | cross | `readClaimFile` requires `session_name`; claims written by the `maestro-task-status.cjs` twin without a name read as absent | 084 optional claim `session_name`, twin-parity fixes 809e023 / 161b91c |
| `r-x4-liveness-state-file` | cross | `isSessionLive` stats the state file instead of the log | 066 liveness rule |
| `r-x5-queue-root` | cross | `deleteTask` drops `mainCheckoutRoot(projectRoot)`, unlike `listTasks` and `closeTask` | 074 and 45a3583, the repo-root `.claude` queue |
| `r-c1-inline-idle`, `r-c3-regex-suffix`, `r-c4-split-guard` | clean | kept | |
| `r-c6-drop-exists-guard` | clean | a redundant `existsSync` removed in `isSessionLive` | new, a correct refactor |
| `r-c7-hoist-claude-dir` | clean | `claudeDir` hoisted in `deleteSession` | new, a correct refactor |

The comment-only clean cases `r-c2` and `r-c5` are dropped as trivial. Totals are unchanged: 5 local, 5 cross, 5 clean.

**Arms.** `sonnet-spawns-haiku` is dropped from the plan for now; its code and spawn-validity check are kept and tested, and it is added back with `--arms`. Planned arms: `sonnet-nograph` (baseline), `sonnet-diff-primer`, `haiku-diff-primer` and `haiku-nograph` (promoted from optional), so Haiku is compared with and without the primer. The delegation bullet of the decision rule applies only if the spawn arm is added back.

**Runs and caps (approved by the user).** 3 runs per cell: 15 cases x 4 arms x 3 = 180 runs, so each arm faces 15 local, 15 cross and 15 clean-diff reviews. Spend cap $13 in all, pilot included (`--budget 13`); pilot cap $1.10; per run cap $0.40. The 2 runs per cell, $10 cap and $1.50 pilot cap in the rule text above are superseded by these numbers. The estimate is about $10.7 (sonnet-nograph about $0.09, sonnet-diff-primer about $0.12, Haiku arms about $0.012 to $0.015 per run); if the cap binds, passes 1 and 2 (about $7.1) still complete.

**New pilot A sample (named before the pilot).** 2 local, 2 cross, 1 clean, `sonnet-nograph`: `r-l1-resumable-clear`, `r-l4-id-min-length`, `r-x1-list-skips-worktree`, `r-x4-liveness-state-file`, `r-c6-drop-exists-guard`. The stop rule above is applied to this sample before any paid run; with the new numbers the paid run is 3 runs per cell, so each pilot bug stands for 5 planted bugs of its category per pass, 15 over 3 passes, and a single miss still clears the floor of 3.

**Commands (from a plain terminal at the repo root).**

1. `node --test bench/*.test.mjs`, `node bench/review-prep.mjs --check` and `node bench/review-run.mjs --dry --runs 1` (offline).
2. $0 preflight over the four planned arms: `node bench/review-run.mjs --init-check`.
3. New pilot A, $1.10 cap: `node bench/review-run.mjs --runs 1 --budget 1.1 --run-budget 0.4 --arms sonnet-nograph --only r-l1,r-l4,r-x1,r-x4,r-c6`.
4. Paid run, only after the stop rule is applied to the new pilot A: `node bench/review-run.mjs --runs 3 --budget 13 --run-budget 0.4`.

**Grader change (2026-11-05, before any paid run).** The pre-paid-run review found that `gradeReview` matched a case's file regex against the whole finding text, so a finding on another file that merely used a word like "claims" was credited as a hit. It now matches the file regex against the path token (the text before the first `: `) only; the defect regex still reads the whole finding. This can only lower found counts, was fixed before any run on the hardened cases, and is pinned by a test (commit `f214e33`).

**Measured against commit:** `f214e33` (holds the cases, graders including the path-token file match, and arms; `550ca20` added the amendment and cases; later commits only record this sha). The paid run is measured against that commit; the cases, graders, arms, numbers and rules are as they stand there.

### Post-pilot amendment (2026-11-05, ticket 067, before any Haiku data exists)

Recorded before any paid run. It changes arms, the question and how verdicts are read; cases, graders, per-run cap and 3 runs per cell are as in the 068 amendment above (commit `f214e33`).

**Both pilot A screens.**

- 066 pilot A (results `bench/results/review-2026-11-05T16-16-04-363Z`, $0.335): `sonnet-nograph` 4 of 4 (2 of 2 local, 2 of 2 cross), no false alarm. That grader later turned out to credit wrong-file findings (fixed in `f214e33`).
- 068 pilot A on the hardened cases (results `bench/results/review-2026-11-05T18-12-18-331Z`, $0.467, user-run preflight passed): `sonnet-nograph` 4 of 4 (2 of 2 local, 2 of 2 cross) on `r-l1`, `r-l4`, `r-x1`, `r-x4`, 1 false alarm on `r-c6`, 6 extra findings, 3 to 8 turns, about $0.093 per run.

**Double stop-rule outcome.** The stop rule fired twice: 0 misses in the 2 sampled bugs of each category on the old cases and again on the hardened ones, so under 3 extrapolated misses in both categories, both times. The baseline is at the ceiling on the pilot sample. The user decided (2026-11-05) to stop hardening and spend the paid run on one question only: **does a Haiku reviewer miss clearly more than Sonnet?** This overrides the stop rule's "do not spend the paid run" on purpose, since the answer that is still open (Haiku against a ceiling baseline) is worth its cost.

**Planned arms (changed).** `sonnet-nograph` (baseline), `haiku-nograph` and `haiku-diff-primer`. `sonnet-diff-primer` is dropped: a primer cannot lift a baseline that is at the ceiling. `sonnet-spawns-haiku` stays unplanned (code and tests kept, add with `--arms`). `DEFAULT_REVIEW_ARMS` in `bench/review.mjs` now matches.

**Verdicts decided (rule change).** Any "recovers" verdict is declared **inconclusive in advance**: with the baseline at the ceiling no arm can show it helps, so none is claimed. Only **hurts** (an arm missing at least 3 more than `sonnet-nograph` in a category, per the committed rule) or **no effect shown** is decided, per category (local, cross) and overall, overall never overriding a category. False alarms on the clean diffs and cost per run are printed beside each verdict, as the committed rule says. The report's "helps" or "matches" wording, if it appears, is not a result of this run.

**Cross category is softer than intended.** `r-x3` and `r-x5` can be read off the changed line (the diff itself shows the inconsistency), so a cross miss rate measured here understates what a diff-only reviewer would miss on a real cross-file break. Read the cross verdict with that in mind.

**Runs and caps (the user's).** 3 runs per cell: 15 cases x 3 arms x 3 = 135 runs, so each arm faces 15 local, 15 cross and 15 clean reviews. Total cap $13 including both pilots; the pilots cost $0.335 + $0.467 = $0.802, so the paid run is `--budget 12.19` (about $12.2 of headroom); per run cap `--run-budget 0.40`.

**Cost estimate (from the pilot per-run figures).** `sonnet-nograph`: 45 runs x about $0.093 = about $4.2. Haiku arms: 90 runs x about $0.012 to $0.015 (from 051) = about $1.1 to $1.4. Total about $5.3 to $5.6 for the paid run, about $6.1 to $6.4 with both pilots, well under the $13 cap; the cap and the $0.40 per run cap cannot bind unless a run costs several times the pilot figure.

**Command (plain terminal, repo root).** Optional $0 preflight first: `node bench/review-run.mjs --init-check` (checks the three planned arms). Paid run: `node bench/review-run.mjs --runs 3 --budget 12.19 --run-budget 0.4`.

**Measured against commit:** `6fea03c` (holds this amendment and the new defaults; `pnpm verify` green on it; a later docs-only commit only records this sha). The pre-registration rule above applies: the cases, graders, arms, numbers and rules are as they stand there, with the changes in this amendment.

### Results (paid run)

User-run, 2026-11-05. Results `bench/results/review-2026-11-05T18-27-15-901Z` (gitignored; full report in `docs/test-report.md`). Measured commit `6fea03c` (the 067 amendment and the new defaults; `1b9c6ae` only records its sha). Command: `node bench/review-run.mjs --runs 3 --budget 12.19 --run-budget 0.4`. **Counted 135 of 135 valid runs** (no invalid run, 0 left out as unpaired), $3.363 spent of the $12.19 cap (the estimate was $5.3 to $5.6; Sonnet ran at $0.064 per run, below the pilots' $0.093). No arm had the code-graph plugin; `haiku-diff-primer` carried the stored primer.

**Per arm** (45 valid runs each: 15 local, 15 cross and 15 clean-diff reviews; "false alarms" counts findings on the clean diffs, over 15 clean runs):

| arm | local found | cross found | overall found | false alarms on clean diffs (15 clean runs) | extra findings on bug diffs and clean diffs | cost per run |
|---|---|---|---|---|---|---|
| sonnet-nograph | 15/15 | 15/15 | 30/30 | 3 | 18 | $0.064 |
| haiku-diff-primer | 15/15 | 15/15 | 30/30 | 8 | 22 | $0.006 |
| haiku-nograph | 15/15 | 15/15 | 30/30 | 10 | 42 | $0.005 |

The "30/30" is 15 local plus 15 cross planted bugs (5 bugs x 3 runs per category); every arm found every planted bug in every run, so missed is 0 for all three arms in every group.

**Verdicts under the amended rule** (hurts = the arm misses at least 3 more than `sonnet-nograph` in a category; otherwise no effect shown; "recovers" is inconclusive in advance, per the 067 amendment; overall never overrides a category):

| arm | local | cross | overall | false alarms vs baseline | cost per run vs baseline |
|---|---|---|---|---|---|
| haiku-diff-primer | no effect shown (missed 0 vs 0) | no effect shown (missed 0 vs 0) | no effect shown (missed 0 vs 0) | 8 vs 3 | -91% ($0.006 vs $0.064) |
| haiku-nograph | no effect shown (missed 0 vs 0) | no effect shown (missed 0 vs 0) | no effect shown (missed 0 vs 0) | 10 vs 3 | -92% ($0.005 vs $0.064) |

How the tool's label maps to the amended wording. The report prints "inconclusive (baseline misses under 3)" in each cell: that is the original "Cannot discriminate" clause of the committed rule, which the 067 amendment did not remove, so the tool's text was not changed and still applies. Read together with the amendment, it means the same thing as the amended outcome here: no Haiku arm misses 3 or more bugs more than the baseline (the difference is 0, so **no hurts verdict in any group**), and nothing else can be decided because the baseline missed nothing. "No effect shown" is the amended wording for that; it is a statement about the absence of a measured gap on saturated cases, not evidence that Haiku equals Sonnet. To be explicit: the tool prints "inconclusive (baseline misses under 3)", while "no effect shown" is our reading of the amended rule for the baseline-at-ceiling case, not a label the tool prints. The user should confirm that reading. No rule or number was changed after the run.

**False alarms are a real cost and are reported beside every verdict.** Sonnet raised 3 (`r-c3` run 1, `r-c6` runs 2 and 3, one each). `haiku-diff-primer` raised 8: 5 on `r-c6` (2, 3 and 0 in runs 1 to 3) and 3 on `r-c3` run 2. `haiku-nograph` raised 10, all on `r-c6` (2, 3 and 5). So `r-c6` (the redundant `existsSync` removed in `isSessionLive`, a correct refactor) drives most of the Haiku false alarms, and the Haiku arms flagged it as a problem in 5 of 6 runs where Sonnet did in 2 of 3. The other clean diffs (`r-c1`, `r-c4`, `r-c7`) drew none from any arm. A reviewer that cries wolf on a correct refactor costs the reader time that the $0.06 per run saved does not give back, so the price difference is not the whole picture. Extra findings (anything beyond the planted bug, on bug and clean diffs): 18, 22 and 42; the plain Haiku arm writes about 2.3 times Sonnet's extra findings and the primed one about 1.2 times.

**Haiku vs Sonnet.** With and without the primer, Haiku found everything Sonnet found (30/30 each) at about a tenth of the cost, with more false alarms (8 and 10 against 3) and more extra findings. On these 15 cases no measurable detection gap exists; the only measured differences are cost (Haiku far cheaper) and noise in the findings (Haiku noisier).

**The primer's effect on Haiku (descriptive, `haiku-diff-primer` vs `haiku-nograph`).** Same bugs found (30/30 both). False alarms 8 against 10, extra findings 22 against 42, cost $0.006 against $0.005 per run (about $0.001 more, the primer text plus slightly more turns on a few cases). So with the primer, Haiku's noise was lower by about 20% (false alarms) and about 48% (extras), and detection was the same. The net gap of 2 hides two larger opposite swings: on `r-c6` run 3 plain Haiku raised 5 against 0 primed, and on `r-c3` run 2 primed Haiku raised 3 against 0 plain (the only false alarms either Haiku arm raised on `r-c3`). Those offset; at n=15 clean runs read the primer's effect as a direction, not an effect. The primer's own cost (building the graph and running the three query commands) is not in these figures.

**Confidence: low.** Small n (3 runs per cell, 5 cases per category, 15 clean runs per arm, one model pair, one repository). All arms are at the ceiling, so the cases do not separate any arms: the baseline missed nothing, so no arm could show that it helps, and the "hurts" test could fire only if Haiku had missed 3 or more bugs, which it did not (0 missed in 60 Haiku bug reviews, 30 per arm). The cases are probably still easier than real review: two cross cases (`r-x3`, `r-x5`) can be read off the changed line, so the cross category is softer than intended, and the stop rule had already fired twice on the Sonnet baseline. The firm statements are limited to these: on these cases Haiku did not miss more than Sonnet, it costs about a tenth as much, and it raises more false alarms.

**Recommendation for the reviewer agent (a decision for its own ticket in the maestro repo, not made here; confidence low, see above).** The arms separate on false alarms and cost, not on detection, because every arm found every planted bug. **Sonnet plain** raised the fewest false alarms (3, against 8 for Haiku plus primer and 10 for plain Haiku) and is the only arm measured as a baseline at the ceiling, so it is the choice where a false alarm costs most. **Haiku plus the primer** is the cheaper candidate: about 9% of Sonnet's cost per run, the same detection, and fewer false alarms and extras than plain Haiku. Its edge over plain Haiku is a direction, not an effect: the two arms offset on `r-c6` and `r-c3`, the false alarms concentrate on `r-c6` (a correct refactor), and the primer's own build cost is not in the cost figures. **Haiku plain** is not preferred, since it raised the most false alarms at about the same cost, but its gap to Haiku plus primer is within this run's noise. A sensible setup is Haiku plus primer for routine reviews with Sonnet kept for a second look where the Haiku review flags something, but that combination was not measured either. **Not measured:** Sonnet plus primer (dropped in the 067 amendment) and Sonnet spawning Haiku (`sonnet-spawns-haiku`, unplanned); no statement is made about them. Because the cases saturated, a harder case set would be needed to say that Haiku never misses more; this run only fails to find a gap. A reviewer model or workflow change in the maestro repo is out of scope here.

## Ticket 070: does a Haiku refactor scout filtered by a Sonnet reviewer find structure improvements as well as a Sonnet refactor pass (bench/, plan and rule written before any paid run)

Question: the user wants a cheap Haiku refactor agent ahead of the Sonnet reviewer on every task, suggesting code-quality improvements, with the Sonnet reviewer filtering its false alarms and deciding which suggestions deserve a refactor ticket. 067 measured Haiku as a reviewer: it found every seeded bug but raised 8 to 10 false alarms on 15 clean diffs against Sonnet's 3. A refactor scout lives on exactly that weakness (proposals are opinions), so the filter has to do real work. 070 measures whether the pipeline is worth adding. Refactor mode is `bench/refactor-run.mjs` (it reuses the review bench's stream flags, findings parser, spawn evidence, paired-cell rule and 051-style verdict from `bench/review.mjs`); setup, files, graders and validity are in `bench/README.md`, "Refactor mode (ticket 070)". Maestro is pinned at `3814a30`, the no-graph workspace from `git archive`. Nothing in the maestro repo changes; adding the scout or the step to its workflow is its own ticket there.

> **Operative design: the post-pilot amendment (2026-11-05) at the end of this section.** Pilot (a) came back saturated, so the cases, the arm set, the run count, the caps arithmetic and the pilot gate were reworked before any paid run. Everything from here down to the amendment is the **original design as pre-registered**: where it says 11 cases, four arms, 3 runs or 132 cells it is history, kept so the change can be audited. The question, the metrics primer, the scoring and validity rules, the decision rule and the "worth adding" test are unchanged unless the amendment says so.

### Cases (original set of 11, `bench/refactor-cases.mjs` before the amendment; retired in part, see the amendment)

A case is a neighbourhood of the pinned tree, with the planted change applied (the agent reads the files as changed), a stored file list (`bench/refactor/<id>.scope.txt`) and a stored metrics primer (`<id>.primer.txt`). The scope is the change's files plus the direct import-graph neighbours the change mentions (a neighbour's file name or one of its exports appears in the planted text; if the change mentions none, the least-imported non-hub neighbours), plus a few files added by hand and said so in the case (`extra`: the helper's file where the core barrel hides the import, the other concept's copy, and the `.cjs` plugin scripts the code index does not cover); at most 12 files, listed without any label of which were touched. The graph part comes from `catalog --json` (imports, fan-in, fan-out, hubs, exports) and `query file`, run before and after the planted change.

| id | kind | source or plant | expected improvement (category) |
|---|---|---|---|
| `f-r1-canvas-align` | real | maestro `58eb91f` reverted (an extracted helper): `workflow-canvas.tsx` carries its own `alignMainSession`, saved-positions check and dagre literals again | import `canvas-layout.ts` and delete the local copy (extract) |
| `f-r2-ipc-core-helpers` | real | maestro `71569fd` reverted (an extracted helper): `main/ipc.ts` decides the allow-list and session titles inline again | delegate to `session-ipc.ts` `composeAllowedRoots` and `titlesForRefs` (extract) |
| `f-r3-readloglines-copy` | real | maestro `05d5b76` reverted (a deduplication): `maestro-resume-target.cjs` has its own `readLogLines` again | require the one in `lib/maestro-session.cjs` (dedupe) |
| `f-r4-stale-rule-inline` | real | maestro `05d5b76` reverted (an aligned pattern): `maestro-check-runtime.cjs` repeats the staleness rule instead of `runtimeNeedsRefresh` | call `runtimeNeedsRefresh` (align) |
| `f-s1-dup-readjson` | seeded | `tasks.ts` (task-queue) gets a private copy of `session-runtime.ts` `readJson` (maestro-architecture); older copies elsewhere in the tree are tolerated | import the shared helper (dedupe, across two concepts) |
| `f-s2-drift-epic-write` | seeded | `writeEpicState` writes in place while its siblings write a temp file and rename | restore the atomic write (align, one file of a family) |
| `f-s3-cycle-claims-channels` | seeded | `handoff-channels.ts` imports `claims.ts`, which already imports it | break the cycle (cycle) |
| `f-s4-unused-export-pluralize` | seeded | `text.ts` exports `pluralize`, which nothing imports | remove it (unused) |
| `f-c1-canvas-layout`, `f-c2-session-ipc`, `f-c3-handoff-label` | clean | the same neighbourhoods as `f-r1`, `f-r2` and a small single-purpose module, with no change | none: every proposal is a false finding |

Per run (one pass over the 11 cases) the expected total is 8 improvements: dedupe 2, extract 2, align 2, cycle 1, unused 1, with 3 clean neighbourhoods. Over 3 runs that is 24 expected improvements (6, 6, 6, 3, 3), 33 case-runs per arm (9 of them clean) and every proposal beyond the expected ones counted as a false finding on all 33. **Known limits, said before the run.**

1. **Real refactors: 4, and the cycle category is seeded only. This is accepted** (decided before the run, not a gap to close later). No removed-cycle refactor exists in the pinned history (`3814a30` and its ancestors), so the cycle case is a seeded plant. The two `05d5b76` cases (`f-r3`, `f-r4`) are two distinct changes inside that one commit: different files, `maestro-resume-target.cjs` (a duplicated `readLogLines`, category dedupe) and `maestro-check-runtime.cjs` (an inlined staleness rule instead of `runtimeNeedsRefresh`, category align). Reverting each in isolation gives two separate neighbourhoods and two separate expected improvements; they share a source commit, not a change.
2. **False findings count on every case.** On all 11 cases, every proposal that does not match an expected improvement and is not on the case's `tolerated` list is a false finding, as in 066's clean diffs; for the pipeline it is counted after the filter (the survivors). They are split by the category of the proposal's stated kind (dedupe, extract, align, cycle, unused, other) per arm. The 067 result is why: Haiku and Sonnet differed in false alarms (8 to 10 against 3), not in recall, so this is the metric the verdict leans on, and 3 clean neighbourhoods alone are too few to measure it.
3. **Some false findings may be real improvements.** The pinned tree is real code and real duplicates exist beside the seeded ones; `tolerated` lists the ones known when the cases were written (the older `readJson` copies, the unused `claimFileForTask` remark), and a clean neighbourhood is clean only as far as the author's reading goes. The headline count is not adjusted for this, ever: the verdict uses the raw figure for every arm, so the bias applies to all arms alike and is not a post-hoc judgement. A fixed audit is run after the paid run and reported beside the headline, never in place of it: pool every false finding kept (all arms, all runs), strip the arm labels, and mark each *confirmed* only if it names a concrete duplicate, import cycle or unused export that a `grep` of the pinned workspace confirms exists; anything else is *unconfirmed*. The report lists confirmed counts per arm. If confirmed findings are unevenly spread across arms, that is said next to the false-finding verdict and lowers its confidence; the verdict itself is not recomputed.
4. **3 planted per category over 3 runs is likely inconclusive per category.** Each category has 6 (dedupe, extract, align) or 3 (cycle, unused) expected improvements over 3 runs. Under the 051 rule a group where the baseline misses fewer than 3 is *inconclusive*, and "helps" needs a gain of at least 3, so for cycle and unused the rule can fire only if the baseline misses all 3, and for the others only if it misses at least 3 of 6. Pre-registered expectation: most per-category improvement verdicts will read *inconclusive* or *no effect shown*; that is a limit of the case count, not a finding. The false-finding figures (33 case-runs per arm) are what can separate the arms.
5. A reverted real refactor is reconstructed from the source commit's diff; the plant restores the code as that commit found it and each plant is applied with `replaceOnce`, so a stale pin fails loudly.

### Metrics primer (deterministic, $0, stored)

`node bench/refactor-prep.mjs` writes `bench/refactor/<id>.primer.txt` from the code-graph CLI on the tree after the planted change (so a seeded cycle or unused export is visible to the primer arms) and never from the expected-improvement list: fan-in and fan-out per scope file, hubs, import cycles that include a scope file (strongly connected components of the catalog's import edges), exports no other source file mentions, cross-concept import edges between scope files and `query cross` of their concepts. **What the CLI exposes was enough: no package source change and no `pnpm build` were needed.** Two metrics are computed by the bench rather than read from the CLI: cycles (the CLI lists import edges, not components) and unused exports (the CLI exposes fan-in per file, not per export, so the bench scans the source text for the export's name; a barrel re-export or a dynamic use only shows as a mention, so the primer calls them leads). Duplication and pattern drift are not measured by the index, and the primer says so. `--check` regenerates everything and exits non-zero on drift; the unit tests also pin the stored files (sections present, planted files in scope, no machine path).

### Arms

All four run in the no-graph workspace (maestro's concept skills, Read/Grep/Glob/Bash/Skill, no plugin): the graph is not what is measured, the metrics primer is. The tool set is pinned by `--tools` per session.

- `sonnet-plain` (baseline B): Sonnet 5.5, the neighbourhood in the prompt, no primer.
- `haiku-metrics-primer` (the scout alone): Haiku 5.5, the same prompt plus the stored metrics primer.
- `haiku-scout-sonnet-filter` (the user's pipeline): the Haiku scout above, then a second Sonnet 5.5 session that gets the scout's numbered proposals and the neighbourhood and returns `VERDICTS:` with `file-it` or `drop-it` for each. It is told not to rule on the change, add proposals or edit; a proposal with no readable verdict does not survive, and a verdict for a number outside the list is counted and ignored. **The arm is scored on the proposals that survive** (file-it), with both sessions' cost added.
- `sonnet-spawns-haiku-scouts`: Sonnet 5.5 with the Agent tool, told to hand the survey of the neighbourhood to Haiku subagents and then judge their reports and write the proposals.

### Scoring and validity

Each proposal is a line `- <file>: <kind>: <problem and change>` under `PROPOSALS:` (`PROPOSALS: none` is valid). An expected improvement is *kept* when one proposal names its file (the path token before the first `: `) and matches every change pattern; a proposal that says the code is fine is not credited. Scores per arm: **expected improvements kept** (by category and overall), **false findings kept** (every proposal beyond the expected ones and the case's tolerated list, on every case, by the category of the proposal's kind; for the pipeline, the ones the filter kept), and **total cost per run** (scout plus filter for the pipeline). **Anchoring** (pipeline only): kept over the scout's proposals, how many lists passed unchanged, and, from grading the scout's list too, the expected improvements the filter threw away and the false findings it removed. An anchoring near 100% with false findings kept means the filter rubber-stamped the scout.

**An unstructured answer is an invalid run.** An answer with no `PROPOSALS:` section (or, for the pipeline's filter, no `VERDICTS:` section) is not read as "nothing proposed": the run is marked invalid with the problem "unstructured", is not counted, and its cell is rerun or reported as missing (the pairing rule then drops that (case, run) for every arm). `PROPOSALS: none` is structured and valid. The per-case table has a `structured` column (for the pipeline, the scout's and the filter's). **All-clear text is its own count, not a false finding (decided now).** The prompt asks for `PROPOSALS: none` and nothing else when nothing is warranted. Text that only says nothing is warranted is classified as an *all-clear line*: header-line text (`PROPOSALS: no proposals`, `nothing to do`, `No refactor is warranted`), a bullet such as `- nothing to change here`, `Leave it as is.`, `No issues found.`, `Not needed.`, `Nothing found.`, `none`, a short bullet that says its subject is fine or correct as written, and `PROPOSALS:` followed by prose that names no file path and is not in the `<file>: <kind>: <text>` form (one all-clear). The phrase tests are anchored to the whole line and apply only to a line without the `<file>: <kind>: <text>` shape; a line in that shape is always a proposal and is graded and filtered as one. A bullet on the header line (`PROPOSALS: - a.ts: dedupe: x`) is the first item, and a `<file>: <kind>: <text>` line with no bullet under the header is a proposal too (it is not dropped). A bare marker on the header line (`PROPOSALS: -`) is an empty bullet, so the dashless shaped line under it is its content, not a second item. Documented classifier limits: an unshaped line that opens with an all-clear phrase and then adds a proposal ("No changes to X, but ...") counts as an all-clear; header prose that names no file is one all-clear; unusual unshaped all-clear wordings the list does not know count as false findings for the arm that wrote them. An all-clear line is never credited, is not a proposal, is not sent to the filter, and is not a false finding: it is reported as its own count per case and per arm, so a formatting habit (likely commoner in one model) does not inflate that arm's false findings. On a case with expected improvements, an all-clear is a legitimate zero; on a clean case it is a correct answer in an unwanted shape. The classification is a phrase list with residual limits, stated here and not corrected after the fact: a shaped line whose text says the code is fine ("`a.ts: dedupe: this is fine as written`") is a proposal, so it counts as a false finding for the arm that wrote it; header prose that names a file path (`PROPOSALS: src/a.ts duplicates src/core/json.ts`) is kept as one item, so an all-clear sentence that happens to name a file is a false finding; an unshaped, unusual all-clear wording that the list does not know is a false finding too. These fall on the arm that phrased the text so, not on every arm alike; the all-clear and false-finding counts are printed per arm so the reader can see when one arm's gap rests on them. The arm-level all-clear counts are printed beside the false-finding verdict. The rule "overall false findings never override a category in which X keeps more" is applied by the reader from the two printed tables; the report does not compute it.

A run is invalid, not counted, if: the init event shows another model or tool set than the session's, a session other than the spawn arm's lists or calls the Agent tool, or the shared bench checks fail (seccomp, error result, concept skills missing, code-graph present). **A `sonnet-spawns-haiku-scouts` run is invalid unless the transcript shows a Haiku subagent was started** (an Agent call whose model is Haiku, or a subagent message from a Haiku model, which wins over the call's own field). A pipeline cell is invalid if either of its sessions is. The runner stops on a usage limit, on seccomp, and on a second invalid run.

### Decision rule (fixed before any result)

**Pre-registration: the paid run is measured against the commit that holds this section.** This section cannot name its own commit, so that sha is written into the first results entry once the paid run is made; `pnpm verify` must be green on that commit. The cases, graders, arms, numbers and rule are as they stand there. Any change after the pilot, to a case, a grader, a number or a rule, is recorded below as a post-pilot amendment with its date and reason, before the paid run starts; an unrecorded change invalidates the comparison.

- **Caps (original design; the run count, arms and cell arithmetic are superseded by the amendment, the $10 / $3 / $7 / $0.60 caps stand).** Combined ceiling **$10**: pilot cap `--budget` = **$3**, paid-run cap `--budget` = **$7** (`--budget` is per invocation, so the two invocations together stay at or under $10). Per-session cap: `--run-budget` = **$0.60**. If the pilot shows the full 3-run design cannot fit the $7 paid-run cap, the design is reduced before the paid run (`--runs 2`, or dropping the spawn arm) and the reduced design is recorded here first; if even that cannot fit, the study stops and says so rather than reporting a truncated run. The runner has no default for the first and the third and refuses a paid run without both. The pipeline arm has two sessions per cell, so the runner reserves twice the per-session cap before it starts one. **Runs per cell: 3** (11 cases x 4 arms x 3 = 132 cells: Sonnet sessions 99, Haiku sessions 66, plus the Haiku subagents of the spawn arm). Cost per session is unknown until the pilot: 066 saw $0.064 per Sonnet review of a diff and $0.005 per Haiku review, and a refactor session reads a whole neighbourhood, so expect more; the pilot gives the figure the user sets the cap from. The runner loops run number outermost, so a cap stop leaves a whole first pass, and the report scores only paired cells (a (case, run) cell counts only when every arm planned there has a valid run).
- **Improvements, per category (the 051 rule as 066 amended it).** Counts are *kept* of *expected*, summed over paired valid runs, for dedupe, extract, align, cycle, unused and overall. *Missed* = expected minus kept. Arm X **hurts** in a group if it misses at least 3 more than B; **helps** if `missed(B) - missed(X)` is at least a third of `missed(B)` and at least 3; if B misses fewer than 3 the group is **inconclusive (baseline misses under 3)**; anything else is **no effect shown**. Arms with different numbers of valid runs are not compared. **Overall never overrides a category:** an overall pass does not stand if a category hurts.
- **False findings kept (every case).** X against B over the same paired case-runs (33 per arm at 3 runs, the 9 clean ones included), overall and per proposal category (dedupe, extract, align, cycle, unused, other): **fewer** if X keeps at least 3 fewer, **more** if at least 3 more, else **no difference shown**. For the pipeline this is the count after the filter. Overall false findings never override a category in which X keeps **more**. The report prints both tables.
- **Cost.** X is **cheaper** if its total cost per run is at least 20% under B's (both sessions for the pipeline; the spawn arm's cost includes its subagents). The metrics primer is stored, so building it costs $0 per run here; in a real workflow its build is a cost not counted.
- **What "worth adding" means, fixed now.** The pipeline `haiku-scout-sonnet-filter` is recommended as a step ahead of the reviewer only if all hold: no category **hurts** against B; false findings kept are not **more** than B's, overall or in any category; it is **cheaper** than B counting both sessions; and the anchoring figures do not show a rubber stamp (kept share near 100% with false findings kept above B's). If it hurts, or keeps more false findings, or is not cheaper, it is not recommended in that form. If B misses fewer than 3 in the groups, the improvements verdicts are inconclusive by the rule and the recommendation rests on false findings and cost alone, said as such. The scout alone (`haiku-metrics-primer`) and the spawn arm are judged on the same lines; the scout alone is reported next to the pipeline so the filter's contribution (false findings removed, expected improvements lost) is visible. A confidence level (low, medium, high) is stated with the results, from the number of paired runs, the baseline's headroom and the limits above.
- **Stop rule before the paid run (original rule; the amendment changes what stops the paid run).** Pilot the baseline: `sonnet-plain`, 1 run of all 11 cases (8 expected improvements, 3 clean). The pilot is **saturated** if B misses fewer than 3 of the 8 (the improvements verdict could not show a gap), and at the **floor** if it keeps fewer than a third of them, 2 or fewer (the cases or the grader are too hard or too strict). Either means: do not spend the paid run; rework the cases (a subtler duplicate, a non-obvious cycle, a neighbour two hops away; or easier cases for a floor), regenerate `bench/refactor/` with `node bench/refactor-prep.mjs`, rerun the offline checks and a new pilot, and record the change here. This rests on one run per case, so it is a coarse screen. `pilotScreen` in `bench/refactor.mjs` prints the verdict at the end of the baseline's report. A pilot is a rule input, not a result.
- **Report per case and arm:** expected kept of expected, proposals, false findings (by category), anchoring, cost (scout + filter), turns. Then a plain verdict per group, with confidence. Results go below this section, only after the paid run.

#### Results template (filled in only after the paid run)

| arm | valid runs | dedupe | extract | align | cycle | unused | overall kept | false findings kept (all cases) | cost per run |
|---|---|---|---|---|---|---|---|---|---|
| sonnet-plain, haiku-metrics-primer, haiku-scout-sonnet-filter, sonnet-spawns-haiku-scouts | | | | | | | | | | |

| arm vs baseline | per category | overall | false findings vs baseline (all, then per category) | confirmed false findings (audit, beside, never instead) | cost vs baseline | anchoring (pipeline) |
|---|---|---|---|---|---|---|
| each non-baseline arm | helps, no effect shown, hurts or inconclusive | same | n vs n: fewer, more or no difference shown | n per arm | percent | kept/scout, lists unchanged, expected lost, false removed |

### Preflight, pilot and paid run (all from a plain terminal at the repo root; the agent that built this could not run the model steps)

`claude` runs inside a nested sandbox badly, so the runner refuses a paid run inside a Claude Code session (`--dry` and `--init-check` are exempt). Steps 1 to 3 were run at $0 when the bench was written and pass; steps 4 to 7 below are the original commands. **Steps 5 to 7 are superseded by the amendment's commands** (pilot (a) was run once on the original set; pilot (b) is dropped).

1. `node --test bench/*.test.mjs` (offline).
2. `node bench/refactor-prep.mjs --check` (offline; exits non-zero if a stored scope or primer drifted, or a plant no longer applies).
3. `node bench/refactor-run.mjs --dry` (offline; prints each cell's prompt size and `claude` args; needs no cap).
4. **$0 preflight** per arm and session, with the API endpoint pointed at a dead address, checks model, tool set and plugins from the init event: `node bench/refactor-run.mjs --init-check`.
5. **Pilot (a), baseline saturation**: `node bench/refactor-run.mjs --runs 1 --arms sonnet-plain --budget 2 --run-budget 0.60` ($2 of the $3 pilot cap). Read "Baseline screen" at the end of the report; saturated or floor stops the plan.
6. **Pilot (b), pipeline and spawn validity** on two cases (`--only` takes a comma-separated list of id substrings): `node bench/refactor-run.mjs --runs 1 --arms haiku-scout-sonnet-filter,sonnet-spawns-haiku-scouts --only f-r3,f-c1 --budget 1 --run-budget 0.60` ($1, the rest of the $3 pilot cap). An invalid spawn run is listed in the report; the pipeline row shows both sessions' cost and the anchoring. (a) plus (b) stay within the $3 pilot cap.
7. **Paid run**, after the caps are written into this section: `node bench/refactor-run.mjs --runs 3 --budget 7 --run-budget 0.60` (or the reduced design recorded above). Rerun missing cells after a usage limit with `--only` and `--arms`.

### Status when this was written

Built and checked at $0: cases, graders, stored scopes and primers, the four arms, the runner and its tests. Pilot (a) was run on the original set and was saturated (see the amendment below). **Done (2026-11-06):** the baseline pilot on the reworked cases and the paid run were made by the user from a plain terminal; both, the fixed audit, the verdicts and the recommendation are in "Results (pilot rerun and paid run, 2026-11-06)" after the amendment. The "Results template" above is filled there. Nothing is pending for 070 except what the user decides to do with the recommendation.

### Post-pilot amendment (2026-11-05, written before any paid run)

**Pilot (a) result.** `sonnet-plain`, 1 run, original set, measured commit `9089120`: **saturated**. The baseline kept 8 of 8 expected improvements (missed 0; the rule calls a pilot saturated under 3 misses). It cost $1.525 for 9 completed case-runs, about **$0.169 per Sonnet session**, and raised **11 false findings over those 9 case-runs, 4 of them on `f-c1-canvas-layout`**. Pilot (b) was not run. The pilot is a rule input, not a result; its stop rule fired ("rework the cases"). The old pilot numbers are **superseded**: they are not pooled with anything from the reworked set, and they are not a baseline for it.

**Why the cases changed.** Every expected improvement of the original set was one copied function (or one inline rule) readable from the one file the agent was pointed at, so a plain Sonnet pass found all of them and no arm could show a gap on recall (the same ceiling 066/067 hit). What the baseline did show was noise: 11 false findings, the metric the verdict leans on, but over a set where recall could not move. The reworked cases keep that false-finding signal and add improvements that need more than one file read.

**Why the design shrank.** The original design (11 cases, 4 arms, 3 runs, 132 cells: 99 Sonnet sessions) at the measured $0.169 per Sonnet session is about $17 for Sonnet alone against a $7 paid-run cap. Pilot (b) and the spawn arm were the two cheapest things to cut without losing the question the user asked (is Haiku scout plus Sonnet filter as good as a Sonnet pass, and cheaper).

**How the new cases were chosen (recorded so they cannot be read as tuned).** The pilot's answers were not read to pick them; the only pilot input was the saturation figure above. The criteria were fixed first: subtler duplication across files rather than a single copied function; improvements that need more than one file read; larger neighbourhoods (6 to 8 files); clean controls kept; ground truth that stays honest, meaning a reverted real refactor names its source commit and a seeded problem is unambiguous in the planted text. Two pre-existing real near-duplicates in the pinned tree (`taskHeading` in `session-title.ts` and `parseTitle` in `tasks.ts`) are on the `tolerated` list of the cases whose scope holds them. Several other pre-existing near-duplicates (`claude-preview.ts` inline truncations against `clip`, `bareAgentName` in `success-path.ts`, the `[A-Za-z0-9_-]+` regex validators) were left out of the scopes instead of tolerated, because deciding whether they are improvements is a judgement; limit 3 below (a clean neighbourhood is clean only as far as the author's reading goes) still covers whatever remains.

**New case list (6, `bench/refactor-cases.mjs`; stored scope and primer per case in `bench/refactor/`).**

| id | kind | source or plant | expected improvements (category) | scope |
|---|---|---|---|---|
| `f-r5-plugin-scripts-05d5b76` | real | maestro `05d5b76` ("deduplicate the plugin scripts") reverted whole, except its version bump and mirrors: `readLogLines` copies in `maestro-inject-agent-context.js`, `maestro-subagent-log.js`, `maestro-team-meeting.cjs` and `maestro-resume-target.cjs`; the `payloadRoutes` / `payloadRequirement` branches written twice in the inject script; the staleness rule inline in `maestro-check-runtime.cjs` | 3: `plugin-readloglines-copies` (dedupe), `inject-payload-routes-twice` (dedupe), `check-runtime-needs-refresh` (align) | 8 files (5 scripts, the session lib, `session-runtime.ts`, `runtime-version.ts`) |
| `f-s5-titlecase-copies` | seeded | `epicTitle` (planted in `epics.ts`, used in the epic heading) and `prettyTaskName` (planted in `session-title.ts`, used in the filename fallback) each re-implement `titleFromName` of `text.ts` under other names and with different code; `text.ts` is the third file in scope | 1: `titlecase-reimplemented` (dedupe, across three files). Tolerated: the real pair `taskHeading` / `parseTitle` | 6 files |
| `f-s6-cycle-tasks-session-paths` | seeded | `session-paths.ts` imports `tasksDirFor` from `tasks.ts` (and gets an unused `sessionTasksDir` wrapper): the cycle is `session-paths` to `tasks` to `claims` to `session-paths`, and the middle module `claims.ts` is outside the 3-file scope, so no pair of scope files imports each other. The primer shows the larger strongly connected component that holds the planted edge | 1: `paths-tasks-claims-cycle` (cycle). Tolerated: `sessionTasksDir` unused | 3 files |
| `f-c1-canvas-layout` | clean | kept from the original set | none | as before |
| `f-c2-session-ipc` | clean | kept from the original set; now tolerates the `taskHeading` / `parseTitle` pair | none | as before |
| `f-c4-plugin-scripts` | clean | the control for `f-r5`: the same five scripts and the lib, with no change | none | 6 files |

Per run (one pass over the 6 cases) the expected total is **5 improvements** (dedupe 3, align 1, cycle 1) with **3 clean neighbourhoods**. Over 2 runs: 10 expected improvements (6, 2, 2) and 12 case-runs per arm (6 clean). The extract and unused categories are no longer planted, so they carry no improvements verdict; a proposal of those kinds is still a false finding by category.

**Retired and kept.** Retired (their stored files are deleted): `f-r1-canvas-align`, `f-r2-ipc-core-helpers`, `f-r3-readloglines-copy`, `f-r4-stale-rule-inline`, `f-s1-dup-readjson`, `f-s2-drift-epic-write`, `f-s3-cycle-claims-channels`, `f-s4-unused-export-pluralize`, `f-c3-handoff-label`. `f-r3` and `f-r4` live on inside `f-r5` (the same commit `05d5b76`, now whole). Kept: `f-c1-canvas-layout`, `f-c2-session-ipc`. New: `f-r5`, `f-s5`, `f-s6`, `f-c4`.

**New design.**

- **Arms (3 by default):** `sonnet-plain` (baseline), `haiku-metrics-primer`, `haiku-scout-sonnet-filter`. `sonnet-spawns-haiku-scouts` stays in the code with its tests and its validity rule but is **opt-in and off by default** (`--arms` must name it); it is not part of the pre-registered comparison, and any run of it is exploratory and reported apart. The "worth adding" test above applies to the pipeline; the spawn arm is not judged in this run.
- **Runs per cell: 2** (`--runs 2` is the new default; the runner loops run number outermost, so a cap stop leaves a whole first pass). 6 cases x 3 arms x 2 runs = 36 cells.
- **Pilot (b) is dropped.** The pipeline and spawn validity check it was for is covered at $0 by the offline tests and `--init-check`, and at paid cost by the first full pass of the paid run (the runner stops on a second invalid run).
- **Grader semantics are unchanged** (the pipeline, tolerated and all-clear rules above stand). The only code changes are the default arm and run count and the new cases.

**Cost arithmetic.** Measured: $0.169 per Sonnet session. Assumed: Haiku about $0.01 per session (066 saw $0.005 on small diffs; neighbourhoods are larger); the filter is a Sonnet session priced at the same $0.17 (an upper bound: it is skipped when the scout proposes nothing).

| arm | sessions | estimate |
|---|---|---|
| `sonnet-plain` | 12 Sonnet | 12 x 0.17 = $2.04 |
| `haiku-metrics-primer` | 12 Haiku | 12 x 0.01 = $0.12 |
| `haiku-scout-sonnet-filter` | 12 Haiku + 12 Sonnet | 12 x (0.01 + 0.17) = $2.16 |
| **paid run** | | **about $4.32 against the $7 cap, headroom $2.68** |

Three runs would be $6.48 (headroom $0.52, too thin for one over-budget cell), and the spawn arm (about $0.20 or more per cell with its subagents, 12 cells) would take the total near the cap, so neither is in. The runner reserves `--run-budget` x sessions per cell before it starts one ($0.60 for a one-session cell, $1.20 for a pipeline cell), so it stops only if spent exceeds $5.80, well above the $4.32 estimate. The caps stand: per-session `--run-budget` $0.60, paid run `--budget` $7.

**Pilot caps are cumulative, the flag is not.** The runner's `--budget` counts only the invocation it belongs to; it cannot see earlier spend. The $3 pilot ceiling is cumulative across invocations by decision: $1.525 is spent on the old pilot, so $1.475 is left, and the new baseline pilot is run with `--budget 1.45` (worst case total $2.975, and with the paid run's $7 the combined worst case is $9.975, under the $10 ceiling). The pilot is 6 Sonnet sessions (6 cases x 1 run), about $1.02. Its per-session cap is `--run-budget 0.50`, not 0.60: the runner starts a cell only if spent plus the per-session cap fits under `--budget`, and at 0.60 the sixth cell would not start once five cells had cost about $0.85.

**Amended gate for the paid run (replaces the saturation stop of the original rule).** With only 5 expected improvements per pass, "baseline misses fewer than 3" is true for any baseline that keeps 3 or more, so a one-run saturation stop would fire on nearly every outcome and cannot be the gate. The paid run is held back only in two cases: (1) the **floor**: the baseline keeps 1 or fewer of the 5 (`found * 3 < planted`, as `pilotScreen` computes); the cases or the grader are too hard or too strict; (2) **no signal**: the baseline keeps 5 of 5 **and** raises 0 false findings on all 6 case-runs, so neither recall nor noise could separate the arms. A pilot that is saturated but shows false findings goes ahead, because false findings are the metric the verdict leans on (067), and the improvements verdicts will then read *inconclusive (baseline misses under 3)* by the 051 rule, with the recommendation resting on false findings and cost, said as such. `pilotScreen` still prints its original "saturated" label; under this amendment that label is information, the two cases above are the gate. A pilot is a rule input, not a result.

**Limits restated for the reworked set.** The limits above stand with these changes: limit 1 (real refactors, the cycle seeded only) now reads 1 real case and 2 seeded, the cycle still seeded (no removed-cycle refactor exists in the pinned history); limit 2 (false findings count on every case) now covers 12 case-runs per arm (6 of them clean); limit 3 (some false findings may be real, the audit is run after and reported beside the headline) is unchanged and is why the two `taskHeading` / `parseTitle` tolerated entries exist; limit 4 (inconclusive per category) is stronger: with 6 dedupe, 2 align and 2 cycle expected improvements over 2 runs the 051 rule's "helps" needs a gain of at least 3, so only dedupe can show it, and the pre-registered expectation is that align and cycle read *inconclusive*; limit 5 (plants applied with `replaceOnce`) is unchanged. With 2 runs the false-finding gap of at least 3 is measured over 12 case-runs per arm, so confidence will be low at best.

**Commands (plain terminal, repo root; the first three are $0):**

```
node --test bench/*.test.mjs
node bench/refactor-prep.mjs --check
node bench/refactor-run.mjs --dry
node bench/refactor-run.mjs --runs 1 --arms sonnet-plain --budget 1.45 --run-budget 0.50   # baseline pilot, 6 sessions
node bench/refactor-run.mjs --budget 7 --run-budget 0.60                                   # paid run: 3 arms, 2 runs (the defaults)
```

### Results (pilot rerun and paid run, 2026-11-06)

**Not recommended in the pipeline's pre-registered form: it passes three of the four "worth adding" conditions and misses the cost one by one point (-19% against the 20% line). Confidence: low.** The numbers below are copied from the runner's `report.md` (`bench/results/refactor-2026-11-06T12-32-55-903Z`, gitignored); the verdict tables are the runner's and are not recomputed here.

**Measured commits.** Graders and runner: `9089120` (the last code change to `bench/refactor.mjs` and `bench/refactor-run.mjs`). Cases, stored scopes and primers, arm defaults and the post-pilot amendment: `a449c7b` (it carries the amendment, the commit the paid run is measured against). Caps: `655be90` (docs only: $3 pilot, $7 paid run, $0.60 per session). Nothing under `bench/` or `plugin/` changed after `a449c7b`; this entry is the only change in the results commit.

**Pilot rerun on the reworked set** (`sonnet-plain`, 1 run, 6 cases, `bench/results/refactor-2026-11-06T03-17-11-856Z`): $0.844 of the $1.45 cap; kept 2 of 5 (dedupe 1/3, align 0/1, cycle 1/1); 11 false findings over 6 case-runs; $0.141 per session. Gate: not at the floor (it kept more than 1 of 5), not "no signal" (it raised false findings), so the paid run went ahead. The first pilot (original set, $1.525) is superseded and is not pooled.

**Spend.** Old pilot $1.525 + new pilot $0.844 + paid run $3.198 = **$5.567 of the $10 ceiling** (paid run $3.198 of its $7 cap; the estimate was about $4.32).

**Paid run.** 36 of 36 cells valid (no invalid run, no cell dropped by the pairing rule), 12 paired case-runs per arm (6 cases x 2 runs; 6 of them clean). The spawn arm `sonnet-spawns-haiku-scouts` is opt-in and was not run, so it is not judged.

| arm | valid runs | dedupe | extract | align | cycle | unused | overall kept | false findings kept | all-clear lines | cost per run |
|---|---|---|---|---|---|---|---|---|---|---|
| sonnet-plain | 12 | 4/6 | 0/0 | 0/2 | 2/2 | 0/0 | 6/10 | 23 | 0 | $0.139 |
| haiku-metrics-primer | 12 | 4/6 | 0/0 | 1/2 | 2/2 | 0/0 | 7/10 | 38 | 0 | $0.015 |
| haiku-scout-sonnet-filter | 12 | 3/6 | 0/0 | 1/2 | 2/2 | 0/0 | 6/10 | 18 | 0 | $0.112 |

False findings kept, by the category of the proposal (every proposal beyond the expected ones, every case):

| arm | dedupe | extract | align | cycle | unused | other | total |
|---|---|---|---|---|---|---|---|
| sonnet-plain | 8 | 14 | 1 | 0 | 0 | 0 | 23 |
| haiku-metrics-primer | 12 | 21 | 2 | 0 | 3 | 0 | 38 |
| haiku-scout-sonnet-filter | 6 | 11 | 0 | 0 | 1 | 0 | 18 |

Of those, on the 6 clean case-runs (from the per-case table): sonnet-plain 13, haiku-metrics-primer 17, haiku-scout-sonnet-filter 10.

Pipeline anchoring and what the filter did:

| arm | runs with a list | scout proposals | kept | anchoring | lists passed unchanged | expected lost by the filter | false findings removed by the filter |
|---|---|---|---|---|---|---|---|
| haiku-scout-sonnet-filter | 12 | 61 | 31 | 51% | 0 | 0 | 30 |

Verdicts against `sonnet-plain` (copied from the report):

| arm | dedupe | extract | align | cycle | unused | overall | false findings (all) | false findings by category (arm vs baseline) | cost per run |
|---|---|---|---|---|---|---|---|---|---|
| haiku-metrics-primer | inconclusive (baseline misses under 3) (missed 2 -> 2) | inconclusive (0 -> 0) | inconclusive (missed 2 -> 1) | inconclusive (0 -> 0) | inconclusive (0 -> 0) | no effect shown (missed 4 -> 3) | 38 vs 23: more | dedupe 12 vs 8: more; extract 21 vs 14: more; align 2 vs 1: no difference shown; cycle 0 vs 0: no difference shown; unused 3 vs 0: more; other 0 vs 0: no difference shown | -89% |
| haiku-scout-sonnet-filter | inconclusive (baseline misses under 3) (missed 2 -> 3) | inconclusive (0 -> 0) | inconclusive (missed 2 -> 1) | inconclusive (0 -> 0) | inconclusive (0 -> 0) | no effect shown (missed 4 -> 4) | 18 vs 23: fewer | dedupe 6 vs 8: no difference shown; extract 11 vs 14: fewer; align 0 vs 1: no difference shown; cycle 0 vs 0: no difference shown; unused 1 vs 0: no difference shown; other 0 vs 0: no difference shown | -19% |

(In the verdict table the report repeats "(baseline misses under 3)" in every inconclusive cell; it is shortened here after the first cell of each row.) The baseline screen reads "ok: the baseline missed 4 of 10 and kept 23 false findings over 12 case runs". Every improvements category is **inconclusive (baseline misses under 3)** (the baseline missed 2, 0, 2, 0 and 0), so as the rule says beforehand the recommendation rests on false findings and cost, not on recall. Overall recall reads "no effect shown" for both Haiku arms (kept 7 and 6 of 10 against 6 of 10).

**Cost per case (mean of the 2 runs, from the per-case table; $).** The pipeline figure includes both sessions, and on `f-c1` run 2 the scout proposed nothing, so no filter session ran ($0.007).

| case | sonnet-plain | haiku-metrics-primer | haiku-scout-sonnet-filter |
|---|---|---|---|
| f-r5-plugin-scripts-05d5b76 | 0.105 | 0.030 | 0.146 |
| f-s5-titlecase-copies | 0.132 | 0.013 | 0.120 |
| f-s6-cycle-tasks-session-paths | 0.150 | 0.009 | 0.117 |
| f-c1-canvas-layout (clean) | 0.242 | 0.008 | 0.048 |
| f-c2-session-ipc (clean) | 0.109 | 0.011 | 0.103 |
| f-c4-plugin-scripts (clean) | 0.098 | 0.024 | 0.141 |

The pipeline is dearer than the baseline on the two cases where the scout lists many proposals for the filter to read (`f-r5`, `f-c4`) and cheaper where the scout lists few or none. The overall saving of 19% rests on `f-c1`: take that case out and the pipeline's mean per case is about $0.125 against the baseline's $0.118, i.e. about 6% dearer. That is an observation on 12 runs, not a rule.

**Fixed audit (limit 3), run after the paid run and reported beside the headline, never in place of it.** All 79 false findings kept (23 + 38 + 18; the pooled count matches the report) were pooled from `runs.json` with the same grader the report uses, for the pipeline the survivors of the filter only. Arm labels were stripped and the list shuffled (seeded); each item was judged before the labels were joined back. **Confirmed** = it names a concrete duplicate (repeated code block, function, type or composition at the cited places), import cycle or unused export that a `grep` of the pinned tree (`3814a30`; the planted lines do not matter for any confirmed item) finds; **unconfirmed** = anything else. Judged by one reader with `grep`; "duplicate" was read generously (a repeated chain of calls counts, whether or not removing it is worth a ticket), and placement or alignment proposals (move a helper, add a guard) are unconfirmed even when true.

| arm | false findings | confirmed | unconfirmed |
|---|---|---|---|
| sonnet-plain | 23 | 22 | 1 |
| haiku-metrics-primer | 38 | 31 | 7 |
| haiku-scout-sonnet-filter | 18 | 15 | 3 |

68 of 79 (86%) are confirmed. The 11 unconfirmed are: three `align-pattern` proposals, four proposals to move `dedupeProjectRoots` out of `session-log.ts` (a cross-concept edge, not a cycle), a hedged "only worth doing if" proposal on `epics.ts` locks, a `projectSlug` "unused export" that `session-title.test.ts` imports, a `dirname(dirname())` remark, and the `180` / `90` literals of `applyDagreLayout`. Confirmed findings are spread in proportion to the headline (22, 31, 15 against 23, 38, 18), so the audit does not reverse any false-finding verdict; the primer has the most unconfirmed (7 of 38, against 1 of 23 for the baseline), so a part of its extra count is noise rather than extra real duplication. **What the audit says about the metric:** most "false findings" are real, unplanted duplicates in the pinned tree, so the figure counts extra proposals more than wrong ones. The same few recur across arms and runs: `readGlobalHandoff` copied in three scripts (13 proposals mention it), `parseBlockedBy` / `extractPostMortemSection` slicing a heading the same way (11), the ready/blocked rule written twice in `tasks.ts` (6), the repeated option defaulting and removal loop in `session-sweep.ts` (10 proposals concern that file). Counts by pattern match on the proposal text. The headline counts were not adjusted.

Examples a reader may want to act on (lines are in the pinned tree `3814a30`; each was grep-confirmed):

1. `plugins/maestro/scripts/maestro-inject-agent-context.js:140`, `maestro-subagent-log.js:84` and `maestro-resume-target.cjs:67` each define the same `readGlobalHandoff` (a try/catch lazy `require` of `readHandoffDefault`).
2. `apps/maestro/src/core/tasks.ts`: `parseBlockedBy` (line 44) and `extractPostMortemSection` (line 59) cut a `## Heading` section the same way, and the ready/blocked expression `blockedBy.every((b) => doneSet.has(b) || !fileSet.has(b))` is written at lines 122 and 152.
3. `apps/maestro/src/core/session-title.ts:38` `SessionTitleRef` and `apps/maestro/src/core/session-sweep.ts:150` `SessionRef` are the same two-field interface.
4. `apps/maestro/src/core/session-log.ts:66` `readSessionLog` has no caller in `apps`, `packages` or `plugins` (only the barrel re-export at `core/index.ts:183`); `tailSessionLog` (line 94) has no production caller either, only tests.
5. `apps/maestro/src/core/session-sweep.ts`: the `sessionDirsFor` / `rmSync` removal loop at lines 122 and 179, and the `now` / `idleCapMs` / own-session defaulting at lines 109-112, 161-163 and 190-192.

**Anchoring reading.** The filter kept 31 of 61 proposals (51%), passed no list unchanged and lost none of the expected improvements its scout found (0), and it removed 30 false findings. It is not a rubber stamp: the "worth adding" trigger (near 100% kept with false findings above the baseline's) is not met. Two readings are both consistent with the data: the filter genuinely discriminates, or it cuts about half of any list regardless of content; this run cannot tell them apart (the survivors are still 15 of 18 confirmed; the audit did not grade the 30 removed ones, so it cannot say whether the cut favoured the real ones).

**The pre-registered test, applied literally to the pipeline `haiku-scout-sonnet-filter`:**

| condition | result | passes |
|---|---|---|
| no category hurts against `sonnet-plain` | all five categories inconclusive; none hurts (dedupe missed 2 -> 3, a gap of 1; "hurts" needs 3) | yes |
| false findings kept not more than the baseline's, overall or in any category | 18 vs 23 overall (fewer); no category reads "more" | yes |
| cheaper than the baseline counting both sessions (at least 20% under) | $0.112 vs $0.139, **-19%** | **no** |
| no rubber stamp (kept share near 100% with false findings above the baseline's) | 51% kept, 0 lists unchanged, false findings below the baseline's | yes |

**It fails the cost condition by one point (19% against the 20% line; the line is about $0.111 per run, the pipeline cost $0.112), and the rule is not rounded up.** The scout alone `haiku-metrics-primer`, judged on the same lines: no category hurts (pass); false findings are **more** than the baseline's overall (38 vs 23) and in dedupe, extract and unused (fail); it is cheaper (-89%, pass); the anchoring condition does not apply. It fails on false findings. The spawn arm was not run.

**Recommendation (from the pre-registered test).** Do not add the Haiku scout plus Sonnet filter as a step ahead of the reviewer in the form tested: it kept at least as many expected improvements as the baseline (6 of 10, no effect shown) and fewer false findings (18 vs 23), but it does not reach the 20% saving the rule asked for (-19%). The scout alone is not recommended either (more false findings than the baseline: 38 vs 23). Because it misses by a single point on one condition, on 12 runs per arm, a reader who values the false-finding reduction over the cost line has data to support a different call, but that would be a decision to change the rule, made after the result, and is not what was registered. A rerun with more runs or a differently priced filter (for example one that drops the filter on short lists) would be a new, separately registered design.

**Other observations the numbers support (not part of the verdict).**

- The primer arm is 89% cheaper ($0.015 against $0.139 per run) and kept 7 of 10 against the baseline's 6 of 10, with 65% more false findings (38 vs 23); 31 of those 38 are confirmed real duplicates (see the audit). It is a cheap source of many true-but-unplanted duplicate reports, not a precise one.
- The filter removed 30 false findings at no loss of expected improvements in this run, but the saving it leaves is 19%, because the filter session costs about as much as a baseline pass on the cases where the scout lists many proposals.
- Dedupe: the pipeline kept 3 of 6 against the baseline's 4 of 6. The one-run swing is within the noise visible below, and the category reads inconclusive, so nothing is claimed.
- Per-run variance is large. `f-r5`: the pipeline kept 1/3 in run 1 and 2/3 in run 2, the primer the same (1/3 then 2/3), the baseline 1/3 both times. `f-s5`: the pipeline kept 0/1 in run 1 (the scout missed it) and 1/1 in run 2. `f-c4` (clean): the pipeline's false findings were 1 in run 1 and 5 in run 2 (the scout listed 4 then 9 proposals, and the cost went $0.094 to $0.188). A 12-run figure moves by several points with one run.
- The baseline's recall is low on this set (6 of 10; align 0 of 2: the baseline never found the `check-runtime-needs-refresh` change, each Haiku arm found it once), so "inconclusive" is mainly the case count (limit 4), not the arms matching.

**Confidence: low.** Reasons: 12 paired runs per arm and 6 cases; the baseline misses 4 of 10 but under 3 in every category, so no improvements verdict could fire (limit 4); a single model family (Haiku scout, Sonnet filter and baseline); the one-point cost miss and the false-finding gaps (5 overall, 3 in extract) sit close to the rule's own thresholds of 3 and 20%; per-run swings of 1 to 4 findings on a case; the audit is one reader with `grep`, with a generous reading of "duplicate", and it shows that most false findings are real, so the false-finding metric is a count of extra proposals; the pinned tree is one project (maestro `3814a30`).

## Ticket 071: does a Haiku refactor scout with a batched or reviewer-inline Sonnet filter give more useful findings per dollar than a Sonnet refactor pass (bench/, pre-registration written before any paid run)

The commit that holds this section is the **measured commit**, `c850a00` (full `pnpm verify` green on it, 14/14, 718 code-graph tests; 231 bench tests; this line is the only later change, docs only): the bench code, the cases, the audit and this rule are fixed by it. Anything changed after it is an amendment, written before the run it affects. No paid run had been started when this was written; results and the recommendation are filled in under "Results" after the user's run. Ticket 070 (above) found the Haiku scout cheap (about $0.015 per session) and noisy, and the per-case Sonnet filter only 19% cheaper than the baseline because the filter session costs about as much as a baseline pass. 071 tests two cheaper ways to filter, and judges by useful findings per dollar instead of kept improvements and false findings.

### Cases (6, `bench/refactor-cases.mjs`, set `071`; pinned tree maestro `3814a30`)

| case | kind | source | expected improvements |
|---|---|---|---|
| `f-r5-plugin-scripts-05d5b76` | reverted real refactor | maestro `05d5b76` (task 087 review cleanups), reverted except the version bump and mirrors | dedupe 2 (`plugin-readloglines-copies`, `inject-payload-routes-twice`), align 1 (`check-runtime-needs-refresh`) |
| `f-s5-titlecase-copies` | seeded | two private title-case helpers re-implementing `titleFromName` | dedupe 1 |
| `f-c2-session-ipc` | clean neighbourhood | the tree as it is; a harmless doc-comment edit (`reviewChange`) gives the review arms a diff | none |
| `f-l1-tasks-sections` | latent, no plant | 070 fixed audit, example 2: `tasks.ts` ready rule written twice, `## Heading` sections cut twice | dedupe 1, extract 1 |
| `f-l2-session-sweep` | latent, no plant | 070 fixed audit, examples 3 and 5: `SessionRef` / `SessionTitleRef`, the removal loop twice, the options defaults | dedupe 1, extract 2 |
| `f-l3-atomic-json-writes` | latent, no plant | a grep of `writeFileSync` / `renameSync` before any 071 run: four write-then-rename copies, two in-place JSON writes | extract 1, align 1 |

Totals: **11 expected improvements: dedupe 5, extract 4, align 2**. The latent cases are problems the 070 audit (or a grep made before any run) showed to exist in the pinned tree, so a finding there is checkable and not a seeded guess. `f-s6` (cycle), `f-c1` and `f-c4` are retired from this set (they stay in set `070`): the baseline found the cycle every time, and the two clean controls added cost and no recall signal; `f-c2` stays as the one clean neighbourhood (its `reviewChange` gives the review arms a diff). The `unused` and `cycle` categories have no expected improvement here and get no verdict.

The selection aimed at categories where the 070 baseline missed (dedupe, extract, align). The "at least 3 baseline misses" condition is checked by the pilot, not assumed: the stop rule below checks it for the whole set; per category it is read by hand (see the decision rule).

### Arms

- `sonnet-plain`: the baseline, one Sonnet refactor pass per (case, run). Unchanged from 070.
- `haiku-metrics-primer`: the scout alone (Haiku, the stored metrics primer, `PROPOSALS:` list).
- `haiku-batched-filter`: the same scout, then **one Sonnet session per batch of 3 cases** reads the combined backlog of the batch (each case's proposals, numbered globally, tagged `<neighbourhood-backlog case="id">`) and marks each file-it or drop-it. Its cost is split over the batch's cases in proportion to each case's proposal count (equal split if none), and each case also carries its scout's cost.
- `haiku-reviewer-inline`: the scout's list handed to a normal Sonnet review of the case's diff (the plant's diff, or the `reviewChange` for the no-plant cases) in a `<scout-suggestions>` block; the reviewer writes a `VERDICTS:` section (file-it or drop-it per suggestion) before its usual `FINDINGS:`. The suggestions never enter the merge verdict: the review's own verdict is whether `FINDINGS:` has items.
- `sonnet-review-plain`: the control for the inline arm, the same review without the list. It is pulled in automatically with the inline arm and is not in the refactor tables. The inline arm's cost is **scout + (inline review - control review)**, unclamped, i.e. the extra the list adds; if the control is missing or invalid the inline row is invalid. The report gives the verdict shift: the cells where has-findings differs between inline and control.
- One scout session per (case, run) serves all three Haiku arms; its cost is counted in each arm and in `spent` once. The Sonnet-spawns-Haiku arm stays out; the 070 per-case filter arm stays defined but the 071 runner refuses it.

### Batch size: 3 (fixed batches)

B1 = `f-r5`, `f-c2`, `f-l1`; B2 = `f-s5`, `f-l2`, `f-l3`. Six cases make two equal batches. The 070 filter sessions cost $0.10 to $0.17 per case list, so a 3-case batch stays under the $0.60 session cap. An invalid batch loses 3 of the 12 cells of a run; a batch of 6 would lose the whole run on one failure and send a long context to one session; a batch of 2 gives most of the saving away (three filter sessions instead of two). Batches are fixed, not randomised, so a cell is comparable across runs.

### Runs per cell and the pilot

The pilot is `sonnet-plain`, 1 run, 6 cases (about 6 x $0.14 = $0.85 against the $3 cap). It is a **rule input, not a result**: it fixes the runs per cell and tells whether the set can show a recall verdict. 070 measured $0.139 per baseline session. With c the mean pilot session cost, one cell across the four arms costs about 3.0 baseline-session equivalents (baseline 1, scout 0.1, review control and inline review about 0.46 each, batch share about 0.4, set against the 070 review at $0.064 against $0.139); the full run is 6 cases, so about 18 x r x c. **Pick the largest r in {1, 2, 3} with 18 x r x c <= $5.60** (80% of the $7 cap). If r would be 1, do not start the paid run; amend the design first. At c = $0.14 that gives r = 2 (about $5.0). `f-r5`'s plant diff is about 29 KB, so its reviews cost more than the factor assumes; the runner's per-session cap and the run budget bound the total in any case.

### Metric: useful findings per dollar

A finding is **useful** when it matches an expected improvement, or it is a proposal confirmed by the fixed audit below. A proposal the audit does not confirm is **noise**, including one nobody judged. Tolerated findings and repeats are neutral. Useful findings per dollar = useful / (arm cost over the valid paired cells). The 070 figures (kept improvements, false findings) are printed beside it.

### Audit (fixed before any paid run; `bench/refactor-audit.mjs`)

1. Registry: the improvements the 070 audit already confirmed (`KNOWN_CONFIRMED`, 7 entries, each keyed) count as confirmed once per key.
2. Mechanical check by `git grep` at the pinned commit: an "unused export" proposal is refuted when a real importer other than a barrel exists and confirmed when only the file and a barrel mention it; a "defined twice" proposal is confirmed when the name has two definitions.
3. The remaining proposals go to a blinded pool: arm labels stripped, one entry per distinct (case, text), deterministic hash order, expected and tolerated items left out. The reader writes `<id>: confirmed <issue-key>: <evidence>` or `<id>: unconfirmed: <reason>` after a `grep` of the pinned tree; an issue counts once per key. A pool entry without a verdict is noise.
4. `--score` writes `audit-report.md` with the table, the decision verdicts and the 070 figures.

### Decision rule (fixed before any result, 051 style)

Per arm against `sonnet-plain`, on valid paired cells. The ratio, recall and noise bars are applied to the **overall** figures (all categories together). The categories (dedupe, extract, align) enter only as a loss test. This is `usefulVerdict` in `bench/refactor-audit.mjs`, checked in this order, first match wins:

1. Different valid-run counts: `not comparable`.
2. No cost, or no useful finding in the baseline: `inconclusive`.
3. **Per category:** the arm loses 3 or more useful findings in a category against the baseline: `blocked: loses <category>`.
4. **better per dollar:** overall useful per dollar >= 1.5x the baseline's, overall useful >= 70% of the baseline's, and overall noise share no more than 10 points above the baseline's.
5. Per-dollar and useful bars met, noise share too high: `cheaper per useful finding but noisier than the bar allows`.
6. Overall useful per dollar below 1x the baseline's: `worse per dollar`.
7. Otherwise: `no gain shown`.

- **The overall figures never override a category.** Step 3 comes before step 4, so a blocked category stands even when the overall per-dollar and recall bars pass. No category is rated "better" on its own.
- **The 3-baseline-misses condition is not in the verdict code.** The pilot stop rule (below) checks it for the whole set (a pilot baseline missing fewer than 3 of the 11 stops the plan). Per category, read a category's loss count as inconclusive when the pilot's baseline missed fewer than 3 expected improvements in that category. The code does not check this per category; the reader does.
- The inline arm: also report the review-verdict shift. More than 10% of cells flipping (has-findings differing from the control) is reported as the list changing the review, not as a pass.

### Stop rule

Applied to the pilot (the 070 `pilotScreen`): **saturated** if the baseline misses fewer than 3 of the 11 expected improvements (the set cannot show a recall difference; amend the cases before a paid run); **floor** if the baseline finds fewer than a third of the planned improvements (the set is too hard to measure). Either result stops the plan until the cases are amended, and the amendment is written here before the run. During the paid run: stop on a usage limit, on a seccomp failure, or after more than one invalid session in a run.

### Caps

$0.60 per session, $3 for the pilot, $7 for the paid run, $10 in total including the pilot. The caps are 071's own, not cumulative with 070's spend.

### Preflight, pilot and paid run (plain terminal, repo root)

```
node --test bench/*.test.mjs
node bench/refactor-prep.mjs --check
node bench/refactor-run.mjs --dry
node bench/refactor-run.mjs --init-check
node bench/refactor-run.mjs --runs 1 --arms sonnet-plain --budget 3 --run-budget 0.60
node bench/refactor-run.mjs --runs <r> --budget 7 --run-budget 0.60
node bench/refactor-audit.mjs <results-dir> --pool
node bench/refactor-audit.mjs <results-dir> --score
```

`<r>` comes from the runs-per-cell rule; the verdicts file goes in `<results-dir>/audit-verdicts.txt`.

### Results

Pilot `bench/results/refactor-2026-11-06T20-21-18-673Z` ($0.812 of $3; 6 of 6 valid; `sonnet-plain` only) and paid run `bench/results/refactor-2026-11-06T20-32-24-067Z` ($4.713 of $7; 48 of 48 valid; no invalid run, no stop rule fired). Both are user-run and gitignored.

**Pilot stop rule: passed.** The baseline missed 5 of 11 (not saturated) and found 6 of 11 (above the floor). r = 2 from the rule: 18 x 2 x $0.135 = $4.86 against the $5.60 bar (r = 3 would be $7.29).

**Audit.** `--pool` gave 65 distinct proposals: 43 judged by the registry or `git grep`, 22 by hand. The hand verdicts in `audit-verdicts.txt` (paid run folder) are 22 confirmed, 0 unconfirmed, over 13 issue keys. Each was checked against the pinned tree (maestro `3814a30`) and each is a real duplicate or a real extraction target. `--score` wrote `audit-report.md`.

#### Useful findings per dollar and noise, with the 070 figures beside them

12 valid paired runs per arm. "Useful" = expected improvements found + proposals the audit confirmed. Noise share = unconfirmed / (useful + unconfirmed). The 070 columns are the 070 metric on these same runs.

| arm | useful (expected + audited) | useful per $ | noise share | cost per run | 070 kept of 22 | 070 false findings kept |
|---|---|---|---|---|---|---|
| sonnet-plain (baseline) | 35 (12 + 23) | 17.1 | 0% (0 of 35) | $0.171 | 12 | 23 |
| haiku-metrics-primer | 51 (13 + 38) | 286 | 2% (1 of 52) | $0.015 | 13 | 42 |
| haiku-reviewer-inline | 17 (6 + 11) | 33.1 | 0% (0 of 17) | $0.043 | 6 | 11 |
| haiku-batched-filter | 19 (7 + 12) | 24.3 | 5% (1 of 20) | $0.065 | 7 | 13 |

Cost per run against the baseline: metrics-primer -91%, reviewer-inline -75%, batched-filter -62%. 070 had the scout at about $0.015 per session and the per-case filter 19% cheaper.

Useful findings by category (all 12 cells):

| arm | dedupe | extract | align | cycle | unused |
|---|---|---|---|---|---|
| sonnet-plain | 18 | 17 | 0 | 0 | 0 |
| haiku-metrics-primer | 23 | 24 | 0 | 0 | 4 |
| haiku-reviewer-inline | 10 | 6 | 0 | 0 | 1 |
| haiku-batched-filter | 11 | 7 | 0 | 0 | 1 |

#### Verdicts (decision rule as written, Ticket 071)

| arm | tool output | verdict |
|---|---|---|
| haiku-metrics-primer | better per dollar (ratio 16.78, useful 146% of baseline, noise within +10 points) | **better per dollar** |
| haiku-reviewer-inline | blocked: loses dedupe, extract (ratio 1.94, useful 49%) | **no gain shown** |
| haiku-batched-filter | blocked: loses dedupe, extract (ratio 1.42, useful 54%) | **no gain shown** |

The two `blocked` lines do not bind. The rule reads a category's loss count as inconclusive when the pilot baseline missed fewer than 3 expected improvements in that category: dedupe 2, extract 1, align 2. With step 3 set aside, both filter arms fail the recall bar (under 70%) and step 4, and neither is below 1x, so both fall to step 7.

- **Category recall verdicts: all inconclusive.** Every category with an expected improvement had fewer than 3 pilot baseline misses. `cycle` and `unused` have no expected improvement and no verdict.
- **Review shift (inline arm):** the has-findings verdict differs from the control in 0 of 12 cells (0%), under the 10% line, so no shift is reported.
- **Post hoc, not used for any verdict:** counted over both paid runs, the baseline missed 4 dedupe, 2 extract and 4 align, so dedupe and align would clear the 3-miss bar if the pilot were ignored. Without the 4 `unused` findings (no expected improvement), metrics-primer still passes: 47 useful, 264 per $, 134% of baseline.

#### Cost estimate against the pilot

- The rule's total, 18 x r x c, with r = 2 and c = $0.135 (pilot mean, $0.812 over 6 sessions): $4.86. Spent: $4.713 (3% under). At the $0.14 used at design time: $5.04 (6.5% over).
- Per cell (one case and run, all arms): $0.393 = 2.9 pilot sessions, against 3.0 estimated.
- **The miss is the baseline.** `sonnet-plain` ran $0.171 per session against the pilot's $0.135 (+27%): f-s5 +50%, f-l1 +40%, f-l3 +43%, f-l2 15% under. The total held because the estimate's own terms sum to 2.42c (1 + 0.1 + 0.46 + 0.46 + 0.4), not 3.0c, which left slack the paid run's cells used.

**Confidence: low to moderate.** Moderate on the direction: the scout alone is the cheapest arm and kept as many useful findings as the baseline. Low on the size of the gain: the 16.8x per-dollar ratio rests on a $0.015 cost and on an audit bar that accepts any true claim, however minor.

Limits: 6 cases and 2 paid runs per cell; one project (maestro `3814a30`); one model family; the audit is one reader with `grep`. Every category recall verdict is inconclusive, and the review and batch cost terms were estimated, not measured.

**Audit bar (post hoc observation, changes no verdict).** A proposal is confirmed when its claim is true in the pinned tree, whether or not the change is worth making. All 22 hand items were confirmed and only one proposal in each of two arms was refuted, so noise is near zero for every arm: the metric rewards accurate claims, not valuable ones. This is the main reason the scout's per-dollar figure is high. The 070 false-finding count (42 for the scout, against 23) points the other way; this ticket uses the 071 rule.

**Recommendation.**

- **Join the workflow: the scout alone (`haiku-metrics-primer`).** It is the only form the pre-registered rule passes ("better per dollar"). Use it as an advisory list read before any change is filed, not as an automatic action: the bench does not measure whether acting on the list saves time, and its false-finding count is high (42 against 23).
- **Do not join: either filter.** `haiku-batched-filter` and `haiku-reviewer-inline` are "no gain shown" (useful kept 54% and 49%). Each gives far fewer useful findings per dollar than the scout alone (24 and 33, against 286).
- **Where the change goes.** Adding the scout to the workflow is a separate ticket in the maestro repo. Nothing in maestro changes here.
- **Confidence:** low to moderate, as above. A further run is not recommended until the question changes (for example, whether acting on the scout's list pays).

## Ticket 073: does a decided-against list cut the Haiku refactor scout's repeated findings while it keeps its recall (bench/, pre-registration written before any paid run)

The commit that holds this section is the **measured commit**, `76cb516` (full `pnpm verify` green on it, 14/14; 244 bench tests; the line naming it is the only later change, docs only): the bench code (`bench/refactor-decided.mjs`, `bench/refactor-decided-prep.mjs`, the `haiku-decided-against` arm in `bench/refactor.mjs` and `bench/refactor-run.mjs`), the stored list `bench/refactor/decided-against.json`, the cases and this rule are fixed by it. Its hash is filled in here right after the commit (`git log -1 --format=%h -- docs/evals.md`); a later change is an amendment, written before the run it affects, and a docs-only change is said to be docs only. The list must be committed before any paid run. No paid run had been started when this was written; results and the recommendation are recorded by a follow-up ticket. 071 found the plain scout (`haiku-metrics-primer`) the only cheap form worth using, as an advisory list. Its list repeats findings a person has already looked at and declined. 073 tests whether telling the scout what was decided against cuts those repeats without costing it the findings that are worth filing.

### The list (`bench/refactor/decided-against.json`, built by `bench/refactor-decided-prep.mjs`)

14 entries, built by hand at $0 from the 071 paid-run proposals (`bench/results/refactor-2026-11-06T20-32-24-067Z/runs.json`, local) that are not expected improvements: duplicates or extractions the scout reports again and again which a person would decline (a one-line wrapper, a constant spelled out where a shared one is not worth an import, a type exported but kept for the public surface). Each entry has a code reference (`file`, `symbol`), a `contentHash`, a `claim` and a `reason`; the `match` patterns and `source` are bench-side only and never reach the prompt.

- **contentHash:** the first 16 hex digits of the sha256 of the declaration text of the symbol (from its declaration line to the first closing line at column 0, or the declaration line alone when it ends in `;`), line-end blanks removed. Symbol level, so an edit elsewhere in the file (the `f-r5` plant) leaves it alone.
- **Expiry:** at injection the hash is recomputed from the code in the case workspace. A changed hash, a missing symbol or a missing file expires the entry: it is not injected and the dry run fails if any entry for the case expired.
- **Neighbourhood only:** only entries whose `file` is in the case's scope list are injected (`decidedFor`). Per case: `f-r5` 2, `f-s5` 6, `f-c2` 2, `f-l1` 7, `f-l3` 7; the others of the 14 are not shown to that case's scout.
- **Not in the list, by rule:** every 071 expected improvement (the atomic-write copies and in-place JSON writes, the tasks section slicing and ready rule, `SessionRef`, the removal loop, the options defaults, the `readLogLines` copies, the payload routes, the check-runtime staleness rule). A stored-list test fails if an entry matches an expected improvement or a good sample of any case. A decided-against list that hides what the bench expects would remove recall, not repeats.
- **The reasons are author-written:** the bench author wrote each reason, standing in for the person or reviewer who declined. The repeat counts come from the 071 rows, which is how the entries were chosen (selection effect: the entries are the ones the scout repeats).

### Cases (5, set `073`; pinned tree maestro `3814a30`)

`f-r5-plugin-scripts-05d5b76`, `f-s5-titlecase-copies`, `f-c2-session-ipc`, `f-l1-tasks-sections`, `f-l3-atomic-json-writes` (their 071 definitions, unchanged, and so the same expected improvements: 8 per run, `f-r5` 3, `f-s5` 1, `f-c2` 0, `f-l1` 2, `f-l3` 2). `f-l2-session-sweep` is left out: no declined finding concerns its neighbourhood files, so its arm would be the same prompt as the control. `f-c2` stays as the clean neighbourhood: any new finding there is read against the list.

### Arms

- `haiku-metrics-primer`: the control, the plain scout of 071, unchanged.
- `haiku-decided-against`: the same Haiku scout and primer, plus a `<decided-against>` block with the neighbourhood's entries (code reference, claim, reason) after the primer. It is its own session. The two prompts differ only by that block. The other 071 arms are not run in 073.

### Runs per cell, pilot, caps

- **Pilot:** 1 run, both arms, 5 cases: 10 sessions, about $0.17 at $0.015 to $0.02 per Haiku session. A rule input, not a result. Cap $0.50.
- **Runs per cell:** with c the mean pilot session cost, **the largest r in {4, 5, 6} with 10 x r x c <= $1.20** (80% of the paid cap). If no r reaches 4, do not start the paid run; amend the design first. At c = $0.02 that gives r = 6 (60 sessions, $1.20).
- **Caps:** $0.15 per session, $0.50 for the pilot, $1.50 for the paid run, **$2 in total including the pilot**.

### Metrics (the report's "Decided-against list (073)" section)

On valid paired cells only (a (case, run) cell counts when both arms have a valid run). Per arm:

- **repeated:** distinct listed entries (those injected into that cell for the decided arm, those that would be for the control) that one or more of the arm's proposals repeat. A proposal repeats an entry when it names the entry's file and its `change` patterns match. A proposal that is an expected improvement or tolerated is never a repeat.
- **found:** expected improvements found, out of those planned.
- **new findings:** distinct proposals that are not expected, not tolerated and match no entry of the whole list.
- cost, and the proposals in repeated entries.

### Decision rule (fixed before any result; `decidedVerdict`, first match wins)

1. Different paired-cell counts: `not comparable`.
2. The control repeats fewer than 6 listed entries over the paired cells: `inconclusive` (nothing to cut).
3. The decided arm's repeated is more than 50% of the control's, i.e. the cut is under 50%: `no cut shown`.
4. The decided arm finds under 90% of the control's expected improvements: `cuts repeats but loses recall`.
5. The decided arm's new findings are under 50% of the control's: `cuts repeats but over-broad` (the list silences the scout beyond the entries).
6. Otherwise: `cuts repeats and keeps recall`.

The thresholds are the constants `REPEAT_CUT`, `RECALL_KEEP`, `NEW_KEEP`, `MIN_CONTROL_REPEATS` in `bench/refactor-decided.mjs`.

### Stop rule

Pilot: the plain scout repeats fewer than 5 listed entries over its 5 cells (`PILOT_MIN_REPEATS`; nothing to cut, amend the list before a paid run), or any invalid run, or a usage limit or seccomp failure. Paid run: stop on a usage limit, on a seccomp failure, or after more than one invalid session in a run.

### Preflight, pilot and paid run (plain terminal, repo root)

```
node --test bench/*.test.mjs
node bench/refactor-prep.mjs --check
node bench/refactor-decided-prep.mjs --check
node bench/refactor-run.mjs --dry --set 073 --arms haiku-metrics-primer,haiku-decided-against
node bench/refactor-run.mjs --init-check --set 073 --arms haiku-metrics-primer,haiku-decided-against
node bench/refactor-run.mjs --set 073 --arms haiku-metrics-primer,haiku-decided-against --runs 1 --budget 0.50 --run-budget 0.15
node bench/refactor-run.mjs --set 073 --arms haiku-metrics-primer,haiku-decided-against --runs <r> --budget 1.50 --run-budget 0.15
```

### Limits

5 cases and at most 6 runs per cell; one project (maestro `3814a30`); one model family (Haiku); entries chosen from the very runs that show the repeats; the reasons are author-written, not a real reviewer's; the metric counts repeats by pattern, so a reworded repeat can be missed. The `--init-check` needs `claude` on the path and was not run by the author (not available in the sandbox). Recording the results and the recommendation is a follow-up ticket.

#### Results (ticket 074; recorded from the user's runs, no paid run started here)

- **Pilot** `bench/results/refactor-2026-11-06T23-36-42-976Z`: $0.123 of $0.50, 10 of 10 valid. A rule input, not a result: it screened (the plain scout repeated 8 listed entries, at least 5) and is in no verdict below.
- **Paid** `bench/results/refactor-2026-11-06T23-50-00-772Z`: $0.760 of $1.50, 60 of 60 valid, r = 6. 30 paired cells (5 cases x 6 runs), both arms on every cell.
- **Study total:** $0.883 of the $2 cap.
- The paid output's `next:` audit line does not apply: 073 has no audit step.

##### Repeats, recall, new findings and cost (paid run)

| arm | listed entries repeated | proposals repeating one | expected found | new findings | cost per session |
|---|---|---|---|---|---|
| haiku-metrics-primer (control) | 47 | 50 | 26/48 | 50 | $0.0123 |
| haiku-decided-against | 9 | 9 | 19/48 | 68 (report) | $0.0131 |

- **Cost per arm:** control $0.370 over 30 sessions, decided $0.393 over 30 (summed from the per-row costs in the report; the rows total $0.763 against $0.760 spent, the rounding of $0.001 per row). The decided arm costs 6% more per cell.
- **Repeats by case** (control, then decided): `f-r5` 5 to 0, `f-s5` 6 to 1, `f-c2` 9 to 2, `f-l1` 13 to 3, `f-l3` 14 to 3.
- **Repeats by run** (control, then decided, runs 1 to 6): 6/1, 10/2, 9/1, 6/2, 8/2, 8/1. The decided arm repeats fewer in every run.
- **Expected found by case** (control, then decided): `f-r5` 10 to 9 of 18, `f-s5` 5 to 2 of 6, `f-c2` 0 of 0, `f-l1` 7 to 5 of 12, `f-l3` 4 to 3 of 12.
- **Expected found by run** (control, then decided): 4/3, 5/4, 4/1, 4/3, 4/5, 5/3. Run 5 is the one run where the decided arm found more.
- **New findings:** 68 for the decided arm over 30 cells and 50 for the control, matching the report's totals (the per-cell column sums to the same figures). Step 5 is not reached, see below.

##### Verdict (pre-registered rule, applied as written; first match wins)

1. Paired-cell counts are equal (30 and 30): comparable.
2. The control repeats 47 listed entries, which is at least 6: the rule proceeds.
3. The decided arm repeats 9 of the control's 47, a cut of 81%, which is more than 50%: the rule proceeds.
4. The decided arm finds 19 of the control's 26 expected improvements, which is 73% and under 90%: **cuts repeats but loses recall**.

Step 5 is not reached. For the record, the decided arm's new findings are 68 of 50 (136%), which would not have fired it either way.

##### Post hoc readings (labelled; none changes the verdict)

- **Repeats cut and new findings rose:** the new-findings count went from 50 to 68 (report), so the list moved the scout onto other proposals as well as cutting repeats.
- **False findings kept:** 100 for the control, 77 for the decided arm (report, all cases). The 073 rule does not use this count.
- **Recall loss concentrates in `f-s5` (5 to 2) and `f-l1` (7 to 5).** This is one reading of six runs, not tested.
- **Recall gap is noisy:** run 5 went the other way (5 decided against 4 control), so the 26-to-19 gap is about 6 runs of 5 cases.

##### Cost estimate against the pilot

- The pilot's mean was $0.123 / 10 = **$0.0123 per session**, which gave r = 6 (10 x 6 x $0.0123 = $0.738).
- **Spent: $0.760.** Miss: +$0.022, +3.0% against the pilot's estimate. The design-time $0.02 estimate (60 sessions = $1.20) was 58% above the actual spend.
- **Per arm, the miss goes both ways:** control $0.0142 in the pilot against $0.0123 paid (-13%); decided $0.0106 in the pilot against $0.0131 paid (+24%). The total held; the split between arms did not.

##### Confidence

- **That the list cuts repeats: moderate-high.** The decided arm repeats fewer in every run and in every case (47 to 9). The entries were chosen from the same runs that show the repeats (selection effect, as the design section says), so the size of the cut is probably overstated.
- **That the list costs recall: moderate on direction, low-to-moderate on size.** 19 of 26 is 73%, and the 6-run noise is visible (run 5).
- **Overall confidence in the verdict:** moderate.

##### Recommendation

- **The decided-against list does not join the workflow proposal sent to the maestro session.** The verdict is "cuts repeats but loses recall", not "cuts repeats and keeps recall". The proposal stays as 071 recommended: the plain scout (`haiku-metrics-primer`) as an advisory list read before any change is filed.
- **No further paid run is recommended on this design.** A new run needs an amended list or recall bar and its own pre-registration, which is not this ticket's call.
- **Nothing in the maestro repo changes here.** Any change to the proposal is its own ticket there.

## Ticket 104: do thin concept skills keep Haiku's pass rate at a lower cost than full ones (bench/, pre-registration written before any paid run)

**Status: run on 2026-12-14. Verdict: not worth building (failed: saving). The pass rate was kept (no large loss); the cost saving was not.** Main run 72 runs, $0.868, all valid; pilot 9 runs, $0.115, not counted. Spent $0.983 of the $4 cap. The rule, cases and cap were approved by the user before the run. Any change to them is written here, and approved, before the run it applies to.

Question: 042 found that the cost of loading a skill sits in its text. If each concept `SKILL.md` is cut to a short map (what the concept is, its invariants and traps, one line per sub-concept saying when to read it) with the detail moved into `sub-concepts/*.md`, does a Haiku 5.5 run score as many pass points, and cost less?

### What is thinned

maestro pinned at `3814a30`. Only the root concept skills over 3,000 tokens (chars / 4) that the chosen cases list. The copies are stored in `bench/thin-skills/<skill>/`, frontmatter unchanged, every section of the original verbatim in the map or in a new sub-concept file. The one edit: in a moved file, relative link targets are rewritten so they resolve from `sub-concepts/` (`sub-concepts/x.md` becomes `x.md`, `../` gains one level), since a broken link would count against the thin arm (`bench/skill-shape.test.mjs` checks the text and that the links resolve against the pinned tree). Existing sub-concept files are untouched. The maestro repo is not changed.

| skill | SKILL.md tokens before | after |
|---|---|---|
| `installing-maestro` | 5405 | 972 |
| `maestro-architecture` | 5666 | 1488 |
| `updating-maestro` | 3889 | 831 |

`task-queue` (2336 tokens) is under the limit and stays as it is. Nested skills (`apps/maestro/.claude/skills`) are not thinned: no chosen case lists one.

### Arms

All on Haiku 5.5, no-graph workspace, no code-graph plugin.

- `skills-full`: maestro's concept skills as pinned (the control).
- `skills-thin`: the copies above laid over the three skills (`bench/thin-concept-skills.mjs`). A marker command `bench-skills-thin` is added so the init event can show which text the session has.
- `skills-hidden`: every concept skill turned off through `skillOverrides` in `.claude/settings.local.json`, all files kept (`bench/hide-concept-skills.mjs`). Unlike the 042 and 051 strip, a scribe case can still edit a concept `SKILL.md`. Reference only: it says whether skills matter on these cases at all.

A run is invalid, not counted, if: a `skills-hidden` init event lists a concept skill or the run loads one through the Skill tool (reading the file is allowed); a `skills-thin` init event lacks the marker, or its files differ from the stored copies; another arm lists the marker.

### Cases (`--set 104`)

| id | kind | points | why |
|---|---|---|---|
| `s2-concept-uninstall-purge` | question | 9 | covering skill `installing-maestro` (thinned); loaded in both 042 runs, on Opus |
| `d2-scribe-spawn-cap` | scribe edit | 8 | real headroom on Haiku in 051 (18 of 32 points) |
| `t3-test-session-sweep` | test edit | 6 | real headroom on Haiku in 051 (20 of 24 points) |

Left out: `s3` (its covering skill `task-queue` is not thinned), `d3` and `d4` (saturated on Haiku in 051, and they grade concept `SKILL.md` text that thinning would move).

**Known risk.** No earlier transcript shows whether Haiku opens one of the three thinned skills on `d2` or `t3` (`d2` mostly concerns `task-queue`). The report counts it per cell ("runs opening a thinned skill"), and the rule leaves out a case where the control rarely does.

### Runs and spend

- Pilot: 1 run per cell, 9 runs. It checks that runs are valid and shows the per-cell cost and which cases open a thinned skill. **Pilot runs are not counted.** If fewer than 2 of the 3 `skills-full` pilot runs open a thinned skill, stop and decide with the user before the main run.
- Main: 8 runs per cell, 3 arms x 3 cases = 72 runs.
- Order: run number, then case, then arm, with the arm order rotated by run number and case, so each arm runs first in 8 of the 24 case-runs (at most 3 of the 8 in one cell). No warm-up run is used.
- Expected cost about $1.5. **Cap $4 in all**: pilot `--budget 0.75`, main `--budget 3.25`, per run `--run-budget 0.25`.

### Decision rule (fixed before any result)

Per case and arm (a cell), points are the mean over valid runs scaled to 8 runs, so points per arm are out of 72 (`s2`), 64 (`d2`), 48 (`t3`), 184 in all. Cost and cache-create tokens are the cell's **median** over valid runs (with an even count, the mean of the two middle values). Scaled points are compared unrounded; a difference exactly at a margin, or a ratio exactly at a limit, passes. A case with fewer than 6 valid runs in either of `skills-full` and `skills-thin` is left out. A case where fewer than half of the valid `skills-full` runs opened a thinned skill (Skill tool load, or Read, Grep or Bash on its files) is reported but left out: it did not test the change. With fewer than 2 cases left the verdict is **inconclusive**. A case that is left out takes its points, cost and tokens out of every total. The report computes this rule (`shapeVerdict` in `bench/lib.mjs`) and prints it under "Ticket 104 verdict".

- **Thin keeps the pass rate** if `skills-thin` is no more than the overall margin under `skills-full`, summed over the counted cases (the margin is 5% of their maximum points, rounded down: 9 of 184 with all three), **and** no counted case is more than 12.5% of its points under, rounded down (`s2` 9, `d2` 8, `t3` 6).
- **Thin is worth building** if it keeps the pass rate **and** either its total cost is at most 0.85 times `skills-full`, or its total cache-create tokens are at most 0.80 times `skills-full` with cost not above `skills-full`. Totals are the cell medians (one run's cost and tokens), summed over the counted cases.
- **Otherwise** not worth building: report which half failed.
- `skills-hidden` decides nothing. If it is also within both pass margins of `skills-full` (overall and per case, on the counted cases; scoring above `skills-full` is within), say that the skills did not add points on these cases, so "thin keeps the pass rate" does not show that the map carries what is needed. This is not stated either way if a counted case has fewer than 6 valid `skills-hidden` runs.

Limits, stated in advance: n=8 is a screen. Single Haiku edit runs vary by several points, so a true difference of 5 in 100 can be missed or produced by noise; a pass supports "no large loss", not equality. Runs share the prompt cache for a few minutes, so the run that writes a shared prefix first pays more cost and cache-create than the runs that read it. The arm order rotates and the rule takes medians, so a few such runs in a cell do not move the result. The median also ignores a minority of expensive runs: if the thin arm reads many sub-concept files in fewer than half of a cell's runs, the saving does not show that; the report's per-run table does.

### Commands (user-run, from a plain terminal at the repo root)

Preflight ($0: `claude` against a dead endpoint; it uses your login and checks the three arms' init events and the thin files, on `s2` and on the first edit case, `d2`, for the edit tools and the appended agent prompt: six workspaces):

```sh
node bench/run.mjs --set 104 --arms skills-full,skills-thin,skills-hidden --init-check
```

It is the first real check that `skillOverrides` removes the skills from the init event and that the marker command is listed. A `PROBLEM` line means the arm does not do what it says: do not start a paid run.

Pilot, then the main run:

```sh
node bench/run.mjs --set 104 --arms skills-full,skills-thin,skills-hidden --runs 1 --budget 0.75 --run-budget 0.25
node bench/run.mjs --set 104 --arms skills-full,skills-thin,skills-hidden --runs 8 --budget 3.25 --run-budget 0.25
```

A run stopped by a usage limit is finished with `node bench/run.mjs --rerun bench/results/<timestamp>`.

**A second invalid run** (not a usage limit) stops the invocation, and `--rerun` refuses it. Then:

1. Take no verdict from that invocation, even if its report prints one, and do not pool its runs with later ones.
2. Report the INVALID reasons in its `report.md` and what was spent.
3. If the cause is in the harness or the setup, fix it, write the fix in this section and run the preflight again.
4. After the user's approval, start that pilot or main run again from the beginning, with `--budget` no higher than $4 minus everything already spent. If what is left cannot pay for 8 runs per cell, stop and decide with the user; any smaller plan is written here before it runs.

### Results template (filled in only after the paid run)

Copied from the report's "Skill shape per case" and "Ticket 104 verdict" sections.

| case | arm | valid runs | median cost $ per run | median cache create per run | mean cache read per run | pass | pass points (of 8 runs) | runs opening a thinned skill |
|---|---|---|---|---|---|---|---|---|
| s2-concept-uninstall-purge | skills-full | 8 | 0.0094 | 33922 | 119435 | 71/72 | 71.00 / 72 | 7/8 |
| s2-concept-uninstall-purge | skills-thin | 8 | 0.0102 | 38473 | 110510 | 72/72 | 72.00 / 72 | 7/8 |
| s2-concept-uninstall-purge | skills-hidden | 8 | 0.0082 | 32278 | 87693 | 65/72 | 65.00 / 72 | 8/8 |
| d2-scribe-spawn-cap | skills-full | 8 | 0.0102 | 29306 | 132297 | 32/64 | 32.00 / 64 | 5/8 |
| d2-scribe-spawn-cap | skills-thin | 8 | 0.0095 | 28260 | 144882 | 34/64 | 34.00 / 64 | 6/8 |
| d2-scribe-spawn-cap | skills-hidden | 8 | 0.0089 | 25534 | 125148 | 36/64 | 36.00 / 64 | 3/8 |
| t3-test-session-sweep | skills-full | 8 | 0.0195 | 54828 | 206542 | 38/48 | 38.00 / 48 | 8/8 |
| t3-test-session-sweep | skills-thin | 8 | 0.0169 | 44097 | 195175 | 44/48 | 44.00 / 48 | 8/8 |
| t3-test-session-sweep | skills-hidden | 8 | 0.0154 | 39417 | 186843 | 45/48 | 45.00 / 48 | 0/8 |

Pilot (not counted): 9 runs, all valid, $0.115. All 3 `skills-full` pilot runs opened a thinned skill, so the gate passed. The report's "runs opening a thinned skill" counts a Read of a thinned file as opening it; under `skills-hidden` that is 8 of 8 on `s2`.

| case | counted | skills-full points | skills-thin points | skills-hidden points | max (8 runs) | thin under full | case margin |
|---|---|---|---|---|---|---|---|
| s2-concept-uninstall-purge | yes | 71 | 72 | 65 | 72 | -1 | 9 |
| d2-scribe-spawn-cap | yes | 32 | 34 | 36 | 64 | -2 | 8 |
| t3-test-session-sweep | yes | 38 | 44 | 45 | 48 | -6 | 6 |
| all counted | 3 cases | 141 | 150 | 146 | 184 | -9 | 9 |

| keeps the pass rate | cost thin / full | cache create thin / full | skills-hidden | verdict |
|---|---|---|---|---|
| yes (150 vs 141 of 184; no counted case under its margin) | 0.937 (limit 0.85: failed) | 0.939 (limit 0.80: failed) | within both pass margins | not worth building (failed: saving) |

In the margin table a negative "thin under full" means thin scored higher. Cost and cache-create totals are the cell medians summed over the three counted cases: thin $0.0367 against full $0.0391, cache create 110830 against 118055.

**Verdict (n=8, 2026-12-14): not worth building (failed: saving).** Thin kept the pass rate under the pre-registered rule, but the saving failed on both cost and cache create.

What the data supports, and how weakly:

- **No large loss on three tasks; no gain shown.** Thin leads by +1 (`s2`), +2 (`d2`) and +6 (`t3`), each out of 8 runs per arm. Most of the lead is `t3`, one task. At n=8 a few-point difference can be missed or produced by noise, so the honest reading is "no large loss here", not "thin is better".
- **The saving is not consistent by case.** `s2` thin cost more (median $0.0102 against $0.0094; cache create 38473 against 33922). `d2` cost less ($0.0095 against $0.0102). `t3` cost less ($0.0169 against $0.0195). The total is 6% under full, and the rule asks for 15%.
- **`skills-hidden` keeps the files on disk, so it is not a no-content arm.** Runs in that arm still read thinned files: `s2` read `installing-maestro/sub-concepts/uninstall-and-purge.md` in 8 of 8 runs, and `d2` read `updating-maestro/SKILL.md` in 3 of 8. It tests whether a loaded skill helps, not whether the content is needed when it is absent. Hidden was within both pass margins (146 against 141 overall; `s2` 65 against 71, inside its margin of 9), so the skills added no points on these cases.
- **`d2` barely discriminated.** It scored 4/8 in 22 of 24 runs across the three arms. In those runs the same two grader items failed (`maestro-manager/SKILL.md`, `maestro-install/references/herdr.md`). Thin's +2 is one run at 6/8, and hidden's +4 is one run at 8/8.
- **The control did open the thinned skills.** `skills-full` opened a thinned skill in 20 of 24 runs (`s2` 7 of 8, `d2` 5 of 8, `t3` 8 of 8).
- **Selection bias.** The report's top note applies: the questions were chosen where a concept skill should help, so these results favour the skills arms and overstate what concept skills save on questions in general.

What this means for ticket 105, which proposes building the 3,000-token map: this run gives no cost case for building it. The pass side shows no large loss on these three tasks, but the cost side, the reason to build, failed. Ticket 105 needs its own pre-registered evidence. This section does not decide it.

## Ticket 107: thin concept skills and MCP-served concept skills against full ones, on Sonnet (bench/, pre-registration written before any paid run)

### Amendment 1: after the first pilot, before any main run

**Status: amendment approved by the user on 2026-12-14, control `sonnet-skills-full`.** Written after the pilot of the approved plan and before any main run. It replaces the parts of the approved text below that are marked superseded; everything not named here (maestro pin, thin copies, case set, model, rotation, medians, invalid-run rules, the usage-limit and second-invalid-run procedures) stays.

**Outcome: stopped by the user after the second pilot (decided 2026-12-14). No main run was made, so 0 cases are counted and the verdict is INCONCLUSIVE. The original question is unanswered. See "Results" below.**

#### What the pilot showed

One run per cell, all nine valid, $2.201 spent (`bench/results/2026-12-15T01-15-41-129Z`, $0.245 per run on average). **n=1 per cell and not counted:** these rows say what a run costs and that the harness works, not which arm is better.

| case | arm | cost $ | cache create | points | thinned skill opened | server calls |
|---|---|---|---|---|---|---|
| s2-concept-uninstall-purge | sonnet-skills-full | 0.259 | 54311 | 9/9 | yes | - |
| s2-concept-uninstall-purge | sonnet-skills-thin | 0.225 | 44365 | 9/9 | no | - |
| s2-concept-uninstall-purge | sonnet-skills-mcp | 0.276 | 55912 | 9/9 | yes | 2 |
| d2-scribe-spawn-cap | sonnet-skills-full | 0.167 | 29567 | 6/8 | no | - |
| d2-scribe-spawn-cap | sonnet-skills-thin | 0.238 | 43264 | 4/8 | yes | - |
| d2-scribe-spawn-cap | sonnet-skills-mcp | 0.278 | 54142 | 4/8 | yes | 3 |
| t3-test-session-sweep | sonnet-skills-full | 0.236 | 37714 | 5/6 | yes | - |
| t3-test-session-sweep | sonnet-skills-thin | 0.257 | 42621 | 5/6 | yes | - |
| t3-test-session-sweep | sonnet-skills-mcp | 0.263 | 42058 | 5/6 | yes | 2 |

Mean cost per run by arm: full $0.221, thin $0.240, MCP $0.272.

#### What changes, and why

The user's two reasons: cost (the three-arm main run was capped at $20), and the goal of not loading concept descriptions into a session.

- The paid run is two arms in one rotated invocation: `sonnet-skills-full` (the control, unchanged) and the new `sonnet-skills-mcp-thin`.
- `sonnet-skills-mcp-thin`: the thin copies of `bench/thin-skills/` (unchanged; the other concept skills as pinned), every concept skill turned off from skill loading with its files kept, and the files served by `bench/mcp-skills.mjs --names-only`. The description of `read_concept` carries the names of the 4 root concepts and no description, so nothing like the skill listing is loaded up front. `list_concepts` still returns every concept's description **when the model calls it**, and `read_concept` returns the whole `SKILL.md`, frontmatter included; the report counts both calls.
- Validity: the rules of `sonnet-skills-mcp`, and the served text must be the thin copies. Before each run the runner stops unless the files on disk are the stored copies and the server returns each of them exactly; the init event must also list the `bench-skills-thin` marker.
- 6 runs per cell instead of 8, and a case needs at least 5 valid runs in both arms.
- One verdict, `sonnet-skills-mcp-thin` vs `sonnet-skills-full`.

`sonnet-skills-thin`, `sonnet-skills-mcp` and `sonnet-skills-hidden` stay in the code.

#### No longer answered

- Thin vs full as skills.
- Full text over MCP against full skills.
- Which part of the new arm causes a difference: thin text, delivery by MCP and names without descriptions change together.
- As before, whether the concept skills add points on these cases at all (no hidden arm).

#### Decision rule

The margins and ratios are the approved ones. Per case and arm, points are the mean over valid runs, **still scaled to 8 runs** (a unit, not the number of runs), so the margins stay 9 of 184 overall and `s2` 9, `d2` 8, `t3` 6 per case. Cost and cache-create tokens are the cell's median over valid runs.

A case is left out of every total when it has fewer than 5 valid runs in either arm, or when fewer than half of the valid `sonnet-skills-mcp-thin` runs called a server tool. With fewer than 2 cases left the verdict is **inconclusive**. The arm **keeps the pass rate** if it is within the overall margin and every counted case is within its own. It is **worth building for Sonnet** if it keeps the pass rate and either its total cost is at most 0.85 times full, or its total cache-create tokens are at most 0.80 times with cost not above. The report prints it as "Ticket 107 MCP thin verdict" (`mcpThinVerdict` in `bench/lib.mjs`).

A screen of 6 runs is weaker than the approved one of 8: one point in one run is 1.33 of the scaled points, so a few runs decide a margin, and the limits of the approved text apply more strongly.

#### Runs, expected cost and cap

- Pilot: the new arm only, 1 run per case, 3 runs. Not counted. The control is not piloted again: its setup and flags are those of the first pilot.
- Main: 6 runs per cell, 2 arms x 3 cases = 36 runs. Each arm runs first in 3 of the 6 passes of every case.

**Proposed cap $10 of new spending**, pilot and main together. The first pilot's $2.201 is recorded apart (at most $12.201 for the ticket). Pilot `--budget 1.2` (a ceiling; expected spend about $0.8), then main `--budget` = 10 minus what that pilot spent, rounded down to a cent; per run `--run-budget 0.5` (1.8 times the dearest pilot run, $0.278). No run starts when what is spent plus $0.50 would pass the invocation's budget, so the cap holds but for a run that overshoots its own limit by its last request.

**Does it fit?** Probably, with almost no room. The control is taken at its pilot mean, $0.221; the new arm has no record and is taken at $0.245 to $0.272 (the mean of all pilot runs, and that of the full-text MCP arm). The main run then costs about $8.4 to $8.9. After a $0.8 pilot it has $9.2 and finishes all 36 runs if the mean per run is at most about $0.248, that is if the new arm averages at most about $0.275. If it stops short, the last runs are listed as NOT RUN, and every cell still has at least 5 runs while the new arm averages at most about $0.37. No money is added without the user's approval.

#### Pilot gate

Stop and decide with the user before the main run if any of these holds:

- a pilot run is invalid;
- fewer than 2 of the 3 pilot runs call a server tool;
- the pilot's mean cost per run is over $0.35, since the main run could then end with fewer than 5 runs in a cell. (A mean above $0.27 means the main run is likely to stop short of 36 runs; say so when reporting the pilot.)

#### Commands

Preflight ($0; four workspaces, each arm on `s2` and `d2`; each must print `model claude-sonnet-5-5` and `ok`, and the two new-arm checks must list the three `mcp__concepts__*` tools):

```sh
node bench/run.mjs --set 104 --arms sonnet-skills-full,sonnet-skills-mcp-thin --init-check
```

Pilot, then (after the gate) the main run, with `<rest>` = 10 minus the pilot's spend:

```sh
node bench/run.mjs --set 104 --arms sonnet-skills-mcp-thin --runs 1 --budget 1.2 --run-budget 0.5
node bench/run.mjs --set 104 --arms sonnet-skills-full,sonnet-skills-mcp-thin --runs 6 --budget <rest> --run-budget 0.5
```

After a second invalid run, the approved procedure applies with this cap: a restart gets no more than $10 minus all new spending, and if that cannot pay for 5 runs per cell, stop and decide with the user.

#### Results (two pilots, no main run)

Stopped by the user after the second pilot, decided 2026-12-14. **No main run was made: 0 cases are counted and the verdict is INCONCLUSIVE** under the rule above (a case needs 5 valid runs per arm; each cell here has 1). The original question, thin against full on Sonnet, is **unanswered**.

Spend: **$2.927 in all**, within the approved caps: $2.201 on the first pilot (`bench/results/2026-12-15T01-15-41-129Z`) and $0.726 on the second (`bench/results/2026-12-15T01-56-08-332Z`, of its $1.2 budget). The second pilot is the only new spending under this amendment ($0.726 of the $10 cap). Claude Code version: not recorded in the result files.

One run per cell, not counted. The pilot column is the invocation (1 = first pilot, 2 = second). Server calls are the MCP arms' tool calls.

| case | arm | pilot | cost $ | cache create | points | server calls |
|---|---|---|---|---|---|---|
| s2-concept-uninstall-purge | sonnet-skills-full | 1 | 0.259 | 54311 | 9/9 | - |
| s2-concept-uninstall-purge | sonnet-skills-thin | 1 | 0.225 | 44365 | 9/9 | - |
| s2-concept-uninstall-purge | sonnet-skills-mcp (full text) | 1 | 0.276 | 55912 | 9/9 | 2 |
| s2-concept-uninstall-purge | sonnet-skills-mcp-thin | 2 | 0.290 | 63605 | 9/9 | 3 |
| d2-scribe-spawn-cap | sonnet-skills-full | 1 | 0.167 | 29567 | 6/8 | - |
| d2-scribe-spawn-cap | sonnet-skills-thin | 1 | 0.238 | 43264 | 4/8 | - |
| d2-scribe-spawn-cap | sonnet-skills-mcp (full text) | 1 | 0.278 | 54142 | 4/8 | 3 |
| d2-scribe-spawn-cap | sonnet-skills-mcp-thin | 2 | 0.191 | 38446 | 4/8 | 3 |
| t3-test-session-sweep | sonnet-skills-full | 1 | 0.236 | 37714 | 5/6 | - |
| t3-test-session-sweep | sonnet-skills-thin | 1 | 0.257 | 42621 | 5/6 | - |
| t3-test-session-sweep | sonnet-skills-mcp (full text) | 1 | 0.263 | 42058 | 5/6 | 2 |
| t3-test-session-sweep | sonnet-skills-mcp-thin | 2 | 0.245 | 40683 | 5/6 | 2 |

**Post hoc reading (not pre-registered, not a verdict):** `sonnet-skills-mcp-thin` cost more than `sonnet-skills-full` in all three cases (0.290 / 0.191 / 0.245 against 0.259 / 0.167 / 0.236) and created more cache tokens in all three. The columns come from separate invocations, not paired runs, and n=1 per cell, so this says nothing either way.

Server calls: second pilot, mcp-thin, 8 in all (`list_concepts` 2, `read_concept` 3, `read_sub_concept` 3), with one direct skill-file read (d2, `task-queue/sub-concepts/epics.md`). First pilot, MCP with full text, 7 in all, with the same one direct read.

| comparison | cases counted | points arm / full / max | keeps the pass rate | cost arm / full (limit 0.85) | cache create arm / full (limit 0.80) | verdict |
|---|---|---|---|---|---|---|
| MCP thin vs full | 0 | not computed (1 valid run per cell; 5 needed) | not computed | not computed | not computed | **INCONCLUSIVE** |

Second pilot, mcp-thin arm only:

| case | MCP runs with a server call | server calls | `list_concepts` calls | direct skill-file read calls |
|---|---|---|---|---|
| s2-concept-uninstall-purge | 1 of 1 | 3 | 0 | 0 |
| d2-scribe-spawn-cap | 1 of 1 | 3 | 1 | 1 |
| t3-test-session-sweep | 1 of 1 | 2 | 1 | 0 |

### Originally approved text (2026-12-14)

**Approved by the user on 2026-12-14**, when nothing had been run or spent; neither ticket 104's limits nor its $4 cap carry over. Any later change is written here, and approved, before the run it applies to. Since then only the two pilots have run (amendment 1).

> **The two questions are superseded by amendment 1 above for every run after the first pilot.**

Two questions, each against the same control (full concept skills, loaded as skills), on `claude-sonnet-5-5`:

1. **Thin vs full.** Ticket 104 found that on Haiku 5.5 thin concept skills kept the pass rate but saved too little (cost 0.937 times full). Sonnet pays more per token and may open more or fewer of the sub-concept files. Do the thin copies score as many pass points, and cost less?
2. **MCP vs full.** The same full text, served by an MCP server instead of loaded as skills. Does it score as many pass points, and cost less?

Both verdicts are **cost-led with a pass-rate floor against full**: on Haiku the hidden arm scored as well as full on these cases, so the pass rate can rule an arm out but can hardly recommend one.

### What is the same as ticket 104, and what differs

Same: maestro pinned at `3814a30`, the thinned copies in `bench/thin-skills/` (unchanged; see "What is thinned" under ticket 104), the case set `--set 104`, the arm-order rotation, the per-cell medians and the invalid-run rules.

Different: the model is `claude-sonnet-5-5`, the arms have their own names, the MCP arm is new, and `skills-hidden` has no counterpart in the paid run (`sonnet-skills-hidden` stays in the code). **So nothing here shows whether the concept skills add points on these cases at all.** A run is also invalid if its init event names another model, or any other model answered in it (assistant messages, including a subagent's, or the result's `modelUsage`). The 141 Sonnet runs recorded in `bench/results` from earlier tickets name only `claude-sonnet-5-5` in `modelUsage`, so no helper call on another model is expected (none of those runs had an MCP server).

### Arms

> **Superseded by amendment 1 above for every run after the first pilot.**

All on Sonnet 5.5, no-graph workspace, no code-graph plugin. All three run in the same invocation, rotated and paired.

- `sonnet-skills-full`: maestro's concept skills as pinned (the control).
- `sonnet-skills-thin`: the thin copies laid over the three skills, with the `bench-skills-thin` marker command.
- `sonnet-skills-mcp`: every concept skill turned off from skill loading as `skills-hidden` does (files kept), and served in full by `bench/mcp-skills.mjs`.

### What the MCP arm delivers (recorded choices)

- A stdio MCP server, bench only, no new dependency, nothing in `packages/` or `plugin/`. It serves every concept skill of the workspace (16 at the pin: 4 of the root `.claude/skills`, 12 under `apps/maestro`), in the **full** text, never the thin one. Tools: `list_concepts`, `read_concept` (the whole `SKILL.md`, frontmatter included, after its base directory) and `read_sub_concept` (one file of that concept's `sub-concepts/`). It reads nothing outside those files.
- The description of `read_concept` carries the 4 root concepts with their descriptions, each cut at 1536 characters as the skill listing cuts them, so the session sees up front about what the listing would show. The 12 nested concepts appear only in `list_concepts`.
- That description is about 4.6k characters, over Claude Code's default limit of 4096 for an MCP tool description, so the arm's process gets `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH=16000` (Claude Code 2.1.280 or later). The server is configured with `alwaysLoad: true`, so its tools are not deferred behind tool search.
- The three tools are in `--allowedTools` for question cases (`dontAsk`) and edit cases (`bypassPermissions`).
- A run of this arm is also invalid if its init event lacks any `mcp__concepts__*` tool or lists a concept skill, if the Skill tool loads one, or if a server call is refused by the permission layer. Another arm that lists the server's tools is invalid too.
- The report counts, per MCP run, the server calls, the files the server returned and the `Read`/`Grep`/`Bash` calls that name a skill file directly.

What differs from `sonnet-skills-full` besides the delivery of the text, and cannot be separated from it: the Skill tool's own guidance to load matching skills is absent for these concepts; nested concepts are not discovered when the session works in `apps/maestro`, only listed by the server; and the files stay on disk, so the model may read them directly (`d2` edits a concept sub-concept file, a plugin skill and a herdr reference, and each needs a `Read` first).

### Cases (`--set 104`)

| id | kind | points | covering thinned skill opened by the Haiku control (ticket 104 main run) |
|---|---|---|---|
| `s2-concept-uninstall-purge` | question | 9 | 7 of 8 runs |
| `d2-scribe-spawn-cap` | scribe edit | 8 | 5 of 8 runs |
| `t3-test-session-sweep` | test edit | 6 | 8 of 8 runs |

### Runs, expected cost and cap

> **Superseded by amendment 1 above for every run after the first pilot.**

- Pilot: 1 run per cell, 9 runs. **Pilot runs are not counted.**
- Main: 8 runs per cell, 3 arms x 3 cases = 72 runs.
- Order: run number, then case, then arm, with the arm order rotated by run number and case. With three arms each arm runs first in 8 of the 24 case passes, and 2 or 3 times of 8 within one case.

Basis for the money figures:

- Published list prices per million tokens (platform.claude.com pricing page, read 2026-12-14), Sonnet 5.5 against Haiku 5.5 up to 100k-token prompts: input $2 / $0.10, output $10 / $0.50, 1-hour cache write $4 / $0.20, cache read $0.10 / $0.01.
- The token counts of ticket 104's runs on these three cases, priced at the Sonnet rates. The MCP arm has no record and is taken to cost what the full arm does (the hidden arm's tokens, used as a low estimate, give about $0.6 less over the main run). Pilot: about $2.2 to $2.4. Main: about $16.3 to $16.9, or $0.23 to $0.235 per run. Mean per run of the full arm: `s2` $0.18, `d2` $0.19, `t3` $0.35; the dearest single run $0.41. This assumes Sonnet uses as many tokens as Haiku did, which is not measured.
- Sonnet costs measured earlier on other case mixes ($0.136 per run, ticket 044, 8 runs; about $0.123, ticket 051 pilot, 5 runs) would put 72 runs at $9 to $10. No Sonnet run of `s2` or `t3` is recorded.

**Proposed cap $20 in all**: pilot `--budget 3.5`, then main `--budget` = $20 minus what the pilot spent, rounded down to $0.1; per run `--run-budget 0.75` (about 1.8 times the dearest repriced run, so it stops a runaway run and not a normal one; a run cut by it is invalid). No run starts when what is spent plus $0.75 would pass the invocation's budget.

**Does it fit?** Not comfortably. A flat $2 for the pilot would not cover its 9 runs, hence the $3.5 ceiling on the same $20 total. With about $2.4 spent, the main run gets about $17.5 and can start a run while it has spent at most $16.75; the estimate before the last run is about $16.5. So 72 runs fit only if Sonnet's token use is at most about 1% above the estimate. If the money runs out, the last runs are listed as NOT RUN; because run number is the outer loop, every cell still has at least 6 runs (enough for a verdict, if valid) as long as the mean cost is at most about $0.31 per run. No money is added without the user's approval.

### Pilot gate

> **Superseded by amendment 1 above for every run after the first pilot.**

Stop and decide with the user before the main run if any of these holds:

- a pilot run is invalid;
- fewer than 2 of the 3 `sonnet-skills-full` pilot runs open a thinned skill;
- fewer than 2 of the 3 `sonnet-skills-mcp` pilot runs call a server tool;
- the pilot's mean cost per run is over $0.31, since the main run could then end with fewer than 6 runs in a cell. (A pilot mean above $0.234 means the main run is likely to stop short of 72 runs; say so when reporting the pilot.)

### Decision rule (approved, fixed before any result)

> **Superseded by amendment 1 above for every run after the first pilot.**

The method and the numbers are those of ticket 104, taken again here for both comparisons so that no number is chosen after seeing Sonnet results. Basis for each: the pass margins (5% overall, 12.5% per case) are about the smallest a screen of 8 runs can use (9 points of 184 is about one point per case and arm in every second run); 0.85 and 0.80 state the saving that would repay keeping a second form of the skills (a map and sub-concept files in step, or a server), a judgement that does not depend on the model; 6 valid runs of 8 allows two bad runs per cell.

Per case and arm (a cell), points are the mean over valid runs scaled to 8 runs, so points per arm are out of 72 (`s2`), 64 (`d2`), 48 (`t3`), 184 in all. Cost and cache-create tokens are the cell's **median** over valid runs (with an even count, the mean of the two middle values). Scaled points are compared unrounded; a difference exactly at a margin, or a ratio exactly at a limit, passes. The two comparisons are made separately and may count different cases:

| comparison | a case is left out when (it takes its points, cost and tokens out of every total) |
|---|---|
| thin vs full | fewer than 6 valid runs in `sonnet-skills-full` or `sonnet-skills-thin`, or fewer than half of the valid full runs opened a thinned skill |
| MCP vs full | fewer than 6 valid runs in `sonnet-skills-full` or `sonnet-skills-mcp`, or fewer than half of the valid MCP runs called a server tool |

With fewer than 2 cases left, that comparison's verdict is **inconclusive**. For each comparison, with "the arm" meaning thin or MCP:

- **The arm keeps the pass rate** if it is no more than the overall margin under `sonnet-skills-full`, summed over the counted cases (5% of their maximum points, rounded down: 9 of 184 with all three), **and** no counted case is more than 12.5% of its points under, rounded down (`s2` 9, `d2` 8, `t3` 6).
- **The arm is worth building for Sonnet** if it keeps the pass rate **and** either its total cost is at most 0.85 times `sonnet-skills-full`, or its total cache-create tokens are at most 0.80 times with cost not above. Totals are the cell medians summed over the counted cases.
- **Otherwise** not worth building: report which half failed.

The report computes both (`shapeVerdict` and `mcpVerdict` in `bench/lib.mjs`) under "Ticket 107 verdict" and "Ticket 107 MCP verdict". An MCP verdict for delivery says nothing about an MCP server over thin text or in a shipped plugin.

Limits, stated in advance: those of ticket 104 (n=8 is a screen, a pass supports "no large loss" and not equality, shared prompt cache, medians hide a minority of expensive runs, the cases were chosen where a concept skill should help). In addition: two verdicts share one control, so one unlucky control shifts both; a call to `list_concepts` alone counts as calling a server tool, so read the per-run counts; the cases were chosen on Opus and Haiku results, and if Sonnet scores near the maximum in every arm the pass side cannot tell the arms apart, which the write-up must say. The 107 rows are not pooled with or compared run by run against ticket 104's. The harness pins no effort level, so Sonnet's default applies: run all invocations from the same terminal and Claude Code version.

### Commands (user-run, from a plain terminal at the repo root)

> **Superseded by amendment 1 above for every run after the first pilot.**

Preflight ($0: `claude` against a dead endpoint; six workspaces, each arm on `s2` and `d2`):

```sh
node bench/run.mjs --set 104 --arms sonnet-skills-full,sonnet-skills-thin,sonnet-skills-mcp --init-check
```

Each must print `model claude-sonnet-5-5` and `ok`, and the two `sonnet-skills-mcp` checks must list the three `mcp__concepts__*` tools. A `PROBLEM` line: do not start a paid run.

Pilot, then (after the pilot gate) the main run, with `<rest>` = 20 minus the pilot's spend, rounded down to 0.1:

```sh
node bench/run.mjs --set 104 --arms sonnet-skills-full,sonnet-skills-thin,sonnet-skills-mcp --runs 1 --budget 3.5 --run-budget 0.75
node bench/run.mjs --set 104 --arms sonnet-skills-full,sonnet-skills-thin,sonnet-skills-mcp --runs 8 --budget <rest> --run-budget 0.75
```

A run stopped by a usage limit is finished with `node bench/run.mjs --rerun bench/results/<timestamp>`.

**A second invalid run** (not a usage limit) stops the invocation, and `--rerun` refuses it. Then:

1. Take no verdict from that invocation, even if its report prints one, and do not pool its runs with later ones.
2. Report the INVALID reasons in its `report.md` and what was spent.
3. If the cause is in the harness or the setup, fix it, write the fix in this section and run the preflight again.
4. After the user's approval, start that pilot or main run again from the beginning, with `--budget` no higher than $20 minus everything already spent. If what is left cannot pay for 6 runs per cell, stop and decide with the user; any smaller plan is written here before it runs.

### Results template (superseded; not filled)

> **Superseded by amendment 1 above for every run after the first pilot.**

Not filled: amendment 1 replaced this template, and its results are under "Results" above. The original layout was copied from the report's "Skill shape per case (107, ...)", both verdict sections and "MCP arm: server calls and direct skill-file reads".

| case | arm | valid runs | median cost $ per run | median cache create per run | mean cache read per run | pass | pass points (of 8 runs) | runs opening a thinned skill |
|---|---|---|---|---|---|---|---|---|
| s2-concept-uninstall-purge | sonnet-skills-full | | | | | | | |
| s2-concept-uninstall-purge | sonnet-skills-thin | | | | | | | |
| s2-concept-uninstall-purge | sonnet-skills-mcp | | | | | | | |
| d2-scribe-spawn-cap | sonnet-skills-full | | | | | | | |
| d2-scribe-spawn-cap | sonnet-skills-thin | | | | | | | |
| d2-scribe-spawn-cap | sonnet-skills-mcp | | | | | | | |
| t3-test-session-sweep | sonnet-skills-full | | | | | | | |
| t3-test-session-sweep | sonnet-skills-thin | | | | | | | |
| t3-test-session-sweep | sonnet-skills-mcp | | | | | | | |

| comparison | cases counted | points arm / full / max | keeps the pass rate | cost arm / full (limit 0.85) | cache create arm / full (limit 0.80) | verdict |
|---|---|---|---|---|---|---|
| thin vs full | | | | | | |
| MCP vs full | | | | | | |

| case | MCP runs with a server call | server calls | direct skill-file read calls |
|---|---|---|---|
| s2-concept-uninstall-purge | | | |
| d2-scribe-spawn-cap | | | |
| t3-test-session-sweep | | | |

Pilot (not counted): superseded; the pilots that ran are recorded under amendment 1.

## Decision (2026-10-30, ticket 054): retrieval is user-run, the plugin no longer steers to the graph

User decision, epic `haiku-subagents-with-graph`. The plugin stops pushing sessions to the graph instead of grep and read, and graph retrieval stays available on demand.

What changed (0.3.29): the SessionStart hook (`plugin/hooks/graph-context.cjs`, its `hooks.json` registration and `graph-context-hook.test.ts`) is removed, so a session in a project with `scribe.config.json` gets no code-graph context line. The `code-graph-retrieval` skill sets `disable-model-invocation: true` and its description says it is user-run (`/code-graph:code-graph-retrieval`; `/graph` is unchanged). The concept-skill flows, the CLI, extract and apply are unchanged.

Evidence:

- **041 (Opus, read-only, best case):** with the graph's answer handed over for free, oracle was +3% against nograph on the deep group, not the at-least-20% saving the rule asked for. The graph did not cut cost.
- **043 (Haiku, read-only):** the counterpoint, kept by leaving retrieval available by hand. The shipped plugin (graph arm) scored 107/108 against 91/108 without the graph, at 12% less cost than nograph; Haiku loaded the skill and ran the CLI in 14 of 14 runs.
- **044 (Haiku edit tasks):** haiku-graph 45/52 against haiku-nograph 46/52 and sonnet-nograph 44/52. Haiku never called the CLI; it loaded the retrieval skill in 2 of 8 runs and never acted on it. The graph arm cost 14% more.
- **051 (harder Haiku edit tasks):** even pasted best-case graph output (oracle) tied nograph, 100 vs 100 of 120, at about 11% more cost per run; the paid run gave no support for a primer.

Reading: the graph helps on read-only questions that are explicitly run through it, and gives no gain on edit tasks, so it is offered on demand rather than pushed by default.

Eval suite changes: the `skill-fired` graders in cases 01, 02, 03 and 04 and the `chose-*` / `cli-ran` graders that required the CLI to run unprompted (01 `chose-search`, 02 `chose-impact`, 03 `chose-cross`, 04 `chose-search-or-concept`, 05 `cli-ran`) are retired; those cases keep their answer-quality graders. The `skill-fired` graders in 06, 07 and 08 are inverted to `skill-not-fired` (min 0, max 0): the skill must not fire by itself in any case. The "Cases" and pilot sections above describe the earlier trigger-based suite and are history.
