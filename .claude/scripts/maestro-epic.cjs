#!/usr/bin/env node
// Maestro epics (`084`): create an epic, link or unlink tasks, show an epic with its tasks'
// statuses, and the durable inbox: reports from a worker session's done step to the manager, and
// cross-epic notes from one epic's manager to another's (`085`).
// The mechanics live in lib/maestro-epic.cjs (generated from apps/maestro/src/core/epics.ts); this
// script is argument parsing and output. Project root: $CLAUDE_PROJECT_DIR, then the cwd.
//
//   node maestro-epic.cjs create <slug> [--goal "<text>"] [--manager "<session name>"]
//   node maestro-epic.cjs list [--json]
//       Every epic with its manager session NAME ("(none recorded)" if none) and how many reports
//       and notes wait for its acknowledgement: how one manager finds the others (`085`).
//   node maestro-epic.cjs link <slug> <NNN-task.md>...      writes `epic` on each task's tracker entry
//   node maestro-epic.cjs unlink <NNN-task.md>...           removes it again
//       Both are all or nothing: a task that does not exist is named and NOTHING is written (exit 1).
//   node maestro-epic.cjs show <slug> [--all] [--json]
//       The epic's manager and worker session NAMES, its tasks with their statuses and, for a
//       running task, the NAME of the session that claimed it (or "(unnamed)"), every
//       unacknowledged report and cross-epic note with its file path, and the cross-epic
//       dependencies: blockedBy edges between this epic's tasks and tasks of another epic (or of
//       none) whose blocker is not done yet. Task membership is read from the tracker.
//       `403`: the text folds every settled task (done, landed `merged`, not flagged unmerged, no live
//       session, no active worker) into one count line, and done tasks with no landing record into another;
//       finished workers print as a count. --all prints every row and every finished worker's name. A
//       task scope's one task always prints its row. --json is complete either way.
//   node maestro-epic.cjs ready <slug> [--cap <n>] [--all] [--json]
//       `125`: the manager's spawn list. The epic's tasks that are ready (tracker `ready`, every
//       blocker done) and that no live session has claimed, oldest first, each with the worker
//       session name to give it and the exact `claude -n <name> '/maestro <task.md>'` command, run
//       from the main checkout it prints. Also the running tasks (live claim) and the pending ones (a
//       worker is recorded for the task with add-worker but has not claimed it yet), which are never
//       listed as ready, and how many slots the cap leaves free. The cap is --cap, else `max_parallel_workers` from
//       maestro.json (`251`, default 5). A host task whose file git ignores (an ignored-mode install)
//       says on its prepare line that the file will be copied into the worktree (`244`).
//       `403`: its landing results fold settled tasks' `merged` results into one count line (`pr-opened`
//       and `refused` always print); --all prints each. --json is complete either way.
//   node maestro-epic.cjs manage-task <NNN|task:NNN|NNN-task.md> [<session name>]
//       `235`: opens (or resumes) the task scope `task:<NNN>` of a task in no epic and records the calling
//       session as its manager. Its state lives in .claude/managed-tasks/<NNN>/, never .claude/epics, and the
//       tracker's `epic` field is left empty. Refused for a task that belongs to an epic (the epic's manager
//       is named). Every command below that takes <slug> also takes `task:<NNN>`; a task scope has no
//       EPIC.md and no boundaries, `ready` lists only its one task with cap 1, `note` refuses it, and
//       `link` refuses a task whose scope has a live manager until its worker is finished.
//   node maestro-epic.cjs set-manager <slug> [<session name>]
//   node maestro-epic.cjs add-worker <slug> <session name> [--task <NNN-task.md>] [--pane <herdr pane id>]
//       `176`: --pane records the worker's herdr pane id; `show` lists it. A containerized worker
//       cannot be reached with SendMessage: the manager replies with `send` (below), which types the line
//       into that pane itself.
//       Output wording: with MAESTRO_WORKER_RUNTIME=docker set (a containerized worker), `report`, `note`
//       and `review-request` say no SendMessage or ListAgents is needed (the manager watches the inbox)
//       and a recorded manager is enough for a manager review.
//       `113`: every name the caller records about ITSELF (create --manager, set-manager,
//       report --from, note --from, ack --by) is filled in from the name the session-name hook
//       stored for this session (`maestro-<id8>`, `maestro-mgr-<id8>`, or the user's custom title),
//       in preference to a passed one; the passed name is only the fallback. Exception: a name
//       passed to create --manager or set-manager also wins over a stored name that is only the
//       generated one (a stored custom name still wins). add-worker, which a manager runs FOR a
//       worker, prefers the name recorded on the --task claim instead (and the caller's own stored
//       name only when the caller is a worker that is not the epic's manager).
//   node maestro-epic.cjs remove-worker <slug> <session name>
//   node maestro-epic.cjs close-worker <slug> <session name>
//       `280`: closes the herdr pane recorded for a Docker worker whose task is recorded as merged, by that
//       pane id only, and records nothing: finish-worker comes next (it drops the pane id). Exit 1 and the
//       reason when it did not close: a host worker, no usable pane, a pane this session or another unfinished
//       worker uses, herdr refusing. When herdr cannot be reached (the sandbox), it prints one `!` command
//       covering the close, finish-worker and prune. Host only.
//   node maestro-epic.cjs finish-worker <slug> <session name>
//       `180`: run after the USER confirmed the worker's session was stopped, or after close-worker
//       closed it. Marks the worker finished and drops its pane id, so `show` no longer lists it or its pane as active.
//       `188`: for a containerized worker it also removes the worker's kept transcript directory
//       (~/.cache/maestro/workers/<project>/<worker>), so it can no longer be resumed.
//       `238`: it also removes the worker's task worktree and branch task-NNN, which `merge` keeps while the worker
//       is recorded (its session log is there until the post-mortem). Only a clean worktree and a branch merged into
//       the main checkout's HEAD go; anything else stays, named with the command to remove it yourself.
//       `287`: for a Docker worker it also removes the worker's compose services (`worker_services`) with their
//       volumes, even when its worktree is kept. Nothing is printed when it had none.
//       `284`: before it removes a clean worktree it runs the project's `landing.worktree_teardown`, read from the
//       local default branch's committed maestro.json. A failure is a note. In a worker container it runs nothing,
//       keeps the worktree and prints the host commands.
//       `330`, `447`: when it cannot remove the worktree or branch (the sandbox), it names the sandbox-exempt form
//       (`--project <main>` before the subcommand, `exemptFinish`), `! `-prefixed when the user has to run it.
//       For a host worker whose launch record says Docker, which that form refuses, it prints `! git` lines instead.
//   node maestro-epic.cjs of <NNN-task.md>
//       Prints the slug of the epic the task belongs to, or nothing (exit 0) when it belongs to none.
//       `303`: exits 1 with one stderr line naming the tracker when status.json is missing or cannot be
//       parsed, or does not list the task: that is "could not tell", never "no epic".
//       The orchestrator runs it once, when it builds the task list, to word the last node.
//   node maestro-epic.cjs report --task <NNN-task.md> [--file <path>|-] [--from "<session name>"]
//       The orchestrator's report step. `--from` defaults to the session name recorded on the task's
//       claim, when that claim still exists (`done` deletes it, so the command it prints carries --from).
//       Writes the report body (a file, or stdin when --file is "-" or
//       omitted) into the inbox of the epic the task belongs to and logs it. Prints the report file
//       path and, when the epic has a manager recorded, the name to message. A task that belongs
//       to no epic prints a single line and exits 0: nothing else happens.
//       `170`: a report for a task that is done (tracker status `done`, or an `Outcome: done` /
//       `Status: done` line in the body) is REFUSED, exit 1 and nothing written, unless it names a
//       commit SHA that exists and is on the task branch task-NNN (and not already on the default
//       branch while task-NNN is unmerged) or, with no task-NNN branch, on the default branch.
//       The refusal names what is missing: no SHA, no such commit, or not on the branch.
//   node maestro-epic.cjs note <to-slug> --from-epic <slug> [--from "<session name>"] [--subject "<text>"] --file <path>|-
//       A manager's cross-epic note (`085`). Writes the body (a file, or stdin for "-") into the
//       OTHER epic's inbox as nNNN-from-<slug>.md and logs it, both before printing. Prints the
//       note path and the receiving manager's session name to message, or says none is recorded
//       and a resumed manager will list it. Refuses an unknown epic on either side, a note to the
//       sender's own epic, and an empty body. A note is a teammate's request, never the user's approval.
//       `245`: --needs-reply marks the note as needing an answer: recorded in the note file header
//       (`- Needs reply: yes`) and its log entry (`needs_reply`), and marked NEEDS REPLY by `show`,
//       `reports` and `watch`. Without it the note behaves as before. Only such a note can open a
//       closed manager (see open-policy / open-manager).
//   node maestro-epic.cjs open-policy <slug>
//       `245`: what to do when the epic's manager is not live after a --needs-reply note: the project's
//       open_closed_managers (ask|auto|never, default ask) and open_closed_managers_always decide.
//   node maestro-epic.cjs open-manager <slug> [--json]
//       `245`: prints how to open the epic's closed manager (from the MAIN checkout): `claude --resume
//       <recorded session id>`, else a fresh `claude -n <name> '/maestro-manager <slug>'`. Refuses (exit 1)
//       when that manager is live. The manager skill runs it in a herdr tab, else prints it for the user.
//   node maestro-epic.cjs open-always <slug>
//       `245`: adds the slug to open_closed_managers_always in maestro.json (never hand-edit the file).
//   node maestro-epic.cjs channel-blocked <slug> [--from "<session name>"] [--clear]
//       `249`: the manager's report that the doorbell channel is blocked (the startup notice says "blocked by
//       org policy ... channelsEnabled"; a silent doorbell alone is not that, `247`). Writes the record the /maestro page warns from, in the main
//       checkout's .claude/maestro_channels_blocked.json; never write that file by hand. --clear removes it,
//       once the org allows channels and a test event arrived. The policy follows the login, not the epic.
//   node maestro-epic.cjs review-request --task <NNN-task.md> --file <review file> [--from "<session name>"]
//       `132`: a worker at a `manager review` stop records its direction brief (the round's review
//       file, which must already exist) as a review request mNNN, numbered as the ticket's next
//       round, and prints the one line to send the manager plus the redirects recorded so far. A
//       re-run with the same file while the request waits is a re-send, not a new round. A task in
//       no epic, or an epic with no manager recorded, prints the fallback: a human review.
//   node maestro-epic.cjs review-verdict --task <NNN-task.md> <on-track|redirect|escalate> [--note <file>] [--by "<session name>"]
//   node maestro-epic.cjs question --task <NNN-task.md> --file <question file> [--from "<session name>"]
//   node maestro-epic.cjs answer --task <NNN-task.md> --file <answer file> [--id <qNNN>] [--by "<session name>"]
//   node maestro-epic.cjs answer-check --task <NNN-task.md> [--id <qNNN>]
//       `250`: a covered Docker worker's question to its manager (`question`, the text in a file) becomes
//       an inbox entry qNNN; the manager's `answer` (host only, text from a file or -) is recorded, written
//       into the task file's "Manager answers" section and typed to the worker as a [manager message];
//       `answer-check` prints it (exit 3 while waiting, 4 when no question exists). Never an approval.
//   (review-verdict) `132`: records the verdict on the ticket's latest review request. The manager runs it when it
//       decides, the worker when it receives the reply; the second caller gets the recorded verdict
//       back. Manager redirects are counted per ticket here (not plan.loopbacks): with 1 already
//       recorded (`150`), a second redirect is recorded and printed as escalate.
//       `338`: on the host a new redirect or escalate needs --note <file> (refused without it); the note is
//       recorded with the verdict, typed with it into a Docker worker's pane and printed on every re-run.
//   node maestro-epic.cjs send --task <NNN-task.md> --file <message file>
//       `326`: the manager's own free-form message to the task's Docker worker, typed into its recorded herdr
//       pane as one `[manager message] <text>` line (a leading marker in the file is dropped, whitespace
//       folded). Never a `herdr pane run` the manager types: the approval guard reads the quoted line as a
//       command and refuses it. Manager only (the approval guard's manager-only check), host only. Exit 0 only
//       when delivered; a host worker (reach it by SendMessage), no pane, an invalid pane, the manager's own
//       pane, another worker's pane and an unreachable herdr each print why and exit 1.
//   node maestro-epic.cjs reports <slug>
//       the unacknowledged reports and notes, and the review requests waiting for a verdict, oldest first.
//       `338`: a short entry file (at most 30 lines, 1500 characters) is printed under its line.
//   node maestro-epic.cjs watch <slug> [--for <seconds>] [--interval <seconds>]
//       `176`: the manager's inbox watcher, meant to run under Monitor. `247`: the fallback for a session
//       the doorbell (`watch_epic`) does not reach. Prints one line per unacknowledged
//       report, note and unanswered review request, in the words of a worker's SendMessage line
//       ("report r003 for 087-x.md is in <file>"): those already waiting when it starts, then each new
//       arrival, each once per run. It reads the ack and verdict state and writes nothing, so an acked
//       entry is never announced and a restarted watcher loses nothing. Exits 0 after --for seconds
//       (default 1500, capped at 1740, below Monitor's 30-minute limit): the manager re-arms it.
//   node maestro-epic.cjs ack <slug> <id>... [--by "<session name>"]
//       Record that the manager received a report (rNNN) or a note (nNNN). Cross-session messages
//       have no delivery receipt, so the acknowledgement lives in the epic's state.
//       `171`: each ack addresses exactly one entry. An id two entries share (an inbox written
//       before `171`) is refused with each entry's handle (`r009-167`); `reports` prints that handle
//       in place of the id, and `ack` takes it, or the report's file name, like an id.
//   node maestro-epic.cjs approve --task <NNN-task.md> --stop "<human review|commit|merge>" --commit <sha> --decision <approved|rejected>
//                          [--note "<text>"] [--suite <green|affected-green|red|partial>] [--escalation <reason,...>] [--op "<git command>"] [--paths <a,b>]
//       `177`: the manager's own decision on a containerized worker's stop, written to the approvals
//       directory (~/.config/maestro/approvals, outside the repo, mounted read-only into workers).
//       Needs `manager_approval: true` in maestro.json. `298`: `--suite affected-green`
//       means the affected tests are green and the full verification is left to the landing: accepted for
//       the human review and commit stops and kept in the record's `suite` field, refused for a merge.
//       An approval is REFUSED when the suite is red, partial or missing (for a merge: not green) or any escalation reason applies (scope change, decision conflict, a push or other
//       outward/destructive git operation, a change to agents/skills/workflows/rules/settings, a
//       security finding, a second redirect), or while an escalation awaits the user. A rejection is
//       always recorded (with --note). Refused inside a worker container. `338`: once recorded, the decision
//       is typed into a Docker worker's pane as a [manager message] line naming approval-check (never the approval).
//   node maestro-epic.cjs approval-escalate --task <NNN-task.md> --stop "<stop>" --commit <sha> --reason <reason>
//       `177`: marks the stop as needing the user and prints the AskUserQuestion to ask in THIS
//       (manager) session. The user's answer is recorded by the AskUserQuestion hook, never by the
//       manager.
//       `194`: with `approvals_in_manager` on, `--reason user-approval` is how the manager puts a
//       worker's approval request to the user; `approve` is refused for a stop the user answers.
//   node maestro-epic.cjs approval-request --task <NNN-task.md> --stop "<stop>" [--commit <sha>] [--file <path>] [--unreachable]
//       `194`: the worker asks for this stop to be settled in the manager session: it saves an inbox
//       report starting "Approval request:" and prints the one SendMessage line (a containerized
//       worker sends none), or `FALLBACK` (exit 4: ask the user in this session). `--unreachable`
//       records a failed send, which lets the review gate ask here again. It writes no approval
//       record: the escalation is the manager's. `338`: `--file` names the round's review or report file in
//       the request; an approval already recorded at the commit prints `APPROVED` and files nothing. A rejection
//       does not settle the stop: it prints `REJECTED` with the previous round's recorded reason, then files the
//       new request (one per call); the worker makes the changes if it has not yet, then waits for the reply.
//   node maestro-epic.cjs approval-check --task <NNN-task.md> --stop "<stop>" [--commit <sha>]
//       `177`, `194`: a worker's gate. Exit 0 and `APPROVED` only when a record exists for exactly
//       this task, stop and commit (default: the task's commit); for a stop the user answers in the
//       manager session, only a signed record of the user's own answer. Otherwise the reason and exit
//       2, or `NOT-APPLICABLE` (exit 4) when no approval record covers this stop (ask the user).
//       `406`: in a Docker worker both commands refuse the commit stop (exit 1, on stderr, before any other
//       answer) unless Maestro's hooks are proven to run there (worker-hook-proof.ts).
//   node maestro-epic.cjs merge-turn <NNN-task.md> --base <default-branch sha> | --release
//       `288`: the manager gives ONE worker at a time the merge turn and the default-branch commit its
//       branch must contain. A second task asking while another holds an open turn is refused. The turn is
//       over when the holder is merged or finished, or on --release. Host only. `315`: a Docker worker's
//       or a recorded host worker's task; the printed message names the host worker's own steps.
//   node maestro-epic.cjs approve --merge-turn <NNN-task.md> --base <default-branch sha>
//       `410`: the same turn, given through the sandbox-excluded `approve`. For a recorded Docker worker whose stops
//       the manager judges, called by the epic's recorded manager, it also records the commit approval for the
//       branch tip when the tip is the last approved commit or the single commit on top of it (no rejection, no
//       pending escalation). Otherwise, or when the write fails, the turn is still given and the output says the
//       worker requests the commit approval as before. `merge-turn` itself never writes an approval.
//   node maestro-epic.cjs suite-failed --task <NNN-task.md> --kind <worker-broke|temporary|preexisting|weakens|security|push>
//       `288`: records one red suite on the task (counted per TASK in the epic state, never per commit) and
//       prints where it goes: the worker once, a rerun once, otherwise the user. It never makes a red suite
//       approvable: `approve` refuses any non-green suite. Host only.
//   node maestro-epic.cjs post-mortem-add (--task <NNN-task.md> | <slug>) --description "<text>" --evidence "<text>"
//                          [--topic "<short label>"] [--priority high|normal|low] [--from "<session name>"]
//       `252`: records ONE post-mortem item, unreviewed, in the epic's post-mortem store (never hand-edit
//       it). A worker passes --task (the epic is the task's; a task in no epic is refused with exit 1 and nothing is written) and runs
//       it before its done report, asking the user nothing and applying no fix; the manager passes the
//       slug for what a worker cannot see. Each item carries its source (task and session, or the
//       manager), the date, the description, the evidence and the status. --topic names the cause, so the
//       same problem on several tasks is grouped and counted.
//   node maestro-epic.cjs post-mortem-review <slug> [--json]
//       The manager's list when the user asks to review the post-mortem items: ONLY the unreviewed ones,
//       repeats grouped and counted, highest priority first, then most repeated, then oldest. The
//       manager adds a recommendation (fix, explore the cause, create a task or drop) to each. `371`: one
//       short line per item (id, priority, topic, the first 100 characters of the description), never the
//       evidence; a repeated group gets one header line with its count and sources. --json keeps the full groups.
//   node maestro-epic.cjs post-mortem-show <slug> <id>... [--json]
//       `371`: the full items named (source, date, topic, description, evidence, status, decision), from
//       post-mortem.json or post-mortem-archive.json. An unknown id prints nothing and exits 1.
//   node maestro-epic.cjs post-mortem-decide <slug> <fix|explore|task|drop> <id>... [--note "<text>"]
//       Records the user's decision on the named items, which are then never listed again. All or
//       nothing: an unknown or already decided id writes nothing; an archived id is already decided.
//       `371`: the end boundary moves decided items to post-mortem-archive.json; ids keep counting across both.
//   node maestro-epic.cjs boundary <slug> start|end [--force]
//       Decides whether the epic's start or end step is due, claims it and writes its scope, then
//       prints one line: nothing configured, not due with the reason, already ran, or the skills to
//       run (start_skills.maestro_manager / end_skills.maestro_manager) with the absolute path of
//       the scope file, whose lines are relative to the git root, and its path count. The run is
//       claimed when the line is printed, so a boundary runs at most once; --force re-runs a claimed
//       boundary (never one that was not due) and keeps the recorded base commit. Exit 1 on an
//       unknown epic or a bad phase, otherwise 0. `371`: at the end (run, already ran, or nothing to run on
//       a finished epic) the decided post-mortem items move to post-mortem-archive.json, and a second line
//       says how many moved, or "post-mortem archive NOT done: <why>"; no second line when none moved.
//
// Every write reads the file immediately before writing and changes only its own entries, so the
// manager and the workers can write at the same time without losing each other's work.

