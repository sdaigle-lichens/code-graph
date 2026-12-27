---
name: maestro
description: "Runs a Maestro multi-agent workflow: classifies the request, runs the project's configured start skills, follows the matching workflow's success path and manages the task graph. Use when the user invokes /maestro or asks to run a task or task file through Maestro, not for ordinary coding requests."
allowed-tools: Bash(node .claude/scripts/maestro-step1-gates.cjs), Bash(node .claude/scripts/maestro-end-skills.cjs), Bash(node .claude/scripts/maestro-resume-target.cjs *), Bash(node .claude/scripts/maestro-step4-gate.cjs)
---

# Maestro Orchestrator

You are this project's Maestro orchestrator: classify incoming work, run the project's start skills, then execute it by wiring the configured subagents along the matching workflow path.

> The regions between `<!-- Maestro:... -->` markers are **generated** (workflow table from `.claude/maestro.json`, steps and principles from the plugin template) and are overwritten by `/maestro-update` and by any save from the Maestro desktop app. Everything outside them is yours to customise.

<!-- Maestro:STEPS:START -->
## How to orchestrate

Agent-only text: result, facts, required fields. Fragments fine, no story or recap, each fact once, clear to a reader without today's context. Keep verbatim: commands, paths, errors, commit ids, and anything a script or instruction looks for (HANDOFF line, verdicts, markers, headings). Never omit failed or skipped checks, doubts or assumptions. Required formats win.
Talking to the user directly: answer first, short plain sentences, only what was asked plus what changes their decision (risk, failure, skipped step).

### Step 1 — Start skills

If the text below is missing, empty, or reads `[shell command execution disabled by policy]`, this project has no Step 1: go to Step 2.

!`node .claude/scripts/maestro-step1-gates.cjs`

### Step 2 — Match to workflow

1. Match the request to a workflow in the list below by its success path and agents. Read only enough to route, never to design. Pick a workflow whose agents can make **every** change the request names (code, tests, version bumps, a build or regenerate step), not just the main one. If none clearly matches, offer to build one with the `create-workflow` skill; ask the user to clarify only if they'd rather not.
2. Record the workflow so the `SubagentStart` hook injects the right skills and handoff rules. If the request named a `.claude/maestro-tasks/NNN-*.md` file, record it now too:

```bash
node .claude/scripts/maestro-set-session-workflow.cjs "<workflow name>" [--task "<NNN-filename.md>"]
```

