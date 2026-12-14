> Moved verbatim from this skill's SKILL.md. Relative paths below are as written there: relative to the
> skill folder, not to `sub-concepts/`.

## Runtime lifecycle (one session)

```
User invokes /maestro in a session
        │
        ▼
UserPromptExpansion hook (matcher "maestro") → maestro-step0.js
  • Step 0, before the expanded prompt reaches the model: readiness (maestro-check-runtime) + forked
    agents (computeAgentSync). Healthy ⇒ silent. Behind ⇒ one instruction as context. Not installed
    ⇒ exit 2, and the invocation never happens. Versions compare semantically (`087`,
    `runtime-version.ts`): a project NEWER than the plugin is not behind — `pluginBehind` + one
    notice ("update the plugin, never /maestro-update"), and the session continues.
        │
        ▼
Orchestrator (.claude/skills/maestro/SKILL.md):
  (no Step 0 — it is not a step any more; the hook above is the whole of it)
  Step 1  custom checks (OPTIONAL gates). The template holds three lines amounting to "do what
          the injected line says"; the injected `maestro-step1-gates.cjs` line supplies the
          step itself. A freshly seeded project: "no gates enabled, continue to Step 2".
  Step 2  classify request → node .claude/scripts/maestro-set-session-workflow.cjs "<workflow>"
                              └─ writes { workflow, generated_instances } → THIS session's
                                 maestro_sessions/<session_id>/session.json, and ends any
                                 team meeting in it (closeMeeting)
  Step 3  execute the workflow: the success path from the Maestro:HANDOFFS table,
          TaskCreate per step, Task() each agent step. No TaskCreate (`083`): the path is
          recorded with `maestro-task-status.cjs plan` / `plan-step` in session.json, and Step 4's
          `done` refuses while a planned step (human review included) is unfinished. In a worktree
          run Step 4 offers a user-approved commit before ever mentioning merge, and every command
          handed to the user carries absolute paths (the session's cwd IS the worktree). Step 3
          (`104`): a denied agent channel write is not retried by resuming — the orchestrator writes
          the file from the agent's returned payload (see `sub-concepts/channels.md`).
  Step 4  mark the task done (the mark-task-done node; it no longer commits), then the OPTIONAL
          task-routing nudge (`046`)
  Step 5  post mortem: notes in the task file, and the always-on /maestro-post-mortem question (`049`)
  Step 6  report to the epic (only when `done` printed an epic report command, `084`)
  Step 7  end skills (injected `maestro-end-skills.cjs` line, `089`); Step 8 (worktree only) merge
        │
        ▼ (each Task → subagent)
SubagentStart hook  (matcher ".*")  → maestro-inject-agent-context.js
  • reads active workflow from this session's session.json + the instance from maestro.json
  • FIRST run of this agent_id: injects skills + condition-edge routing + per-route payload
    protocol + report format;  RESUMED run: one reminder line instead
  • REQUIRED-payload block on EVERY pass (`087`, `payloadRequirement`): names the channel file per
    payload route — with shapes on a first/cold run, file names only on a resume
  • if the active workflow can't be resolved → prepends a ⚠️ warning (skills may be unioned/wrong)
  • cold run: inlines + retires this run's lane files. RESUME (`088`): Claude Code DROPS the whole
    additionalContext, so nothing above reaches it — its lane files go by path in the orchestrator's
    SendMessage (resume-target's `deliver:` lines) and are retired at its own SubagentStop
  • scribe lane (`112`): a skill-gap report is inlined to every scribe, any run, and kept until
    the scribe's SKILL_GAPS_HANDLED: line (its SubagentStop) or the 14-day sweep retires it
        │
        ▼
Subagent runs, writes its payload, ends with a HANDOFF: line (in its final text, or inside a
SubagentHandback/SendMessage tool call — the SubagentStop hook recovers it from the transcript)
        │
        ▼
Orchestrator reads HANDOFF:  → `success` continues the success path; a matching label routes back
                               to that node (resuming that agent when it already ran this session)
        │
   (every tool call, all agents)
        ▼
PreToolUse hook (matcher ".*") → maestro-session-log.js → appends one line to this session's log.jsonl
        │
        ▼
SessionEnd hook → maestro-session-cleanup.sh (plugin) / .cjs (project copy)
                  → on a FINAL end deletes ONLY THE ENDING SESSION'S directory (a resumable
                    `reason` keeps it, `077`), sweeps .claude/channels/,
                    keeps maestro.json and the orchestrator skill.
```