const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
// `289`: bound at call time, so a pinned run's git folder pinning (`applyExcludedRun`) covers these calls too.
const execFileSync = (...a) => childProcess.execFileSync(...a);
const spawnSync = (...a) => childProcess.spawnSync(...a);
const epics = require("./lib/maestro-epic.cjs");
const os = require("os");
const {
  resolveSessionId,
  storedSessionName,
  isGeneratedSessionName,
  mainCheckoutRoot,
  projectRootCandidates,
  runProjectCommand,
  tearDownWorktree,
  trustedTeardownCommand,
  teardownConfigRef,
  afterFailedRemoval,
  teardownRanNote,
  commitStopRefusal,
  cleanFinishedScopes,
  gapReportNotice,
} = require("./lib/maestro-session.cjs");

// `416`: the one line naming unhandled skill-gap reports no session will deliver, or "". Printed by
// finish-worker and the epic end boundary; `maestro-task-status.cjs gap-reports` lists and drops them.
function gapNoticeLine() {
  try {
    const line = gapReportNotice(projectDir, path.join(__dirname, "maestro-task-status.cjs"));
    return line ? `${line}\n` : "";
  } catch {
    return "";
  }
}

// `416`: clean the finished task's channel folder (its worker was just stopped, so that worker's
// session does not hold it). Silent; the notice line follows when gap reports are left anywhere.
function cleanTaskChannels(task) {
  const num = (/^(\d+)-/.exec(path.basename(task || "")) || [])[1];
  if (num) {
    try {
      cleanFinishedScopes(projectDir, { onlyScope: `task-${num}`, ignoreWorkerOf: `task-${num}` });
    } catch {
      // never blocks the finish
    }
  }
  return gapNoticeLine();
}

// `289`: `approve`, `approval-escalate` and `approval-check` are sandbox exclusions, written as
// `node <installed plugin>/scripts/maestro-epic.cjs --project <main> <command> *`. The pinned form drops the
// `--project` pair, hardens git and moves into the checkout (main, or the session's registered worktree), so
// the project is never taken from a cwd a session chose. Not pinned: unchanged.
const pinnedRun = (() => {
  try {
    return require("./lib/maestro-skill-availability.cjs").applyExcludedRun(process, childProcess);
  } catch (err) {
    return process.argv[2] === "--project" ? { pinned: true, refused: String(err && err.message) } : { pinned: false };
  }
})();
if (pinnedRun.refused !== undefined) {
  process.stderr.write(`maestro-epic: refused: ${pinnedRun.refused}\n`);
  process.exit(1);
}

const projectDir = pinnedRun.pinned ? pinnedRun.checkout : process.env.CLAUDE_PROJECT_DIR || process.cwd();

// `113`: the name the session-name hook stored for THIS session (`maestro-<id8>`,
// `maestro-mgr-<id8>`, or the user's custom title), with the role that recorded it, or null. The
// commands that record the caller's own name prefer it over the one passed in, so a name typed from
// a stale agent listing can no longer be recorded.
function ownName() {
  try {
    return storedSessionName(path.join(projectDir, ".claude"), resolveSessionId(null));
  } catch {
    return null;
  }
}

function trimmed(passed) {
  return typeof passed === "string" && passed.trim() ? passed.trim() : undefined;
}

/** The caller's stored name, else the passed one (trimmed), else undefined. */
function preferOwn(passed) {
  const own = ownName();
  return own ? own.name : trimmed(passed);
}

// `create --manager` and `set-manager`: an explicit name also wins over a stored name that is only
// the generated one (a /rename may not have reached session.json yet). A stored custom name still
// wins over the passed one.
function managerName(passed) {
  const own = ownName();
  const typed = trimmed(passed);
  if (typed && own && isGeneratedSessionName(resolveSessionId(null), own.name)) return typed;
  return preferOwn(passed);
}

