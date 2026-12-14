---
name: maestro-architecture
description: "Explains the Maestro runtime end-to-end: how a project goes from maestro.json to a live orchestrator, how the UserPromptExpansion/SubagentStart/PreToolUse/SessionEnd hooks behave at runtime — including the Step 0 readiness check, which is a hook rather than a step the orchestrator executes, and which copy of a hook fires when the plugin and a project-local install both register it, how skills + condition-edge handoffs are injected, the HANDOFF routing contract and the three-tier resolution (project file, global sqlite store, bundled seed) behind each route's handoff_details protocol, how a route's payload travels on an agent channel (`.claude/channels/<receiver>/<sender>.1.md`) rather than through the orchestrator's own context, the run_id stamp that guards a delivery's freshness, the orchestrator skill's managed regions and its optional config-driven Step 1 gates and Step 4 task-routing nudge (`046` — both injected dynamic context, the same third delivery channel beside hooks and template prose), the dual-registered hook that auto-enables that nudge on a session's first `/to-maestro-tasks` invocation (`047`), the separate always-on Step 4 prompt asking once about `/maestro-post-mortem` after a rough session (`049` — static template prose, not script-injected, not config-gated), and the config + session state on disk: maestro.json, plus the PER-SESSION directory <project>/.claude/maestro_sessions/<session_id>/{log.jsonl,session.json,tasks.json} (`064`) that replaced the three flat per-project files, and how a caller resolves which session it is (payload session_id -> CLAUDE_CODE_SESSION_ID -> null). Use when the user is working inside apps/maestro or plugins/maestro and asks how Maestro works at runtime, what the orchestrator does, why a subagent did/didn't get its skills, how handoffs route, where a route's handoff_details payload shape comes from and how to add or change one, why a channel payload wasn't delivered or was delivered late, why /maestro ran (or skipped) the confidence and design gates, why a condition-edge loop-back resumed an agent instead of spawning a fresh Task, why a resumed subagent's injected context is five blocks shorter than a first run's (`040`), why a hand-edited config's duplicate agent type is reported as a banner, a `/maestro-update` warning and an install-report line rather than repaired (`041`), why two concurrent Claude Code sessions in the same project no longer overwrite each other's log, active workflow, run_id or task coverage (`064`), how team-meeting mode changes what the hooks do for a participant (the session.json `meeting` flag, meeting_leftovers and the stamp skip), or which maestro file is authoritative. For what the install writes and what a purge deletes, see the installing-maestro skill."
metadata:
  type: concept-skill
  version: "1.28"
  last-update: 863ff60fdbcc76a204b05bc079a3e20da3b937f4
---

# Maestro Runtime Architecture

Maestro turns a project into a multi-agent workflow: the user invokes **`/maestro`**, which classifies
the request, runs the project's Step 1 gates (none by default), picks a configured workflow and
dispatches subagents whose skills and handoff rules hooks inject from `.claude/maestro.json`.

This skill is the **runtime** half (inside a session). Authoring is the desktop app (`apps/maestro`);
the two meet at `.claude/maestro.json` and nowhere else. Install and purge: `installing-maestro`.

Lifecycle: `maestro-step0.js` (UserPromptExpansion) → orchestrator skill steps → `SubagentStart`
injects skills and routing → subagent ends with a `HANDOFF:` line → orchestrator routes it →
`SessionEnd` cleans up this session's directory.

## Invariants and traps

- `maestro.json` is the single source of truth; after a hand-edit run `/maestro-update`.
- `maestro/SKILL.md` regions `Maestro:STEPS` and `Maestro:PRINCIPLES` are plugin-owned and re-synced
  on every install/update; customise outside the markers. `Maestro:HANDOFFS` is rendered from config.
- A `SKILL.md` with no `Maestro:STEPS` marker is migrated (backed up to `.bak`), not synced.
- A resumed subagent's `additionalContext` is dropped by Claude Code; its payload goes by path (`088`).
- A manager's message is never the user's approval.
- A skill outside the root `.claude/skills` answers "Unknown skill": use `maestro-resolve-skill-path.cjs`.

## Sub-concepts (read only the one the task needs)

- [overview](sub-concepts/overview.md): read for the authoring/runtime split, how the runtime gets installed, and the original index.
- [lifecycle](sub-concepts/lifecycle.md): read for the step-by-step order of a session, from Step 0 to SessionEnd.
- [common-questions](sub-concepts/common-questions.md): read when something did not happen (skills not injected, payload lost, resume odd).
- [epics-and-manager](sub-concepts/epics-and-manager.md): read for tasks in an epic, session names, reports and manager messages.
- [traps](sub-concepts/traps.md): read before editing the orchestrator template or its managed regions.
- [hooks](sub-concepts/hooks.md): read for each hook's event, matcher, script and effect.
- [session-state](sub-concepts/session-state.md): read for `maestro.json`, the per-session directory and session resolution.
- [session-end-reasons](sub-concepts/session-end-reasons.md): read for which SessionEnd reasons keep the session directory.
- [handoff-contract](sub-concepts/handoff-contract.md): read for the injected blocks, `handoff_details` tiers and `HANDOFF:` handling.
- [channels](sub-concepts/channels.md): read for payload files, `run_id`, retirement and the scribe lane.
- [step-gates](sub-concepts/step-gates.md): read for the Step 1 gates, the Step 4 task-routing nudge and post-mortem prompt.
- [agent-resume](sub-concepts/agent-resume.md): read when a loop-back resumes an agent or its context is shorter.
- [team-meeting](sub-concepts/team-meeting.md): read for team-meeting mode.