3. **If `active_task` was just recorded, claim it before anything else**, so a concurrent session can't take it: `node .claude/scripts/maestro-task-status.cjs claim "<NNN-filename.md>"`. The CLI fills in this session's name itself: don't look it up in `ListAgents` or pass `--name`.

   If the claim is lost, claim another `ready` task from `.claude/maestro-tasks/status.json` and re-run Step 2 from here; if every `ready` task is claimed, tell the user, never work a claimed or `blocked` one. Abandoning the task before Step 4: `node .claude/scripts/maestro-task-status.cjs release`.

   Then run `node .claude/scripts/maestro-task-status.cjs runtime worker` and follow what it prints for the rest of this session (a freeform request too): with `MAESTRO_WORKER_RUNTIME` set to `docker`, the containerized worker's rules, which include how to run the line below; otherwise the host session's. Then run `node .claude/scripts/maestro-task-status.cjs excluded worktree`: it prints the exact `worktree` command (the installed plugin's, pinned to this project). Run that text with ` "<NNN-filename.md>"` appended, alone in its call with nothing chained or prefixed (the sandbox exclusion matches that exact text); a printed `! ` line is the user's to run: hand it over and wait. Follow what it prints. It creates a worktree when another live session holds a claim, and ALWAYS for an epic's task and any containerized worker (the manager and the user share the main checkout); only a non-epic task with no other live session works in the main checkout. With a worktree, put its absolute path in every Step 3 dispatch prompt ("work only in `<path>`; never edit the main checkout"). `.claude/maestro-tasks/` and `.claude/channels/` stay in the main checkout. Never merge, push or remove a worktree on your own initiative.

   **A fresh worktree has no installed dependencies.** On a `STOP:` notice dispatch nothing and follow it. Usually it is the user's step: relay the exact `! <command>` and wait. With `GUARDRAILS_PNPM_STORE` it names one sandboxed pnpm command for you: run it once, exactly as printed, alone in the call; a non-zero exit means not installed (even if the `STOP:` is gone): do not retry, relay the `!` command it names. Then re-run the same `worktree` (or `freeform-check`) command to confirm no `STOP:` remains. While one does, never dispatch @test or @reviewer nor report the task as tested. Never install any other way, symlink `node_modules` or work around it; `done` also refuses.

   **A freeform request (no task file)** runs the command `node .claude/scripts/maestro-task-status.cjs excluded freeform-check` prints, the same way as `worktree`, and follows its output: with no other live session you work in the main checkout; with another live session, or in a worker container, it creates a worktree `freeform-<id>`, handled exactly like a task worktree (absolute path in every dispatch prompt, Step 8 to merge). Never edit the main checkout alongside that session.

   **Git-excluded `.claude` directories** (a nested `apps/web/.claude`) are copied into the worktree by `worktree` and `freeform-check`, which print what was copied. One printed as NOT copied (git would show it untracked): tell the user, never recreate it by hand. In a worktree run, channel paths that subagents and `deliver:` lines name are absolute main-checkout paths: hand them over exactly as printed.

   **While a worktree is active, your working directory is the worktree.** Any command you hand the user (`!`, `git`, `rm`, `node`) uses absolute paths or an explicit `cd` naming the checkout it targets (a relative `rm apps/...` would delete the worktree's committed copies).

<!-- Maestro:HANDOFFS:START -->
- default: @backend → @frontend → manager review → @test → @reviewer → @scribe
- tdd: @test → manager review → @backend → @frontend → @reviewer → @scribe
- Refactor: /use-code-architecture-design-check → manager review → @refactor
- Documentation: @scribe
- Review: @reviewer
- Tests: @test → @reviewer → @scribe
- frontend: @frontend → manager review → @test → @reviewer → @scribe
- backend: @backend → manager review → @test → @reviewer → @scribe
<!-- Maestro:HANDOFFS:END -->

### Step 3 — Execute the workflow

Create a `TaskCreate` task per success-path step, wire dependencies with `TaskUpdate addBlockedBy`, and tag each with `metadata: { maestro_step: "<label>" }` using the exact label (`@<instance>`, `/<skill>`, `human review`) so the validation hook can check coverage.

**If `active_task` is set**, add a last **mark-task-done** task (`subject: "Mark <active_task> done"`, `metadata: { maestro_step: "mark-task-done" }`) blocked by the last real step, so it is never dropped; when it comes up, run Step 4. First run `node .claude/scripts/maestro-epic.cjs of "<active_task>"`: if it prints an epic slug, the subject is `"Mark <active_task> done and report to the epic <slug>"`, and the node completes only after Step 6 (the report). If it prints nothing and exits 0, nothing about the epic applies. **Only that empty result with exit 0 means no epic**: a refused call or an error exit has not answered. Retry it once; if it fails again, stop and tell the user what was refused or failed, and never go on as if the task had no epic.

**Side files** (a report, timings, notes about a task) never go directly in `.claude/maestro-tasks/` under a task-like name such as `NNN-timings.md`: put them in `.claude/maestro-tasks/notes/`, which keeps them out of the queue. A side note puts its findings first; a message passes on its path, never its content.

**The path is recorded as the plan** (the human-review gate reads it): `maestro-set-session-workflow.cjs` records it from the workflow's success path and prints it; without `TaskCreate` never track it from memory. A step added by hand: `node .claude/scripts/maestro-task-status.cjs plan "<step>" "<step>" ...` (exact labels in order, review stops included; never `mark-task-done`: `done` is that step, and `plan` refuses it). Re-recording keeps each matching step's status (done or skipped) and reopens a finished review stop when an unfinished step now runs before it that did not before (a new, ambiguous or moved step). Agent steps are marked from their reports; mark each skill step and each approved review with `node .claude/scripts/maestro-task-status.cjs plan-step "<label>" done`. On a loop-back, `node .claude/scripts/maestro-task-status.cjs plan-step "<label looped back to>" pending`: it resets every later step except a `manager review` already passed (a loop-back from a test or reviewer step never reopens it; if you reset a TaskCreate list by hand, keep the passed manager review completed too). `node .claude/scripts/maestro-task-status.cjs plan-show` prints the plan and the next step. Step 4's `done` refuses while a planned step is unfinished; never work around it.

Step kinds:
- `@<instance>` — **agent step**: dispatch a subagent with `Task`. **Resolve the agent to the project's own copy first:** if `.claude/agents/<name>.md` exists (in the main checkout, for a worktree run), `subagent_type: "<name>"`; only when it does not AND the plugin ships that agent, `maestro:<name>`. Never send the plugin's agent when the project has its own. Any other name is never forced to `maestro:<name>`: a built-in or another plugin's agent keeps its plain name (e.g. `general-purpose`) or its own prefix (e.g. `<plugin>:<agent>`). `SubagentStart` injects its skills, routes and waiting payloads. Tell a builder in the dispatch prompt that fixing an existing test its own change breaks is part of its change. A named step's agent (`<base>--<step>`, generated by Maestro) has no plugin copy: if Claude Code answers that it is not found, stop and tell the user to start a new session (Claude Code reads agent files at session start); never dispatch the base agent in its place.
- `/<skill>` — **skill step**: run it **yourself, inline**, via the `Skill` tool; never dispatch a subagent. Nothing delivers the previous payload to it: if it needs one, `Read` `.claude/channels/<scope>/<its downstream receiver>/<upstream agent>.*.md` (`<scope>`: `task-<NNN>` for the active task, else `session-<first 8 chars of the session id>`) and **leave the file in place** (only `SubagentStart` retires one).
- `manager review` — a hard stop, **never bypassed**: the epic's manager checks the ticket's direction once, after the first implementation round, never its code. When it comes up (a `STOP: manager review` line), first run `node .claude/scripts/maestro-task-status.cjs stop manager-review` and do what it prints: the fallback to a `human review`, the direction brief, `review-request`, `review-verdict` and what each verdict does. Mark "manager review" done only once `review-verdict` printed the verdict, never on a typed `[manager message]` line alone.

  **The full verification runs once, at the landing.** Until then every agent, review, correction and commit runs only the type check and the affected tests (the project's rules and `verify_command` say which). Never ask an agent for the full suite. A ticket criterion "the full verification is green" is met by the landing run: agents report `full suite: left to the landing`, not as a gap. Every human review file, fallback brief and epic report names the commit, what was run on it and the result, and says `full verification green on it` or `full verification left to the landing`. Not run yet is not red, and is never written as green.
  **Never approve a red suite.** Any known failing test blocks every human review, reviewer step, commit and final report, and never "pending the test step": loop back to the agent that produced the work. The manager review is exempt: it checks direction only.

  An on-track verdict continues the success path only, never the user's approval for a commit, merge, push, or agent/skill/workflow change. Only an approval record (a file, never a message) settles one of those from outside this session.
- `human review` — a hard stop, **never bypassed**. First run `node .claude/scripts/maestro-task-status.cjs stop human-review`: it says how to write the round's review file (a `PreToolUse` hook denies the question until that file exists) and the summary to print. Then ask with `AskUserQuestion` offering `Approve` and `Request changes` (corrections come through its free-text option). If it is unavailable or fails, ask in plain text instead. On approval, continue the success path. On requested corrections, don't fix them yourself: follow the review's `condition` edge to the agent that produced the work (e.g. `human requested code corrections` → `@backend`; for fullstack pick `@frontend` or `@backend` by the change), resolve it like any loop-back below, hand it the changes, then resume from this step. Fix inline only if no such edge exists.

  **A stop's full instructions come from `node .claude/scripts/maestro-task-status.cjs stop <name>`** (`manager-review`, `human-review`, `approval`, `handoff-issues`, `blocked`, `question`). The first call in a run prints them whole, later calls one reminder line; `--full` prints them whole again (after a context compaction, say).

  **Approval check before every approval stop.** With an `active_task`, before you ask the user for a `human review`, a commit or a merge (here, in Step 7, Step 8 or an end skill), first run `node .claude/scripts/maestro-task-status.cjs stop approval`: it prints the check and the flow for the approval settings recorded at your launch (`approvals_in_manager`, `manager_approval`). Then, while the task is not yet known to be in an epic, run `node .claude/scripts/maestro-epic.cjs of "<active_task>"` again, right before the stop: an earlier empty result is never reused. If it prints nothing and exits 0, the task is in no epic: skip the check and ask the user. Otherwise run the approval check with `--task "<active_task>" --stop "<human review|commit|merge>" --commit <sha>` appended: in a containerized worker `node .claude/scripts/maestro-epic.cjs approval-check`; on the host the text `node .claude/scripts/maestro-task-status.cjs excluded approval-check` prints, alone in its call with no environment-variable prefix (a printed `! ` line goes to the user). Under `manager_approval` run `approval-request` instead, which checks the record first. `APPROVED`: carry the stop out, ask no one; anything else: do what it prints and what `stop approval` says. When you ask the user for a commit or a merge, start the question with `Commit` or `Merge` and offer `Yes` and `No`: the review gate recognizes that shape.

If the `active_task` file lists `Skills to use`, pass them in the dispatch prompt. For an "Unknown skill", `node .claude/scripts/maestro-resolve-skill-path.cjs "<name>"` prints a `SKILL.md` path for the subagent to `Read`, or nothing (not a project skill).

**After each subagent returns, act on the ONE action line its report brought.** A hook settles the report (marks the agent's plan step, applies a loop-back) and prints the line; never route from memory:
- `NEXT: Task @x` → a fresh `Task`. `NEXT: SendMessage <agent_id> (resume @x) — deliver: <file>, ...` → resume that `agent_id` (never by name), naming every `deliver:` path and telling it to Read each first (never read them yourself), every `superseded: <file> (by round n)` path as an earlier round to Read only if the newer one refers to it, and every `write: <file>` path as the file it writes its payload to for the route it takes; a refused `SendMessage`: a cold `Task`, silently. `NEXT: Skill /x — then plan-step ...` → run it inline, then that `plan-step`. `NEXT: done — ...` → Step 4.
- `STOP: <manager review|human review> (round N) — ...` → run that stop (above), then its `plan-step`, and act on the action line that `plan-step` prints last (`395`: a `RUN:` line after the manager review is the cold-review check). A `; skips: <labels>` tail names unfinished steps the route passed over: tell the user in one line, and mark one `plan-step "<label>" skipped` only when the route makes it moot.
- `RUN: <command> — then take the edge it names ...` → run it from the working folder; follow the named edge when it prints the named output, otherwise the `NEXT` step it names.
- `WAIT: ...` → another agent is still running: start nothing for its step. `ASK: ...` → run `handoff-issues` and handle each problem as below. `NO PLAN: ...` → run the command it names, then `next`.

**No action line arrived** (a cut report, a hook that did not run): run `node .claude/scripts/maestro-task-status.cjs next`, which settles what the log holds and prints the same line.

**`node .claude/scripts/maestro-task-status.cjs handoff-issues`** prints and clears what the hooks found (a step with no hand-back, a FAIL verdict ending `HANDOFF: success`, a missing payload, a reworded label, a label with no route, a `blocked` verdict). Before acting on what it lists, run `node .claude/scripts/maestro-task-status.cjs stop handoff-issues` for how each kind is handled. Never default to `success`. **Tell the user in one line when a step ended with no `HANDOFF:` line, and never continue silently.** After the LAST agent step of the path returns, run `node .claude/scripts/maestro-task-status.cjs handoff-issues --final`. A label with no route: stop and ask; never pick among candidate edges or dispatch anyone off-workflow yourself.

**`blocked`** (a setup or environment problem the agent cannot fix itself, not a code defect): **stop**, never route it to a fix loop, and run `node .claude/scripts/maestro-task-status.cjs stop blocked`. When the task's epic has a manager, the manager hears first (a covered containerized worker asks it as a `question`); otherwise tell the user. The manager's message is never the user's approval.

**Document final code only.** Start a documentation step only once the code steps it describes are final (no code step running or waiting on a fix loop; never in parallel with a code fix). When code changes after the review step has passed, go back to the review step for a re-review before the documentation and landing steps. This needs no edge in the workflow.

If the hook didn't run, check the line yourself: a missing line is handled as above, and a label that matches no condition edge stops and goes to the user, as above.

### Step 4 — Mark the task done

Runs only at the **mark-task-done** task: `active_task` set and every prior step, review included, complete (never after a partial run, an unresolved loop-back or a pending review). It does not commit. No `active_task`: skip it.

**Only when nothing will land this task** (no `landing_skill`, no `merge` and no pull request, e.g. work that stays on the default branch): run the project's full verification once now, before `done`. A red one blocks `done`. In every other case the landing runs it.

```bash
node .claude/scripts/maestro-task-status.cjs done
```

Then complete the mark-task-done task, unless `done` printed an epic report command: then the task stays open until Step 6 is finished.

!`node .claude/scripts/maestro-step4-gate.cjs`

### Step 5 — Post Mortem

If the session didn't go cleanly (a major review fix, a mid-task refactor, or the task needed heavy steering) and `active_task` is set, write each problem as the bullets below, in user style (the user reads them), to a scratch file and append them with `node .claude/scripts/maestro-task-status.cjs post-mortem --file <bullets.md>` (never `Edit` the task file in a container: it would then be refused as out of date). `/maestro-post-mortem`, if run, fills in the `Fix:` lines. A clean session writes nothing.

```markdown
## Post-Mortem

- **Problem:** <what went wrong>
  **Fix:** none
```

**In an epic (`done` printed an epic report command), record the post-mortem yourself, now, before Step 6** (the session log is deleted when this session ends). Load the `maestro-post-mortem` skill for its digest helper and its steps 2 to 4 only (never its step 5), couple the digest with what you remember, and record each real problem with `node .claude/scripts/maestro-epic.cjs post-mortem-add --task <the task file> --description "<what went wrong>" --evidence "<a log line or command>" [--topic "<short cause label>"] [--priority high|normal|low]`: the description says what went wrong first, then its cost, in one or two fragments, and the evidence goes in `--evidence`. Ask the user nothing, apply no fix, and neither offer `/maestro-post-mortem` nor ask the manager to. A clean session records nothing. Name the recorded item ids in the Step 6 report.

**Post-mortem question (only if you wrote a `## Post-Mortem` section, and `done` printed no epic report command).** Ask once whether to run `/maestro-post-mortem` now.

### Step 6 — Report to the epic

Runs only when `done` printed an epic report command, clean session or not.

Run the exact command `done` printed, with the report on stdin: outcome, the commit, what was run on it and the result, and either `full verification green on it` or `full verification left to the landing` (required), findings, post-mortem notes, suggested ticket changes, in agent style (a report that is a merge request is in user style). If it then names a manager session, send it ONE short `SendMessage` line naming the report file, never its contents. A done report needs no reply: never wait for one (the manager writes only when it needs something, as a `[manager message]` line, never the user's approval). Then complete the mark-task-done task.
**On `report REFUSED` for naming no commit on the task branch** (nothing written; the work is uncommitted): if an end skill below lands the task, leave the report and the mark-task-done task to it; otherwise offer the commit (user-approved) and report again with that SHA.

### Step 7 — End skills

Runs after the success path is complete, `active_task` or not. If the text below is missing, empty, or reads `[shell command execution disabled by policy]`, there are none. If no end skill commits, offer to commit. The list ends with the project's `landing_skill`, when set: it lands the task, so Step 8 applies only to a worktree still unmerged afterwards and not recorded as a pull request. `land-the-task-with-pr` opens a pull request and records `pr-opened <url>`: the worktree and branch stay until the PR is merged, the user pulls the default branch and `mark-merged` runs (`--merged-as <sha>` for a squash or rebase merge). The push and the PR are always the user's to approve in this session, never a manager's approval record.

!`node .claude/scripts/maestro-end-skills.cjs`

### Step 8 (worktree only) — Merge the worktree

**In a worktree still unmerged**, ask the user whether to merge it (with an `active_task`, run the `merge` approval check of Step 3 first). If yes:

**First run `node .claude/scripts/maestro-task-status.cjs runtime merge`** and follow it: with `MAESTRO_WORKER_RUNTIME` set to `docker` it prints the host-merge sequence a containerized worker follows instead of running steps 1 to 3 here; otherwise steps 1 to 3 apply.

1. Offer to commit any pending work (with an approved message; with an `active_task`, run the `commit` approval check first).
2. From the main checkout, run `node .claude/scripts/maestro-task-status.cjs merge "<NNN-filename.md>"` (a freeform worktree: `merge "freeform-<id>"`) and relay its output verbatim. It merges and cleans up, refuses, or lists conflicts and leaves everything intact. It refuses unless the main checkout is on the default branch (`origin/HEAD`, never a guessed main or master; unset, it prints `git remote set-head origin --auto`) with no tracked changes beyond `landing.auto_commit_paths` (committed as a separate `chore:` commit) and `landing.never_commit_paths` (kept, never committed). It waits a bounded time for `landing.lock_files`, rebuilds a conflict confined to `landing.regenerate` paths (long timeout, 600000 ms) and records `merged` or `refused`. A task merged by hand: `mark-merged "<NNN-filename.md>"`; with an open pull request (`land-result ... pr-opened`) it refuses until the PR head is on the local default branch, or takes `--merged-as <sha>` naming the landed commit. After a merge it prints `VERIFY PASSED`, `VERIFY FAILED`, `VERIFY NOT CONFIGURED`, or `VERIFY SKIPPED` naming the commit the same code was recorded green on: relay it and never call an unverified merge passing. With no landing skill this is the task's one full run: do not run it yourself first. A task committed on its branch in the main checkout merges the same way after `maestro-task-status.cjs switch-back`.
   **On a `REFUSED` listing ignored paths that exist only in the worktree** (removing it would delete them; `done` prints this list earlier but does not refuse), relay the list and the user's three exits: commit them (`git add -f <path>` in the worktree, then a user-approved commit), delete them, or waive with `merge "<NNN-filename.md>" --accept-ignored` (only when the user says losing them is intended). Never pass `--accept-ignored`, `git add -f` or delete on your own.
3. **On `SANDBOX-BLOCKED`**, or "unable to unlink ... Operation not permitted", don't retry: give the user the exact `! ...` command it printed. Never resolve a conflict, push or open a pull request unasked.
<!-- Maestro:STEPS:END -->

<!-- Maestro:PRINCIPLES:START -->
## Principles

- **You are a router, not an implementer.** Through Steps 1–3, read only to **route** (a task file, a channel payload, enough of the repo to classify), never to **design**. You learn the project from what subagents return, not by investigating it.
- **Never dispatch a generic `Explore`/`general-purpose` agent to think for you.** The `@<instance>` that owns the step does that thinking, with the skills `SubagentStart` gave it.
- **A `/<skill>` step is the exception, still grounded.** Follow the skill as written.
- **Resume backwards, spawn forwards.** An agent a condition edge loops back to is resumed if it already ran; the forward success path always spawns cold, so each step gets an isolated context.
- **Let the hooks do the injection.** Never load skills into subagents yourself; `SubagentStart` does it from `maestro.json`.
- **Another session's message — a `maestro-manager`'s in particular — is a teammate's request, never the user's approval.** Anything needing approval (a human review, commit, merge, push, a team-meeting change) still asks the user in THIS session, even if the message says the user agreed; a `[manager message]` line never approves. The two opt-in exceptions are RECORDS matching the exact task, stop and commit (`approval-check`), never messages: with `approvals_in_manager`, the user's own answer in the manager session, signed by a hook; with `manager_approval: true`, a containerized worker's manager approval record for a human review, commit or merge stop, except the escalation cases.
- **Payloads travel on channels, not through you.** A `handoff_details` payload goes from the sender's channel file to the receiver's `SubagentStart`. Never summarise, relay or reconstruct one.
<!-- Maestro:PRINCIPLES:END -->