// `194`: the names stored for the calling session, in the checkout it runs in or the project's.
// Empty when there is no session to name (a command typed in a plain terminal).
function callerNames() {
  try {
    const id = resolveSessionId(null);
    return projectRootCandidates([process.cwd(), projectDir])
      .map((c) => storedSessionName(path.join(c, ".claude"), id)?.name)
      .filter(Boolean);
  } catch {
    return [];
  }
}

// `228`, `410`: is the calling session the epic's recorded manager? `approve`'s one check, shared with the merge turn's
// hand-over. Inside a Claude Code session (a session id is set) the caller must be the recorded manager; a session with
// no stored name is refused too. No session id at all is the user's own terminal. Returns the refusal, or null.
function managerCallerRefusal(epic, command) {
  const manager = epics.readEpicState(projectDir, epic)?.manager?.name ?? null;
  const callers = callerNames();
  if (!callers.length && resolveSessionId(null)) callers.push("(no stored name)");
  if (callers.length && !callers.includes(manager))
    return `only the manager session of "${epic}" ("${manager ?? "none recorded"}") runs ${command}; this session is "${callers[0]}". A worker asks with approval-request. If this session is the epic's renamed manager, ask the user to confirm, then run set-manager ${epic}`;
  return null;
}

// Says so when the name passed in was not the one recorded.
function overrideNote(passed, recorded) {
  const typed = trimmed(passed);
  return typed && typed !== recorded ? ` (the session's recorded name, not "${typed}")` : "";
}
const argv = process.argv.slice(2);
const command = argv[0];

// Split the arguments after the command into positionals and `--flag value` pairs.
function parse(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--json") flags.json = true;
    else if (args[i] === "--force") flags.force = true;
    else if (args[i] === "--clear") flags.clear = true;
    else if (args[i] === "--unreachable") flags.unreachable = true;
    else if (args[i] === "--needs-reply") flags.needsReply = true;
    else if (args[i] === "--release") flags.release = true;
    else if (args[i] === "--all") flags.all = true;
    else if (args[i].startsWith("--") && i + 1 < args.length) {
      flags[args[i].slice(2)] = args[i + 1];
      i += 1;
    } else positional.push(args[i]);
  }
  return { positional, flags };
}

function fail(message) {
  process.stderr.write(`maestro-epic: ${message}\n`);
  process.exit(1);
}

function need(value, usage) {
  if (!value) fail(`missing argument. Usage: ${usage}`);
  return value;
}

// `238`: `finish-worker` removes the task worktree and branch that `merge` kept for the worker. No --force:
// git refuses a worktree with changes in it, and `branch -d` refuses an unmerged branch, so nothing unsaved
// is lost; what stays is named with the command that removes it. Returns the text to print.
// `284`: `branch -d` with a `.git/config` that is locked or cannot be written still deletes the ref and exits 0 (git only
// warns about the leftover config section), so that case needs nothing here.
// `330`, `447`: `exempt` is the sandbox-exempt command (`exemptFinishCommand`), named instead of raw git commands when
// there is one. `runtime` is the worker's recorded one: a host worker's message also says that the teardown ran.
// `mismatch` is why the exempt form refuses this worker for good (`hostLaunchDisagreement`): the git commands are then
// printed as `! ` lines for the user, only for what is left to remove.
function removeTaskCheckout(task, runtime, exempt = null, mismatch = null) {
  const num = (/^(\d+)-/.exec(path.basename(task)) || [])[1];
  if (!num) return "";
  const branch = `task-${num}`;
  const main = path.resolve(projectDir);
  const git = (args) => gitRunner(main, args);
  const quote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
  const userLines = (what, ...commands) =>
    `${what} The sandbox-exempt finish-worker refuses this worker: ${mismatch}. For the user to run (git only, no --force):\n` +
    commands.map((c) => `  ! git -C ${quote(main)} ${c}\n`).join("");
  const removeLine = (wt) => `worktree remove ${quote(wt)}`;
  const deleteLine = `branch -d ${branch}`;
  if (!git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
    // no branch: a worktree left on a detached head is not ours to guess at
    return "";
  }
  const listing = git(["worktree", "list", "--porcelain"]).out.split("\n\n");
  const block = listing.find((b) => b.split("\n").includes(`branch refs/heads/${branch}`));
  const wt = block ? block.split("\n")[0].replace(/^worktree /, "") : null;
  if (!git(["merge-base", "--is-ancestor", branch, "HEAD"]).ok)
    return `Maestro epic: kept branch ${branch}${wt ? ` and its worktree ${wt}` : ""}: it is not merged into the main checkout's HEAD yet\n`;
  let text = "";
  if (wt && path.resolve(wt) !== main) {
    // `284`: the project's own teardown first, on a clean worktree, while its files still exist. The command
    // comes from the default branch, never from the task branch (see `trustedTeardownCommand`).
    const root = mainCheckoutRoot(projectDir);
    const teardown = tearDownWorktree({
      git: gitRunner,
      run: (command, cwd, env) => runProjectCommand(spawnSync, command, cwd, env),
      root,
      command: trustedTeardownCommand(gitRunner, root, teardownConfigRef(gitRunner, root)),
      worktree: wt,
      branch,
      task: path.basename(task),
      inContainer: epics.isContainerWorker(),
    });
    if (teardown.kind !== "none") text += `Maestro epic: ${teardown.note}\n`;
    if (teardown.kind === "handed") return text;
    // `339`: under the sandbox git's worktree folders are read-only, and `git worktree remove` deletes the worktree's
    // files before it fails on its entry there, leaving a half-removed folder. When that entry cannot be written,
    // removal is never started: the worktree stays intact and the line that removes it is named.
    const ran = runtime === "host" ? teardownRanNote(teardown) : "";
    const blocked = worktreeEntryUnwritable(wt);
    if (blocked && mismatch)
      return userLines(
        `${text}Maestro epic: did not start removing worktree ${wt}: ${blocked}; ${ran}it is left intact.`,
        removeLine(wt),
        deleteLine
      );
    if (blocked)
      return exempt
        ? `${text}Maestro epic: did not start removing worktree ${wt}: ${blocked}; ${ran}it is left intact. Remove it and its branch with the sandbox-exempt finish-worker (git only, no --force):\n  ${exempt}\n`
        : `${text}Maestro epic: did not start removing worktree ${wt}: ${blocked}; it is left intact. To remove it yourself: git -C ${quote(main)} worktree remove ${quote(wt)}\n` +
            `  ${afterFailedRemoval(main, branch, teardown)}\n`;
    const rm = git(["worktree", "remove", wt]);
    if (!rm.ok && mismatch)
      return userLines(
        `${text}Maestro epic: could not remove worktree ${wt} (it has changes or the sandbox blocked it)${ran ? `; ${ran.replace(/; $/, "")}` : ""}.`,
        removeLine(wt),
        deleteLine
      );
    if (!rm.ok)
      return exempt
        ? `${text}Maestro epic: could not remove worktree ${wt} (it has changes or the sandbox blocked it); ${ran}remove it and its branch with the sandbox-exempt finish-worker (git only, no --force):\n  ${exempt}\n`
        : `${text}Maestro epic: could not remove worktree ${wt} (it has changes or the sandbox blocked it); to remove it yourself: git -C ${quote(main)} worktree remove ${quote(wt)}\n` +
            `  ${afterFailedRemoval(main, branch, teardown)}\n`;
    text += `Maestro epic: removed worktree ${wt}\n`;
  }
  const del = git(["branch", "-d", branch]);
  if (!del.ok && mismatch) return userLines(`${text}Maestro epic: kept branch ${branch}.`, deleteLine);
  text += del.ok
    ? `Maestro epic: deleted branch ${branch}\n`
    : exempt
      ? `Maestro epic: kept branch ${branch}; delete it with the sandbox-exempt finish-worker (git branch -d only):\n  ${exempt}\n`
      : `Maestro epic: kept branch ${branch}; to delete it yourself: git -C ${quote(main)} branch -d ${branch}\n`;
  return text;
}

// `339`: why git's entry for worktree `wt` (its admin folder, and `.git/worktrees` that holds it) cannot be written by
// this process, or null when both can (or git cannot name the entry: git then tries as before). Probed by creating
// and removing one file in each, since the sandbox's read-only folders are not visible to a permission check alone.
function worktreeEntryUnwritable(wt) {
  const admin = gitRunner(wt, ["rev-parse", "--absolute-git-dir"]);
  if (!admin.ok || !admin.out) return null;
  for (const dir of [admin.out, path.dirname(admin.out)]) {
    const probe = path.join(dir, `.maestro-write-probe-${process.pid}`);
    try {
      fs.closeSync(fs.openSync(probe, "wx"));
      fs.unlinkSync(probe);
    } catch (err) {
      if (err && err.code === "EEXIST") continue;
      return `git's worktree entry ${dir} cannot be written here (${(err && err.code) || "error"}: the sandbox keeps git's worktree folders read-only)`;
    }
  }
  return null;
}

// `330`: the pinned, sandbox-exempt `finish-worker` command (`! `-prefixed when the exclusion is
// not in effect, so the user runs it), or null when it cannot be printed.
function exemptFinishCommand(slug, name) {
  const quote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
  try {
    return require("./lib/maestro-skill-availability.cjs").protectedCommandFor(
      projectDir,
      "finish-worker",
      `${quote(slug)} ${quote(name)}`
    );
  } catch {
    return null;
  }
}

// `330`: the pinned `finish-worker` (a sandbox exclusion, so it runs unsandboxed): removes a merged worker's
// task worktree (`git worktree remove`, no --force) and deletes its branch (`git branch -d`), nothing else. It
// runs no worktree teardown, no compose call and no other project command, and changes no epic record: every one
// of those reads files a sandboxed session can write. It refuses a worker the epic does not record or records with
// no runtime, a runtime the launch record contradicts, a host worker not recorded as finished or whose task has
// another unfinished worker (`447`), a task not recorded as merged, a branch not merged into main's HEAD, and a
// worktree that is not the task's own verified one. `331`: a worktree whose folder is already gone and that git lists prunable at exactly the task's
// expected path has its stale entry pruned (`git worktree prune`) instead, then the branch is deleted the same way.
// `339`: a folder there holding only OS junk counts as gone (`staleTaskWorktree`); its junk files are deleted first.
// Returns the exit code.
function exemptFinish(slug, name) {
  const refuse = (why) => {
    process.stderr.write(`maestro-epic: refused: finish-worker (sandbox-exempt): ${why}\n`);
    return 1;
  };
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return null;
    }
  };
  const main = real(pinnedRun.main);
  if (!main || real(pinnedRun.checkout) !== main)
    return refuse("it runs only from the main checkout, never from a task worktree");
  const check = epics.exemptFinishCheck(main, slug, name);
  if (!check.ok) return refuse(check.detail);
  const num = (/^(\d+)-/.exec(check.task) || [])[1];
  if (!num) return refuse(`${check.task} has no task number, so it has no task branch`);
  const branch = `task-${num}`;
  const git = (args) => gitRunner(main, args);
  if (!git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok) {
    process.stdout.write(`Maestro epic: branch ${branch} is already gone; nothing to remove\n`);
    return 0;
  }
  if (!git(["merge-base", "--is-ancestor", branch, "HEAD"]).ok)
    return refuse(`branch ${branch} is not merged into the main checkout's HEAD`);
  const listing = git(["worktree", "list", "--porcelain"]).out.split("\n\n");
  const block = listing.find((b) => b.split("\n").includes(`branch refs/heads/${branch}`));
  const wt = block ? block.split("\n")[0].replace(/^worktree /, "") : null;
  let text = "";
  const expected = epics.worktreePathFor(main, check.task);
  // `331`: a worktree whose folder is already gone (a sandboxed finish deleted its files but not git's read-only
  // `.git/worktrees` entry): git lists it prunable. Only when it is prunable at exactly the task's expected path is
  // that stale entry pruned (`git worktree prune`, nothing forced); then the branch is deleted as below.
  const stale = wt && block ? staleTaskWorktree(wt, block, expected) : null;
  if (stale) {
    // `339`: a folder holding only OS junk (`.DS_Store`, `Thumbs.db`, `desktop.ini`) counts as gone: those files are
    // deleted and the folder removed first. Anything else in it, or any failure, refuses with nothing forced.
    if (stale.junk) {
      const why = removeJunkFolder(wt, stale.junk);
      if (why)
        return refuse(`the worktree folder of ${branch} (${wt}) holds only OS junk, but ${why}; nothing was forced`);
      text += `Maestro epic: removed the folder ${wt}, which held only OS junk${stale.junk.length ? ` (${stale.junk.join(", ")})` : ""}\n`;
    }
    const pr = git(["worktree", "prune"]);
    const again = git(["worktree", "list", "--porcelain"]);
    if (
      !pr.ok ||
      !again.ok ||
      again.out.split("\n\n").some((b) => b.split("\n").includes(`branch refs/heads/${branch}`))
    )
      return refuse(
        `git could not prune the stale worktree entry of ${branch} (${wt}${pr.ok ? "" : `: ${(pr.err || "").split("\n")[0]}`}); nothing was forced`
      );
    text += `Maestro epic: pruned the stale worktree entry ${wt} (its folder was already gone)\n`;
  } else if (wt) {
    const wtReal = real(wt);
    const verified = (pinnedRun.checkouts() || []).some((c) => real(c.root) === wtReal);
    if (!wtReal || wtReal === main || !expected || real(expected) !== wtReal || !verified)
      return refuse(
        `the worktree of ${branch} (${wt}) is not the task's own verified worktree ${expected || ""}`.trim()
      );
    const rm = git(["worktree", "remove", wtReal]);
    if (!rm.ok)
      return refuse(
        `git could not remove worktree ${wtReal} (${(rm.err || "").split("\n")[0] || "it has changes"}); nothing was forced. Commit, move or discard what is in it, then run this again`
      );
    text += `Maestro epic: removed worktree ${wtReal}\n`;
  }
  const del = git(["branch", "-d", branch]);
  if (!del.ok) {
    process.stdout.write(text);
    return refuse(`git branch -d ${branch} refused (${(del.err || "").split("\n")[0]})`);
  }
  process.stdout.write(`${text}Maestro epic: deleted branch ${branch}\n`);
  return 0;
}

// `331`: is `wt` (a `git worktree list --porcelain` block's path) a stale entry of the task's own worktree? Only
// when git marks the block prunable, nothing exists at the path (not even a link), and the path is exactly
// `expected` (the task's worktree path): compared as written, or by the real path of the folder holding it.
// `339`: a real folder (not a link) at that path holding nothing but OS junk files (regular files named exactly as
// `OS_JUNK_FILES`), or nothing at all, counts too. Returns null when it is not stale, else `{ junk }`: null when
// the path is gone, the junk file names when a folder is there.
function staleTaskWorktree(wt, block, expected) {
  if (!expected || !block.split("\n").some((l) => l === "prunable" || l.startsWith("prunable "))) return null;
  let junk = null;
  let st = null;
  try {
    st = fs.lstatSync(wt);
  } catch (err) {
    if (!err || err.code !== "ENOENT") return null;
  }
  if (st) {
    if (!st.isDirectory()) return null;
    try {
      junk = fs.readdirSync(wt);
      if (!junk.every((n) => epics.OS_JUNK_FILES.includes(n) && fs.lstatSync(path.join(wt, n)).isFile())) return null;
    } catch {
      return null;
    }
  }
  if (path.resolve(wt) === path.resolve(expected)) return { junk };
  if (path.basename(wt) !== path.basename(expected)) return null;
  try {
    return fs.realpathSync(path.dirname(wt)) === fs.realpathSync(path.dirname(expected)) ? { junk } : null;
  } catch {
    return null;
  }
}

// `339`: deletes the OS junk files `names` in folder `wt` (each re-checked as a regular file; unlink never follows a
// link), then the folder itself (rmdir: only when empty, never through a link). Returns why it could not, or null.
// A check by path: a folder swapped after it is the accepted `310` race, bounded to files of those three names.
function removeJunkFolder(wt, names) {
  try {
    if (!fs.lstatSync(wt).isDirectory()) return "it is no longer a folder";
    for (const n of names) {
      const file = path.join(wt, n);
      if (!epics.OS_JUNK_FILES.includes(n) || !fs.lstatSync(file).isFile()) return `${n} is not a junk file`;
      fs.unlinkSync(file);
    }
    fs.rmdirSync(wt);
    return null;
  } catch (err) {
    return `it could not be removed (${(err && err.code) || (err && err.message) || "error"})`;
  }
}

// `170`: the git runner the report guard is given (a core module never spawns git itself).
function gitRunner(cwd, args) {
  try {
    const out = execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, out: out.trim() };
  } catch (err) {
    return {
      ok: false,
      out: String((err && err.stdout) || "").trim(),
      err: String((err && err.stderr) || (err && err.message) || "").trim(),
    };
  }
}

// `355`: the launcher's read-only image check (`maestro-worker-runtime.cjs image --check --json`) for `ready`. The
// launcher computes the tag exactly as its `run` does and never calls docker; this script only runs it with node. An
// answer it cannot read is "unknown", never "current".
function readyImageCheck() {
  const unknown = (why) => epics.unknownImageCheck(why);
  let out;
  try {
    out = execFileSync(
      process.execPath,
      [path.join(__dirname, "maestro-worker-runtime.cjs"), "image", "--check", "--json"],
      {
        cwd: projectDir,
        env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60000,
      }
    );
  } catch (err) {
    const why = String((err && err.stderr) || (err && err.message) || "")
      .trim()
      .split("\n")
      .pop();
    return unknown(`the image check failed: ${why || "no answer"}`);
  }
  try {
    const parsed = JSON.parse(String(out).trim().split("\n").pop());
    if (
      parsed &&
      ["current", "stale", "unknown"].includes(parsed.state) &&
      Array.isArray(parsed.lines) &&
      parsed.lines.every((l) => typeof l === "string")
    )
      return { state: parsed.state, lines: parsed.lines };
  } catch {
    // unreadable: unknown below
  }
  return unknown("the image check's answer could not be read");
}

// `212`: `finish-worker` changes the epic's `state.json`; it commits that file on its own, on the default
// branch only, so no bookkeeping is left behind. Never pushes, never takes another path with it, and a
// commit git refuses (a read-only checkout) is one line naming the file; the finish still succeeded.
function commitEpicState(slug, name) {
  const top = gitRunner(projectDir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.out) return "";
  // `235`: a task scope's state lives in `.claude/managed-tasks/<NNN>/`, an epic's in `.claude/epics/<slug>/`.
  const dir = epics.epicDirFor(projectDir, slug);
  if (!dir || !fs.existsSync(dir)) return "";
  const rel = path
    .relative(fs.realpathSync(top.out), path.join(fs.realpathSync(dir), "state.json"))
    .split(path.sep)
    .join("/");
  const def = gitRunner(top.out, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const cur = gitRunner(top.out, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!def.ok || def.out.replace(/^origin\//, "") !== cur.out) return "";
  const line = epics.landingRecordLine(
    epics.commitLandingRecord(gitRunner, top.out, [rel], `chore(epic): worker ${name} finished on ${slug}`)
  );
  return line ? `Maestro epic: ${line}\n` : "";
}

// `189`, `194`: the commit a stop is about when `--commit` is not given (see `stopCommitFor`).
function stopCommit(task, stop) {
  const git = (cwd, args) => gitRunner(cwd, args).out || null;
  return epics.stopCommitFor(projectDir, task, epics.isContainerWorker(), git, stop);
}

function readBody(file) {
  if (file && file !== "-") return fs.readFileSync(path.resolve(file), "utf8");
  return fs.readFileSync(0, "utf8");
}

// `177`: the project's maestro.json (a worker in a worktree falls back to the main checkout's), or null.
function readProjectConfig() {
  for (const dir of [projectDir, mainCheckoutRoot(projectDir)]) {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, ".claude", "maestro.json"), "utf8"));
    } catch {
      /* try the next */
    }
  }
  return null;
}

// `287`: removes a finished Docker worker's compose service project (containers, volumes, networks). Prints
// nothing when it has none, and a docker failure only when `worker_services` is set, so a project without
// services finishes a worker exactly as before.
function removeWorkerServicesOf(name) {
  const project = epics.servicesProjectName(mainCheckoutRoot(projectDir), name);
  const result = epics.removeWorkerServices((args) => {
    try {
      const stdout = execFileSync("docker", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60000,
      });
      return { status: 0, stdout: String(stdout || ""), stderr: "" };
    } catch (err) {
      return {
        status: typeof err.status === "number" ? err.status : null,
        stdout: String(err.stdout || ""),
        stderr: String(err.stderr || ""),
        error: typeof err.status === "number" ? undefined : String(err.message),
      };
    }
  }, project);
  const configured = (readProjectConfig() || {}).worker_services !== undefined;
  if (!result.ok && !configured && !result.containers && !result.volumes && !result.networks) return "";
  const line = epics.formatServicesRemoval(project, result);
  return line ? `Maestro epic: ${line}` : "";
}

const { positional, flags } = parse(argv.slice(1));
// `235`: task:1, task:01 and task:000001 all name the scope opened as task:001.
if (positional[0]) positional[0] = epics.canonicalScope(projectDir, positional[0]);
if (typeof flags["from-epic"] === "string") flags["from-epic"] = epics.canonicalScope(projectDir, flags["from-epic"]);

try {
  // `288`: the manager gives ONE worker the merge turn and the default-branch commit it must contain. `410`: given through
  // `approve --merge-turn` (`viaApprove`), a sandbox-excluded command, the hand-over also records the Docker worker's
  // commit approval for its branch tip when every condition holds (`handOverCommitApproval`); `merge-turn` itself
  // never writes an approval record. Either way the turn is given, and the output says whether the worker must request
  // the commit approval.
  function giveMergeTurn(taskArg, viaApprove) {
    const usage = viaApprove
      ? "approve --merge-turn <NNN-task.md> --base <default-branch sha>"
      : "merge-turn <NNN-task.md> --base <default-branch sha> | merge-turn <NNN-task.md> --release";
    if (epics.isContainerWorker())
      fail("the merge turn is given by the manager on the host, never from a worker container");
    const task = need(taskArg, usage);
    const slug = epics.epicSlugForTask(projectDir, task);
    if (!slug) fail(`"${path.basename(task)}" belongs to no epic: there is no merge turn to give`);
    if (flags.release === true || flags.release === "true") {
      const had = epics.releaseMergeTurn(projectDir, slug, task);
      process.stdout.write(
        had
          ? `Maestro epic: ${path.basename(task)} no longer holds the merge turn of "${slug}".\n`
          : `Maestro epic: ${path.basename(task)} did not hold the merge turn of "${slug}"; nothing changed.\n`
      );
      return;
    }
    const sha = need(flags.base, usage);
    const resolved = gitRunner(projectDir, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
    if (!resolved.ok || !resolved.out) fail(`"${sha}" is not a commit in this repository`);
    // Checked before the turn is taken: a turn given to a task that cannot use it blocks the others.
    const worktree = epics.worktreePathFor(epics.mainCheckoutRoot(projectDir), path.basename(task));
    if (!worktree) fail(`"${path.basename(task)}" has no task number, so it has no worktree to merge into`);
    const taken = epics.claimMergeTurn(projectDir, slug, task, resolved.out);
    if (!taken.ok) fail(taken.message);
    // `315`: a host worker takes the same turn; it merges on a detached HEAD and moves its branch with advance-branch.
    const host = typeof epics.isHostTaskWorker === "function" && epics.isHostTaskWorker(projectDir, task);
    // `410`: the hand-over's commit approval, for a Docker worker only; a host worker's approvals stay the user's.
    const handOver = host ? null : mergeTurnHandOver(task, viaApprove, taken.turn.base);
    const lead = handOver ? `${epics.handOverWorkerLead(handOver, task)} ` : "";
    const steps = `Your merge turn. ${lead}${epics.mergeTurnSteps(task, worktree, taken.turn.base)}`;
    // `326`: a Docker worker's turn is typed into its recorded pane here, as merge and review-verdict do;
    // the manager never runs herdr pane run with it (the approval guard refuses the quoted line).
    const dockerTurn = host
      ? ""
      : epics.deliveryReport(epics.deliverToWorker(projectDir, task, steps), path.basename(task)) ||
        `Its worker is not recorded as a Docker worker with a pane, so nothing was typed. Tell it by SendMessage: "[manager message] ${steps}"\n`;
    process.stdout.write(
      `Maestro epic: ${path.basename(task)} has the merge turn of "${slug}" with the default branch at ${taken.turn.base}. The other finished workers wait.\n` +
        (host
          ? `Tell its host worker (by SendMessage): "[manager message] Your merge turn. ${epics.mergeTurnSteps(task, worktree, taken.turn.base, true)}"\n` +
            "Its commit and merge approvals stay the user's: escalate them, never approve them yourself.\n"
          : `${epics.handOverManagerLine(handOver, task)}\n` +
            dockerTurn +
            "The worker reads this turn and its approvals with no restart. Only a worker running older Maestro scripts (before 0.16.143 for the turn, 0.16.144 for an approval recorded again) needs stopping and relaunching with --resume when it answers that its container shows an old copy of the epic's state: the turn stays given.\n") +
        `When the merge is done, or the worker is sent back, release the turn: merge-turn ${path.basename(task)} --release (a merged or finished task's turn is also free for the next one).\n`
    );
  }

  // `410`: the facts `handOverCommitApproval` judges, read on the host. Only `approve --merge-turn` writes; `merge-turn`
  // names the form that does. A fact that cannot be read is null, which writes nothing.
  function mergeTurnHandOver(task, viaApprove, base) {
    if (!viaApprove) return epics.plainMergeTurnHandOver(task, base);
    const read = (f) => {
      try {
        return f();
      } catch {
        return null;
      }
    };
    const epic = read(() => epics.epicOfTask(projectDir, task));
    const dockerWorker = read(() => {
      const runtime = epics.mergeRuntimeOf(projectDir, task).runtime;
      if (runtime === "unreadable") return null;
      const worker = epics.recordedWorker(projectDir, task);
      return !!worker && !worker.finished_at && runtime === "docker";
    });
    const route = read(() => epics.approvalRouteForTask(projectDir, task, readProjectConfig(), true).route);
    const callerIsManager = epic ? read(() => managerCallerRefusal(epic, "approve --merge-turn") === null) : null;
    const git = (cwd, args) => gitRunner(cwd, args).out || null;
    return epics.handOverCommitApproval(epics.approvalsDir(os.homedir()), {
      project: epics.projectKeyFor(projectDir),
      epic,
      task,
      dockerWorker,
      route,
      callerIsManager,
      repo: epics.mainCheckoutRoot(projectDir),
      git,
    });
  }

  switch (command) {
    case "create": {
      const slug = need(positional[0], "create <slug> [--goal <text>] [--manager <name>]");
      // The creating session is the manager: see managerName for which name is recorded.
      const manager = managerName(flags.manager);
      // `245`: the creating session's id is recorded beside the name, so a closed manager can be resumed.
      const sessionId = manager ? (resolveSessionId(null) ?? undefined) : undefined;
      const { dir } = epics.createEpic(projectDir, slug, { goal: flags.goal, manager, sessionId });
      process.stdout.write(
        `Maestro epic: created "${slug}" at ${dir}\n  edit ${path.join(dir, "EPIC.md")} for the goal, scope and decisions\n` +
          (manager ? `  manager: "${manager}"${overrideNote(flags.manager, manager)}\n` : "")
      );
      break;
    }
    case "list": {
      const all = epics.listEpicSummaries(projectDir);
      if (flags.json) process.stdout.write(`${JSON.stringify(all)}\n`);
      else
        process.stdout.write(
          all.length
            ? `${all.map((e) => `${e.slug}  manager: ${e.manager ?? "(none recorded)"}  unacknowledged: ${e.unacknowledged}`).join("\n")}\n`
            : "Maestro epic: no epics\n"
        );
      break;
    }
    case "link": {
      const slug = need(positional[0], "link <slug> <task.md>...");
      const tasks = positional.slice(1);
      need(tasks[0], "link <slug> <task.md>...");
      const r = epics.linkTasks(projectDir, slug, tasks);
      if (r.missing.length) fail(`no such task file: ${r.missing.join(", ")}. Nothing was linked.`);
      process.stdout.write(`Maestro epic: linked ${r.changed.length} task(s) to "${slug}": ${r.changed.join(", ")}\n`);
      break;
    }
    case "unlink": {
      need(positional[0], "unlink <task.md>...");
      const r = epics.unlinkTasks(projectDir, positional);
      if (r.missing.length) fail(`no such task file: ${r.missing.join(", ")}. Nothing was unlinked.`);
      process.stdout.write(`Maestro epic: unlinked ${r.changed.length} task(s): ${r.changed.join(", ")}\n`);
      break;
    }
    case "show": {
      const slug = need(positional[0], "show <slug> [--all] [--json]");
      const view = epics.showEpic(projectDir, slug);
      // `403`: the text folds settled tasks unless --all; --json is never folded.
      if (flags.json) process.stdout.write(`${JSON.stringify(view)}\n`);
      else
        process.stdout.write(
          `${epics.formatEpic(view, flags.all ? undefined : epics.foldFactsFor(projectDir, slug))}\n`
        );
      break;
    }
    case "ready": {
      const usage = "ready <slug> [--cap <n>] [--all] [--json]";
      const slug = need(positional[0], usage);
      // `251`: without --cap, readyTasks uses the project's max_parallel_workers (default 5).
      let cap;
      if (flags.cap !== undefined) {
        cap = /^\d+$/.test(flags.cap) ? Number(flags.cap) : NaN;
        if (!(cap >= 1)) fail(`--cap must be a whole number of at least 1, not "${flags.cap}". Usage: ${usage}`);
      }
      // `244`: the git runner lets a host task's prepare line say an ignored task file will be copied.
      const view = epics.readyTasks(projectDir, slug, cap, undefined, gitRunner);
      // `355`: a Docker [spawn] line first asks the launcher's read-only image check (it never calls docker or
      // builds); a stale or unknown image is printed before the launch lines. The launcher owns that spawn.
      if (epics.readyNeedsImageCheck(view)) view.imageCheck = readyImageCheck();
      if (flags.json) process.stdout.write(`${JSON.stringify(view)}\n`);
      else
        process.stdout.write(
          `${epics.formatReady(view, flags.all ? undefined : epics.foldFactsFor(projectDir, slug))}\n`
        );
      break;
    }
    case "set-manager": {
      // The calling session is the manager: see managerName for which name is recorded. With a
      // stored name the <name> argument may be omitted.
      const slug = need(positional[0], "set-manager <slug> [<name>]");
      const name = need(managerName(positional[1]), "set-manager <slug> <name>");
      // `194`: a worker must not become the manager that approves its own stops.
      const workers = (epics.readEpicState(projectDir, slug)?.workers ?? []).map((w) => w.name);
      const worker = [name, ...callerNames()].find((n) => workers.includes(n));
      if (worker)
        fail(
          `"${worker}" is a recorded worker of "${slug}": a worker is never its manager. If the user wants this session to manage the epic, they confirm it, then remove-worker ${slug} "${worker}" first`
        );
      // `245`: the calling session's id is recorded beside the name; with none (a plain terminal) the
      // id already recorded is kept.
      epics.setManager(projectDir, slug, name, resolveSessionId(null));
      process.stdout.write(`Maestro epic: manager of "${slug}" is now "${name}"${overrideNote(positional[1], name)}\n`);
      break;
    }
    case "manage-task": {
      // `235`: open, or resume, the task scope `task:<NNN>` of a task in no epic, with the calling session
      // as its manager. Every command that takes an epic slug then takes `task:<NNN>` too.
      const usage = "manage-task <NNN|task.md> [<name>]";
      const taskArg = need(positional[0], usage);
      const name = need(managerName(positional[1]), usage);
      const task = epics.resolveScopeTask(projectDir, taskArg);
      const scope = epics.taskScopeFor(task);
      // `194`: a worker must not become the manager that approves its own stops.
      const workers = ((scope && epics.readEpicState(projectDir, scope)?.workers) || []).map((w) => w.name);
      const worker = [name, ...callerNames()].find((n) => workers.includes(n));
      if (worker)
        fail(
          `"${worker}" is a recorded worker of "${scope}": a worker is never its manager. If the user wants this session to manage the task, they confirm it, then remove-worker ${scope} "${worker}" first`
        );
      const r = epics.openTaskScope(projectDir, task, { manager: name, sessionId: resolveSessionId(null) });
      process.stdout.write(
        `Maestro epic: ${r.created ? "opened" : "resumed"} task scope "${r.scope}" for ${r.task} at ${r.dir}\n` +
          `  manager: "${name}"${overrideNote(positional[1], name)}\n` +
          `  use "${r.scope}" wherever a command takes an epic slug (ready, show, add-worker, reports, ack, finish-worker ...)\n`
      );
      break;
    }
    case "add-worker": {
      // `113`: the manager usually runs this FOR a worker, so the caller's own stored name is used
      // only when the caller is itself a worker that is not this epic's manager. Otherwise the
      // name the worker's claim on --task recorded (filled in by that worker's own CLI) wins over
      // the typed one.
      const slug = need(positional[0], "add-worker <slug> <name> [--task <task.md>]");
      const own = ownName();
      const manager = epics.readEpicState(projectDir, slug)?.manager?.name ?? null;
      const typed = typeof positional[1] === "string" && positional[1].trim() ? positional[1].trim() : null;
      // `201`: a generated name (`maestro-<id8>`) is no better than the one typed, so it never
      // replaces it: the typed name is kept, and `show` flags a claim that carries another name.
      const generated = (n) => typeof n === "string" && /^maestro-(mgr-)?[0-9a-f]{8}$/.test(n);
      const pick = (n) => (n && !(typed && generated(n)) ? n : null);
      const name = need(
        pick(own && own.role === "worker" && own.name !== manager ? own.name : null) ||
          pick(flags.task ? epics.taskClaimName(projectDir, flags.task) : null) ||
          typed,
        "add-worker <slug> <name> [--task <task.md>]"
      );
      epics.addWorker(projectDir, slug, name, flags.task, flags.pane);
      process.stdout.write(
        `Maestro epic: recorded worker "${name}" on "${slug}"` +
          (flags.pane ? ` (herdr pane ${flags.pane.trim()})` : "") +
          (typed && typed !== name ? ` (the session's recorded name, not "${typed}")` : "") +
          "\n"
      );
      break;
    }
    case "close-worker": {
      const usage = "close-worker <slug> <name>";
      if (epics.isContainerWorker())
        fail("a worker's pane is closed by the manager on the host, never from a worker container");
      const slug = need(positional[0], usage);
      const name = need(positional[1], usage);
      const result = epics.closeWorkerPane(projectDir, slug, name);
      process.stdout.write(`Maestro epic: ${epics.closeReport(result, slug, name)}`);
      if (result.status !== "closed") process.exitCode = 1;
      break;
    }
    case "finish-worker": {
      // `180`: this worker's session was stopped (the user confirmed, or close-worker did it); its pane is
      // no longer active.
      const slug = need(positional[0], "finish-worker <slug> <name>");
      const name = need(positional[1], "finish-worker <slug> <name>");
      // `330`: the pinned form is the sandbox exclusion: git only, nothing else (see `exemptFinish`). `416`:
      // it removes no channel file (the next SessionStart or SessionEnd hook cleans the finished task's folder);
      // it only prints the read-only notice line once it succeeds.
      if (pinnedRun.pinned) {
        process.exitCode = exemptFinish(slug, name);
        if (process.exitCode === 0) process.stdout.write(gapNoticeLine());
        break;
      }
      const recorded =
        (epics.readEpicState(projectDir, slug) || { workers: [] }).workers.find((w) => w.name === name) || {};
      const task = recorded.task;
      const finished = epics.finishWorker(projectDir, slug, name);
      process.stdout.write(
        `Maestro epic: worker "${name}" on "${slug}" is finished; its pane is no longer active` +
          `${finished && finished.removedTranscripts ? "; its kept conversation was removed" : ""}\n`
      );
      // `287`: a Docker worker's compose services go with their volumes, whatever becomes of its worktree.
      if (recorded.runtime === "docker") process.stdout.write(removeWorkerServicesOf(name));
      // `330`, `447`: a leftover worktree and branch name the sandbox-exempt form, never raw git. A worker recorded
      // with no runtime (before `181`) keeps the raw git lines: the exempt form refuses it. So does a host worker whose launch record says Docker:
      // the exempt form is not named and the user gets `! git` lines.
      if (task) {
        const mismatch = recorded.runtime === "host" ? epics.hostLaunchDisagreement(projectDir, name, task) : null;
        const exempt = recorded.runtime && !mismatch ? exemptFinishCommand(slug, name) : null;
        process.stdout.write(removeTaskCheckout(task, recorded.runtime, exempt, mismatch));
      }
      process.stdout.write(commitEpicState(slug, name));
      process.stdout.write(cleanTaskChannels(task));
      break;
    }
    case "remove-worker": {
      epics.removeWorker(
        projectDir,
        need(positional[0], "remove-worker <slug> <name>"),
        need(positional[1], "remove-worker <slug> <name>")
      );
      process.stdout.write(`Maestro epic: removed worker "${positional[1]}" from "${positional[0]}"\n`);
      break;
    }
    case "of": {
      // `303`: a tracker that is missing, unparseable or does not list the task is an error, never
      // the empty answer that means "no epic".
      const r = epics.epicOfTaskStrict(projectDir, need(positional[0], "of <NNN-task.md>"));
      if (!r.ok) fail(r.message);
      process.stdout.write(r.epic ? `${r.epic}\n` : "");
      break;
    }
    case "report": {
      const task = need(flags.task, 'report --task <NNN-task.md> [--file <path>|-] [--from "<session name>"]');
      // Checked before the body is read: a task outside any epic must cost nothing, not block on stdin.
      if (!epics.epicOfTask(projectDir, task)) {
        process.stdout.write(`Maestro epic: "${path.basename(task)}" belongs to no epic — no report written\n`);
        break;
      }
      const body = readBody(flags.file);
      // `342`: an empty or whitespace-only body is refused before anything is checked or written.
      if (!body.trim())
        fail(
          `the report body for "${path.basename(task)}" is empty or whitespace only: no report written. ` +
            "Write the report to a file and pass --file <path>, or pipe it on stdin (--file -)."
        );
      // `170`: a report for a done task must name a commit that exists and holds the task's work.
      const guard = epics.checkReportCommit(gitRunner, projectDir, {
        task,
        body,
        // `189`: a container's own view of the default branch can be stale.
        defaultRef: epics.isContainerWorker() ? process.env[epics.WORKER_BASE_ENV] : undefined,
      });
      if (!guard.ok) fail(guard.message);
      // `365`: a merge request is refused while the task worktree holds uncommitted changes docker-merge
      // would refuse over (the task's own review brief and notes included).
      if (epics.isMergeRequestReport(body)) {
        const clean = epics.checkTaskWorktreeCommitted(gitRunner, projectDir, { task, action: "report" });
        if (!clean.ok) fail(clean.message);
      }
      // The reporting session's stored name wins over --from (`113`).
      const r = epics.writeReport(projectDir, task, body, preferOwn(flags.from));
      process.stdout.write(
        `Maestro epic: report ${r.id} for "${path.basename(task)}" written to ${r.file}\n` +
          epics.deliveryWords("report", r, { task: path.basename(task) }, epics.isContainerWorker())
      );
      break;
    }
    case "note": {
      const usage =
        'note <to-slug> --from-epic <slug> [--from "<session name>"] [--subject "<text>"] [--needs-reply] --file <path>|-';
      const to = need(positional[0], usage);
      const fromEpic = need(flags["from-epic"], usage);
      const file = need(flags.file, usage);
      // Checked before the body is read, like `report`: a refused note must not block on stdin.
      epics.checkNoteRoute(projectDir, to, fromEpic);
      const r = epics.writeNote(projectDir, to, readBody(file), {
        fromEpic,
        from: preferOwn(flags.from),
        subject: flags.subject,
        needsReply: flags.needsReply === true,
      });
      process.stdout.write(
        `Maestro epic: note ${r.id}${flags.needsReply === true ? " (needs a reply)" : ""} from "${fromEpic}" to "${r.epic}" written to ${r.file}\n` +
          epics.deliveryWords("note", r, { fromEpic }, epics.isContainerWorker()) +
          (flags.needsReply === true
            ? `  This note needs a reply. If "${r.epic}"'s manager is not live (no ListAgents entry), run \`open-policy ${r.epic}\` and follow "Opening another epic's closed manager" in the maestro-manager skill's references/closed-manager.md; a plain note never opens a manager.\n`
            : "")
      );
      break;
    }
    case "open-policy": {
      // `245`: what the sender of a --needs-reply note does when the receiving manager is not live.
      const slug = need(positional[0], "open-policy <slug>");
      if (!epics.readEpicState(projectDir, slug)) fail(`no epic "${slug}"`);
      const policy = epics.openPolicyFor(projectDir, slug);
      const words = {
        never: "never: do nothing, the note waits in the inbox until the manager is opened",
        ask: "ask: ask the user (Yes / Yes, always for that epic / No) before opening it",
        open: "open: open the manager without asking",
      };
      process.stdout.write(`Maestro epic: open policy for "${slug}": ${words[policy]}\n`);
      break;
    }
    case "open-manager": {
      // `245`: open (print the command to open) a closed epic manager. Refuses a live one.
      const slug = need(positional[0], "open-manager <slug> [--json]");
      const plan = epics.openManagerPlan(projectDir, slug);
      process.stdout.write(flags.json ? `${JSON.stringify(plan)}\n` : epics.formatOpenManagerPlan(plan));
      break;
    }
    case "open-always": {
      // `245`: "Yes, always for that epic": the only way the list is written besides the /maestro page.
      const slug = need(positional[0], "open-always <slug>");
      if (!epics.readEpicState(projectDir, slug)) fail(`no epic "${slug}"`);
      const added = epics.addOpenClosedManagerAlways(mainCheckoutRoot(projectDir), slug);
      process.stdout.write(
        added
          ? `Maestro epic: "${slug}" added to open_closed_managers_always: its closed manager now opens without asking (unless open_closed_managers is never)\n`
          : `Maestro epic: "${slug}" is already in open_closed_managers_always\n`
      );
      break;
    }
    case "channel-blocked": {
      // `249`: the only writer of the blocked-channels record the /maestro page reads.
      const usage = 'channel-blocked <slug> [--from "<session name>"] [--clear]';
      const slug = need(positional[0], usage);
      if (!epics.readEpicState(projectDir, slug)) fail(`no epic "${slug}"`);
      const root = mainCheckoutRoot(projectDir);
      if (flags.clear === true) {
        process.stdout.write(
          epics.clearChannelsBlocked(root)
            ? "Maestro epic: the blocked-channels record is removed; the /maestro page no longer warns\n"
            : "Maestro epic: no blocked-channels record was stored\n"
        );
        break;
      }
      const from = typeof flags.from === "string" && flags.from.trim() ? flags.from.trim() : null;
      const rec = epics.recordChannelsBlocked(root, slug, from);
      process.stdout.write(
        `Maestro epic: channel reported blocked by "${rec.epic}" at ${rec.reportedAt}. The /maestro page warns while manager_channels is on; keep the inbox watcher armed, the doorbell will not wake this session.\n`
      );
      break;
    }
    case "review-request": {
      const usage = 'review-request --task <NNN-task.md> --file <review file> [--from "<session name>"]';
      const task = need(flags.task, usage);
      const file = need(flags.file, usage);
      const base = path.basename(task);
      if (!epics.epicOfTask(projectDir, task)) {
        process.stdout.write(
          `Maestro epic: "${base}" belongs to no epic — no review request recorded. Fall back to a human review at this stop, with ${file} as its summary.\n`
        );
        break;
      }
      const r = epics.writeReviewRequest(projectDir, task, file, preferOwn(flags.from));
      const capLine =
        r.redirects >= r.cap
          ? `  The cap is reached (${r.redirects} redirects of ${r.cap}): if the manager's verdict on this round is redirect, it escalates to human review.\n`
          : `  Manager redirects on this ticket so far: ${r.redirects} of ${r.cap}.\n`;
      process.stdout.write(
        `Maestro epic: ${r.already ? "review request already recorded, still waiting for a verdict" : "review request recorded"}: ${r.id}, round ${r.round}, "${base}", epic "${r.epic}"\n` +
          capLine +
          epics.reviewDeliveryWords(r, epics.isContainerWorker())
      );
      break;
    }
    case "review-verdict": {
      const usage =
        'review-verdict --task <NNN-task.md> <on-track|redirect|escalate> [--note <note file>] [--by "<session name>"]';
      const task = need(flags.task, usage);
      const verdict = need(positional[0], usage);
      if (!epics.isReviewVerdict(verdict))
        fail(`"${verdict}" is not a verdict (one of ${epics.REVIEW_VERDICTS.join(", ")}). Usage: ${usage}`);
      // `338`: a redirect or escalate recorded on the host carries the manager's note (--note <file>); the
      // worker's confirming run needs none and gets the recorded note back.
      const container = epics.isContainerWorker();
      let note;
      if (typeof flags.note === "string") {
        try {
          note = fs.readFileSync(flags.note === "-" ? 0 : flags.note, "utf8");
        } catch (err) {
          fail(`cannot read the note file ${flags.note}: ${err.message}. Usage: ${usage}`);
        }
      }
      const r = epics.recordReviewVerdict(projectDir, task, verdict, preferOwn(flags.by), {
        note,
        requireNote: !container,
      });
      const head = `Maestro epic: verdict on ${r.id} (round ${r.round}, "${r.task}")`;
      const capped = r.capped
        ? ` (asked: redirect; ${r.cap} redirects were already recorded on this ticket, so it escalates to human review)`
        : "";
      process.stdout.write(
        (r.already
          ? `${head} was already recorded: ${r.effective}${capped}. Act on the recorded verdict.\n`
          : `${head}: ${r.effective}${capped}\n`) +
          `  Manager redirects on this ticket: ${r.redirects} of ${r.cap}.\n` +
          (r.note ? `  Manager's note: ${r.note}\n` : "")
      );
      // `221`: the host types the verdict into a containerized worker's pane (it has no other way to
      // learn it). A container only confirms what the host recorded; a host worker is reached by SendMessage.
      if (!r.already && !container) {
        const line = epics.verdictMessage(r.task, r.id, r.round, r.verdict, r.effective, r.capped, r.note);
        process.stdout.write(epics.deliveryReport(epics.deliverToWorker(projectDir, r.task, line), r.task));
      }
      break;
    }
    case "question": {
      const usage = 'question --task <NNN-task.md> --file <question file> [--from "<session name>"]';
      const task = need(flags.task, usage);
      const file = need(flags.file, usage);
      const base = path.basename(task);
      if (!epics.epicOfTask(projectDir, task)) {
        process.stdout.write(
          `Maestro epic: "${base}" belongs to no epic, so there is no manager to ask. Ask the user directly.\n`
        );
        break;
      }
      const r = epics.writeQuestion(projectDir, task, file, preferOwn(flags.from));
      if (!r) {
        process.stdout.write(
          `Maestro epic: "${base}" has no epic manager recorded, so there is no manager to ask. Ask the user directly.\n`
        );
        break;
      }
      process.stdout.write(
        `Maestro epic: ${r.already ? "question already recorded, still waiting for the manager's answer" : "question recorded"}: ${r.id}, "${base}", epic "${r.epic}"\n` +
          epics.questionDeliveryWords(r, epics.isContainerWorker())
      );
      break;
    }
    case "answer": {
      const usage = 'answer --task <NNN-task.md> --file <answer file> [--id <qNNN>] [--by "<session name>"]';
      const task = need(flags.task, usage);
      const file = need(flags.file, usage);
      let text;
      try {
        text = fs.readFileSync(file === "-" ? 0 : file, "utf8");
      } catch (err) {
        fail(`cannot read the answer file ${file}: ${err.message}. Usage: ${usage}`);
      }
      const r = epics.recordAnswer(projectDir, task, text, { id: flags.id, by: preferOwn(flags.by) });
      process.stdout.write(
        r.already
          ? `Maestro epic: ${r.id} ("${r.task}") was already answered. Nothing more to record.\n`
          : `Maestro epic: answer recorded for ${r.id} ("${r.task}"), also written to the task file's "Manager answers" section.\n`
      );
      // The host types a marked line into a containerized worker's pane; a host worker is reached by SendMessage.
      if (!r.already) {
        process.stdout.write(
          epics.deliveryReport(epics.deliverToWorker(projectDir, r.task, epics.answerMessage(r.task, r.id)), r.task)
        );
      }
      break;
    }
    case "send": {
      // `326`: the manager's free-form message to a Docker worker, typed by the shared delivery code.
      const usage = "send --task <NNN-task.md> --file <message file>";
      if (epics.isContainerWorker())
        fail("a manager message is sent by the manager on the host, never from a worker container; nothing was typed");
      const task = need(flags.task, usage);
      const file = need(typeof flags.file === "string" ? flags.file : "", usage);
      let text;
      try {
        text = fs.readFileSync(path.resolve(file), "utf8");
      } catch (err) {
        fail(`cannot read the message file ${file}: ${err.message}. Nothing was typed. Usage: ${usage}`);
      }
      const result = epics.sendToWorker(projectDir, task, text);
      process.stdout.write(`Maestro epic: ${epics.sendReport(result, task)}`);
      if (result.status !== "delivered") process.exitCode = 1;
      break;
    }
    case "answer-check": {
      const usage = "answer-check --task <NNN-task.md> [--id <qNNN>]";
      const task = need(flags.task, usage);
      const id = typeof flags.id === "string" ? flags.id : undefined;
      const s = epics.questionStatus(projectDir, task, id);
      if (!s) {
        process.stdout.write(
          id
            ? `Maestro epic: no question ${id} recorded for "${path.basename(task)}".\n`
            : `Maestro epic: no question recorded for "${path.basename(task)}". Ask it with: question --task ${task} --file <question file>\n`
        );
        process.exitCode = 4;
        break;
      }
      if (!s.answer) {
        process.stdout.write(
          `Maestro epic: ${s.id} is WAITING for the manager's answer. Do not ask the user and do not continue past it: wait for a line starting with [manager message], then run answer-check again.\n`
        );
        process.exitCode = 3;
        break;
      }
      process.stdout.write(
        `Maestro epic: ${s.id} ANSWERED by the manager. Continue on this answer; it is never the user's approval.\n` +
          `Question: ${s.question.trim()}\nAnswer: ${s.answer.trim()}\n`
      );
      break;
    }
    case "reports": {
      const view = epics.showEpic(projectDir, need(positional[0], "reports <slug>"));
      process.stdout.write(
        view.unacknowledged.length
          ? `${view.unacknowledged.map((r) => epics.formatInboxEntryWithBody(r)).join("\n")}\n`
          : "Maestro epic: no unacknowledged reports, notes or review requests\n"
      );
      break;
    }
    case "ack": {
      const slug = need(positional[0], "ack <slug> <id>... [--by <name>]");
      const ids = positional.slice(1);
      need(ids[0], "ack <slug> <id>... [--by <name>]");
      for (const id of ids) {
        const outcome = epics.acknowledgeReport(projectDir, slug, id, preferOwn(flags.by));
        process.stdout.write(
          `Maestro epic: ${outcome === "already" ? `${id} was already acknowledged` : `acknowledged ${id}`}\n`
        );
      }
      break;
    }
    case "watch": {
      // `176`: meant to run under Monitor. One stdout line per inbox entry the manager has not yet
      // acknowledged or answered, the ones already waiting included, then one per new arrival. Reads
      // the ack/verdict state; moves and writes nothing. Ends after a bounded time so it can be re-armed.
      const usage = "watch <slug> [--for <seconds>] [--interval <seconds>]";
      const slug = need(positional[0], usage);
      const seconds = (flag, fallback, max) => {
        if (flags[flag] === undefined) return fallback;
        const n = Number(flags[flag]);
        if (!(n > 0)) fail(`--${flag} must be a positive number of seconds, not "${flags[flag]}". Usage: ${usage}`);
        return Math.min(n, max);
      };
      const forSeconds = seconds("for", epics.WATCH_DEFAULT_SECONDS, epics.WATCH_MAX_SECONDS);
      const everySeconds = seconds("interval", epics.WATCH_DEFAULT_INTERVAL_SECONDS, forSeconds);
      const seen = new Set();
      const poll = () => {
        try {
          for (const line of epics.newInboxAnnouncements(projectDir, slug, seen)) process.stdout.write(`${line}\n`);
        } catch (err) {
          fail(err.message);
        }
      };
      poll(); // an unknown epic fails here, before anything waits
      const timer = setInterval(poll, everySeconds * 1000);
      setTimeout(() => {
        clearInterval(timer);
        // `221`: the last line names how many entries still wait and how to re-arm.
        process.stdout.write(`${epics.watchEndLine(slug, epics.waitingInboxCount(projectDir, slug), forSeconds)}\n`);
        process.exit(0);
      }, forSeconds * 1000);
      break;
    }
    case "approve":
    case "approval-escalate":
    case "approval-request":
    case "approval-check": {
      // `410`: `approve --merge-turn <task> --base <sha>` gives the merge turn through this sandbox-excluded command, so
      // its hand-over can write the worker's commit approval record under ~/.config/maestro (giveMergeTurn).
      if (command === "approve" && flags["merge-turn"] !== undefined) {
        giveMergeTurn(flags["merge-turn"], true);
        break;
      }
      const extra = {
        approve: ' --decision <approved|rejected> [--note "<text>"]',
        "approval-escalate": " --reason <reason>",
        "approval-request": " [--file <review or report file>] [--unreachable]",
      };
      const usage = `${command} --task <NNN-task.md> --stop "<human review|commit|merge>" --commit <sha>${extra[command] ?? ""}`;
      const task = need(flags.task, usage);
      const stop = need(flags.stop, usage);
      const container = epics.isContainerWorker();
      // `406`: before any other answer. A stop that names none of the three is held to the same proof.
      if (container && (command === "approval-check" || command === "approval-request")) {
        const stopName = epics.normalizeStop(stop);
        if (stopName === "commit" || stopName === null) {
          // An older lib beside this script (a half-refreshed install) has no such check: refused, by name.
          if (typeof commitStopRefusal !== "function")
            fail(
              "this project's lib/maestro-session.cjs is older than maestro-epic.cjs and cannot check that Maestro's " +
                "hooks run in this Docker worker, so the commit stop is not answered. Do not run this command again. " +
                "Report this to your manager, then wait: the runtime must be refreshed from the host."
            );
          const refusal = commitStopRefusal(process.cwd());
          if (refusal) fail(refusal);
        }
      }
      const base = path.basename(task);
      const cfg = readProjectConfig();
      const epic = epics.epicOfTask(projectDir, task);
      const project = epics.projectKeyFor(projectDir);
      const root = epics.approvalsDir(os.homedir());
      // `181`, `194`: the values recorded for the worker at launch decide, not the live maestro.json.
      const routeNow = () => epics.approvalRouteForTask(projectDir, task, cfg, container);
      // `373`: the approval stop's full instructions are printed by the project-copy `stop approval` command.
      const approvalStopLine = () =>
        typeof epics.stopCommand === "function" ? `Instructions for this stop: ${epics.stopCommand("approval")}\n` : "";
      if (command === "approval-check") {
        const notApplicable = (why) => {
          process.stdout.write(`NOT-APPLICABLE: ${why}; ask the user as before.\n`);
          process.exitCode = 4;
        };
        if (!epic) {
          notApplicable("this task belongs to no epic");
          break;
        }
        const { route } = routeNow();
        const normalized = epics.normalizeStop(stop);
        const commit = normalized && (flags.commit || stopCommit(task, normalized));
        const verdict =
          normalized &&
          epics.findApproval(root, { project, epic, task, stop: normalized }, commit, {
            userOnly: route !== "manager-judges",
            noCommitBecause: commit ? undefined : epics.noStopCommitReason(projectDir, task, container),
          });
        // In `ask-here` only the user's recorded answer says anything; without one, ask as before.
        if (route === "ask-here" && !(verdict && (verdict.ok || verdict.code === "rejected"))) {
          notApplicable(
            "manager approval is off, or this is not a containerized worker, and this stop is not asked in a manager session (the setting is off, or no manager can be asked)"
          );
          break;
        }
        if (!normalized) fail(`"${stop}" is not a stop (one of ${epics.APPROVAL_STOPS.join(", ")})`);
        const words = epics.approvalGuidance(verdict, task, normalized, route);
        process.stdout.write(
          verdict.ok ? `APPROVED: ${words}\n` : `NOT APPROVED (${verdict.code}): ${words}\n${approvalStopLine()}`
        );
        process.exitCode = verdict.ok ? 0 : 2;
        break;
      }
      if (command === "approval-request") {
        const fallback = (why) => {
          process.stdout.write(`FALLBACK: ${why}. Ask the user in this session.\n${approvalStopLine()}`);
          process.exitCode = 4;
        };
        const normalized = epics.normalizeStop(stop);
        if (!normalized) fail(`"${stop}" is not a stop (one of ${epics.APPROVAL_STOPS.join(", ")})`);
        // `365`: a merge approval is never asked for over uncommitted changes docker-merge would refuse; the
        // commit stop is not checked (it is asked for with the changes still uncommitted).
        if (normalized === "merge") {
          const clean = epics.checkTaskWorktreeCommitted(gitRunner, projectDir, { task, action: "approval-request" });
          if (!clean.ok) fail(clean.message);
        }
        if (!epic) {
          fallback("this task belongs to no epic, so there is no manager to ask through");
          break;
        }
        if (flags.unreachable === true) {
          if (routeNow().route === "manager-judges") {
            // `219`: under manager_approval the user answers in this pane only for a stop the manager
            // already escalated to the user, whose answer could not be recorded.
            const commit = flags.commit || stopCommit(task, normalized);
            const escKey = { project, epic, task, stop: normalized };
            // `386`: the newest numbered escalation file only; a container whose host wrote only the legacy
            // file (an older plugin) cannot trust it, and is told so.
            const read =
              commit && typeof epics.readPendingEscalationState === "function"
                ? epics.readPendingEscalationState(root, escKey)
                : null;
            if (read && read.state === "older-host")
              fail(
                `${epics.OLDER_HOST_REASON}. Tell the manager: update the host's Maestro plugin (/plugin, then /reload-plugins), escalate this stop again, then stop this worker and relaunch it with --resume`
              );
            const pending = commit && epics.readPendingEscalation(root, escKey);
            if (!pending || !epics.sameCommit(pending.commit, commit))
              fail(
                "manager_approval covers this worker: only the manager's record settles the stop, and the manager has not escalated this stop at this commit to the user. Send the request again"
              );
            epics.markManagerUnreachable(projectDir, epic, task, true);
            fallback(
              "the manager escalated this stop to the user and the answer could not be recorded; the user answers in this pane instead"
            );
            break;
          }
          epics.markManagerUnreachable(projectDir, epic, task);
          fallback("the failed send is recorded, and the manager is treated as unreachable for this task");
          break;
        }
        // `383`: never refuses on a stale view; an unreachable entry seen there is kept, not cleared.
        const unreachable = epics.clearManagerUnreachable(projectDir, epic, task);
        const { route, manager, managerLive } = routeNow();
        if (route === "ask-here" || !manager) {
          const why =
            managerLive === false
              ? `the manager session "${manager}" is not open on this machine`
              : unreachable === "kept-stale"
                ? "this container's view of the epic state is older than the host's and still records the manager as unreachable for this task, so the user answers in this pane; a worker started again with --resume sees the current file"
                : "approvals_in_manager is off for this worker";
          fallback(manager ? why : `no manager session is recorded for "${epic}"`);
          break;
        }
        const commit = flags.commit || stopCommit(task, normalized);
        if (!commit) fail(`${epics.noStopCommitReason(projectDir, task, container)}: pass --commit <sha>`);
        const settled = epics.findApproval(root, { project, epic, task, stop: normalized }, commit, {
          userOnly: route !== "manager-judges",
        });
        if (settled.ok) {
          process.stdout.write(`APPROVED: ${epics.approvalGuidance(settled, task, normalized, route)}\n`);
          break;
        }
        // `338`: a rejection at this commit does not settle the stop, so the request is filed again. The
        // rejection is the previous round's decision: the worker may already have made its changes at this
        // commit (human review is judged before any commit), so the line says to wait, never to ask again.
        if (settled.code === "rejected")
          process.stdout.write(
            `REJECTED: the previous round's recorded decision at this commit: ${settled.reason}. ` +
              "The new request below is filed for the manager's next round. If you have not made the requested changes yet, make them now; " +
              "either way, do not run approval-request again: wait for the [manager message] line.\n"
          );
        // `338`: --file names the round's review or report file, so the manager reads that exact file.
        // Stored absolute: the manager runs in the main checkout and would resolve a relative path there.
        const evidence = typeof flags.file === "string" ? path.resolve(projectDir, flags.file) : undefined;
        if (evidence && !fs.existsSync(evidence))
          fail(`--file "${flags.file}" does not exist: pass the round's review or report file`);
        const body = epics.approvalRequestBody({
          task: base,
          stop: normalized,
          commit,
          userAnswers: route === "ask-manager",
          file: evidence,
        });
        // `201`: `ownName()` is a {name, role} record, not a string; the sender is a name. Without
        // --from, the session's own name, else the claim's; with neither, refuse naming --from.
        const sender = preferOwn(flags.from) || epics.taskClaimName(projectDir, task) || undefined;
        if (!sender)
          fail(
            `no session name is recorded for this session or on the claim of "${base}": pass --from "<session name>"`
          );
        const report = epics.writeReport(projectDir, task, body, sender);
        process.stdout.write(
          `Maestro epic: approval request ${report.id} saved (${report.file}).\n` +
            epics.approvalRequestWords(report, base, container) +
            approvalStopLine()
        );
        break;
      }
      // approve / approval-escalate write: the manager's session on the host, never a worker container.
      if (container) fail("approval records are written by the manager on the host, never from a worker container");
      const judges = epics.managerApprovalForTask(projectDir, task, cfg, true);
      const inManager = epics.approvalsInManagerForTask(projectDir, task, cfg);
      // `288`: a host-run-change escalation is the merge's own request for the user's answer; it needs neither setting.
      const hostRunAsk = command === "approval-escalate" && flags.reason === "host-run-change";
      if (!judges && !inManager && !hostRunAsk)
        fail(
          "manager_approval is not enabled for this task's worker (the value in .claude/maestro.json when the worker was launched): the user approves these stops"
        );
      if (!epic) fail(`"${base}" belongs to no epic: there is no manager to approve it`);
      // `194`: a session known by name must be this epic's manager, whatever the guard hook saw.
      const notManager = managerCallerRefusal(epic, command);
      if (notManager) fail(notManager);
      if (command === "approve" && inManager && (!judges || epics.recordedWorker(projectDir, task)?.runtime === "host"))
        fail(
          `the user answers this worker's stops (approvals_in_manager), not you: run approval-escalate --task ${base} --stop "${stop}" --commit <sha> --reason user-approval and ask the user the question it prints`
        );
      if (command === "approval-escalate") {
        const r = epics.escalateStop(root, { project, epic, task, stop, commit: flags.commit, reason: flags.reason });
        if (!r.ok) fail(r.message);
        process.stdout.write(
          `Maestro epic: escalation recorded for the user (${r.file}).\n` +
            `Ask the user with AskUserQuestion, options "Approve" and "Reject" (their reason through the free-text option), keeping this marker in the question text:\n  ${r.question}\n` +
            "The user's answer is recorded by a hook; never record it yourself.\n" +
            "Ask one stop per question call. With two marked questions in one call, each answer is recorded only when it comes back paired with its own question; one that cannot be paired is not recorded, so ask that stop again alone.\n"
        );
        break;
      }
      const decision = need(flags.decision, usage);
      if (decision !== "approved" && decision !== "rejected")
        fail(`--decision must be approved or rejected, not "${decision}"`);
      const csv = (v) =>
        typeof v === "string"
          ? v
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean)
          : [];
      const flagged = csv(flags.escalation);
      const bad = flagged.filter((r) => !epics.isEscalationReason(r));
      if (bad.length)
        fail(`unknown escalation reason: ${bad.join(", ")} (one of ${epics.ESCALATION_REASONS.join(", ")})`);
      const r = epics.approveStop(root, {
        project,
        epic,
        task,
        stop,
        commit: flags.commit,
        decision,
        note: flags.note,
        facts: {
          suite: flags.suite,
          operations: flags.op ? [flags.op] : [],
          changedPaths: csv(flags.paths),
          scopeChange: flagged.includes("scope-change"),
          decisionConflict: flagged.includes("decision-conflict"),
          securityFinding: flagged.includes("security-finding"),
          redirects: flagged.includes("second-redirect") ? 2 : 0,
        },
      });
      if (!r.ok) fail(r.message);
      process.stdout.write(
        `Maestro epic: ${decision} recorded for ${path.basename(task)} / ${r.record.stop} at ${r.record.commit}${r.record.suite === epics.AFFECTED_GREEN ? ", affected tests green, full verification left to the landing" : ""} (${r.file})\n`
      );
      // `338`: a Docker worker hears the decision as a typed line, so the manager sends nothing itself.
      process.stdout.write(
        epics.deliveryReport(
          epics.deliverToWorker(
            projectDir,
            task,
            epics.approvalDecisionMessage(path.basename(task), r.record.stop, r.record.commit, decision)
          ),
          path.basename(task)
        )
      );
      break;
    }
    case "merge-turn":
      giveMergeTurn(flags.task || positional[0], false);
      break;
    case "suite-failed": {
      // `288`: record one red suite on the task and print where it goes. It only routes: approve refuses a red suite whatever this says.
      const usage = `suite-failed --task <NNN-task.md> --kind <${epics.FAILURE_KINDS.join("|")}>`;
      if (epics.isContainerWorker())
        fail("a red suite is routed by the manager on the host, never from a worker container");
      const task = need(flags.task || positional[0], usage);
      const kind = need(flags.kind, usage);
      if (!epics.isFailureKind(kind))
        fail(`"${kind}" is not a failure kind (one of ${epics.FAILURE_KINDS.join(", ")})`);
      const slug = epics.epicSlugForTask(projectDir, task);
      if (!slug) fail(`"${path.basename(task)}" belongs to no epic: its red suite goes to the user`);
      const d = epics.recordSuiteFailure(projectDir, slug, task, kind);
      process.stdout.write(
        `Maestro epic: red suite number ${d.attempts} on ${path.basename(task)} (${kind}) goes to: ${d.route.toUpperCase()}. ${d.text}.\n` +
          "A merge with a red suite is never approved, whatever the count: approve refuses it.\n"
      );
      break;
    }
    case "post-mortem-add": {
      const usage =
        'post-mortem-add (--task <NNN-task.md> | <slug>) --description "<text>" --evidence "<text>" [--topic "<label>"] [--priority high|normal|low] [--from "<session name>"]';
      const input = {
        description: need(flags.description, usage),
        evidence: need(flags.evidence, usage),
        topic: flags.topic,
        priority: flags.priority,
        session: preferOwn(flags.from),
      };
      if (flags.task) {
        const r = epics.recordPostMortemForTask(projectDir, flags.task, input);
        if (!r)
          fail(
            `"${path.basename(flags.task)}" belongs to no epic, so there is no store to record into: nothing was recorded. Keep the problem in the task's own \`## Post-Mortem\` section (maestro-task-status.cjs post-mortem)`
          );
        process.stdout.write(`Maestro epic: post-mortem item ${r.item.id} recorded unreviewed in "${r.epic}"\n`);
        break;
      }
      const slug = need(positional[0], usage);
      const item = epics.recordPostMortemItem(projectDir, slug, input);
      process.stdout.write(
        `Maestro epic: post-mortem item ${item.id} recorded unreviewed in "${slug}" (source: manager)\n`
      );
      break;
    }
    case "post-mortem-review": {
      const slug = need(positional[0], "post-mortem-review <slug> [--json]");
      const groups = epics.reviewPostMortem(projectDir, slug);
      process.stdout.write(flags.json ? `${JSON.stringify(groups)}\n` : epics.formatPostMortemReview(slug, groups));
      break;
    }
    case "post-mortem-show": {
      const usage = "post-mortem-show <slug> <id>... [--json]";
      const slug = need(positional[0], usage);
      if (positional.length < 2) fail(`name at least one item id. Usage: ${usage}`);
      const shown = epics.showPostMortem(projectDir, slug, positional.slice(1));
      process.stdout.write(flags.json ? `${JSON.stringify(shown)}\n` : epics.formatPostMortemShow(shown));
      break;
    }
    case "post-mortem-decide": {
      const usage = 'post-mortem-decide <slug> <fix|explore|task|drop> <id>... [--note "<text>"]';
      const slug = need(positional[0], usage);
      const decision = need(positional[1], usage);
      if (!epics.isPostMortemDecision(decision)) fail(`"${decision}" is not a decision. Usage: ${usage}`);
      const done = epics.decidePostMortem(projectDir, slug, positional.slice(2), decision, flags.note);
      process.stdout.write(`Maestro epic: ${done.map((i) => i.id).join(", ")} decided: ${decision}\n`);
      break;
    }
    case "boundary": {
      const usage = "boundary <slug> start|end [--force]";
      const slug = need(positional[0], usage);
      const phase = need(positional[1], usage);
      if (phase !== "start" && phase !== "end") fail(`"${phase}" is not a boundary. Usage: ${usage}`);
      const result = epics.runEpicBoundary(projectDir, slug, phase, { force: flags.force === true });
      process.stdout.write(`${epics.formatBoundary(result)}\n`);
      if (phase === "end") process.stdout.write(gapNoticeLine());
      break;
    }
    default:
      fail(
        "unknown command. Usage:\n  create <slug>\n  list [--json]\n  link <slug> <task.md>...\n  unlink <task.md>...\n  show <slug> [--all] [--json]\n  ready <slug> [--cap <n>] [--all] [--json]\n" +
          "  set-manager <slug> <name>\n  manage-task <NNN|task.md> [<name>]\n  add-worker <slug> <name>\n  remove-worker <slug> <name>\n  close-worker <slug> <name>\n  finish-worker <slug> <name>\n  report --task <task.md> [--file <path>|-]\n" +
          "  note <to-slug> --from-epic <slug> [--from <name>] [--subject <text>] [--needs-reply] --file <path>|-\n" +
          "  open-policy <slug>\n  open-manager <slug> [--json]\n  open-always <slug>\n  channel-blocked <slug> [--from <name>] [--clear]\n" +
          "  review-request --task <task.md> --file <review file> [--from <name>]\n" +
          "  review-verdict --task <task.md> <on-track|redirect|escalate> [--note <note file>|-] [--by <name>]\n" +
          "  question --task <task.md> --file <question file> [--from <name>]\n" +
          "  answer --task <task.md> --file <answer file> [--id <qNNN>] [--by <name>]\n" +
          "  answer-check --task <task.md> [--id <qNNN>]\n  send --task <task.md> --file <message file>\n  reports <slug>\n  watch <slug> [--for <seconds>] [--interval <seconds>]\n  ack <slug> <id>...\n" +
          "  merge-turn <task.md> --base <sha> | merge-turn <task.md> --release\n  suite-failed --task <task.md> --kind <worker-broke|temporary|preexisting|weakens|security|push>\n" +
          "  approve --task <task.md> --stop <stop> --commit <sha> --decision <approved|rejected> [--note <text>]\n" +
          "  approve --merge-turn <task.md> --base <sha>\n" +
          "  approval-escalate --task <task.md> --stop <stop> --commit <sha> --reason <reason>\n" +
          "  approval-request --task <task.md> --stop <stop> [--commit <sha>] [--file <review or report file>] [--unreachable]\n" +
          "  approval-check --task <task.md> --stop <stop> [--commit <sha>]\n" +
          "  post-mortem-add (--task <task.md> | <slug>) --description <text> --evidence <text> [--topic <label>] [--priority <p>]\n" +
          "  post-mortem-review <slug> [--json]\n  post-mortem-show <slug> <id>... [--json]\n  post-mortem-decide <slug> <fix|explore|task|drop> <id>... [--note <text>]\n" +
          "  boundary <slug> start|end [--force]"
      );
  }
} catch (err) {
  fail(err.message);
}
