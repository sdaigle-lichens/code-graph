#!/usr/bin/env node
// Maestro task-status tracker. Sole writer of
// <cwd>/.claude/maestro-tasks/status.json — the committed source of truth for
// each task's state (done/ready/blocked) and dependency graph.
//
//   node maestro-task-status.cjs sync
//       Reconcile status.json with the task files on disk: add new NNN-*.md,
//       drop deleted ones, refresh blockedBy from each file's "## Blocked by"
//       section, preserve done, recompute every ready/blocked. Idempotent.
//       Run by /to-maestro-tasks after generating task files.
//
//   node maestro-task-status.cjs done [filename]
//       Mark one task done (e.g. "002-add-login.md"), then recompute the
//       cascade so dependents whose blockers are now all done flip to ready,
//       then release that task's claim if this session (or any session) still
//       holds one — a done task has nothing left for a claim to protect.
//       Run by the /maestro orchestrator after a task-file run fully succeeds.
//       With no filename, falls back to `active_task` in THIS SESSION'S own
//       session.json (`064`, set by maestro-set-session-workflow.cjs --task) so
//       the orchestrator marks exactly the task it started without re-deriving
//       the filename — and never the task a CONCURRENT session started.
//
//   node maestro-task-status.cjs plan <step>... | plan-step <step> <done|skipped|pending> | plan-show (`083`)
//       The orchestrator's success-path tracker for when TaskCreate is unavailable: the planned steps
//       (agent steps, human review, the loop-backs that reset them) and their progress live in THIS
//       session's session.json. `done` REFUSES while a recorded plan has an unfinished step, so
//       mark-task-done still runs only after every prior step, including human review.
//
//   node maestro-task-status.cjs next (`348`)
//       Settles every hand-back the log holds that no hook settled yet (interim stops included),
//       advances the plan from them, then prints the plan and ONE action line: NEXT / STOP / RUN /
//       WAIT / ASK, or `NO PLAN: ...`. The fallback when no `NEXT:` line arrived with a report.
//
//   node maestro-task-status.cjs handoff-issues (`083`)
//       Prints, then clears, the handoff problems the SubagentStop hook recorded (a missing HANDOFF
//       line, or a FAIL verdict ending HANDOFF: success) so the orchestrator routes deliberately.
//
//   node maestro-task-status.cjs claim <filename>
//       Claim a task for THIS session, so a concurrent session picking "the
//       next ready task" at the same moment can't take the same one (`066`).
//       An exclusive file create under .claude/maestro-tasks/claims/ — success
//       or "already claimed by an active session", never an error either way.
//       A claim belonging to a session that has gone idle (no live
//       maestro_sessions/<id>/log.jsonl) or away (its directory deleted by a
//       clean SessionEnd) is reaped automatically before the attempt, so a
//       crashed session's claim never blocks a fresh one.
//
//       A successful claim also records the task as this session's `active_task` (`147`), which sets
//       its channel scope to `task-<NNN>`; if that changes the scope, the scope it left has its
//       undelivered lane files retired (never a scope another live session owns).
//
//       The claim records the claiming session's NAME beside its id (`084`), because cross-session
//       messages are addressed by name. Since `113` the CLI fills it in from the name the
//       session-name hook stored (`maestro-<id8>`, or the user's custom title); `--name <session
//       name>` is only the fallback when none is stored. A claim with neither works and shows as
//       unnamed. `maestro-epic.cjs show` lists each running task with that name.
//
//   node maestro-task-status.cjs release [filename]
//       Release THIS session's own claim on a task. Never removes a claim held
//       by a DIFFERENT session, live or dead — that check is the whole point.
//       With no filename, falls back to `active_task` the same way `done` does.
//
//   node maestro-task-status.cjs worktree <filename> [--session <id>]
//       Run right after a successful `claim` (`074`). `426`: every run works in its own worktree: create a
//       sibling git worktree (<parent>/<repo>-task-NNN) on branch task-NNN for this session and
//       redirect this session's per-session state into it (a worktree.json pointer in the main
//       checkout's session directory). A lone run stays in the main checkout, with one line saying why,
//       only when the project is no git repository, has no commit, has origin/HEAD unset and no remote,
//       sits below the git top level, or the task file has no number; an epic task (`184`) or a
//       containerized worker is refused there instead, and with another live session it is refused (no
//       number: the user is asked). A session keeps its bound worktree only for the same task; other work
//       gets a new worktree and the first stays as it is. A session started inside a worktree is refused
//       for other work (open a new session). `--session <id>` (printed by `excluded`) names the asking
//       session when the environment has none; refused when malformed, different from the environment's,
//       or without a session folder. A sandbox-blocked `git worktree add` prints the `!` command, then
//       this command again, which adopts the worktree. After a new or adopted worktree, one NOTE line says
//       when the main checkout has uncommitted tracked changes or another branch (nothing is moved). The
//       queue (status.json, claims/) stays in the main checkout either way. A worktree path or branch
//       that already exists is reported, never reused or overwritten. Never merges, pushes or removes.
//       `186`: in a containerized worker an EMPTY directory at the path (the launcher's mount point) is
//       not "already exists": the worktree is created in it, without recording an upstream.
//       `188`: a task's own existing worktree (git lists the path on branch task-NNN) is ADOPTED by this
//       session when no live session holds it (a live session's worktree pointer names the path, or a live
//       session claims the task), so a stopped worker started again as a new session continues on the same
//       branch. A worktree held by a live session is never adopted: it is reported as before, naming the holder.
//       `426`: adoption also copies the excluded nested .claude folders and the .worktreeinclude files.
//
//       `135`: both `worktree` and `freeform-check` then check the worktree for installed dependencies
//       (a package.json with no node_modules). When missing they print a STOP notice with the exact
//       install command (package manager from the lockfile; unknown/ambiguous gets guidance, never a
//       guessed command). It is the user's `!` command, except (`311`) with GUARDRAILS_PNPM_STORE set,
//       a pnpm-only lockfile and no Docker worker: then the agent runs the one sandboxed pnpm command
//       the notice prints, once, and on a non-zero exit relays the `!` command instead. Re-run the same
//       command to confirm. `done` refuses while the session's worktree still lacks them, and
//       `worker-worktree` prints the same notice for the manager, naming its write-scope precondition.
//       This script never installs or links anything itself.
//   node maestro-task-status.cjs worker-worktree <filename>   (`204`)
//       The epic manager's step BEFORE starting a host worker: create (or confirm) the task's worktree and
//       branch task-NNN exactly as `worktree` would, binding no session, and write the worktree's commit
//       grant (claude-tools "Task worktree commits") into ITS OWN gitignored .claude/settings.local.json:
//       sandbox.filesystem.allowWrite = the worktree's git directory, the shared objects folder, the
//       branch ref and its .lock, the branch reflog (not packed-refs: it holds every branch); denyWrite =
//       the worktree's config.worktree, gitdir and commondir. `218`: those ref grants work on macOS only
//       (bubblewrap cannot bind the not-yet-existing .lock, and `293`: git cannot rename its lock over
//       the bound ref), so the grant also writes
//       sandbox.excludedCommands = `node <installed plugin>/scripts/maestro-advance-branch.cjs --task NNN
//       --worktree <worktree>` (absolute; only when no folder the worker can write holds that file), with
//       denyWrite on the worktree's .git and .claude/scripts and permissions.deny Edit on .claude/scripts. The file is first SEEDED from the main
//       checkout's .claude/settings.local.json (absent keys copied, existing keys and list entries kept,
//       so the worker keeps the channel Edit rule); main's file is only read.
//       `291`: the grant is not a boundary. Claude Code also opens the whole shared .git to the session and
//       merges main's local settings into it, so a host worker is not isolated from the main checkout.
//       `309`: the user settings files are read with the `user-settings` rule below; when the sandbox
//       hides any of them no helper is written, and the output names both remedies (the
//       `--user-settings` opt-in of maestro-sandbox-allow.cjs, or this command run on the host with `!`).
//       `265`: before that grant, the git-ignored paths the main checkout's .worktreeinclude lists (a per-user guardrail hook, its rules
//       file) are copied in too (subset: gitignore syntax read by git; a tracked or missing path is skipped;
//       nothing is overwritten; settings.local.json is merged) and the output names each copied and skipped
//       path. `worktree` and `freeform-check` apply the same copy to their own new worktree. Refuses, creating
//       nothing, when the task file is not committed on the branch the worktree would start from, unless
//       git ignores it (`244`, an ignored-mode install): then the file, and the ignored .claude scripts,
//       skills and settings the worker's session needs, are copied into the worktree with a notice. A
//       sandbox-blocked `git worktree add` prints the `!` command and names this command to run again.
//       The worker's session then starts with the worktree as its working folder; its `worktree` run
//       adopts it (no second worktree). Any command run from such a session first leaves the
//       worktree.json pointer in the main checkout's session directory (`bindStartedInWorktree`).
//   node maestro-task-status.cjs freeform-check [--session <id>]
//       The same decision for a freeform /maestro run (no task file) (`098`, `103`, `426`): the session gets
//       its own worktree <parent>/<repo>-freeform-<short session id> on branch freeform-<short session id>,
//       created (or adopted) exactly like a task worktree, with the same fallback. Writes nothing to claims/ or
//       status.json, so a freeform worktree never shows up as a task.
//
//   node maestro-task-status.cjs mark-merged <filename|NNN>   (`146`)
//       Clear a done task's `unmerged` flag after the user merged its branch by hand, and recompute the
//       cascade. `done` sets `unmerged: true` when the task ran in a worktree, and inside an epic a
//       dependent stays blocked until the blocker is merged (this command, or `merge` below, which
//       clears it itself). Refuses a task that is not done. Merging is never done by this command.
//       `192`: it records the landing result `merged`, with the commit the task landed as only when
//       that can be told (the branch tip, if it is on the default branch). A task whose
//       result is pr-opened is refused until the PR's head is reachable from the LOCAL default branch;
//       `--merged-as <sha>` names the commit it landed as instead (a squash or rebase merge), and that
//       commit must be reachable from the local default branch.
//       `284`: with `landing.worktree_teardown` set, this command, `merge` and `maestro-epic.cjs
//       finish-worker` run it in the project root before they remove a clean task worktree (10 minutes at
//       most; `{path}` is the worktree, with MAESTRO_WORKTREE_PATH, MAESTRO_TASK_BRANCH and MAESTRO_TASK_FILE
//       set). A failure is a note with the command to rerun; the removal goes on. It is read from the default
//       branch (for `merge`, as it was before the merge), never from the task branch. In a worker container
//       it is not run: the worktree stays and the host commands are printed.
//
//   node maestro-task-status.cjs excluded <id>   (`289`)
//       Prints the exact command of a sandbox exclusion (render, worktree, worker-worktree, freeform-check,
//       docker-merge, agent-forks-update, report-reconcile, approve, approval-escalate, approval-check, finish-worker, worker-image, worker-prune, install) or of `merge`
//       (the host merge, never excluded): the installed plugin's copy of the script, pinned with
//       `--project <main>`. Append the arguments. A line starting `! ` is for the user to run on the host.
//       `426`: `worktree <task>` and `freeform-check` also append `--session <this session's id>`: the line is complete.
//       `324`: in a Docker worker (MAESTRO_WORKER_RUNTIME=docker), `worktree` and `freeform-check` print the
//       main checkout's own .claude/scripts copy instead, pinned the same way and never with `! `: the worker
//       runs it itself.
//   node maestro-task-status.cjs --project <main> <command> ...   (`289`)
//       The pinned form every exclusion uses: git hooks, fsmonitor, filters and merge drivers off, GIT_* dropped,
//       and the checkout is main or the session's registered worktree. `docker-merge <task>` is `merge` for a
//       Docker worker's task only (it refuses a host task and never runs the worktree teardown). `330`: `merge-plan`
//       names it as a Docker worker's merge step, and `merge` for a Docker worker's task refuses inside the sandbox.
//   node maestro-task-status.cjs user-settings   (`309`)
//       Prints `{ sandboxed, files: [{ file, state }], hidden }` for the user settings files (settings.json
//       and settings.local.json under ~/.claude and CLAUDE_CONFIG_DIR). `state` is `read`, `absent` or
//       `hidden`: inside the sandbox a missing file is `absent` only when the main checkout's local settings
//       list it in sandbox.filesystem.allowRead (maestro-sandbox-allow.cjs's `--user-settings` opt-in),
//       otherwise `hidden`. `worker-worktree` applies the same rule and grants no advance-branch helper
//       while any file is hidden. Reads only.
//
//   node maestro-task-status.cjs pr-plan   (`193`)
//       Prints `PR-READY skill=<pr skill> base=<default branch> args=base: <branch>` for
//       `land-the-task-with-pr`, or `PR-STOPPED (missing-base|missing-skill): ...` (exit 1) naming what is
//       missing. Reads only; the default branch is `origin/HEAD`, never guessed.
//   node maestro-task-status.cjs land-result <filename|NNN> pr-opened <url> --head <sha> [--commit-record]   (`192`, `193`)
//       `--commit-record` also commits the tracker on the local default branch (one pathspec-limited chore commit, not pushed).
//       Record that a done task's work is in an open pull request. The task stays unmerged and every
//       task blocked by it waits (in an epic or not) until `mark-merged`. Refused for a task already
//       recorded as merged.
//
//   node maestro-task-status.cjs rebase <filename|NNN|freeform-<id>>   (`192`)
//       Rebase the task branch onto the default branch (origin/HEAD) in the checkout that holds it.
//       A conflict confined to the `landing.regenerate` paths of .claude/maestro.json is resolved by
//       running the configured command, and the rebase continues; any other conflict leaves the rebase
//       stopped and lists the files. Refused in a containerized worker.
//       `209`: before it starts it works out which files the rebase would rewrite in the worktree and
//       checks this session can write each one (fs.accessSync W_OK on the file and its directory, which
//       the macOS sandbox answers EPERM for .claude/scripts/**). If one cannot be written it changes
//       nothing and prints the `!` command for the user. A rebase that then fails for a reason other than
//       a conflict is aborted and the worktree put back; "Nothing was rebased" is said only over a
//       worktree verified unchanged.
//       `402`: a branch that already contains the default branch is up to date: exit 0, no git rebase,
//       nothing changed. Any uncommitted tracked change other than a never-commit path (the tracker and
//       the task's own file included) refuses before git runs and before anything is set aside, naming
//       every file and the next step (commit them once the user approves, then run `rebase` again).
//       After a failure in a checkout that had tracked changes before, no discard command is printed.
//
//       The landing result (`status.json` → `landing`: merged, pr-opened or refused) is written only by
//       `merge`, `land-result` and `mark-merged`.
//
//   node maestro-task-status.cjs merge <filename|NNN|freeform-<id>> [--accept-ignored]
//       FINISH a worktree task (`076`) — ONLY ever run because the user explicitly asked for it. Merges
//       branch task-NNN into the main checkout's current branch (`git merge --no-ff`), then removes the
//       worktree and deletes the branch. Refuses, changing nothing, when the task is not `done`, the
//       worktree has uncommitted changes, the branch has no worktree, the main checkout is mid-merge or
//       on a detached HEAD, or the merge would overwrite local changes. `163`: it also refuses while
//       ignored paths exist ONLY in the worktree (the commit does not carry them and the removal would
//       delete them), listing them with the exits (commit with `git add -f`, delete, or waive with
//       `--accept-ignored`); `done` prints the same list but does not refuse. On a CONFLICT it aborts the
//       merge (main goes back to how it was), keeps the worktree and branch, and lists the conflicting
//       files — and, when ALL of them are generated plugin libs or their .claude/scripts/lib mirrors
//       (`082`), names the mechanical resolution: rebuild the libs, copy each over its mirror.
//       Never pushes. No pull-request mode: the branch is an ordinary local branch the user
//       can `git push` themselves (see .claude/skills/task-queue, "Finishing a worktree task").
//       `170`: FIRST it refuses unless the main checkout is on the DEFAULT branch (what origin/HEAD
//       points at, and only that: unset origin/HEAD refuses with `git remote set-head`, never main) with no tracked changes outside .claude/maestro-tasks/, .claude/epics/ and .claude/managed-tasks/
//       (untracked files are only noted). A task branch with NO worktree (committed on task-NNN in the
//       main checkout, then switched back) merges the same way, minus the worktree checks and removal.
//       `189`: `merge` and `switch-back` run on the HOST only. In a containerized worker both refuse
//       before running any git command and print the exact host command. A containerized `worktree`
//       starts the branch from the commit the launcher read on the host (MAESTRO_WORKER_BASE).
//       After the merge it runs the project's verify command (`verify_command` in .claude/maestro.json,
//       else package.json `verify`, else `test`, through the lockfile's package manager) and prints
//       VERIFY PASSED, VERIFY FAILED (exit N; the command exits 1, the merge stays) or VERIFY NOT
//       CONFIGURED (the merged result is unverified).
//       `298`: a host worker's merge skips that run, printing VERIFY SKIPPED and the recorded commit, only
//       when `tested` recorded a green run and the merged code equals that commit's outside bookkeeping
//       (the paths `288` ignores). No record, a red one, a task in no epic, any other difference: it runs.
//       `192`: tracked changes matching `landing.auto_commit_paths` do not refuse: once every other
//       check passes (and after waiting, at most `lock_timeout_seconds`, for `lock_files` to go) they
//       are committed as one separate chore commit, taken back if the merge then does not happen. A
//       conflict confined to `landing.regenerate` paths is regenerated and the merge completes. Every
//       merge records `merged` or `refused` on the task.
//       Local changes matching `landing.never_commit_paths` are never committed and never block
//       `merge`, `switch-back` or `rebase`. Only a file git cannot work over is moved (saved under
//       maestro-held/ in the common git directory, then put back and the copy removed; the local copy
//       wins). A file git does not need moved is not rewritten by landing, except to undo what a
//       regenerate command did to it. When the checkout is left for a later step that can reset files
//       (a stopped rebase, a switch stopped partway, a merge that could not be aborted or was
//       sandbox-blocked), moved files are NOT put back: the saved folder stays and is named.
//       Untracked and ignored files a regenerate command (or git) overwrites are put back when it
//       fails; otherwise their earlier copies are saved in the git directory and named. `unchanged` is
//       said only about what was read: node_modules, nested repositories and large files are not.
//       `209`: the main checkout's leftover BOOKKEEPING is committed first, in one separate commit
//       (`chore: bookkeeping before merging task-NNN`), taken back if the merge then does not happen.
//       Bookkeeping is exactly: the task tracker status.json, everything under .claude/epics/,
//       everything under .claude/managed-tasks/ and everything under scribe-output/ (modified, staged or untracked); no question is asked. Any other
//       dirty file still refuses, naming it.
//       `173`: a task committed on its branch in the main checkout counts as done when the BRANCH's
//       tracker says so, and the task tracker (status.json) is merged by Maestro itself, task by task,
//       when both the main checkout and the branch changed it (a local change, or a conflict), so
//       landing such a task needs no manual step. Any OTHER locally modified file the merge would
//       overwrite makes it refuse first, naming each file, whether it matches the branch's copy, and
//       the restore/stash command that resolves it; nothing is restored, stashed or discarded for you.
//
//   node maestro-task-status.cjs switch-back   (`170`)
//       Return the main checkout to the default branch. Refuses, changing nothing, mid-merge/rebase or
//       with tracked changes. Checks first that every path the switch rewrites is writable; when one is
//       not (the sandbox), or `git switch` fails, it prints the exact
//       `! git -C <root> switch --no-overwrite-ignore <default>`
//       for the user and never leaves the checkout half-switched without saying how to finish it.
//
// All cascade/status logic lives in lib/maestro-tasks.cjs so the app and the
// orchestrator share one implementation. Claims are derived state, never
// written into status.json — see claimsDir()/claimTask()/releaseTask() below,
// kept in sync with apps/maestro/src/core/claims.ts. Self-contained:
// maestro-install.js copies this file and the lib into the project's
// .claude/scripts/.

const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");
// `289`: bound at call time, so a pinned run's git folder pinning (`applyExcludedRun`) covers these calls too.
const execFileSync = (...a) => childProcess.execFileSync(...a);
const spawnSync = (...a) => childProcess.spawnSync(...a);
const {
  sync,
  markDone,
  markMerged,
  tasksDir,
  mainCheckoutRoot,
  statusPath,
  writeStatus,
  readStatus,
  recordLanding,
  appendPostMortem,
  stampSharedFiles,
  assertFreshStatus,
} = require("./lib/maestro-tasks.cjs");
const {
  resolveSessionPaths,
  sessionPathsFor,
  readWorktreePointer,
  worktreeBranchFor,
  worktreePathFor,
  brokenRegistrations,
  formatBrokenRegistration,
  freeformBranchFor,
  freeformWorktreePathFor,
  isFreeformBranch,
  SESSION_WORKTREE_NAME,
  CLAIM_IDLE_CAP_MS,
  HEARTBEAT_STALE_MS,
  SESSION_HEARTBEAT_NAME,
  isSessionEnded,
  storedName,
  missingDependenciesNotice,
  pendingResumeDeliveries,
  fallbackDeliveries,
  dropResolvedMissingPayloads,
  channelFileMtime,
  isChannelScope,
  recordActiveTask,
  ignoredOnlyInWorktree,
  formatIgnoredNotice,
  provisionExcludedDirs,
  formatExcludedProvision,
  isIgnoredFile,
  provisionIgnoredTask,
  formatIgnoredTaskProvision,
  provisionWorktreeInclude,
  formatWorktreeInclude,
  linkOnTheWay,
  plantedLinkAt,
  isLinkRefusal,
  writeFileNoFollow,
  copyFileNoFollow,
  readFileNoFollow,
  copyStateTreeNoFollow,
  mkdirNoFollow,
  removeNoFollow,
  unlinkNoFollow,
  readDirNoFollow,
  readSessionStrict,
  isSessionStateUnreadable,
  updateSessionState,
  writeSessionChange,
  withSessionStateLock,
  SESSION_STATE_LOCK_NAME,
  ensureIgnoredFolderNoFollow,
  withLinkAdvice,
  WorktreeLinkRefusal,
  settleInterimStops,
  interimSettleEntry,
  appendSessionLog,
  landedHandback,
  agentRunStartedAt,
  runProfile,
  readLogLines,
  readGlobalHandoff,
  defaultBranch,
  originHeadUnsetMessage,
  currentBranch,
  dirtyTrackedPaths,
  checkTargetCheckout,
  unwritablePaths,
  pathsChangedBetween,
  switchCommandFor,
  resolveVerifyCommand,
  formatVerifyResult,
  gitTopLevel,
  trackerRelPath,
  compareWithBranch,
  overwrittenByMerge,
  parseOverwriteError,
  formatOverwriteRefusal,
  parseTracker,
  mergeTaskTrackers,
  trackerMarksDone,
  projectPrefixFor,
  readLandingSettings,
  isAutoCommitPath,
  waitForLocks,
  commitAutoPaths,
  undoAutoCommit,
  AUTO_COMMIT_SUBJECT,
  conflictedPaths,
  regenerateConflicts,
  runProjectCommand,
  tearDownWorktree,
  trustedTeardownCommand,
  teardownConfigRef,
  teardownRunFiles,
  afterFailedRemoval,
  undoRegeneration,
  snapshotCheckout,
  checkoutDifferences,
  snapshotUserFiles,
  restoreUserFiles,
  saveUserFiles,
  changedUserFiles,
  overwrittenByGitSince,
  isNeverCommitPath,
  setAsidePaths,
  stagedPaths,
  removedUncheckedDirs,
  resolveCommit,
  isCommitId,
  isPullRequestUrl,
  reachableFromDefault,
  worktreeHolders,
  adoptionVerdict,
  isBookkeepingPath,
  bookkeepingChanges,
  bookkeepingSubject,
  isToleratedWorktreeStatusLine,
  checkRebaseWritable,
  snapshotForRebase,
  restoreAfterFailedRebase,
  rebaseAlreadyContains,
  uncommittedTrackedPaths,
  uncommittedRefusal,
  rawRebaseCommand,
  restoreCommand,
  planMerge,
  formatMergePlan,
  mergeStashName,
  commitLandingRecord,
  landingRecordLine,
  landingRecordSubject,
  summarizeVerifyOutput,
  refusedHandbackIds,
  planOf,
  buildPlan,
  rerecordPlan,
  highestLaneRound,
  givenRound,
  setPlanStep,
  isPlanStepStatus,
  unfinishedSteps,
  isMarkTaskDoneLabel,
  renderPlan,
  judgeReport,
  runStartAt,
  settleHandback,
  nextAction,
  runKey,
  channelScopeOf,
  resolveSessionId,
  isValidSessionId,
  SESSION_ID_ENV,
  orphanGapReports,
  gapReportNotice,
  dropGapReports,
} = require("./lib/maestro-session.cjs");

// `289`: every sandbox exclusion runs this script from the protected plugin copy as
// `--project <main> <command> ...`. A pinned run first drops GIT_* and turns git hooks, fsmonitor, filters,
// merge and diff drivers off for every git it starts, and acts on main (or the registered worktree its session
// is in), never on a checkout found from the cwd alone. Every git it then starts gets GIT_DIR and GIT_WORK_TREE
// of the verified checkout it acts from, so git never searches for a `.git` (a planted one in a subfolder is
// never read). Without `--project` nothing changes.
const pinnedRun = require("./lib/maestro-skill-availability.cjs").applyExcludedRun(process, childProcess);
const { SCRATCH_OBJECTS } = require("./lib/maestro-skill-availability.cjs");
if (pinnedRun.refused !== undefined) {
  process.stderr.write(`maestro-task-status: refused: ${pinnedRun.refused}\n`);
  process.exit(1);
}
// `289`: `docker-merge` is the excluded form of `merge`, for a Docker worker's task only: it refuses a host
// worker's task and never runs the project's worktree teardown (it keeps the worktree and prints the host
// commands). The host merge runs `verify_command` and `landing.regenerate`, so it is never excluded: the user
// runs it with `!`.
const dockerMergeForm = process.argv[2] === "docker-merge";
if (dockerMergeForm) {
  if (!pinnedRun.pinned) {
    process.stderr.write("maestro-task-status: refused: docker-merge runs only as the pinned sandbox exclusion\n");
    process.exit(1);
  }
  process.argv[2] = "merge";
}
// `388`: `docker-merge <task> --set-aside <path>...`: every word after the flag is a path `merge-plan` set aside. The
// one exempt command stashes them, merges and restores them, so no sandboxed git step runs between (a sandboxed
// `git stash push` can leave the `.git/config.lock` placeholder behind, `381`). Only the docker form takes it.
const setAsideAt = dockerMergeForm ? process.argv.indexOf("--set-aside", 3) : -1;
const setAsideArgs = setAsideAt === -1 ? null : process.argv.slice(setAsideAt + 1);
if (setAsideAt !== -1) process.argv.splice(setAsideAt);

// `074`: the QUEUE root is always the main checkout — even if this runs with a worktree as its
// project dir — so claims and session pointers resolve the same for every session.
const projectDir = pinnedRun.pinned
  ? pinnedRun.main
  : mainCheckoutRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());

// `426`: `worktree <task> --session <id>` and `freeform-check --session <id>` carry the id of the session asking
// (`excluded` prints it into the line), so a `!` line the user runs, whose environment has no session id, still
// acts for that session. Used only when the environment has none. Refused, changing nothing, when malformed, when
// it differs from the environment's, or when no session folder has it (main's, or the one in the registered
// worktree this runs from). Applied before `bindStartedInWorktree`, so every session lookup sees it.
const sessionArgRefusal = applySessionArg();
if (sessionArgRefusal) {
  process.stderr.write(`maestro-task-status: refused: ${sessionArgRefusal}. Nothing was changed.\n`);
  process.exit(1);
}
const [command, arg] = process.argv.slice(2);

function applySessionArg() {
  const sub = process.argv[2];
  if (sub !== "worktree" && sub !== "freeform-check") return null;
  const at = process.argv.indexOf("--session", 3);
  if (at === -1) return null;
  const id = process.argv[at + 1];
  process.argv.splice(at, 2);
  if (!isValidSessionId(id)) return "--session needs a session id (1 to 128 letters, digits, - or _)";
  const fromEnv = resolveSessionId();
  if (fromEnv) return fromEnv === id ? null : `--session ${id} is not this session (${fromEnv})`;
  if (!hasSessionFolder(id))
    return `no session folder for ${id} in ${path.join(projectDir, ".claude", "maestro_sessions")} or in the registered worktree this runs from`;
  process.env[SESSION_ID_ENV] = id;
  return null;
}

function hasSessionFolder(id) {
  const isDir = (p) => {
    try {
      return fs.lstatSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (isDir(path.join(projectDir, ".claude", "maestro_sessions", id))) return true;
  const here = registeredWorktreeHere();
  return Boolean(here && isDir(path.join(here, ".claude", "maestro_sessions", id)));
}

// `426`: the registered linked worktree (not git's main worktree) that holds CLAUDE_PROJECT_DIR (else the cwd), as a
// real path, or null (main, or no worktree git lists). A pinned run already settled it.
function registeredWorktreeHere() {
  if (pinnedRun.pinned) return pinnedRun.checkout !== pinnedRun.main ? pinnedRun.checkout : null;
  let here;
  try {
    here = fs.realpathSync(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  } catch {
    return null;
  }
  const listed = gitTry(projectDir, ["worktree", "list", "--porcelain"]);
  if (!listed.ok) return null;
  // git lists its main worktree first: that, never projectDir, is main. A project in a sub-folder of
  // the repository sits inside main's top level, which is no linked worktree.
  let main = null;
  let hit = null;
  for (const line of listed.out.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const root = realPathOr(line.slice("worktree ".length));
    if (main === null) {
      main = root;
      continue;
    }
    if (root === main || !(here === root || here.startsWith(root + path.sep))) continue;
    if (!hit || root.length > hit.length) hit = root;
  }
  return hit;
}

// `084`: `claim <filename> --name <session name>` records the session's name so a manager can
// message the session running a task. `113`: the name the session-name hook stored in session.json
// (`maestro-<id8>`, or the user's custom title) is recorded in preference, so `--name` is only a
// fallback for a session with no stored name. Neither means an unnamed claim, which still works.
function flagValue(flag) {
  const args = process.argv.slice(2);
  const i = args.indexOf(flag);
  return i !== -1 && typeof args[i + 1] === "string" && args[i + 1].trim() ? args[i + 1].trim() : null;
}

// Fall back to the task recorded by maestro-set-session-workflow.cjs (--task) so
// the orchestrator can run `done`/`release` with no argument and act on exactly
// the task it started — no re-deriving the filename from the prompt.
function activeTaskFromSession() {
  try {
    // `064`: this session's own state, resolved from the environment (this CLI has no stdin). No
    // session id ⇒ null ⇒ the same "needs a filename" answer an absent `active_task` already gave.
    const sess = resolveSessionPaths(path.join(projectDir, ".claude"));
    if (!sess) return null;
    // `451`: a file that is there but does not parse is never read as "no active task": it stops the command.
    const session = readSessionStrict(sess.state);
    if (session && typeof session.active_task === "string") return session.active_task;
  } catch (err) {
    if (isSessionStateUnreadable(err)) throw err;
    // fall through: a session that was stopped and resumed has had its state directory removed
    // by SessionEnd, but the task's claim file (keyed by the same session id) survives it.
  }
  return claimedTaskFromOwnSession();
}

// The one task whose claim this session holds, or null when it holds none or several (guessing
// between two would mark the wrong one done).
function claimedTaskFromOwnSession() {
  try {
    const sess = resolveSessionPaths(path.join(projectDir, ".claude"));
    if (!sess) return null;
    const mine = fs
      .readdirSync(claimsDir())
      .filter((f) => f.endsWith(".json"))
      .filter((f) => {
        const claim = readClaimFile(path.join(claimsDir(), f));
        return claim && claim.session_id === sess.id;
      })
      .map((f) => f.slice(0, -".json".length));
    return mine.length === 1 ? mine[0] : null;
  } catch {
    return null;
  }
}

// This CLI's own session id (`064`) — resolved from the environment, since it has no stdin.
function ownSessionId() {
  const sess = resolveSessionPaths(path.join(projectDir, ".claude"));
  return sess ? sess.id : null;
}

// ── claims (`066`) ──────────────────────────────────────────────────────────
// <projectDir>/.claude/maestro-tasks/claims/<filename>.json holding
// { session_id, claimed_at, project_root }. Kept in sync with
// apps/maestro/src/core/claims.ts — see that file for the full design notes.

function claimsDir() {
  return path.join(tasksDir(projectDir), "claims");
}

function ensureClaimsDir() {
  const dir = claimsDir();
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, "*\n");
  return dir;
}

function claimPathFor(filename) {
  return path.join(claimsDir(), `${path.basename(filename)}.json`);
}

function readClaimFile(filePath) {
  try {
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (data && typeof data.session_id === "string" && typeof data.claimed_at === "string") return data;
    return null;
  } catch {
    return null;
  }
}

// Live iff the claiming session's directory still exists AND (`141`): when it holds a `heartbeat`
// file, that file's mtime is within HEARTBEAT_STALE_MS (a present-but-stale heartbeat is dead even
// with a fresh log); otherwise its log.jsonl was modified within CLAIM_IDLE_CAP_MS. A missing
// directory, or (`443`) one a final SessionEnd marked ended, is dead immediately. Same rule as isSessionLive
// in claims.ts.
function isSessionLive(sessionId, now) {
  const paths = sessionPathsFor(path.join(projectDir, ".claude"), sessionId);
  if (!paths || !fs.existsSync(paths.dir)) return false;
  if (isSessionEnded(paths.dir)) return false;
  let heartbeat = null;
  try {
    heartbeat = fs.statSync(path.join(paths.dir, SESSION_HEARTBEAT_NAME));
  } catch {
    // No heartbeat file: a runtime predating it — fall back to the log rule below.
  }
  if (heartbeat) return now - heartbeat.mtimeMs <= HEARTBEAT_STALE_MS;
  try {
    const stat = fs.statSync(paths.log);
    return now - stat.mtimeMs <= CLAIM_IDLE_CAP_MS;
  } catch {
    return false;
  }
}

// Claim `filename` for `sessionId`. Reaps a dead claim on this file first, then attempts an
// exclusive ("wx") create. Returns { outcome: "claimed" } or
// { outcome: "already-claimed", claim: { sessionId, claimedAt } } — EEXIST is never an error.
function claimTask(filename, sessionId, now, sessionName) {
  const base = path.basename(filename);
  ensureClaimsDir();
  const filePath = claimPathFor(base);

  const existing = readClaimFile(filePath);
  if (existing) {
    if (isSessionLive(existing.session_id, now)) {
      return {
        outcome: "already-claimed",
        claim: { sessionId: existing.session_id, claimedAt: existing.claimed_at, sessionName: existing.session_name },
      };
    }
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // Fall through — the "wx" create below surfaces EEXIST if this truly failed.
    }
  }

  const payload = { session_id: sessionId, claimed_at: new Date(now).toISOString(), project_root: projectDir };
  if (sessionName) payload.session_name = sessionName; // `084`
  try {
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { flag: "wx" });
    return { outcome: "claimed" };
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    const winner = readClaimFile(filePath);
    if (!winner) return { outcome: "claimed" }; // winner released/reaped between our EEXIST and this read
    return {
      outcome: "already-claimed",
      claim: { sessionId: winner.session_id, claimedAt: winner.claimed_at, sessionName: winner.session_name },
    };
  }
}

// Release `filename`'s claim, but ONLY when `sessionId` currently holds it. Never deletes a
// foreign session's claim, live or dead. Returns "released" | "no-claim" | "not-owner".
function releaseTask(filename, sessionId) {
  const filePath = claimPathFor(filename);
  const claim = readClaimFile(filePath);
  if (!claim) return "no-claim";
  if (claim.session_id !== sessionId) return "not-owner";
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Best-effort.
  }
  return "released";
}

// Unconditional delete, whoever holds it — used by `done`, which already knows the task is
// finished and any claim on it has nothing left to protect.
function deleteClaimIfAny(filename) {
  try {
    fs.rmSync(claimPathFor(filename), { force: true });
  } catch {
    // Nothing to clean up, or nothing worth failing `done` over.
  }
}

// ── worktree isolation (`074`) ──────────────────────────────────────────────

// Another session, different from `sessionId`, holds a claim and is live. Returns that claim or null.
function liveForeignClaim(sessionId, now) {
  let files;
  try {
    files = fs.readdirSync(claimsDir()).filter((f) => f.endsWith(".json"));
  } catch {
    // No claims/ yet (nothing claimed): a freeform session can still be live.
    return liveFreeformSession(sessionId, now);
  }
  for (const f of files) {
    const claim = readClaimFile(path.join(claimsDir(), f));
    if (claim && claim.session_id !== sessionId && isSessionLive(claim.session_id, now)) {
      return { file: f.slice(0, -".json".length), sessionId: claim.session_id };
    }
  }
  return liveFreeformSession(sessionId, now);
}

// `098`: a freeform /maestro run claims nothing, so its presence is its own session.json: a recorded
// `workflow` and no `active_task` (a task session records `active_task` in the same call and is
// found through its claim instead). It reads live by the same rule as a claim — a final SessionEnd marks
// the kept session directory ended (`443`), and an idle log ages it out — and it writes nothing to claims/ or
// status.json, so it can never show up as a task. Returns { file: null, sessionId } or null.
function liveFreeformSession(sessionId, now) {
  const claudeDir = path.join(projectDir, ".claude");
  let ids;
  try {
    ids = fs.readdirSync(path.join(claudeDir, "maestro_sessions"));
  } catch {
    return null;
  }
  for (const id of ids) {
    if (id === sessionId) continue;
    const paths = sessionPathsFor(claudeDir, id);
    if (!paths || !isSessionLive(id, now)) continue;
    try {
      const state = JSON.parse(fs.readFileSync(paths.state, "utf8"));
      if (state && typeof state.workflow === "string" && !state.active_task) return { file: null, sessionId: id };
    } catch {
      // No readable state: not a session that recorded a workflow.
    }
  }
  return null;
}

// `184`: why a containerized worker needs its own worktree (the manager and the user share the main
// checkout), or null on a host.
function containerWorkerReason() {
  try {
    const { isContainerWorker } = require("./lib/maestro-epic.cjs");
    if (isContainerWorker()) return "this is a containerized worker, which never edits the shared main checkout";
  } catch {
    // no epic lib: not a container install
  }
  return null;
}

// `189`: how `sub` gets run on the HOST. `289`: never a `!` line on the project's own copy of this script
// (a writable file the user would run unsandboxed), and a container cannot know the host's plugin path: it
// names the host-side print, which the host session runs (it only prints) to get the exact `!` line on the
// installed plugin's copy, pinned to the main checkout.
function hostCommand(sub, arg) {
  const waived = sub === "merge" && process.argv.includes("--accept-ignored") ? " --accept-ignored" : "";
  const args = `${arg ? shellQuote(arg) : ""}${waived}`.trim();
  return `\`node .claude/scripts/maestro-task-status.cjs excluded ${sub}${args ? ` ${args}` : ""}\` (run in the host's main checkout ${shellQuote(projectDir)}; it prints the exact \`!\` line to run)`;
}

// `189`: `merge` and `switch-back` read and write the main checkout's git state, which a worker
// container can see stale (and could damage). They refuse here, before any git command.
function refuseInContainer(sub, arg) {
  // `192`: a containerized worker skips the rebase; the host merge integrates, regenerating
  // conflicted generated files the same way.
  // `288`, `297`: a container never rebases. It brings the default branch in only during its merge turn
  // (the manager hands it the SHA with merge-turn), by merging that commit, then runs `tested`. The host
  // merge never integrates for a container.
  if (sub === "rebase") {
    process.stdout.write(
      "Maestro tasks: rebase REFUSED — this is a containerized worker, which does not use this command. " +
        "Nothing was run or changed. Skip this step: a container never rebases. In its merge turn, when the manager hands you the host's default-branch SHA (merge-turn), run the commit stop's approval check for your branch's current commit and request the commit approval only when it fails (the turn usually records it), merge that SHA with exactly git -C <your worktree> merge <sha>, run tested <task> --base <sha>, then ask for the merge approval. " +
        "Without a merge turn, do not bring the default branch in.\n"
    );
    return 1;
  }
  const next =
    sub === "merge"
      ? "Once the merge is approved, ask the epic manager (or the user) to run this on the host, and report the VERIFY line it prints:"
      : "A containerized worker works in its own worktree and never switches the main checkout. If it needs switching, ask the epic manager (or the user) to run this on the host:";
  process.stdout.write(
    `Maestro tasks: ${sub} REFUSED — this is a containerized worker, whose view of the main checkout's git state can be stale; ${sub} runs on the host. ` +
      `Nothing was run or changed.\n${next}\n  ${hostCommand(sub, arg)}\n`
  );
  return 1;
}

// `184`: why a task of an epic needs its own worktree, or null when its status.json entry has no epic.
function epicTaskReason(filename) {
  try {
    const map = JSON.parse(fs.readFileSync(path.join(tasksDir(projectDir), "status.json"), "utf8")) || {};
    const epic = map[filename] && map[filename].epic;
    if (typeof epic === "string" && epic.trim())
      return `"${filename}" belongs to epic ${epic}, whose manager and the user share the main checkout`;
  } catch {
    // no queue: not an epic task
  }
  return null;
}

// `freeform-check`: the worktree decision for a run with no task file (`098`, `103`). There is no task
// number to name a worktree after, so the name comes from the session id (freeform-<short id>). `426`: the
// same rule as a task session: every run gets its own worktree, unless `noWorktreeReason` keeps a lone one in
// the main checkout. A session already bound to a task's worktree gets a new one; that worktree stays as it is.
function freeformCheck(sessionId) {
  const existing = readWorktreePointer(path.join(projectDir, ".claude"), sessionId);
  if (existing && existing.freeform) {
    process.stdout.write(
      `Maestro tasks: this session already works in worktree ${existing.path} (branch ${existing.branch}) — keep using it\n` +
        existingWorktreeNotice(existing.path)
    );
    return;
  }
  const subject = "this freeform run";
  const branch = freeformBranchFor(sessionId);
  const wtPath = freeformWorktreePathFor(projectDir, sessionId);
  if (refusedInsideOtherWorktree(wtPath, subject)) return;
  const foreign = liveForeignClaim(sessionId, Date.now());
  // `184`: a containerized worker never stays in the main checkout.
  const forced = containerWorkerReason();
  const why = foreign ? `another session (${foreign.sessionId}) is active` : forced || EVERY_RUN;
  const fallback = noWorktreeReason();
  if (fallback || !branch || !wtPath) {
    noWorktreeOutcome({
      subject,
      reason: fallback || "this session id has no usable characters to name a worktree",
      foreign,
      forced,
      why,
      askUser: !fallback,
    });
    return;
  }
  provisionWorktree({
    sessionId,
    why,
    branch,
    wtPath,
    subject,
    pointerTask: branch,
    freeform: true,
    previous: existing,
  });
}

const EVERY_RUN = "every Maestro run works in its own worktree";
const NO_DEFAULT_REASON = "origin/HEAD is unset and the repository has no remote";

// `426`: why no worktree can be made for this project at all, or null. A lone run then stays in the main
// checkout; with another live session, an epic task or a container worker it is refused.
function noWorktreeReason() {
  const top = gitTry(projectDir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.out) return "the project is not a git repository";
  if (realPathOr(top.out) !== realPathOr(projectDir))
    return `the project sits below the git top level (${top.out}), where Maestro makes no worktree`;
  if (!gitTry(projectDir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok)
    return "the repository has no commit yet";
  if (!defaultBranch(gitTry, projectDir) && !gitTry(projectDir, ["remote"]).out) return NO_DEFAULT_REASON;
  return null;
}

// `426`: the answer when `reason` means no worktree: a lone run stays in the main checkout (one line); an
// epic task or container worker is refused; with another live session, `askUser` keeps the question of a
// task with no number, else it is refused.
function noWorktreeOutcome({ subject, reason, foreign, forced, why, askUser }) {
  let text;
  // `182`: refused for an unset origin/HEAD, the refusal keeps naming the commands that fix it.
  if ((forced || foreign) && reason === NO_DEFAULT_REASON)
    text = `worktree for ${subject} REFUSED — ${originHeadUnsetMessage(projectDir)}. Nothing was created. Tell the user; do not start the work in the main checkout.`;
  else if (forced)
    text = `worktree for ${subject} REFUSED — ${forced}, but ${reason}. Nothing was created. Tell the user; do not start the work in the main checkout.`;
  else if (foreign && askUser)
    text = `${reason} — tell the user ${why} and work in the main checkout only if they agree`;
  else if (foreign)
    text = `worktree for ${subject} REFUSED — ${why}, but ${reason}. Nothing was created. Tell the user; do not start the work in the main checkout while another session is active.`;
  else text = `${subject} works in the main checkout: ${reason}, so no worktree can be made.`;
  process.stdout.write(`Maestro tasks: ${text}\n`);
}

// `426`: a session started inside a worktree keeps it for that work only; other work needs a new session.
function refusedInsideOtherWorktree(wtPath, subject) {
  const here = registeredWorktreeHere();
  if (!here || (wtPath && realPathOr(wtPath) === here)) return false;
  process.stdout.write(
    `Maestro tasks: worktree for ${subject} REFUSED — this session was started inside the worktree ${here}, which holds other work. ` +
      `Nothing was changed. Tell the user to open a new session in the main checkout (${projectDir}) for ${subject}.\n`
  );
  return true;
}

// `189`: the default branch's commit on the host at launch, passed by the worker launcher; "" without it.
function containerBaseCommit() {
  try {
    const { WORKER_BASE_ENV } = require("./lib/maestro-epic.cjs");
    return String((WORKER_BASE_ENV && process.env[WORKER_BASE_ENV]) || "").trim();
  } catch {
    return "";
  }
}

function git(cwd, args) {
  // `244`: a file listing can pass the 1 MiB default.
  const maxBuffer = 64 * 1024 * 1024;
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function branchExists(branch) {
  try {
    git(projectDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

// A real directory with nothing in it; a file or a symlink at the path is not one.
function isEmptyDirectory(dir) {
  try {
    return fs.lstatSync(dir).isDirectory() && fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

// `429`: the text of a link refusal met while copying a session's state. `readDir` is the folder the state is read
// from: a link at it, below it or on the way to it was not read through; any other link (a folder or file written on
// the other side, main's `.gitignore` or pointer) was not written through. With `advice`, the text ends by telling
// the caller to run the command again once the link is removed.
function linkRefusalText(err, readDir, advice = true) {
  const link = err.link;
  const read = link === readDir || link.startsWith(readDir + path.sep) || readDir.startsWith(link + path.sep);
  const verb = read ? "read" : "written";
  if (!advice)
    return `${err.link} is ${err.what || "a symlink"}, so nothing was ${verb} through it; a worker may have planted it: remove ${err.link} (it is not Maestro's)`;
  try {
    return withLinkAdvice(() => {
      throw err;
    }, verb);
  } catch (refusal) {
    return refusal.message;
  }
}

// `429`: the entries a state copy left out, never read (`copyStateTreeNoFollow`), as one line.
function leftOutText(skipped) {
  return skipped.map((s) => `${s.path} (${s.what})`).join(", ");
}

// `429`: a JSON object read no-follow from `file` below `root`; {} when absent or not a readable object. A link
// refusal is thrown.
function readStateNoFollow(root, file) {
  try {
    const parsed = JSON.parse(readFileNoFollow(root, file) ?? "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    if (isLinkRefusal(err)) throw err;
    return {};
  }
}

// Create the worktree for `filename` when needed and move this session's state into it. Prints one
// plain result for the orchestrator; never throws for an expected condition.
function setupWorktree(filename, sessionId) {
  reportBrokenRegistrations(); // `281`
  const claudeDir = path.join(projectDir, ".claude");
  const existing = readWorktreePointer(claudeDir, sessionId);
  // `426`: a session keeps its bound worktree only for the same task.
  if (existing && !existing.freeform && existing.task === filename) {
    // `294`: with the instructions, since a session started in its worktree is bound by its claim and
    // reads them nowhere else.
    process.stdout.write(
      `Maestro tasks: this session already works in worktree ${existing.path} (branch ${existing.branch}) — keep using it\n` +
        worktreeInstructions() +
        existingWorktreeNotice(existing.path)
    );
    return;
  }
  const subject = `"${filename}"`;
  const branch = worktreeBranchFor(filename);
  const wtPath = worktreePathFor(projectDir, filename);
  if (refusedInsideOtherWorktree(wtPath, subject)) return;
  const foreign = liveForeignClaim(sessionId, Date.now());
  // `184`: an epic task and any containerized worker never stay in the main checkout, which the manager and
  // the user share.
  const forced = containerWorkerReason() || epicTaskReason(filename);
  const why = foreign ? `another live session (${foreign.sessionId}) is active` : forced || EVERY_RUN;
  const fallback = noWorktreeReason();
  if (fallback || !branch || !wtPath) {
    noWorktreeOutcome({
      subject,
      reason: fallback || `"${filename}" has no task number, so no worktree can be named for it`,
      foreign,
      forced,
      why,
      askUser: !fallback,
    });
    return;
  }
  provisionWorktree({
    sessionId,
    why,
    branch,
    wtPath,
    subject,
    pointerTask: filename,
    freeform: false,
    previous: existing,
  });
}

// `204`: `worker-worktree <filename>` — the manager makes (or confirms) a host worker's task worktree
// BEFORE starting the worker's session. No session is bound: the worker's own orchestrator adopts it.
function setupWorkerWorktree(filename) {
  reportBrokenRegistrations(); // `281`
  const branch = worktreeBranchFor(filename);
  const wtPath = worktreePathFor(projectDir, filename);
  if (!branch || !wtPath) {
    process.stdout.write(
      `Maestro tasks: "${filename}" has no task number, so no worktree can be named for it — it cannot be launched as a host worker\n`
    );
    return;
  }
  provisionWorktree({
    sessionId: null,
    why: "a host epic worker starts inside its task worktree",
    branch,
    wtPath,
    subject: `"${filename}"`,
    pointerTask: filename,
    freeform: false,
    prepare: true,
  });
}

// Create `wtPath` on `branch` and move this session's state into it. Shared by a task session
// (`worktree`) and a freeform run (`freeform-check`, `103`): same git commands, same pointer, same
// refusals. `subject` is how the messages name the work.
function provisionWorktree({ sessionId, why, branch, wtPath, subject, pointerTask, freeform, prepare, previous }) {
  const claudeDir = path.join(projectDir, ".claude");
  // `204`: `prepare` is the manager making a host worker's worktree BEFORE the worker's session exists:
  // no session is bound, a worktree that is already registered on the branch is simply confirmed.
  if (prepare && fs.existsSync(wtPath) && branchExists(branch) && isRegisteredWorktree(wtPath, branch)) {
    finishPrepare({ branch, wtPath, subject, created: false, claudeDir, taskFile: pointerTask });
    return;
  }
  // `186`: in a worker container the launcher's bind mount already made the path, as an empty
  // directory; `git worktree add` accepts that. Anything else at the path still refuses.
  const inContainer = containerWorkerReason() !== null;
  const pathTaken = fs.existsSync(wtPath) && !(inContainer && isEmptyDirectory(wtPath));
  const branchTaken = branchExists(branch);
  // `188`: a task's own worktree that a previous session left behind (a stopped containerized worker
  // started again as a new session) is taken over when no live session holds it. `426`: a freeform run's too
  // (its branch and path come from its own session id), and one made by `worker-worktree` or by the user's
  // `git worktree add` after a sandbox block.
  let heldNotice = "";
  if (pathTaken && branchTaken && sessionId) {
    const holders = worktreeHolders(claudeDir, wtPath, pointerTask, sessionId, (id) => isSessionLive(id, Date.now()));
    const verdict = adoptionVerdict({ registered: isRegisteredWorktree(wtPath, branch), holders });
    if (verdict.adopt) {
      copyProjectConfig(claudeDir, wtPath); // `204`: an adopted worktree may have no maestro.json of its own
      const provisioned = provisionAdopted(wtPath);
      const bound = bindSessionToWorktree({ sessionId, branch, wtPath, pointerTask, freeform, previous });
      if (bound.refused) return notBoundOutcome({ subject, wtPath, branch, bound });
      const whose = verdict.replaces.length
        ? `already has its own worktree from an earlier session that is no longer live (${verdict.replaces.join(", ")})`
        : "already has its registered worktree, which no session holds";
      process.stdout.write(
        `Maestro tasks: ${why}, and ${subject} ${whose}, so this session ADOPTED it.\n` +
          `  worktree: ${wtPath}\n  branch:   ${branch} (continue from the commits already on it; nothing was reset or recreated)\n` +
          leftAsItIs(previous) +
          leftOutNotice(bound) +
          worktreeInstructions() +
          provisioned +
          mainCheckoutWorkNotice()
      );
      const adoptedNotice = missingDependenciesNotice(wtPath);
      if (adoptedNotice) process.stdout.write(adoptedNotice);
      return;
    }
    if (verdict.reason === "held")
      heldNotice =
        ` It is held by a live session (${verdict.heldBy.join(", ")}), so it was NOT adopted: if that session is a stopped worker, ` +
        "wait a minute for its heartbeat to lapse and run `worktree` again.";
  }
  if (pathTaken || branchTaken) {
    const what = [pathTaken ? `path ${wtPath}` : null, branchTaken ? `branch ${branch}` : null]
      .filter(Boolean)
      .join(" and ");
    process.stdout.write(
      `Maestro tasks: ${why}, so ${subject} should run in its own worktree, but ${what} already exists. ` +
        `It was NOT reused or overwritten.${heldNotice} Tell the user, and ask them to merge/remove the old worktree or branch ${freeform ? "" : "(or choose another task) "}before continuing. Do not start the work in the main checkout.\n`
    );
    return;
  }

  // `182`: the branch starts from the default branch (what origin/HEAD points at), never from
  // whatever the main checkout has checked out, and never from a guessed main. Unset: refuse.
  const def = defaultBranch(gitTry, projectDir);
  if (!def) {
    process.stdout.write(
      `Maestro tasks: worktree for ${subject} REFUSED — ${originHeadUnsetMessage(projectDir)}. Nothing was created. Tell the user; do not start the work in the main checkout.\n`
    );
    return;
  }
  // `189`: a container's view of the default branch can be stale, so there the branch starts from the
  // commit the launcher read on the host.
  const hostBase = inContainer ? containerBaseCommit() : "";
  if (hostBase && !gitTry(projectDir, ["rev-parse", "--verify", "--quiet", `${hostBase}^{commit}`]).ok) {
    process.stdout.write(
      `Maestro tasks: worktree for ${subject} REFUSED — the launcher's base commit ${hostBase} (${def} on the host) cannot be read in this container. Nothing was created. Tell the user; relaunching the worker reads it again.\n`
    );
    return;
  }
  // `196`: no local task branch (checked above) but a remote-tracking ref for it means the work was
  // pushed from another machine: start from that, on a new local branch at that commit. Only the ref
  // as last fetched is read; nothing here touches the network.
  const remoteRef = `origin/${branch}`;
  const pushed =
    !freeform &&
    !hostBase &&
    gitTry(projectDir, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remoteRef}^{commit}`]).ok;
  const fetchCmd = `! git -C ${shellQuote(projectDir)} fetch origin ${branch}`;
  const startPoint = pushed ? remoteRef : hostBase || (branchExists(def) ? def : `origin/${def}`);
  // `204`: the worker's session starts in the worktree, so the task file must already be committed on
  // the branch the worktree starts from; otherwise `/maestro <task file>` finds nothing there. `244`:
  // a file git ignores can never be committed, so `finishPrepare` copies it in instead.
  if (prepare) {
    const rel = taskRelFor(pointerTask);
    const topLevel = gitTopLevel(gitTry, projectDir);
    const inRepo = topLevel ? path.relative(topLevel, path.join(projectDir, rel)).split(path.sep).join("/") : rel;
    const onStart = gitTry(projectDir, ["cat-file", "-e", `${startPoint}:${inRepo}`]).ok;
    if (!onStart && !fs.existsSync(path.join(projectDir, rel))) {
      process.stdout.write(
        `Maestro tasks: worker worktree for ${subject} REFUSED — ${rel} does not exist in ${projectDir}, and it is not committed on ${startPoint}. ` +
          "Nothing was created. Check the task file's name.\n"
      );
      return;
    }
    if (!onStart && !isIgnoredFile(gitTry, projectDir, rel)) {
      process.stdout.write(
        `Maestro tasks: worker worktree for ${subject} REFUSED — ${rel} is not committed on ${startPoint}, so a worktree started from it would not contain the task file. ` +
          `Nothing was created. Git does not ignore the file, so it is not copied. Commit the task file on ${def} first, then run this again.\n`
      );
      return;
    }
  }
  let startedFrom = pushed
    ? `started from ${remoteRef}, the work pushed from another machine, on a new local ${branch} at that commit. ` +
      `That is the remote-tracking ref as last fetched; if more was pushed since, ask the user to run \`${fetchCmd}\` and then \`git -C ${shellQuote(wtPath)} merge --ff-only ${remoteRef}\``
    : hostBase
      ? `started from ${hostBase.slice(0, 12)}, ${def} on the host when this worker was launched; later commits to ${def} are integrated by the host merge`
      : `started from ${def}, the default branch from origin/HEAD` +
        (inContainer
          ? "; WARNING: the launcher passed no base commit, so this container's view of it may be stale"
          : "");
  if (!pushed && !freeform && !hostBase)
    startedFrom +=
      `. No ${remoteRef} is known here and nothing was fetched. If this task's work was committed and pushed from another machine, ` +
      `do not start on it: ask the user to run \`${fetchCmd}\` first, remove this worktree and branch, and run \`worktree\` again`;

  try {
    // `186`: a worker container mounts .git/config read-only, so no upstream may be recorded there.
    const tracking = inContainer ? ["--no-track"] : [];
    // `388`: only recording an upstream writes .git/config here: on the host, from a remote-tracking start point
    // (or always, with branch.autoSetupMerge always or inherit). A container never records one.
    const autoSetup = (gitTry(projectDir, ["config", "--get", "branch.autoSetupMerge"]).out || "true").trim();
    const recordsUpstream =
      !inContainer &&
      autoSetup !== "false" &&
      (autoSetup === "always" || autoSetup === "inherit" || startPoint.startsWith("origin/"));
    if (recordsUpstream) configLockGate("worktree", `creating branch ${branch} with its upstream ${startPoint}`);
    git(projectDir, ["worktree", "add", ...tracking, "-b", branch, wtPath, startPoint]);
  } catch (err) {
    const detail = String(err.stderr || err.message || "")
      .trim()
      .split("\n")
      .pop();
    // `204`: `worktree add -b` may have created the branch before it failed on the worktree's
    // metadata. The branch did not exist when this call began (that case returned above), so a
    // leftover one is ours: remove it unless it is checked out in a registered worktree, so "nothing
    // was changed" is true and the printed fallback (`-b`) can run. A branch that existed before is
    // never reached here, so it is never deleted.
    const leftover = gitTry(projectDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (leftover.ok) {
      const listed = gitTry(projectDir, ["worktree", "list", "--porcelain"]);
      const registered = listed.ok && listed.out.split("\n").some((l) => l === `branch refs/heads/${branch}`);
      if (!registered) gitTry(projectDir, ["branch", "-D", branch]);
    }
    // `196`: a git step the sandbox blocks goes to the user as the exact command, never retried.
    if (
      /Operation not permitted|Permission denied|Read-only file system/i.test(String(err.stderr || err.message || ""))
    ) {
      const tracking = inContainer ? " --no-track" : "";
      process.stdout.write(
        `Maestro tasks: worktree creation SANDBOX-BLOCKED — git could not write the worktree's metadata (${detail}). ` +
          `Do NOT retry it from this session. Ask the user to run:\n` +
          `  ! git -C ${shellQuote(projectDir)} worktree add${tracking} -b ${shellQuote(branch)} ${shellQuote(wtPath)} ${shellQuote(startPoint)}\n` +
          (prepare
            ? `Nothing else was changed. Once it ran, run \`${prepareRerunCommand(pointerTask)}\` again, exactly as printed and alone in the call: it finds the worktree, writes its commit grant and prints the folder to launch the worker from. Launch the worker only after that.\n`
            : `Nothing else was changed. Once it ran, run \`${worktreeRerunCommand(sessionId, freeform, pointerTask)}\` again, exactly as printed and alone in the call (a printed \`! \` line is the user's to run): it adopts that worktree and binds this session to it. Do not work in it before that.\n`)
      );
      return;
    }
    process.stdout.write(
      `Maestro tasks: could not create worktree ${wtPath} on branch ${branch} (${detail}). Tell the user; do not start the work in the main checkout.\n`
    );
    return;
  }

  // `310`: in `worker-worktree` this runs in finishPrepare, where a symlink on the way is refused.
  if (!prepare) copyProjectConfig(claudeDir, wtPath);

  // `310`: a prepare runs every git call inside the worktree through the git folder the main checkout
  // names, with hooks and fsmonitor off. Unresolvable: nothing is provisioned, finishPrepare refuses.
  const admin = prepare ? worktreeAdminFor(wtPath) : null;
  const provisionGit = admin && admin.adminDir ? worktreeGitRunner(wtPath, admin) : gitTry;

  // `163`: git-excluded nested .claude directories (apps/web/.claude) do not exist in a new
  // worktree. Copy them (never link: a `dir/` ignore rule does not match a symlink); a copy that
  // would show up as untracked is removed again by the helper and reported, so nothing is left over.
  // `310`: on a prepare its writes and removals refuse a symlink like every other prepare write.
  let excludedNotice = "";
  let excludedRefused = [];
  if (!prepare || (admin && admin.adminDir)) {
    try {
      const excluded = provisionExcludedDirs(provisionGit, projectDir, wtPath);
      excludedRefused = excluded.refused || [];
      excludedNotice = formatExcludedProvision(excluded);
    } catch {
      // best effort: a worktree without these directories is still usable
    }
  }

  // `265`: the main checkout's .worktreeinclude (git-ignored files such as a per-user guardrail hook).
  // In `worker-worktree` this runs in finishPrepare, before the commit grant is written.
  let includeNotice = "";
  if (!prepare) {
    try {
      includeNotice = formatWorktreeInclude(provisionWorktreeInclude(gitTry, projectDir, wtPath));
    } catch {
      // best effort
    }
  }

  if (prepare) {
    const prepared = { branch, wtPath, subject, claudeDir, startedFrom, excludedNotice, excludedRefused };
    finishPrepare({ ...prepared, created: true, taskFile: pointerTask });
    return;
  }

  const bound = bindSessionToWorktree({ sessionId, branch, wtPath, pointerTask, freeform, previous });
  if (bound.refused) return notBoundOutcome({ subject, wtPath, branch, bound });

  process.stdout.write(
    (why === EVERY_RUN
      ? `Maestro tasks: ${subject} works in its own worktree (${EVERY_RUN}).\n`
      : `Maestro tasks: ${why}, so ${subject} runs in its own worktree.\n`) +
      `  worktree: ${wtPath}\n  branch:   ${branch} (${startedFrom})\n` +
      leftAsItIs(previous) +
      leftOutNotice(bound) +
      worktreeInstructions()
  );
  if (excludedNotice) process.stdout.write(excludedNotice);
  if (includeNotice) process.stdout.write(includeNotice);
  process.stdout.write(mainCheckoutWorkNotice());
  // `135`: a fresh checkout has no installed dependencies; stop with the install command (`311`: the
  // user's `!` command, or the sandboxed pnpm command under the guardrails opt-in).
  const notice = missingDependenciesNotice(wtPath);
  if (notice) process.stdout.write(notice);
}

// `426`: the line saying this session's earlier worktree (another task, or another run) was not touched.
function leftAsItIs(previous) {
  return previous ? `  this session's earlier worktree ${previous.path} (${previous.task}) was left as it is.\n` : "";
}

// `426`: what a new worktree gets, for an adopted one: the excluded nested .claude folders and the
// .worktreeinclude files, never overwriting and refusing a symlink, every git call through the git folder the
// main checkout names (`310`). Returns the notices; nothing when its git folders cannot be confirmed.
function provisionAdopted(wtPath) {
  const admin = worktreeAdminFor(wtPath);
  if (!admin || !admin.adminDir) return "";
  const wtGit = worktreeGitRunner(wtPath, admin);
  let out = "";
  try {
    out += formatExcludedProvision(provisionExcludedDirs(wtGit, projectDir, wtPath));
  } catch {
    // best effort, as for a new worktree
  }
  try {
    out += formatWorktreeInclude(provisionWorktreeInclude(wtGit, projectDir, wtPath));
  } catch {
    // best effort
  }
  return out;
}

// `426`: the command that adopts the worktree the user made after a sandbox block, as `excluded` prints it.
function worktreeRerunCommand(sessionId, freeform, taskFile) {
  const session = `--session ${shellQuote(sessionId)}`;
  return freeform
    ? protectedCommand("freeform-check", session)
    : protectedCommand("worktree", `${shellQuote(path.basename(taskFile))} ${session}`);
}

// `426`: one line when the main checkout holds work the new worktree lacks: uncommitted tracked changes outside
// Maestro's state, or a branch other than the default. Nothing is moved. Empty in a container.
function mainCheckoutWorkNotice() {
  if (containerWorkerReason()) return "";
  const dirty = (dirtyTrackedPaths(gitTry, projectDir) || []).filter(
    (rel) => !/(?:^|\/)\.claude\/channels\//.test(rel)
  );
  const branch = currentBranch(gitTry, projectDir);
  const def = defaultBranch(gitTry, projectDir);
  const what = [];
  if (dirty.length)
    what.push(
      `has uncommitted changes (${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? `, ${dirty.length - 5} more` : ""})`
    );
  if (def && branch !== def)
    what.push(branch ? `is on branch ${branch}, not ${def}` : `is on a detached HEAD, not ${def}`);
  if (!what.length) return "";
  return (
    `NOTE: the main checkout (${projectDir}) ${what.join(" and ")}: that work is not in the worktree. ` +
    "Ask the user before continuing only if this request depends on it. Nothing was moved.\n"
  );
}

// The committed project-local install travels with the checkout; maestro.json may be untracked. A
// worktree without its own copy (`204`) would leave a session started in it with no project to find.
//
// `310`: never written through a symlink at the copy or at a folder above it (`worker-worktree` runs
// outside the sandbox). Returns the refused link, or null. Anything already at the path is kept.
function copyProjectConfig(claudeDir, wtPath) {
  const mainCfg = path.join(claudeDir, "maestro.json");
  const wtCfg = path.join(wtPath, ".claude", "maestro.json");
  // `310`: the link checks come first, so a link planted at the copy path is refused even when main has
  // no maestro.json to copy.
  const link = linkOnTheWay(wtPath, path.dirname(wtCfg));
  if (link) return link;
  try {
    fs.lstatSync(wtCfg);
    // Present: never overwritten, never written through. A link main does not have there was planted:
    // refused, so prepare reports NOT ready and names it.
    return plantedLinkAt(wtCfg, mainCfg, path.dirname(claudeDir), wtPath) ? wtCfg : null;
  } catch {
    // absent: copied below
  }
  if (!fs.existsSync(mainCfg)) return null;
  try {
    copyFileNoFollow(wtPath, mainCfg, wtCfg);
  } catch (err) {
    if (isLinkRefusal(err)) return err.link;
    throw err;
  }
  return null;
}

// `289`: the exact command for a sandbox exclusion (or the host merge), from the protected plugin copy and
// pinned to the main checkout, with `args` appended. `! `-prefixed when the user must run it on the host (the
// exclusion is not applied, or it is the host merge). With no protected copy: this project's copy, with `!`.
function protectedCommand(id, args = "") {
  const tail = args ? ` ${args}` : "";
  try {
    return require("./lib/maestro-skill-availability.cjs").protectedCommandFor(projectDir, id, args);
  } catch {
    return `! CLAUDE_PROJECT_DIR=${shellQuote(projectDir)} node ${shellQuote(__filename)} ${id}${tail}`;
  }
}

// `289`: the host-only ids (`merge`, `rebase`, `switch-back`), which the user may run with `!`: printed from the
// protected copy like an exclusion, never from this writable file.
const HOST_ONLY_SET = new Set(["merge", "rebase", "switch-back"]);
function hostStep(id, args = "") {
  return protectedCommand(id, args).replace(/^! /, "");
}

// `330`: a Docker worker's merge step: the pinned `docker-merge` exclusion with `args`. `exempt` when the exclusion is
// in effect (no `! `), so the manager runs it in its own session; else the command the user runs with `!`.
function dockerMergeStep(args) {
  const text = protectedCommand("docker-merge", args);
  const exempt = !text.startsWith("! ");
  return { command: exempt ? text : text.slice(2), exempt };
}

// `310`: the command `ready` prints for a host worker's prepare step. `289`: the printed exclusion, so the
// re-run matches it (`! ` when it must run on the host).
function prepareRerunCommand(taskFile) {
  return protectedCommand("worker-worktree", shellQuote(path.basename(taskFile)));
}

// `310`: the worktree's git folder and the shared one, read from the MAIN checkout the way the
// advance-branch helper (`218`) reads them: the admin folder is the one under <common>/worktrees whose
// `gitdir` back-pointer names <worktree>/.git. The worktree's own `.git` file is only compared with it,
// never followed, and no git command runs inside the worktree to find it. A `.git` naming anything else
// (a worker re-pointed it) refuses with `{ why }`. Otherwise `{ adminDir, common }`.
function worktreeAdminFor(wtPath) {
  const isDirNoLink = (p) => {
    try {
      return fs.lstatSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  if (!isDirNoLink(wtPath)) return { why: `${wtPath} is not a plain folder (missing, or a symlink)` };
  const commonOut = gitTry(projectDir, ["rev-parse", "--git-common-dir"]);
  if (!commonOut.ok || !commonOut.out) return { why: `git could not name the git folder of ${projectDir}` };
  const common = realPathOr(path.resolve(projectDir, commonOut.out));
  const worktrees = path.join(common, "worktrees");
  if (!isDirNoLink(worktrees)) return { why: `${common} has no linked worktrees` };
  // A path as written, with only its folder resolved: a `.git` symlink is never followed into a match.
  const asWritten = (p) => path.join(realPathOr(path.dirname(p)), path.basename(p));
  const own = asWritten(path.join(wtPath, ".git"));
  const readPointer = (dir, name) => {
    try {
      return asWritten(path.resolve(dir, fs.readFileSync(path.join(dir, name), "utf8").trim()));
    } catch {
      return null;
    }
  };
  let names = [];
  try {
    names = fs.readdirSync(worktrees);
  } catch {
    names = [];
  }
  const matches = names
    .map((n) => path.join(worktrees, n))
    .filter((d) => isDirNoLink(d) && readPointer(d, "gitdir") === own && readPointer(d, "commondir") !== null);
  if (matches.length !== 1) return { why: `no single admin folder under ${worktrees} points back at ${own}` };
  const adminDir = matches[0];
  if (realPathOr(readPointer(adminDir, "commondir")) !== common)
    return { why: `${adminDir} does not belong to ${common}` };
  let named = null;
  try {
    if (!fs.lstatSync(own).isFile()) throw new Error("not a regular file");
    const m = /^gitdir: (.+)$/m.exec(fs.readFileSync(own, "utf8"));
    if (m) named = realPathOr(path.resolve(wtPath, m[1].trim()));
  } catch {
    named = null;
  }
  if (named !== realPathOr(adminDir))
    return {
      why: `${own} does not name ${adminDir} (it was re-pointed or replaced); restore it with \`git worktree repair\` from the main checkout`,
    };
  return { adminDir, common };
}

// `310`: the git runner of the prepare path. Inside the worktree every call names the git folder
// `worktreeAdminFor` resolved and the work tree explicitly, with hooks and fsmonitor off and no
// GIT_DIR-style variable inherited, so nothing the worktree's config names runs. Any other folder (the
// main checkout) gets the plain runner. It never installs anything.
const WORKTREE_LOCATION_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"];
function worktreeGitRunner(wtPath, admin) {
  const env = { ...process.env };
  for (const k of WORKTREE_LOCATION_ENV) delete env[k];
  const inWorktree = (args) => {
    try {
      const out = execFileSync(
        "git",
        [
          `--git-dir=${admin.adminDir}`,
          `--work-tree=${wtPath}`,
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "core.fsmonitor=false",
          ...args,
        ],
        { cwd: wtPath, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }
      ).trim();
      return { ok: true, out };
    } catch (err) {
      return { ok: false, out: String(err.stdout || "").trim(), err: String(err.stderr || err.message || "").trim() };
    }
  };
  return (cwd, args) => (path.resolve(cwd) === path.resolve(wtPath) ? inWorktree(args) : gitTry(cwd, args));
}

// A task file's path below the project, as the worker's launch command names it.
function taskRelFor(filename) {
  return path.posix.join(".claude", "maestro-tasks", path.basename(filename));
}

// `204`: the sandbox grant for a task worktree (claude-tools "Task worktree commits"), as the
// `sandbox.filesystem` lists a session started INSIDE the worktree loads from its own
// .claude/settings.local.json. Exactly the paths a commit on the task branch writes, and nothing wider:
// the worktree's git directory, the shared objects folder, the branch ref (and its lock), the branch's
// reflog. packed-refs is NOT granted: it holds every branch's refs. The worktree's own config.worktree, gitdir and commondir stay
// denied so a sandboxed commit cannot repoint the worktree. `null` when git cannot name the folders.
//
// `218`: on Linux (bubblewrap) the ref, lock and reflog grants cannot work: bwrap binds only paths that
// exist when the sandbox starts, and git creates refs/heads/<branch>.lock in refs/heads/ itself (checked
// on a Linux host: every commit on the branch failed with "Unable to create .../task-NNN.lock: Read-only
// file system"). `293`: where Claude Code also makes the whole common .git writable, the lock is created
// but the ref is its own bind mount, so git cannot rename the lock over it (EBUSY) and the commit fails
// with "couldn't set 'refs/heads/task-NNN'" (live probe, 291 round 3). Both layouts need the same
// fallback. The ref grants are kept because macOS Seatbelt matches paths that do not exist yet, so there
// a plain commit works. For Linux `writeWorktreeGrant` adds the sandbox-excluded `advance-branch` helper
// (see `advanceHelperFor`). The `.git` and `.claude/scripts` denies are defence in depth: the helper
// never runs from the worktree and never follows `.git`, and the worktree's hooks run from its scripts.
//
// `310`: `admin` is `worktreeAdminFor`'s answer, read from the main checkout; no git command runs in the
// worktree and its `.git` file is never followed.
function worktreeGrantFor(wtPath, branch, admin) {
  const gitDir = admin && admin.adminDir;
  const common = admin && admin.common;
  if (!gitDir || !common) return null;
  return {
    allowWrite: [
      gitDir,
      path.join(common, "objects"),
      path.join(common, "refs", "heads", branch),
      path.join(common, "refs", "heads", `${branch}.lock`),
      path.join(common, "logs", "refs", "heads", branch),
    ],
    denyWrite: [
      path.join(gitDir, "config.worktree"),
      path.join(gitDir, "gitdir"),
      path.join(gitDir, "commondir"),
      // Git never writes it in normal use (only `worktree repair`/`move`).
      path.join(realPathOr(wtPath), ".git"),
      path.join(realPathOr(wtPath), ".claude", "scripts"),
    ],
    excludedCommands: [],
    permissionsDeny: [ADVANCE_SCRIPTS_EDIT_DENY],
  };
}

const ADVANCE_SCRIPTS_EDIT_DENY = "Edit(/.claude/scripts/**)";

function realPathOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// `218`: an excluded command runs whatever file sits at its path, so that path must be one the worker
// cannot replace at ANY level: a worker that can write a folder can rename any subfolder away and plant
// its own `.claude/scripts/...` in its place (confirmed under bubblewrap: a read-only bind on
// <wt>/.claude/scripts does not stop `mv <wt>/.claude ...`). Neither the worktree nor the main checkout
// qualifies (their parent is often an added, writable directory). The installed plugin does: the helper
// is run from ~/.claude/plugins/..., and only when no folder the worker can write holds it.
const ADVANCE_HELPER = "maestro-advance-branch.cjs";
const STALE_ADVANCE = /maestro-advance-branch\.cjs|maestro-task-status\.cjs'? advance-branch$/;

const shellWord = (s) => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : shellQuote(s));

// `309`: the user settings files (settings.json and settings.local.json under ~/.claude and CLAUDE_CONFIG_DIR)
// and the per-file rule: outside the sandbox an unreadable file is `absent`; inside it a missing file is
// `absent` only when the MAIN checkout's local settings list it in sandbox.filesystem.allowRead, else `hidden`.
// `289`: the rule lives in the skill-availability lib (`readUserSettingsStates`), which the protected-copy
// resolver (`protectedPluginCopy`, with `workerWritableRoots` and the managed settings) uses too.
// `330`: whether this command runs inside Claude Code's Bash sandbox (false when that cannot be told).
function sandboxedSession() {
  try {
    return require("./lib/maestro-skill-availability.cjs").isSandboxed() === true;
  } catch {
    return false;
  }
}

function readUserSettings() {
  const lib = require("./lib/maestro-skill-availability.cjs");
  return { sandboxed: lib.isSandboxed(), files: lib.readUserSettingsStates(projectDir) };
}

// `218`: the exclusion for this worktree's `advance-branch`, or why there is none (fail closed). The
// helper file is the installed maestro plugin's (installed_plugins.json, the install scoped to this
// project first); its whole identity is in the command text the worker cannot edit: the task number and
// the worktree's real path. The path names the plugin VERSION: after a plugin update removes it the
// command fails to start (nothing runs), and running this prepare command again writes the new path.
//
// `289`: the copy and its checks are `protectedPluginCopy`'s (the skill-availability lib), the one resolver
// every sandbox exclusion uses; this only adds the helper file and the command.
function advanceHelperFor(wtPath, branch, localSettings, taskFile) {
  const wt = realPathOr(wtPath);
  const copy = require("./lib/maestro-skill-availability.cjs").protectedPluginCopy(projectDir, {
    worktree: wt,
    localSettings,
  });
  if (copy.hidden) {
    // `309`: a user settings file the sandbox hides could grant writes to the plugin cache, so it is never
    // read as empty: with any file hidden there is no helper (fail closed), and the reason names both remedies.
    const optIn = `node ${shellWord(path.join(copy.installRoot, "scripts", "maestro-sandbox-allow.cjs"))} ${shellWord(projectDir)} --apply --user-settings`;
    const prepare = taskFile ? prepareRerunCommand(taskFile).replace(/^! /, "") : null;
    return {
      hidden: copy.hidden,
      why:
        `${copy.why}. Either let sandboxed commands read them (any env block in them then ` +
        `becomes readable to every sandboxed command in this project, host workers included): \`! ${optIn}\`, then run this ` +
        `prepare command again; or run this prepare command on the host${prepare ? `: \`! ${prepare}\`` : " with `!`"}`,
    };
  }
  if (!copy.root) return { why: copy.why };
  const script = copy.script(ADVANCE_HELPER);
  if (!script)
    return {
      why: `the installed maestro plugin (${copy.version || copy.root}) has no ${ADVANCE_HELPER}; update the plugin`,
    };
  const num = branch.replace(/^task-/, "");
  return { command: `node ${shellWord(script)} --task ${num} --worktree ${shellWord(wt)}` };
}

// Write the grant into the WORKTREE's gitignored .claude/settings.local.json, adding to any lists
// already there and keeping every other key. Never the main checkout's settings. Returns the grant, or
// null with `why` when it could not be written.
//
// `310`: a symlink at the file or at its `.claude` folder is refused (`refused`), before the file is read.
function writeWorktreeGrant(wtPath, branch, taskFile, admin) {
  const grant = worktreeGrantFor(wtPath, branch, admin);
  if (!grant) return { grant: null, why: "git could not name the worktree's git directory" };
  const file = path.join(wtPath, ".claude", "settings.local.json");
  const link = linkOnTheWay(wtPath, file);
  if (link) return { grant: null, refused: link, why: `${link} is a symlink` };
  try {
    let settings = {};
    // `310`: read through the same confirmed descriptor the write uses (null when absent), so a `.claude`
    // swapped for a link after the check is refused, never read.
    const text = readFileNoFollow(wtPath, file);
    if (text !== null) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) settings = parsed;
      } catch {
        return { grant, why: `${file} exists but is not readable JSON, so it was left alone` };
      }
    }
    // Seed from the main checkout's local settings first, so this file carries them whether or not Claude
    // Code also merges main's own file into the session (`291`: observed on Linux). Absent keys are
    // copied, objects merge, lists gain the entries they lack. Main is only read.
    try {
      const main = JSON.parse(fs.readFileSync(path.join(projectDir, ".claude", "settings.local.json"), "utf8"));
      const seed = (dst, src) => {
        for (const [k, v] of Object.entries(src)) {
          if (!(k in dst)) dst[k] = v;
          else if (Array.isArray(dst[k]) && Array.isArray(v))
            dst[k] = [...dst[k], ...v.filter((x) => !dst[k].some((y) => JSON.stringify(y) === JSON.stringify(x)))];
          else if (
            dst[k] &&
            v &&
            typeof dst[k] === "object" &&
            typeof v === "object" &&
            !Array.isArray(dst[k]) &&
            !Array.isArray(v)
          )
            seed(dst[k], v);
        }
      };
      if (main && typeof main === "object" && !Array.isArray(main)) seed(settings, main);
    } catch {
      // no readable main settings: nothing to seed
    }
    const sandbox = settings.sandbox && typeof settings.sandbox === "object" ? settings.sandbox : {};
    const filesystem = sandbox.filesystem && typeof sandbox.filesystem === "object" ? sandbox.filesystem : {};
    const union = (key, add) => {
      const have = Array.isArray(filesystem[key]) ? filesystem[key] : [];
      filesystem[key] = [...have, ...add.filter((p) => !have.includes(p))];
    };
    union("allowWrite", grant.allowWrite);
    union("denyWrite", grant.denyWrite);
    sandbox.filesystem = filesystem;
    settings.sandbox = sandbox;
    // `218`: an earlier prepare's helper entry (an older plugin version, or the retired in-worktree
    // form) is replaced, never kept beside the new one; with no safe helper there is none at all.
    const helper = advanceHelperFor(wtPath, branch, settings, taskFile);
    if (helper.command) grant.excludedCommands = [helper.command];
    else grant.advanceWhy = helper.why;
    // `289`: the relative entries maestro wrote before (copied in from main's settings) are dropped too, by
    // exact text; an entry the user wrote stays.
    const { isRetiredExcluded } = require("./lib/maestro-skill-availability.cjs");
    const excluded = (Array.isArray(sandbox.excludedCommands) ? sandbox.excludedCommands : []).filter(
      (c) => typeof c !== "string" || (!STALE_ADVANCE.test(c) && !isRetiredExcluded(c))
    );
    sandbox.excludedCommands = [...excluded, ...grant.excludedCommands.filter((c) => !excluded.includes(c))];
    const permissions =
      settings.permissions && typeof settings.permissions === "object" && !Array.isArray(settings.permissions)
        ? settings.permissions
        : {};
    const deny = Array.isArray(permissions.deny) ? permissions.deny : [];
    permissions.deny = [...deny, ...grant.permissionsDeny.filter((d) => !deny.includes(d))];
    settings.permissions = permissions;
    writeFileNoFollow(wtPath, file, `${JSON.stringify(settings, null, 2)}\n`);
    return { grant, file };
  } catch (err) {
    if (isLinkRefusal(err)) return { grant: null, refused: err.link, why: err.message };
    return { grant, why: `${file} could not be written (${err.message})` };
  }
}

// `204`: the end of `worker-worktree`: confirm the worktree, write its grant, say where to launch from.
//
// `310`: this runs outside the sandbox (the plugin's exclusion), on a worktree a worker may have changed.
// The git folders come from the main checkout (a re-pointed `.git` refuses before anything is written),
// every git call in the worktree runs through `worktreeGitRunner`, and every write refuses a symlink on
// its way: the first refusal stops here, NOT ready, naming the link, with no commit grant written. It
// never installs dependencies.
function finishPrepare({
  branch,
  wtPath,
  subject,
  created,
  claudeDir,
  startedFrom,
  excludedNotice,
  excludedRefused,
  taskFile,
}) {
  const notReady = (why) =>
    process.stdout.write(
      `Maestro tasks: worker worktree for ${subject} is NOT ready: ${why}. The worktree and branch ${branch} were left in place ` +
        "and no commit grant was written. Do not launch the worker; tell the user.\n"
    );
  const linkRefused = (links) =>
    notReady(
      `${links.join(", ")} ${links.length > 1 ? "are symlinks" : "is a symlink"} in ${wtPath}, so this prepare step (which runs outside the sandbox) ` +
        "did not write through it and left its target unchanged. Remove the link (or replace it with a plain folder or file) and run this prepare command again"
    );
  const admin = worktreeAdminFor(wtPath);
  if (!admin.adminDir) return notReady(`its git folders cannot be confirmed from the main checkout: ${admin.why}`);
  const wtGit = worktreeGitRunner(wtPath, admin);
  // `310`: on a re-run the nested .claude copies are provisioned again too, so a missing one is copied and
  // a link planted in one that is present is found, like every other copy path.
  if (!created) {
    try {
      const excluded = provisionExcludedDirs(wtGit, projectDir, wtPath);
      excludedRefused = excluded.refused || [];
      excludedNotice = formatExcludedProvision(excluded);
    } catch {
      // best effort, as on the first run
    }
  }
  if (excludedRefused && excludedRefused.length) return linkRefused(excludedRefused);
  const cfgRefused = copyProjectConfig(claudeDir, wtPath);
  if (cfgRefused) return linkRefused([cfgRefused]);
  // `244`: also on a re-run, so a worktree the user made with the `!` command gets the files too.
  const rel = taskRelFor(taskFile);
  const ignored = provisionIgnoredTask(wtGit, projectDir, wtPath, rel);
  if (ignored.refused) return linkRefused(ignored.refused);
  if (ignored.task === "failed") {
    process.stdout.write(
      `Maestro tasks: worker worktree for ${subject} is NOT ready: git ignores ${rel}, and it could not be copied into ${wtPath} ` +
        `(it could not be written, or the branch checked out there does not ignore it). The worktree and branch ${branch} were left in place. ` +
        "Do not launch the worker; tell the user.\n"
    );
    return;
  }
  if (ignored.unlisted) {
    process.stdout.write(
      `Maestro tasks: worker worktree for ${subject} is NOT ready: git could not list the ignored .claude files, so none of the scripts, skills or settings were copied into ${wtPath}. ` +
        `The worktree and branch ${branch} were left in place. Do not launch the worker; tell the user.\n`
    );
    return;
  }
  // `265`: .worktreeinclude paths first, so the grant below merges into the settings.local.json they brought.
  let includeNotice = "";
  let included = null;
  try {
    included = provisionWorktreeInclude(wtGit, projectDir, wtPath);
    includeNotice = formatWorktreeInclude(included);
  } catch {
    // best effort: the worker still starts; the notice is simply absent
  }
  if (included && included.refused) return linkRefused(included.refused);
  const written = writeWorktreeGrant(wtPath, branch, taskFile, admin);
  if (written.refused) return linkRefused([written.refused]);
  let out =
    `Maestro tasks: worker worktree for ${subject} is ready${created ? "" : " (it already existed on its branch; nothing was recreated)"}.\n` +
    `  worktree: ${wtPath}\n  branch:   ${branch}${startedFrom ? ` (${startedFrom})` : ""}\n` +
    `  launch from: ${wtPath}\n`;
  if (written.file) {
    out += `  commit grant written to ${written.file} (the main checkout's settings were not touched). This grant lets the worker commit; it does not isolate the worker from the main checkout:\n`;
  } else {
    out +=
      `  commit grant NOT written: ${written.why}. Add these names to the worktree's .claude/settings.local.json by hand ` +
      `(or give them to /setup-claude-guardrails) before launching, or the worker's commits will need \`!\` steps:\n`;
  }
  if (written.grant) {
    out += `    sandbox.filesystem.allowWrite: ${JSON.stringify(written.grant.allowWrite)}\n`;
    out += `    sandbox.filesystem.denyWrite:  ${JSON.stringify(written.grant.denyWrite)}\n`;
    out += `    sandbox.excludedCommands:      ${JSON.stringify(written.grant.excludedCommands)}\n`;
    out += `    permissions.deny:              ${JSON.stringify(written.grant.permissionsDeny)}\n`;
    if (written.grant.excludedCommands.length > 0) {
      out +=
        `  Under the Linux sandbox a plain commit on ${branch} fails because the branch ref cannot be updated ` +
        `(for example \`couldn't set 'refs/heads/${branch}'\`, or \`Unable to create '.../refs/heads/${branch}.lock': Read-only file system\`). The worker then runs ` +
        "`git switch --detach` and the same `git commit` in one call, then, as its own call with nothing chained or prefixed, " +
        `\`${written.grant.excludedCommands[0]}\`, which moves only ${branch}, fast-forward only, to that commit and puts HEAD back on it. ` +
        "Its orchestrator says so; on macOS a plain commit works. After a maestro plugin update, run this prepare command again: " +
        "the helper's path names the plugin version.\n";
    } else if (written.grant.advanceWhy) {
      out +=
        `  advance-branch NOT granted: ${written.grant.advanceWhy}. On macOS a plain commit works; under the Linux sandbox ` +
        `the worker cannot move ${branch} and will hand each commit to the user. Fix that, then run this prepare command again.\n`;
    }
  }
  out +=
    "  Start the worker's claude session with the worktree as its working folder: its orchestrator adopts this worktree and creates no other. " +
    "The grant is loaded when the session starts, so launch only now, not before.\n";
  process.stdout.write(out);
  process.stdout.write(formatIgnoredTaskProvision(ignored, rel));
  if (includeNotice) process.stdout.write(includeNotice);
  if (excludedNotice) process.stdout.write(excludedNotice);
  // `220`: the Docker launcher's prepare step runs only when its own in-container install follows, so
  // the host-only "ask the user to run ! pnpm install" block would be wrong here.
  if (process.env.MAESTRO_WORKER_INSTALL_FOLLOWS === "1") {
    process.stdout.write(
      "  dependencies: the launcher installs them in the worker container next; nothing for the user to run.\n"
    );
    return;
  }
  // `311`: read by the manager, so a sandboxed-install notice names its write-scope precondition.
  const notice = missingDependenciesNotice(wtPath, "worker-worktree");
  if (notice) process.stdout.write(notice);
}

// `204`: a session STARTED in a task worktree (the host worker launch) has its session state written
// there by the hooks, while this CLI reads the main checkout. Leave the pointer a worktree session
// normally gets from `worktree`, so claims, `done` and every hook follow the state to the worktree and
// `worktree` then answers "already works in it" instead of creating a second one. `294`: it also writes
// the `worktree` block into that state, since `worktree` stops there and never would, and the write guard
// and the injected worktree note act only on the block. Acts only for a linked worktree on a task-NNN
// branch whose session directory exists there and has no session.json in main. A session with only its
// heartbeat and log there (no session.json yet) is bound only by the commands that start a
// task: a bound session counts as holding the worktree.
function bindStartedInWorktree(command) {
  try {
    let dir = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    while (!fs.existsSync(path.join(dir, ".git"))) {
      const up = path.dirname(dir);
      if (up === dir) return;
      dir = up;
    }
    const main = mainCheckoutRoot(dir);
    if (main === dir) return;
    const sess = resolveSessionPaths(path.join(dir, ".claude"));
    if (!sess || !fs.existsSync(sess.dir)) return;
    if (!fs.existsSync(sess.state) && !["claim", "worktree"].includes(command)) return;
    const mainClaude = path.join(main, ".claude");
    const bound = readWorktreePointer(mainClaude, sess.id);
    if (bound) {
      // Bound by an older runtime, which left only the pointer: add the block it lacks.
      if (fs.realpathSync(bound.path) === fs.realpathSync(dir))
        recordWorktreeBlock(dir, sess.state, { path: dir, branch: bound.branch, main_root: main });
      return;
    }
    const mainSessionDir = path.join(mainClaude, "maestro_sessions", sess.id);
    if (fs.existsSync(path.join(mainSessionDir, "session.json"))) return; // state in both: `worktree` merges it
    const head = gitTry(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const m = head.ok ? /^task-(\d+)$/.exec(head.out) : null;
    if (!m) return;
    let task = head.out;
    try {
      task = fs.readdirSync(tasksDir(main)).find((f) => f.startsWith(`${m[1]}-`) && f.endsWith(".md")) || task;
    } catch {
      // no task folder: the branch name stands in
    }
    // `429`: no-follow with the main checkout as root; a link refusal ends this best-effort bind.
    ensureIgnoredFolderNoFollow(main, path.join(mainClaude, "maestro_sessions"));
    mkdirNoFollow(main, mainSessionDir);
    const pointer = { path: dir, branch: head.out, task, main_root: main, created_at: new Date().toISOString() };
    writeFileNoFollow(main, path.join(mainSessionDir, SESSION_WORKTREE_NAME), `${JSON.stringify(pointer, null, 2)}\n`);
    recordWorktreeBlock(dir, sess.state, { path: dir, branch: head.out, main_root: main });
  } catch {
    // best effort: without the pointer `worktree` still adopts the registered worktree
  }
}

// `294`: set the `worktree` block in a session.json that has none, keeping every other key. An unreadable
// (not missing) file is left alone rather than replaced. `429`: read and written no-follow below `root` (the
// worktree): a link at the file or a folder above it throws a link refusal, never read or written through.
// `451`: under the session's lock, against a fresh read (`updateSessionState`); the session folder must exist.
function recordWorktreeBlock(root, stateFile, worktree) {
  updateSessionState(stateFile, (state) => (state.worktree ? null : { ...state, worktree }), {
    root,
    redirect: false,
  });
}

// The instructions printed whenever a session starts working in a worktree it was just given.
function worktreeInstructions() {
  return (
    "Do ALL of this session's work there: tell every subagent to use that directory as its working directory and absolute paths under it, " +
    `and never edit the main checkout (${projectDir}). The task queue and this task's .claude/channels/<scope>/ lanes stay in the main checkout (${projectDir}/.claude/...). ` +
    "If edits there are denied, ask the user to allow the worktree directory (/add-dir).\n"
  );
}

// `188`: is `wtPath` a worktree git knows, on `branch`? Paths are compared as real paths.
function isRegisteredWorktree(wtPath, branch) {
  const r = gitTry(projectDir, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return false;
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  let cur = null;
  for (const line of r.out.split("\n")) {
    if (line.startsWith("worktree ")) cur = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}` && cur && real(cur) === real(wtPath)) return true;
  }
  return false;
}

// Move this session's gitignored state (session.json, log.jsonl, tasks.json) into the worktree,
// recording where the main checkout is, then leave only the pointer behind in main. Shared by a new
// worktree and an adopted one (`188`).
//
// `429`: every read, write and removal here is no-follow (`no-follow-fs.ts`), with the main checkout, the previous
// worktree or the new worktree as root: a symlinked file in the state is left out unread and named (`skipped`); a
// link at a session folder or a folder between it and its root, or at a file written, refuses the move (`refused`,
// the text naming the link) before main's state is cleared, so the session's state stays where it was. Links above
// a root are not checked. Returns { skipped, fromDir } or { refused, fromDir }.
function bindSessionToWorktree({ sessionId, branch, wtPath, pointerTask, freeform, previous }) {
  const claudeDir = path.join(projectDir, ".claude");
  const mainSessionDir = path.join(claudeDir, "maestro_sessions", sessionId);
  // `426`: a session bound to another worktree brings its state from there; that copy stays.
  const fromRoot = previous ? previous.path : projectDir;
  const fromDir = path.join(fromRoot, ".claude", "maestro_sessions", sessionId);
  const wtClaudeDir = path.join(wtPath, ".claude");
  const wtSessionDir = path.join(wtClaudeDir, "maestro_sessions", sessionId);
  try {
    // Main's session folder is cleared below even when the state comes from a previous worktree: checked first.
    const mainLink = linkOnTheWay(projectDir, mainSessionDir);
    if (mainLink) throw new WorktreeLinkRefusal(mainLink);
    // Every main-side step that can refuse (here, a link at main's sessions `.gitignore`) runs before anything is
    // copied or main's session folder is cleared, so a refusal leaves main's state and pointer as they were.
    ensureIgnoredFolderNoFollow(projectDir, path.join(claudeDir, "maestro_sessions"));
    ensureIgnoredFolderNoFollow(wtPath, path.join(wtClaudeDir, "maestro_sessions"));
    const move = () => {
      // `204`: the pointer file stays in main; a copy in the worktree would point the worktree at itself. `451`: the
      // source's lock is not state either.
      const skipped = copyStateTreeNoFollow(
        fromRoot,
        fromDir,
        wtPath,
        wtSessionDir,
        new Set([SESSION_WORKTREE_NAME, SESSION_STATE_LOCK_NAME])
      );
      const stateFile = path.join(wtSessionDir, "session.json");
      const state = readStateNoFollow(wtPath, stateFile);
      state.worktree = { path: wtPath, branch, main_root: projectDir };
      writeFileNoFollow(wtPath, stateFile, `${JSON.stringify(state, null, 2)}\n`);
      writePointer({ mainSessionDir, wtPath, branch, pointerTask, freeform });
      return skipped;
    };
    // `451`: the copy, the worktree block and the pointer happen under the source folder's session lock, so no write
    // lands in the source after it was copied: a writer waiting on the lock re-resolves the state file through the
    // new pointer once it gets the lock (`updateSessionState`), and writes the worktree's copy. Nothing in `move`
    // runs git, scans a log or waits on a prompt.
    const skipped = fs.existsSync(fromDir) ? withSessionStateLock(fromDir, fromRoot, move) : move();
    return { skipped, fromDir };
  } catch (err) {
    if (!isLinkRefusal(err)) throw err;
    return { refused: linkRefusalText(err, fromDir), fromDir };
  }
}

// `429`: clear main's session folder and leave only the pointer there, no-follow with the main checkout as root.
// `451`: the pointer is written first and the folder is never removed whole, so a writer that resolved main's state
// file before the move finds the pointer (and the lock it may be waiting on) rather than a missing folder. The
// session lock, held by the move, stays; its holder removes it.
function writePointer({ mainSessionDir, wtPath, branch, pointerTask, freeform }) {
  mkdirNoFollow(projectDir, mainSessionDir);
  const pointer = {
    path: wtPath,
    branch,
    task: pointerTask,
    main_root: projectDir,
    created_at: new Date().toISOString(),
  };
  if (freeform) pointer.freeform = true;
  // A planted link at the pointer's name is unlinked first, never written through (`429`).
  removeNoFollow(projectDir, path.join(mainSessionDir, SESSION_WORKTREE_NAME));
  writeFileNoFollow(
    projectDir,
    path.join(mainSessionDir, SESSION_WORKTREE_NAME),
    `${JSON.stringify(pointer, null, 2)}\n`
  );
  for (const entry of readDirNoFollow(projectDir, mainSessionDir) || []) {
    if (entry.name === SESSION_WORKTREE_NAME || entry.name === SESSION_STATE_LOCK_NAME) continue;
    removeNoFollow(projectDir, path.join(mainSessionDir, entry.name));
  }
}

// `429`: what `worktree` and `freeform-check` print when the session's state could not be moved: the worktree stays,
// the session is not bound, and the command is run again once the link is gone (it then adopts the worktree).
function notBoundOutcome({ subject, wtPath, branch, bound }) {
  process.stdout.write(
    `Maestro tasks: the worktree for ${subject} is in place (${wtPath}, branch ${branch}), but this session's state was NOT moved into it: ${bound.refused}\n` +
      `  Nothing was read, written or deleted through the link, and the session's state stays in ${bound.fromDir}. Do not work in the worktree yet: once the link is removed, run this command again and the session takes the worktree over.\n`
  );
}

// `429`: the line naming what the state copy left out, or "".
function leftOutNotice(bound) {
  return bound.skipped.length
    ? `  left out of the session state copied into the worktree, never read: ${leftOutText(bound.skipped)} (a link or a non-regular file in a session folder is not Maestro's)\n`
    : "";
}

// `135`: the reminder printed when a worktree is (re)confirmed, so re-running `worktree` after the
// install (the user's, or `311`'s sandboxed one) is how the orchestrator verifies it. Empty when the dependencies are in place.
function existingWorktreeNotice(wtPath) {
  return missingDependenciesNotice(wtPath) || "";
}

// ── finishing a worktree task (`076`) ───────────────────────────────────────

function gitTry(cwd, args) {
  try {
    return { ok: true, out: git(cwd, args) };
  } catch (err) {
    return { ok: false, out: String(err.stdout || "").trim(), err: String(err.stderr || err.message || "").trim() };
  }
}

// The checkout of `branch` according to git itself (not a guessed path), or null.
function worktreeForBranch(branch) {
  const r = gitTry(projectDir, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return null;
  let cur = null;
  for (const line of r.out.split("\n")) {
    if (line.startsWith("worktree ")) cur = line.slice("worktree ".length);
    else if (line === `branch refs/heads/${branch}` && cur) return cur;
  }
  return null;
}

// Accept "074-foo.md" or a bare "074" and resolve it against status.json's task list.
function resolveTaskName(arg) {
  const base = path.basename(arg);
  let map = {};
  try {
    map = JSON.parse(fs.readFileSync(path.join(tasksDir(projectDir), "status.json"), "utf8")) || {};
  } catch {
    // no queue: fall through with an empty map
  }
  if (map[base]) return { filename: base, status: map[base].status };
  if (/^\d+$/.test(base)) {
    const hit = Object.keys(map).filter((k) => k.startsWith(`${base}-`));
    if (hit.length === 1) return { filename: hit[0], status: map[hit[0]].status };
    // A task created and committed on its own branch is unknown to this checkout's tracker: name it
    // from the branch's tracker. Its status stays null here; the caller asks the branch whether it
    // is done.
    if (!hit.length) {
      const top = gitTopLevel(gitTry, projectDir);
      const onBranch = gitTry(top, ["show", `task-${base}:${trackerRelPath(top, projectDir)}`]);
      const branchHit = onBranch.ok
        ? Object.keys(parseTracker(onBranch.out)).filter((k) => k.startsWith(`${base}-`))
        : [];
      if (branchHit.length === 1) return { filename: branchHit[0], status: null };
    }
  }
  return { filename: base, status: map[base] ? map[base].status : null };
}

// `238`: `workerPaths` is given only for a refusal the WORKER must fix on its task branch (an array of
// the exact paths, possibly empty); only then is the worker messaged. Every other refusal is about the
// host or the main checkout, which is not the worker's to fix: the manager is told so and the worker hears
// nothing. Either way the manager's own output below names the paths.
function refuse(message, extra, workerPaths) {
  const workerFixes = Array.isArray(workerPaths);
  mergeOutcome = {
    kind: "refused",
    reason: message,
    ...(workerFixes ? { workerFixes: true, paths: workerPaths } : {}),
  };
  const left = abandonMerge(message);
  process.stdout.write(
    `Maestro tasks: merge REFUSED — ${message}. Nothing was merged, pushed or removed.\n${extra ? extra + "\n" : ""}${left}` +
      (workerFixes
        ? ""
        : "The cause is on the host or in the main checkout, so the worker was NOT messaged: it cannot fix this on its task branch. Resolve it here (the user decides), then run the merge again.\n")
  );
  process.exit(1);
}

// ── landing (`192`) ─────────────────────────────────────────────────────────

// Set by `merge` while it runs: the task whose landing result a refusal records, and the
// auto-commit a refusal or a failed merge takes back.
let landingTask = null;
// `221`: what `merge` did with the task (merged / refused / verify-failed) and the task it was for;
// the host types it to a containerized worker's pane when the command ends (`deliverMergeOutcome`).
let mergeOutcome = null;
let mergeTaskFile = null;
let autoCommit = null;
// `209`: the separate commit of the main checkout's bookkeeping, made before the auto-commit.
let bookkeepingCommit = null;
// The never-commit paths `merge` is holding; put back on every exit.
let heldPaths = null;

// `192`: set the never-commit paths `rels` (the ones git needs out of its way) aside in the
// checkout at `top`. The copies go below the repository's common git directory, which removing a
// worktree leaves alone. Returns { ok, held|reason }.
function holdPaths(top, rels) {
  if (!rels.length) return setAsidePaths(gitTry, top, rels, "");
  const common = gitTry(top, ["rev-parse", "--git-common-dir"]);
  if (!common.ok || !common.out) return { ok: false, reason: "git cannot name a place to save the never-commit paths" };
  const saved = path.join(path.resolve(top, common.out), "maestro-held", `${Date.now()}-${process.pid}`);
  return setAsidePaths(gitTry, top, rels, saved);
}

// Put held paths back; the text names any that could not be, and where their saved copy is.
function putHeldBack(held) {
  const left = held.restore();
  return left.length
    ? `note: your local copy of these never-commit path(s) was NOT put back; it is saved in ${held.saved} , and nothing deletes it (the user compares, then deletes it):\n${listed(left)}\n`
    : "";
}

// For a checkout left in a state a later step (an abort, a discard) can reset: the saved copy is the
// only safe one, so it is neither put back nor deleted.
function leftAside(held) {
  if (!held.paths.length) return "";
  return (
    `Your local changes to these never-commit path(s) are NOT in the checkout. They are saved in ${held.saved} , and nothing deletes that folder:\n${listed(held.paths)}\n` +
    (held.deleted.length
      ? `Of those, you had deleted (so no file is saved for them): ${held.deleted.join(", ")}\n`
      : "") +
    (fs.existsSync(`${held.saved}.staged`)
      ? `Staged versions that differed from your files are in ${held.saved}.staged\n`
      : "") +
    "Once the checkout is settled (finished or aborted), the user copies them back over those files and then deletes the folder.\n"
  );
}

function releaseHeld() {
  if (!heldPaths) return "";
  const held = heldPaths;
  heldPaths = null;
  return putHeldBack(held);
}

function keepHeldAside() {
  if (!heldPaths) return "";
  const held = heldPaths;
  heldPaths = null;
  return leftAside(held);
}

// Every `merge` exit that did not merge: take the auto-commit back (its changes stay in the working
// tree) and record `refused` on the task. A `merged` or `pr-opened` record is never overwritten.
// Returns the text to add to the message.
function abandonMerge(reason) {
  let note = releaseHeld();
  // Reverse order of making: the auto-commit sits on top of the bookkeeping commit.
  const takeBackBookkeeping = () => {
    if (!bookkeepingCommit) return "";
    const { top, commit } = bookkeepingCommit;
    bookkeepingCommit = null;
    if (undoAutoCommit(gitTry, top, commit)) {
      return `The bookkeeping commit made for this merge was taken back; its ${commit.paths.length} path(s) are uncommitted changes again.\n`;
    }
    // Soft undo only while HEAD is still exactly that commit; otherwise it is left alone and named.
    return gitTry(top, ["rev-parse", "HEAD"]).out.trim() !== commit.sha
      ? `note: the bookkeeping commit ${commit.sha} was left in place: HEAD has moved on since it was made, so it was not taken back.\n`
      : `note: the bookkeeping commit ${commit.sha} made for this merge could not be taken back; it is still on the branch.\n`;
  };
  if (autoCommit) {
    const { top, commit } = autoCommit;
    autoCommit = null;
    note += undoAutoCommit(gitTry, top, commit)
      ? `The auto-commit made for this merge was taken back; its ${commit.paths.length} path(s) are uncommitted changes again.\n`
      : `note: the auto-commit ${commit.sha} made for this merge could not be taken back; it is still on the branch.\n`;
  }
  note += takeBackBookkeeping();
  if (landingTask) {
    const task = landingTask;
    landingTask = null;
    try {
      const entry = readStatus(projectDir)[task];
      const old = entry && entry.landing && entry.landing.result;
      if (entry && old !== "merged" && old !== "pr-opened")
        recordLanding(projectDir, task, { result: "refused", reason: String(reason).split("\n")[0].slice(0, 300) });
    } catch (err) {
      note += `note: could not record the refusal on the task (${err.message}).\n`;
    }
  }
  return note;
}

// The project's regenerate command, run in the checkout that holds the conflict. Its output is kept
// out of the report; a failure carries its last line.
const runRegenerate = (command, cwd) => runProjectCommand(spawnSync, command, cwd);

const say = (line) => process.stdout.write(`Maestro tasks: ${line}\n`);

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
}

const listed = (files) => files.map((f) => `  ${f}`).join("\n");
// `238`: the first few paths of a long list, for a one-line message.
const briefList = (files) => files.slice(0, 5).join(", ") + (files.length > 5 ? `, … (+${files.length - 5} more)` : "");

const briefly = (files, max = 20) =>
  listed(files.slice(0, max)) + (files.length > max ? `\n  ... and ${files.length - max} more` : "");

// What a message may not vouch for: ignored directories and large files whose content was not read.
const notChecked = (checkout, unchecked) =>
  unchecked.length
    ? `note: NOT checked for changes in ${checkout} (node_modules, nested repositories and files over the copy limits); a change there is neither seen nor undone:\n${briefly(unchecked)}\n`
    : "";

let savedSets = 0;

// `192`: untracked and ignored files that stay overwritten are never left silent: the earlier copy of
// each is saved in the repository's git directory and named. One no copy can be written for is put
// back instead. Returns the text to report.
function keepEarlierCopies(checkout, before, rels, by) {
  if (!rels.length) return "";
  const common = gitTry(projectDir, ["rev-parse", "--git-common-dir"]);
  const dir =
    common.ok && common.out
      ? path.join(
          path.resolve(projectDir, common.out),
          "maestro-overwritten",
          `${Date.now()}-${process.pid}-${++savedSets}`
        )
      : null;
  const { saved, lost } = dir ? saveUserFiles(dir, before, rels) : { saved: [], lost: rels };
  const back = restoreUserFiles(gitTry, checkout, before, lost);
  return (
    (saved.length
      ? `note: ${by} overwrote or deleted ${saved.length} untracked or ignored file(s) in ${checkout}; the earlier copies are saved in ${dir} (show the user):\n${briefly(saved)}\n`
      : "") +
    (back.restored.length
      ? `note: ${by} changed these file(s) and no copy could be saved, so they were put back as they were:\n${briefly(back.restored)}\n`
      : "") +
    (back.failed.length
      ? `note: ${by} changed these file(s) and their earlier content could NOT be kept; show the user:\n${briefly(back.failed)}\n`
      : "")
  );
}

// `192`: a file a failed regeneration changed and could not put back still gets its earlier copy saved.
function keptForUnrestored(checkout, failed) {
  if (!failed || failed.ok || !failed.userFiles) return "";
  return keepEarlierCopies(checkout, failed.userFiles, failed.unrestored, "the regenerate command");
}

// `192`: git replaces an ignored directory with a file without asking.
function goneUnread(checkout, before, by) {
  const gone = removedUncheckedDirs(checkout, before);
  return gone.length
    ? `note: after ${by}, these directories in ${checkout} no longer exist; their contents were not copied and are gone (a branch can turn an ignored directory into a file); tell the user:\n${briefly(gone)}\n`
    : "";
}

// `083`: a worktree task ends uncommitted (no workflow step owns the commit), so the first `merge`
// always meets a dirty worktree. Name the exact commit to make, so the refusal is actionable: the
// worktree path and a suggested message built from the task's own title. Only the USER approves it.
function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function taskTitle(filename) {
  try {
    const text = fs.readFileSync(path.join(tasksDir(projectDir), filename), "utf8");
    const m = /^#\s+(.+)$/m.exec(text);
    if (m) return m[1].trim();
  } catch {
    // no readable task file — fall back to the filename
  }
  return filename.replace(/\.md$/, "");
}

function commitSuggestion(filename, branch, wtPath, excludeMaestroJson) {
  const num = (/^(\d+)-/.exec(filename || "") || [])[1] || branch;
  const message = filename ? `${taskTitle(filename)} (task ${num})` : `Freeform run (${branch})`;
  const pathspec = excludeMaestroJson ? ` -- . ${shellQuote(":!.claude/maestro.json")}` : "";
  return (
    `Suggested commit (run it only once the user has approved the message):\n` +
    `  worktree: ${wtPath}\n` +
    `  message:  ${message}\n` +
    `  command:  git -C ${shellQuote(wtPath)} add -A${pathspec} && git -C ${shellQuote(wtPath)} commit -m ${shellQuote(message)}\n` +
    `Then ask for the merge again. Never commit without the user's approval.`
  );
}

// `083`: untracked files in the MAIN checkout whose path the task branch also carries — git would
// refuse the merge ("untracked working tree files would be overwritten"). Each is reported as
// byte-identical to the branch's copy (safe to delete) or different (needs a look).
// `173`: every name here is a repo path (relative to the git top level `top`): the merge rewrites the
// whole tree, not just the project directory, so the lists are the whole repo's (`--full-tree`,
// `--full-name`, run from `top`), `<branch>:<rel>` reads the same path, and the file is read at
// `top/<rel>`. A project-relative name would read the wrong blob below the top level.
function collidingUntracked(top, branch) {
  const tree = gitTry(top, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", branch]);
  const untracked = gitTry(top, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"]);
  if (!tree.ok || !untracked.ok) return [];
  const onBranch = new Set(tree.out.split("\0").filter(Boolean));
  const hits = [];
  for (const rel of untracked.out.split("\0").filter(Boolean)) {
    if (!onBranch.has(rel)) continue;
    let identical = false;
    try {
      const local = path.join(top, rel);
      if (fs.lstatSync(local).isFile()) {
        const theirs = execFileSync("git", ["show", `${branch}:${rel}`], {
          cwd: top,
          maxBuffer: 256 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
        });
        identical = fs.readFileSync(local).equals(theirs);
      }
    } catch {
      identical = false;
    }
    hits.push({ rel, identical });
  }
  return hits;
}

// `083`: the sandbox denies writes under some main-checkout paths (e.g. .claude/skills), so a merge
// the orchestrator runs can die mid-checkout. Recognisable output, and the exact command for the user.
// Matches git's own "unable to unlink old '<path>': Operation not permitted" family, not any stray
// "Operation not permitted" (a sandboxed git also prints one about its xcrun cache on a plain conflict).
const SANDBOX_DENIAL =
  /unable to (?:unlink|create file|write|remove|create directory)[^\n]*(?:Operation not permitted|Permission denied|Read-only file system)/i;

// `082`: a conflict in a GENERATED plugin lib (plugins/maestro/scripts/lib/*.cjs, except the
// hand-maintained maestro-tasks.cjs) or in this repo's tracked MIRROR of one
// (.claude/scripts/lib/*.cjs) is never resolved by hand-merging the bundle text. Two tasks that both
// rebuilt the same lib always collide there. The fix is mechanical: resolve the TypeScript source
// conflicts first, then `pnpm refresh:runtime` rebuilds the plugin libs and copies each over its mirror.
// `452`: the command names the task's own worktree, and who is asked has the same three cases as every refresh text.
function generatedLibResolution(conflicts, worktree) {
  const generated = conflicts.every((f) => {
    const m = /^(plugins\/maestro|\.claude)\/scripts\/lib\/([^/]+\.cjs)$/.exec(f);
    return m && m[2] !== "maestro-tasks.cjs";
  });
  if (!conflicts.length || !generated) return null;
  // `189`: `merge` runs on the host only, so there is no containerized wording here any more.
  return (
    "Every conflicting file is a generated plugin lib or its tracked mirror, so do NOT edit the bundle text. Resolve like this in the worktree:\n" +
    "  1. resolve any conflict in apps/maestro/src/core/** first (none listed here means the sources merged cleanly);\n" +
    `  2. run \`pnpm --dir ${worktree || "<worktree>"} refresh:runtime\` for that worktree (rebuilds the libs and copies each over its .claude/scripts/lib/ mirror). A session that cannot run it (a sandboxed or containerized one) asks for exactly that command, run on the host with \`!\`: a worker whose questions go to its manager files it as a question to the manager; any other worker in an epic with a manager reports it to the manager first; with no epic or no reachable manager, ask the user;\n` +
    "  3. `git add` those files, run `pnpm --filter maestro exec vitest run test/core/parity.test.ts`, commit, then ask for the merge again.\n"
  );
}

// `173`: refuse, naming each locally modified file the merge would overwrite (whether it matches the
// branch's copy, and the commands that resolve it). `otherDirty` are tracked changes the merge does
// not touch, which the target guard refuses on too; they are counted so the user sees all of it.
// Returns only when `files` is empty. Never restores, stashes or discards anything itself.
function refuseOverwritten(top, branch, files, otherDirty, task) {
  if (!files.length) return;
  const named = new Set(files.map((f) => f.rel));
  const rest = otherDirty.filter((p) => !named.has(p));
  refuse(
    `${files.length} locally modified file(s) in the main checkout (${projectDir}) would be overwritten by merging ${branch}`,
    formatOverwriteRefusal(top, branch, files, selfCommand(`merge-plan ${shellQuote(task)}`)) +
      (rest.length
        ? `\nThe main checkout also has ${rest.length} other tracked change(s) the merge does not touch (e.g. ${rest[0]}); the merge target must be clean of those too. They belong to whoever changed them: ask the user before committing, stashing or discarding any of them.`
        : "")
  );
}

// `173`: the task tracker, changed both in the main checkout (other tasks finished there, or the
// user marked this one done after switch-back) and on the task branch, would make git refuse the
// merge. Maestro is the tracker's only writer, so it merges it itself: the local copy is set aside
// (kept in memory and in a backup file in the git directory), the tracker goes back to HEAD for the
// merge, and afterwards the local changes are re-applied task by task over the merged copy. Any
// failure puts the local copy back exactly as it was.
// `173`: where `setAsideTracker` keeps its backup: in the git directory (never tracked, never in the
// work tree), resolved against `top`, the directory `--git-path` ran in. `null` when git cannot say.
function trackerBackupPath(top) {
  const gp = gitTry(top, ["rev-parse", "--git-path", "maestro-tracker-before-merge.json"]);
  return gp.ok && gp.out ? path.resolve(top, gp.out) : null;
}

// `173`: a backup left by an earlier merge (its re-apply or restore failed) may be the ONLY copy of
// that merge's local tracker changes. A new merge would overwrite it and then delete it, so merge
// refuses while it exists, before changing anything. Only the user compares, restores and deletes it.
function refuseOverLeftBackup(top) {
  const backup = trackerBackupPath(top);
  if (!backup || !fs.existsSync(backup)) return;
  // `192`: the tracker is in doubt until the user has compared it, so this refusal is not recorded.
  landingTask = null;
  const abs = statusPath(projectDir);
  refuse(
    `a task-tracker backup from an earlier merge is still at ${backup} — it may hold the only copy of that merge's local tracker changes`,
    `To resolve (the user decides; Maestro never deletes or overwrites the backup):\n` +
      `  1. compare it with the tracker: diff ${shellQuote(backup)} ${shellQuote(abs)}\n` +
      `  2. do NOT copy the backup over the tracker: it is the tracker from BEFORE that merge, so a plain copy undoes tasks the merge already marked done. Copy back into ${abs} by hand only the entries the tracker lacks or holds in an older state;\n` +
      `  3. delete the backup: rm ${shellQuote(backup)}\n` +
      `Then ask for the merge again.`
  );
}

function setAsideTracker(top, trackerRel) {
  const abs = statusPath(projectDir);
  const before = gitTry(top, ["rev-parse", "HEAD"]).out;
  let local;
  try {
    local = fs.readFileSync(abs, "utf8");
  } catch (err) {
    refuse(`could not read the task tracker ${abs} (${err.message})`);
  }
  const backup = trackerBackupPath(top);
  let backedUp = false;
  // Never over a backup left by an earlier merge: `merge` refused on one already, this refuses on one
  // that appeared since, and `wx` below never overwrites one that appears in between (the write then
  // fails, `backedUp` stays false, and that file is never deleted by `dropBackup`).
  if (backup && fs.existsSync(backup)) refuseOverLeftBackup(top);
  if (backup) {
    try {
      fs.writeFileSync(backup, local, { flag: "wx" });
      backedUp = true;
    } catch {
      // best effort: the in-memory copy still covers every exit below
    }
  }
  // `173`: while the backup exists it is the only other copy of the local tracker changes. Any exit
  // that leaves it behind (a failed restore or re-apply, or a throw anywhere after this point) names
  // it, so the changes are never left where nothing reports them.
  const reportBackup = () => {
    if (backedUp && fs.existsSync(backup))
      process.stdout.write(
        `Maestro tasks: the main checkout's own task-tracker changes (from before the merge) are saved in ${backup}; ` +
          `${abs} may not hold them. Compare the two (diff ${shellQuote(backup)} ${shellQuote(abs)}), but do NOT copy the backup over the tracker: ` +
          `it predates the merge, so a plain copy undoes tasks the merge already marked done. Copy back by hand only the entries the tracker lacks or holds in an older state, then delete the backup.\n`
      );
  };
  process.on("exit", reportBackup);
  const dropBackup = () => {
    if (backedUp) fs.rmSync(backup, { force: true });
    process.removeListener("exit", reportBackup);
  };
  const reset = gitTry(top, ["restore", "--source=HEAD", "--staged", "--worktree", "--", trackerRel]);
  if (!reset.ok) {
    fs.writeFileSync(abs, local);
    dropBackup();
    refuse(`could not set the task tracker aside for the merge (${reset.err.split("\n")[0] || "git refused"})`);
  }
  return {
    restore() {
      fs.writeFileSync(abs, local);
      dropBackup();
    },
    // After the merge: our local changes (since `before`) over the merged tracker. Returns a note on failure.
    reapply() {
      try {
        const base = gitTry(top, ["show", `${before}:${trackerRel}`]);
        const merged = fs.readFileSync(abs, "utf8");
        writeStatus(
          projectDir,
          mergeTaskTrackers(parseTracker(base.ok ? base.out : ""), parseTracker(local), parseTracker(merged))
        );
        dropBackup();
        return null;
      } catch (err) {
        // The backup stays; the exit handler names it (once, last).
        return `could not re-apply the main checkout's own task-tracker changes (${err.message})${backedUp ? "" : "; no backup of them could be written"}`;
      }
    },
  };
}

// `173`: after a `git merge` that stopped on conflicts, resolve a conflicted TASK TRACKER by merging it
// task by task (merge base, ours, theirs from the index stages). When it was the only conflicting
// file, the merge commit is completed and its result returned; otherwise null (the merge stays
// stopped, the caller lists the other files and aborts).
function resolveTrackerConflict(cwd, top, trackerRel) {
  if (!gitTry(cwd, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) return null;
  const conflicted = () =>
    gitTry(top, ["-c", "diff.relative=false", "diff", "--name-only", "--diff-filter=U", "-z"])
      .out.split("\0")
      .filter(Boolean);
  if (!conflicted().includes(trackerRel)) return null;
  const stage = (n) => {
    const r = gitTry(top, ["show", `:${n}:${trackerRel}`]);
    return parseTracker(r.ok ? r.out : "");
  };
  try {
    writeStatus(projectDir, mergeTaskTrackers(stage(1), stage(2), stage(3)));
  } catch {
    return null;
  }
  if (!gitTry(top, ["add", "--", trackerRel]).ok) return null;
  if (conflicted().length) return null;
  const done = gitTry(cwd, ["commit", "--no-edit"]);
  return done.ok ? done : null;
}

function mergeWorktreeTask(arg) {
  // `103`: a freeform run's worktree has no task file or queue entry; it is named by its branch
  // (freeform-<short id>) and merged by exactly the same steps below, minus the "task is done" check.
  const freeform = isFreeformBranch(path.basename(arg));
  const { filename, status } = freeform ? { filename: path.basename(arg), status: "done" } : resolveTaskName(arg);
  const branch = freeform ? filename : worktreeBranchFor(filename);
  if (!branch && /^\d+$/.test(filename))
    refuse(
      `no task numbered ${filename} is in the queue or in branch task-${filename}'s tracker, so it is not "done" — name the task file, or finish the task (and mark it done) first`
    );
  if (!branch) refuse(`"${filename}" has no task number, so it has no task branch`);
  // `388`: the merge writes .git/config only when its clean-up deletes a branch that has a config section; a
  // worker still recorded keeps its branch (`finish-worker` deletes it later), so a Docker merge never does.
  if ((freeform || !workerStillRecorded(filename)) && branchHasConfigSection(branch))
    configLockGate(command, `deleting branch ${branch} and its config section`);
  // `192`: from here every refusal is recorded as the task's landing result.
  if (!freeform) {
    landingTask = filename;
    mergeTaskFile = filename;
  }

  // `288`: the path is chosen from the host's own record, before git runs anywhere. A Docker worker's task
  // gets a git-only landing: hooks and fsmonitor off, no project command, its test record checked first.
  const runtimeNow = freeform ? { runtime: "host", why: "a freeform run has no worker" } : mergeRuntimeFor(filename);
  const gitOnly = runtimeNow.runtime === "docker";
  if (dockerMergeForm && !gitOnly)
    refuse(
      `docker-merge is the sandbox-excluded merge for a Docker worker's task only, and this task's merge runs on the host (${runtimeNow.why}): a host merge runs the project's verify command and regenerate steps, which a sandboxed session can edit`,
      `Next: the user runs the host merge on the host with \`!\`; its exact command: node ${shellQuote(path.join(projectDir, ".claude", "scripts", "maestro-task-status.cjs"))} excluded merge`
    );
  // `330`: a Docker worker's task merged by `merge` inside the sandbox cannot read the user's recorded answers
  // (the home folder is read-denied), so a host-run-change branch the user approved would be refused as unanswered.
  // Its merge is the pinned `docker-merge` exclusion: name it before anything runs.
  if (gitOnly && !dockerMergeForm && sandboxedSession()) {
    const docker = protectedCommand("docker-merge", shellQuote(filename));
    refuse(
      "a Docker worker's task is merged by the docker-merge sandbox exclusion, not by merge inside the sandbox, which cannot read the user's recorded answers",
      docker.startsWith("! ")
        ? `Next: the docker-merge exclusion is not in effect here (/maestro-update writes it); the user runs it on the host:\n  ${docker}`
        : `Next: run the exclusion itself:\n  ${docker}`
    );
  }
  if (gitOnly) hardenGitForUntrustedMerge();
  if (setAsideArgs) setAsideForDockerMerge(arg, branch, setAsideArgs);

  const top = gitTopLevel(gitTry, projectDir);
  const trackerRel = trackerRelPath(top, projectDir);
  const settings = readLandingSettings(projectDir);
  const prefix = projectPrefixFor(gitTry, projectDir);
  const merge = { arg, freeform, filename, status, branch, top, trackerRel, settings, prefix };

  if (runtimeNow.runtime === "unreadable")
    refuse(
      `${runtimeNow.why}. A missing record means a host merge, but one that cannot be read is never taken for "missing"`,
      "Next: the user fixes the permissions of ~/.config/maestro/launches (and the file for this task inside it, owned by the user who launched the worker) or removes the unreadable file only if the task did not run in Docker, then asks for the merge again."
    );
  let checked = mergePreconditions(merge);
  // `284`: read now, from the default branch as it is BEFORE this merge, so a branch that sets or changes the
  // teardown command never has its own one run.
  const teardownCommand = trustedTeardownCommand(gitTry, projectDir, "HEAD");
  if (gitOnly) {
    say(
      `Docker worker's task (${runtimeNow.why}): only git runs, with hooks and fsmonitor off; no project command` +
        (teardownCommand ? " except the default branch's own worktree teardown, when the worktree is removed" : "")
    );
    const plan = trustPlanFor({
      filename,
      branch,
      top,
      prefix,
      runtime: "docker",
      teardownCommand,
      worktree: checked.wtPath,
    });
    if (plan.kind === "refuse") refuse(plan.reason, `Next: ${plan.next}.`, []);
    if (plan.kind === "needs-user")
      refuse(
        `the branch changes files that run in host sessions and the user has not answered for this commit: ${plan.paths.slice(0, 8).join(", ")}${plan.paths.length > 8 ? ", ..." : ""}`,
        `Next: ${plan.next}.`
      );
  }
  // `192`: a background tool writing generated files holds a lock; wait for it, then look again.
  const lock = waitForLocks({
    files: settings.lockFiles.map((f) => path.join(projectDir, f)),
    timeoutSeconds: settings.lockTimeoutSeconds,
    exists: (f) => fs.existsSync(f),
    read: (f) => fs.readFileSync(f, "utf8"),
    now: () => Date.now(),
    sleep: sleepMs,
    log: say,
  });
  if (!lock.ok)
    refuse(
      `lock file(s) still present after waiting ${settings.lockTimeoutSeconds}s: ${lock.held.join(", ")}`,
      "The tool holding the lock is still running, or left it behind. Ask for the merge again once it is released; only the user removes a left-over lock."
    );
  if (lock.waited) checked = mergePreconditions(merge);
  const { target, wtPath, heldRels, bookkeeping } = checked;
  const base = { out: target.branch };

  // `192`: what a failed merge has to leave behind: the checkout as it is right now.
  const start = snapshotCheckout(gitTry, top, prefix, settings);
  // `212`: the untracked files there are now, so a failed merge's stray copies of the branch's new files are told apart.
  const untrackedBefore = new Set(untrackedFiles(top));

  // `209`: the main checkout's leftover bookkeeping (the tracker, .claude/epics/**, .claude/managed-tasks/**, scribe-output/**) is
  // committed first, on its own, naming the branch being merged. Nobody is asked: only these paths.
  if (bookkeeping.length) {
    const made = commitAutoPaths(gitTry, top, bookkeeping, bookkeepingSubject(branch));
    if (!made.ok) refuse(`could not commit the bookkeeping (${made.reason})`, listed(bookkeeping));
    bookkeepingCommit = { top, commit: made.commit };
    say(
      `committed ${bookkeeping.length} bookkeeping path(s) on ${target.branch} as ${made.commit.sha.slice(0, 12)} ("${bookkeepingSubject(branch)}")`
    );
  }

  // `192`: only now, with every precondition met, are the auto-commit paths committed, on their own.
  const toCommit = target.tolerated.filter((rel) => !heldRels.includes(rel) && !bookkeeping.includes(rel));
  if (toCommit.length) {
    const made = commitAutoPaths(gitTry, top, toCommit);
    if (!made.ok) refuse(`could not commit the auto-commit path(s) (${made.reason})`, listed(toCommit));
    autoCommit = { top, commit: made.commit };
    say(
      `committed ${made.commit.paths.length} auto-commit path(s) on ${target.branch} as ${made.commit.sha.slice(0, 12)} ("${AUTO_COMMIT_SUBJECT}")`
    );
  }

  // `192`: the user's never-commit changes step out of git's way until the merge is over.
  const mergeBase = gitTry(top, ["merge-base", "HEAD", branch]).out;
  const onBranch = pathsChangedBetween(gitTry, top, mergeBase, branch);
  // Only those git cannot merge over: a path the merge writes, or one with a staged change.
  const staged = stagedPaths(gitTry, top);
  const moved = heldRels.filter((rel) => !onBranch || onBranch.includes(rel) || staged.includes(rel));
  if (moved.length) {
    const hold = holdPaths(top, moved);
    if (!hold.ok) refuse(hold.reason, listed(moved));
    heldPaths = hold.held;
  }

  const overwritten = overwrittenByMerge(gitTry, top, branch) || [];
  const tracker = overwritten.some((o) => o.rel === trackerRel) ? setAsideTracker(top, trackerRel) : null;

  let merged = gitTry(projectDir, [
    "merge",
    "--no-ff",
    "-m",
    freeform ? `Merge ${branch} (freeform run)` : `Merge ${branch} (${filename})`,
    branch,
  ]);
  // `173`: a conflict in the tracker alone is resolved by merging it task by task; the merge commit
  // then completes. `192`: so are conflicts confined to configured generated paths, by regenerating
  // them. Any other conflicting file still aborts the merge below.
  const sandboxed = (r) => SANDBOX_DENIAL.test(`${r.err}\n${r.out}`);
  let regeneration = null;
  if (!merged.ok) {
    const resolved = resolveTrackerConflict(projectDir, top, trackerRel);
    if (resolved) merged = resolved;
  }
  if (!merged.ok && !sandboxed(merged) && gitTry(projectDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok) {
    const conflicts = conflictedPaths(gitTry, top);
    if (conflicts.length && settings.regenerate.length && !gitOnly) {
      regeneration = regenerateConflicts({
        git: gitTry,
        top,
        prefix,
        settings,
        conflicts,
        run: runRegenerate,
        log: say,
      });
      if (regeneration.ok) {
        // A commit git refuses leaves `merged` not ok: the merge is aborted below like any other.
        merged = gitTry(projectDir, ["commit", "--no-edit"]);
        if (merged.ok)
          say(
            `regenerated and staged ${regeneration.staged.length} generated file(s): ${regeneration.staged.join(", ")}`
          );
      }
    }
  }
  if (!merged.ok) {
    // The tracker set aside above goes back only after any abort: `merge --abort` rewrites it.
    if (sandboxed(merged)) {
      let strays = "";
      if (gitTry(projectDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok)
        gitTry(projectDir, ["merge", "--abort"]);
      else strays = removeStrayCopies(top, branch, untrackedBefore, onBranch);
      if (tracker) tracker.restore();
      if (regeneration && regeneration.ok)
        restoreUserFiles(gitTry, top, regeneration.userFiles, regeneration.overwritten);
      // A half-applied merge may still have to be discarded.
      const aside = keepHeldAside();
      const left = abandonMerge("git could not write into the main checkout (sandbox)");
      process.stdout.write(
        `Maestro tasks: merge SANDBOX-BLOCKED — git could not write into the main checkout (${merged.err.split("\n")[0] || "write denied"}). ` +
          `Do NOT retry it from this session. Check \`git -C ${shellQuote(projectDir)} status\` for a half-applied merge, then ask the user to run:\n` +
          `  ${protectedCommand("merge", shellQuote(filename))}\n${strays}${aside}${left}`
      );
      process.exit(1);
    }
    // Repo paths (relative to `top`), the form generatedLibResolution matches. A regeneration that
    // went wrong may have staged nothing, so the unmerged list is still complete.
    const conflicts = conflictedPaths(gitTry, top);
    const mergeStarted = gitTry(projectDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok;
    const committed = autoCommit ? autoCommit.commit.paths.filter((p) => conflicts.includes(p)) : [];
    // `192`: what the regenerate command changed goes back first, or `merge --abort` refuses over it.
    if (regeneration && !regeneration.ok) undoRegeneration(gitTry, top, prefix, settings, regeneration);
    let stuck = "";
    if (mergeStarted) {
      const abort = gitTry(projectDir, ["merge", "--abort"]);
      if (!abort.ok)
        stuck = `note: \`git merge --abort\` failed (${abort.err.split("\n")[0]}); the main checkout is still mid-merge. Show the user \`git -C ${shellQuote(projectDir)} status\` before anything else.\n`;
    }
    // `212`: a merge git stopped before it began (no MERGE_HEAD) may have written some of the branch's new files.
    const strays = mergeStarted ? "" : removeStrayCopies(top, branch, untrackedBefore, onBranch);
    if (tracker) tracker.restore();
    // Still mid-merge: whatever settles it may reset the files, so the saved copy stays out of it.
    if (stuck) {
      stuck += keepHeldAside();
    }
    // `173`: a file rewritten after the check above (a background tool racing the merge) still gets
    // the named refusal, from git's own list.
    const raced = conflicts.length ? [] : parseOverwriteError(`${merged.err}\n${merged.out}`);
    if (raced.length) {
      refuse(
        `${raced.length} locally modified file(s) in the main checkout (${projectDir}) would be overwritten by merging ${branch} (changed while the merge started)`,
        formatOverwriteRefusal(
          top,
          branch,
          compareWithBranch(gitTry, top, branch, raced),
          selfCommand(`merge-plan ${shellQuote(filename)}`)
        )
      );
    }
    const why = conflicts.length
      ? `conflict merging ${branch}: ${conflicts.join(", ")}`
      : `merge of ${branch} did not complete (${merged.err.split("\n")[0] || "git refused"})`;
    const left = abandonMerge(why);
    // The user's untracked and ignored files git or a regeneration (whose merge then failed) wrote.
    const putAgain = [];
    if (regeneration && regeneration.ok)
      putAgain.push(...restoreUserFiles(gitTry, top, regeneration.userFiles, regeneration.overwritten).restored);
    else if (regeneration) putAgain.push(...regeneration.restored);
    const wrote = (rel) => (onBranch || []).some((file) => rel === file || rel.startsWith(`${file}/`));
    const byMerge = changedUserFiles(top, start.userFiles).filter(wrote);
    putAgain.push(...restoreUserFiles(gitTry, top, start.userFiles, byMerge).restored);
    // "unchanged" is said only after looking, and only about what was looked at.
    const end = snapshotCheckout(gitTry, top, prefix, settings);
    const differs = checkoutDifferences(top, start, end);
    const ran = !!regeneration && (regeneration.ok || regeneration.ran);
    const unchecked = [...new Set([...start.userFiles.unchecked, ...end.userFiles.unchecked])].filter(
      (u) => ran || (onBranch || []).some((rel) => rel === u || (u.endsWith("/") && rel.startsWith(u)))
    );
    const leftover =
      (putAgain.length
        ? `The failed merge had changed these untracked or ignored file(s); they were put back:\n${briefly(putAgain)}\n`
        : "") +
      (differs.length
        ? `note: the main checkout (${projectDir}) is NOT as it was before this merge; show the user:\n${briefly(differs, 50)}\n`
        : "") +
      notChecked(projectDir, unchecked) +
      keptForUnrestored(top, regeneration) +
      strays;
    const verdict = (whole, partly) => (differs.length ? "see the note below" : unchecked.length ? partly : whole);
    const intact = `${wtPath ? `the worktree (${wtPath}) and ` : ""}branch ${branch} ${wtPath ? "are" : "is"} intact`;
    if (conflicts.length) {
      process.stdout.write(
        `Maestro tasks: merge CONFLICT merging ${branch} into ${base.out} (origin/HEAD). ` +
          (stuck
            ? `The merge could NOT be aborted: the main checkout is still mid-merge (see the note below); ${intact}.\n`
            : `The merge was aborted; ${verdict(`${base.out} is ${putAgain.length ? "back as it was" : "unchanged"}`, `every file that was checked in ${base.out} is as it was (see the note below for the rest)`)}, and ${intact}.\n`) +
          `Conflicting files:\n${listed(conflicts)}\n` +
          (regeneration && !regeneration.ok
            ? `Regenerating did not resolve it: ${regeneration.reason}:\n${listed(regeneration.files)}\n`
            : "") +
          // The advice on resolving assumes an aborted merge.
          (gitOnly
            ? "This Docker worker's merge runs no project command, so nothing was regenerated; the conflict goes back to the worker with the merge undone. It resolves it in its merge turn: commit approval for its current commit, merge of the handed commit (never a rebase), tested, then the merge approval.\n"
            : "") +
          (stuck
            ? ""
            : (committed.length
                ? `These conflicting files hold changes that were uncommitted in the main checkout, so ${base.out} does not have them yet:\n${listed(committed)}\nCommit them on ${base.out} (the user approves it) before merging ${base.out} into the branch.\n`
                : "") +
              (wtPath
                ? `To resolve: in ${wtPath} run \`git merge ${base.out}\`, fix those files, commit, then ask for the merge again.`
                : `To resolve: switch to ${branch}, run \`git rebase ${base.out}\` (or \`git merge ${base.out}\`), fix those files, commit, switch back, then ask for the merge again.`) +
              ` Do NOT resolve them for the user without asking.\n` +
              (generatedLibResolution(conflicts, wtPath) || "")) +
          stuck +
          left +
          leftover
      );
    } else {
      process.stdout.write(
        `Maestro tasks: merge of ${branch} into ${base.out} (origin/HEAD) did not complete (${merged.err.split("\n")[0] || "git refused"}); ${stuck ? "the main checkout is still mid-merge (see the note below)" : verdict(putAgain.length ? "everything is back as it was" : "nothing changed", "nothing that was checked changed (see the note below for the rest)")}, ${wtPath ? "worktree and " : ""}branch intact.\n${stuck}${left}${leftover}`
      );
    }
    mergeOutcome = {
      kind: "refused",
      reason: why,
      // `238`: a conflict is the worker's to resolve on its branch; a merge git would not complete is not.
      ...(conflicts.length ? { workerFixes: true, paths: conflicts } : {}),
    };
    process.exit(1);
  }
  // Landed: nothing from here on takes the auto-commit back or records a refusal.
  autoCommit = null;
  bookkeepingCommit = null;
  landingTask = null;
  const mergeSha = gitTry(projectDir, ["rev-parse", "HEAD"]).out;
  mergeOutcome = { kind: "merged", sha: mergeSha.slice(0, 12) };

  // `173`: merged. The main checkout's own tracker changes (set aside before the merge) go back on top
  // of the merged tracker, task by task, FIRST: nothing below may run between a landed merge and
  // this, or a failure there would leave those changes only in the backup.
  const notes = [];
  if (tracker) {
    const err = tracker.reapply();
    if (err) notes.push(err);
  }
  const unreturned = releaseHeld();
  if (unreturned) notes.push(unreturned.replace(/^note: /, "").trimEnd());
  const asNote = (text) => text && notes.push(text.replace(/^note: /, "").trimEnd());
  const byCommand = regeneration ? regeneration.overwritten : [];
  if (regeneration) {
    asNote(keepEarlierCopies(top, regeneration.userFiles, byCommand, "the regenerate command"));
    asNote(notChecked(top, regeneration.userFiles.unchecked));
  }
  const byGit = overwrittenByGitSince(gitTry, top, start.userFiles).filter(
    (rel) => !byCommand.includes(rel) && !moved.includes(rel)
  );
  asNote(keepEarlierCopies(top, start.userFiles, byGit, `merging ${branch}`));
  asNote(goneUnread(top, start.userFiles, `merging ${branch}`));
  const keptOver = moved.filter((rel) => (onBranch || []).includes(rel));
  if (keptOver.length)
    notes.push(
      `kept your local copy of ${keptOver.join(", ")} (never committed); the version ${branch} committed is in the merge commit`
    );

  // Clean up: the worktree (no --force: git itself refuses if something is left), the
  // branch (-d: only deletes a fully merged branch), and any session pointer aimed at the worktree.
  const keepFor = freeform ? null : workerStillRecorded(filename);
  const { rm, kept, tornDown } = cleanUpTaskCheckout({
    wtPath,
    branch,
    notes,
    hostCommands: true,
    keepFor,
    task: freeform ? null : filename,
    teardownCommand,
  });
  if (target.untracked.length)
    notes.push(
      `the main checkout also holds ${target.untracked.length} untracked path(s) (e.g. ${target.untracked[0]}), so the verified tree is the merge plus those`
    );
  // `146`: the work is merged now, so clear `unmerged` and recompute the cascade: an epic task that
  // was waiting on this one becomes ready. `192`: with the landing result `merged` and the commit.
  let cascade = "";
  if (!freeform) {
    try {
      const r = markMerged(projectDir, filename, mergeSha);
      if (r.done) cascade = `\n  Marked "${filename}" merged — ${summary(r.map)}`;
    } catch (err) {
      notes.push(`could not clear the unmerged flag (${err.message}) — run \`mark-merged ${filename}\``);
    }
  }
  // `212`: the landing record is committed on its own, so nothing of Maestro's is left uncommitted.
  const recorded = freeform ? "" : commitLandingRecordLine(top, [trackerRel], filename);
  process.stdout.write(
    `Maestro tasks: merged ${branch} into ${base.out} (origin/HEAD)` +
      (wtPath && rm.ok
        ? `; removed worktree ${wtPath} and branch ${branch}.`
        : kept
          ? `; kept worktree ${wtPath} and branch ${branch} (see the note below).`
          : rm.ok
            ? `; deleted branch ${branch}.`
            : ".") +
      cascade +
      (recorded ? `\n  ${recorded}` : "") +
      (notes.length ? `\n  note: ${notes.join("\n  note: ")}` : "") +
      "\n  Nothing was pushed.\n"
  );
  // `288`: a Docker worker's merge runs no project command on the host: the worker's recorded run stands in.
  if (gitOnly) {
    process.stdout.write(
      `Maestro tasks: ${tornDown ? "apart from the worktree teardown, " : ""}no project command was run on the host for this Docker worker's merge. The result rests on the worker's own recorded test run (its claim), which the host checked against git only.\n`
    );
    return 0;
  }
  // `298`: the full verification runs once per landing. A host worker that ran it on exactly this code has
  // recorded it, so it is not run again; in any doubt it is (`170`: with the project's own command).
  const skip = freeform ? null : hostVerifySkip(filename, top, prefix, mergeSha);
  if (skip?.line) {
    process.stdout.write(`Maestro tasks: ${skip.line}\n`);
    return 0;
  }
  if (skip?.why) process.stdout.write(`Maestro tasks: the recorded run does not stand in: ${skip.why}\n`);
  return verifyMerged();
}

// `298`: { line } when the worker's recorded green run covers the merged commit, { why } when a record exists
// and does not, null when there is none. The runtime was decided before this and is never reconsidered.
function hostVerifySkip(filename, top, prefix, mergeSha) {
  try {
    const lib = epicLibFor288();
    // `420`: a task in no epic reads its own git-ignored record. This runs only for a merge that runs as a host
    // task; a Docker task's merge never gets here (`trustPlanFor` reads `readTestRecord`, none without an epic).
    const record = lib.epicSlugForTask(projectDir, filename)
      ? lib.readTestRecord(projectDir, filename)
      : lib.readLoneTestRecord(projectDir, filename);
    if (!record) return null;
    const plan = lib.planHostVerify(record, codeMovedBetween(top, record.commit, mergeSha, prefix));
    return plan.skip ? { line: plan.line } : { why: plan.why };
  } catch (err) {
    return { why: `the record could not be read (${err.message})` };
  }
}

// `210`: the clean-up after a task's work is on the default branch, shared by `merge` and
// `mark-merged`: the worktree (no --force: git itself refuses if something is left; session state is
// brought home first), the branch (-d: only deletes a fully merged branch) and any session pointer
// aimed at the worktree. `forceBranchHint` (a squash or rebase merge leaves the branch "not fully
// merged") skips -d and names the exact `branch -D` command instead of forcing it; `hostCommands`
// prints the exact `!` command when the worktree removal is blocked. Returns { rm }.
//
// `238`: `keepFor` ({ epic, name } of the worker still recorded for the task) keeps the worktree, and with
// it the branch git will not delete while it is checked out: the worker's ephemeral session log lives
// there until the manager has run its post-mortem, and `maestro-epic.cjs finish-worker` removes both.
//
// `284`: `teardownCommand` (the project's `landing.worktree_teardown`, from `trustedTeardownCommand`) runs on a
// clean worktree before its ignored files are deleted: a teardown often reads them. A failure is a note, never
// a stop. In a container it is not run: the worktree is kept, because the teardown needs it, and the host
// commands are printed. Returns { rm, kept, tornDown }.
function cleanUpTaskCheckout({
  wtPath,
  branch,
  notes,
  forceBranchHint = false,
  hostCommands = false,
  keepFor = null,
  task = null,
  teardownCommand = null,
}) {
  let rm = { ok: true };
  const branchFlag = forceBranchHint ? "-D" : "-d";
  let teardown = { kind: "none" };
  if (wtPath && keepFor) {
    notes.push(
      `kept worktree ${wtPath} and branch ${branch}: worker "${keepFor.name}" is still recorded in epic "${keepFor.epic}", and its session log is there until the post-mortem. \`finish-worker ${keepFor.epic} ${keepFor.name}\` removes them`
    );
    return { rm: { ok: false }, kept: true };
  }
  if (wtPath) {
    // `worktree` moved the session's state (log.jsonl included) into the worktree; removing it would
    // delete the log before SessionEnd, leaving /maestro-post-mortem nothing to read. Bring it home.
    const restored = restoreSessionsFrom(wtPath);
    if (restored.error) notes.push(`could not copy session state back from the worktree (${restored.error})`);
    if (restored.skipped?.length)
      notes.push(
        `left out of the session state copied back from the worktree, never read: ${leftOutText(restored.skipped)} (a link or a non-regular file in a session folder is not Maestro's)`
      );
    // `429`: a refused copy keeps the worktree, so the state it holds is not deleted with it.
    if (restored.refused?.length) {
      notes.push(
        `kept worktree ${wtPath} and branch ${branch}: its session state was NOT copied back into the main checkout, and removing the worktree would delete it. ${restored.refused.join("; ")}. ` +
          (task
            ? `Once the link is removed, \`mark-merged ${task}\` copies the state back and removes them`
            : `Once the link is removed and you have what you need from it, remove them yourself:\n  git -C ${shellQuote(projectDir)} worktree remove ${shellQuote(wtPath)}\n  git -C ${shellQuote(projectDir)} branch ${branchFlag} ${branch}`)
      );
      return { rm: { ok: false }, kept: true, tornDown: false };
    }
    teardown = tearDownWorktree({
      git: gitTry,
      run: (command, cwd, env) => runProjectCommand(spawnSync, command, cwd, env),
      root: projectDir,
      command: teardownCommand,
      worktree: wtPath,
      branch,
      task,
      // `289`: the excluded docker-merge never runs the teardown (committed text a host session can move
      // main's refs to): it keeps the worktree and prints the host commands, as a container does.
      inContainer: containerWorkerReason() !== null || dockerMergeForm,
      branchFlag,
    });
    if (teardown.kind !== "none") notes.push(teardown.note);
    if (teardown.kind === "handed") return { rm: { ok: false }, kept: true, tornDown: false };
    // `282`: the same check `git worktree remove` makes (no tracked or untracked changes) comes first; only
    // a clean worktree has its git-ignored files (a Rust `target/` is 20-35 GB) deleted before the removal,
    // so a removal that then fails half-way leaves almost nothing on disk. A worktree with changes is left
    // untouched and the removal below refuses it with the usual note.
    const ignoredNote = deleteIgnoredFiles(wtPath);
    if (ignoredNote) notes.push(ignoredNote);
    rm = gitTry(projectDir, ["worktree", "remove", wtPath]);
    if (!rm.ok) {
      notes.push(`could not remove worktree ${wtPath} (${rm.err.split("\n")[0]}) — remove it yourself when sure`);
      if (hostCommands)
        notes.push(
          `if the sandbox blocked it, run on the host:\n  ! git -C ${shellQuote(projectDir)} worktree remove ${shellQuote(wtPath)}\n  ${afterFailedRemoval(projectDir, branch, teardown, branchFlag)}`
        );
    }
  }
  if (rm.ok) {
    if (forceBranchHint) {
      notes.push(
        `kept branch ${branch}: it was merged as a different commit (squash or rebase), so git sees it as not fully merged. Delete it yourself when sure:\n  git -C ${shellQuote(projectDir)} branch -D ${branch}`
      );
    } else {
      const del = gitTry(projectDir, ["branch", "-d", branch]);
      if (!del.ok) notes.push(`could not delete branch ${branch} (${del.err.split("\n")[0]})`);
    }
  }
  if (wtPath && rm.ok) dropPointersTo(wtPath);
  // `282`: the task's checkout is gone, so are the container node_modules of a worker no epic record can
  // name (see removeLandedTaskModules); a worker still recorded is kept above and left to `finish-worker`.
  if (task && rm.ok) {
    try {
      require("./lib/maestro-epic.cjs").removeLandedTaskModules(projectDir, task);
    } catch (err) {
      notes.push(`could not remove the worker's container node_modules for ${task} (${err.message})`);
    }
  }
  return { rm, tornDown: teardown.kind === "ran" };
}

// `282`: delete every git-ignored file of the task worktree `wtPath`, but only after confirming it has no
// tracked or untracked changes (`git status --porcelain`, the check `git worktree remove` makes; ignored files do
// not show). Never the main checkout. Returns a note when the deletion failed, else "".
function deleteIgnoredFiles(wtPath) {
  if (path.resolve(wtPath) === path.resolve(projectDir)) return "";
  const status = gitTry(wtPath, ["status", "--porcelain"]);
  if (!status.ok || status.out.trim()) return "";
  const clean = gitTry(wtPath, ["clean", "-ffdXq"]);
  return clean.ok ? "" : `could not delete the ignored files of ${wtPath} (${clean.err.split("\n")[0]})`;
}

// Every check `merge` makes before it changes anything; refuses (and exits) on the first that fails.
// `192`: run again after a lock wait, because the checkout may have changed while waiting.
function mergePreconditions({ freeform, filename, status, branch, top, trackerRel, settings, prefix }) {
  // `170`: the TARGET first. A merge lands in whatever the main checkout has checked out, so it
  // runs only on the default branch, with no tracked changes beyond Maestro's own state files and
  // (`192`) the project's auto-commit paths.
  refuseOverLeftBackup(top);
  const never = (rel) => isNeverCommitPath(rel, prefix, settings);
  const tolerate = (rel) => never(rel) || isAutoCommitPath(rel, prefix, settings);
  // `209`: bookkeeping never makes the target "dirty"; `merge` commits it itself before merging.
  const isBookkeeping = (rel) => isBookkeepingPath(rel, prefix, trackerRel);
  const target = checkTargetCheckout(gitTry, projectDir, { tolerate, bookkeeping: isBookkeeping });
  const bookkeeping = target.ok ? bookkeepingChanges(gitTry, top, prefix, trackerRel).filter((rel) => !never(rel)) : [];
  if (!target.ok) {
    // `173`: tracked changes the merge would overwrite are named one by one, each compared with the
    // branch's copy, with the commands that resolve them. Nothing is restored or stashed here.
    if (target.kind === "dirty" && branchExists(branch)) {
      const mine = (dirtyTrackedPaths(gitTry, projectDir) || []).filter(tolerate);
      refuseOverwritten(
        top,
        branch,
        overwrittenByMerge(gitTry, top, branch, [trackerRel, ...mine]) || [],
        target.paths,
        filename
      );
    }
    refuse(target.message, targetCheckoutHint(target, selfCommand(`merge-plan ${shellQuote(filename)}`)));
  }

  // `173`: a task committed on its branch in the main checkout carries its `done` in the branch's
  // tracker; after switch-back the default branch's tracker does not have it yet. The branch's word
  // is enough: the merge brings that tracker change in itself, so no manual `done` is needed first.
  const doneOnBranch =
    !freeform &&
    status !== "done" &&
    branchExists(branch) &&
    trackerMarksDone(gitTry, top, branch, trackerRel, filename);
  if (status !== "done" && !doneOnBranch) {
    refuse(
      `"${filename}" is ${status ? `"${status}"` : "not in the queue"}, not "done" — finish the task (and mark it done) first`,
      undefined,
      []
    );
  }
  if (!branchExists(branch)) refuse(`branch ${branch} does not exist`);
  // `170`: a branch with no worktree (the task was committed on task-NNN in the main checkout, then
  // the checkout switched back) is merged the same way; only the worktree checks and removal are skipped.
  const wtPath = worktreeForBranch(branch);
  if (wtPath && path.resolve(wtPath) === path.resolve(projectDir))
    refuse(`branch ${branch} is checked out in the main checkout itself`);

  if (wtPath) {
    // Uncommitted work in the worktree would be thrown away by the removal. Untracked
    // .claude/maestro.json is the copy `worktree` made; everything else gitignored never shows here.
    const dirty = gitTry(wtPath, ["status", "--porcelain"]);
    if (!dirty.ok) refuse(`could not read the worktree ${wtPath} (${dirty.err})`);
    // `365`: the tolerated lines are `isToleratedWorktreeStatusLine`'s, the one definition the merge-request check shares.
    const dirtyLines = dirty.out.split("\n").filter((l) => l && !isToleratedWorktreeStatusLine(l));
    if (dirtyLines.length) {
      const dirtyPaths = dirtyLines.map((l) => l.slice(3).trim());
      refuse(
        `worktree ${wtPath} has uncommitted changes (${dirtyLines.length} path(s): ${briefList(dirtyPaths)}) — commit or discard them first`,
        `Uncommitted paths:\n${listed(dirtyPaths)}\n` +
          commitSuggestion(
            freeform ? null : filename,
            branch,
            wtPath,
            dirty.out.split("\n").includes("?? .claude/maestro.json")
          ),
        dirtyPaths
      );
    }

    // `163`: ignored paths that exist only in the worktree are not in the commit and die with the
    // worktree. Stop with the list unless the user waived it (task or freeform branch alike).
    if (!process.argv.slice(2).includes("--accept-ignored")) {
      // `173`: the worktree is a checkout of the whole repository, so its paths are repo paths and are
      // looked up in the main checkout's top level, not in the project directory below it.
      const lost = ignoredOnlyInWorktree(gitTry, top, wtPath);
      if (lost.length) {
        refuse(
          `${lost.length} ignored path(s) exist only in the worktree ${wtPath} and would be lost`,
          formatIgnoredNotice(lost, wtPath).trimEnd()
        );
      }
    }
  }

  const untracked = collidingUntracked(top, branch);
  const colliding = untracked.filter((c) => !never(c.rel));
  if (colliding.length) {
    refuse(
      `${colliding.length} untracked file(s) in the main checkout (${top}) would be overwritten by the merge`,
      colliding
        .map((c) =>
          c.identical
            ? `  ${c.rel} — identical to ${branch}'s copy (safe to delete)`
            : `  ${c.rel} — DIFFERENT from ${branch}'s copy (needs a look before deleting)`
        )
        .join("\n") + "\nDelete or move each one (the user decides), then ask for the merge again."
    );
  }

  // `173`: Maestro's own state files are allowed to be dirty on the target, but git still refuses to
  // overwrite one the branch also changes. The TASK TRACKER is Maestro's to merge; any other such
  // file is named, with the resolving commands, before git gets to refuse it bare. `192`: except the
  // auto-commit paths, which are committed before the merge.
  refuseOverwritten(
    top,
    branch,
    overwrittenByMerge(gitTry, top, branch, [trackerRel, ...target.tolerated]) || [],
    [],
    filename
  );
  const heldRels = [...target.tolerated, ...untracked.map((c) => c.rel)].filter(never);
  return { target, wtPath, heldRels, bookkeeping };
}

// `221`: the first test or source file a failing verification run names: vitest's "FAIL <file>" or
// "❯ <file>", else the first "<file>:<line>" location outside node_modules.
function failingFileOf(output) {
  const text = output.replace(new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g"), "");
  const fail = text.match(/(?:FAIL|❯)\s+(\S+\.[cm]?[jt]sx?)/);
  if (fail) return fail[1];
  for (const m of text.matchAll(/([\w./@-]+\.[cm]?[jt]sx?):\d+/g)) if (!m[1].includes("node_modules")) return m[1];
  return null;
}

// `238`: the worker still recorded (not finished) for the task in its epic, as { epic, name }, or null.
// A task in no epic, or whose worker was finished, has nobody to keep the worktree for.
function workerStillRecorded(filename) {
  try {
    return require("./lib/maestro-epic.cjs").activeWorkerOfTask(projectDir, filename);
  } catch {
    return null;
  }
}

// `221`: the host tells a containerized worker what `merge` did, as a [manager message] line typed
// into its recorded pane, and marks the task's merge-request report acknowledged. A host worker is
// unchanged. Runs when the command ends, so every exit path (merged, refused, verify failed) reports.
function deliverMergeOutcome() {
  if (!mergeOutcome || !mergeTaskFile) return;
  try {
    const lib = require("./lib/maestro-epic.cjs");
    if (lib.isContainerWorker()) return;
    // `238`: a refusal whose cause is on the host or in the main checkout is not the worker's to fix: it hears nothing.
    if (lib.mergeOutcomeNotifiesWorker(mergeOutcome)) {
      const text = lib.mergeOutcomeMessage(mergeTaskFile, mergeOutcome);
      process.stdout.write(lib.deliveryReport(lib.deliverToWorker(projectDir, mergeTaskFile, text), mergeTaskFile));
    }
    const acked = lib.acknowledgeMergeRequestReports(projectDir, mergeTaskFile, "host merge");
    if (acked.length)
      process.stdout.write(`Maestro tasks: acknowledged the merge request report ${acked.join(", ")}.\n`);
  } catch (err) {
    process.stdout.write(`Maestro tasks: could not tell the worker the merge outcome (${err.message}).\n`);
  }
}

// ── Docker workers' merges (`288`) ────────────────────────────────────────

const epicLibFor288 = () => require("./lib/maestro-epic.cjs");

// Every git call of this process and its children runs with hooks and fsmonitor off, so a merge of a
// Docker worker's task can never execute code the worker's branch brought. Set through git's own
// command-line config environment, which an existing config (including a worker-written one) cannot override.
function hardenGitForUntrustedMerge() {
  const n = Number(process.env.GIT_CONFIG_COUNT) || 0;
  [
    ["core.hooksPath", "/dev/null"],
    ["core.fsmonitor", "false"],
  ].forEach(([key, value], i) => {
    process.env[`GIT_CONFIG_KEY_${n + i}`] = key;
    process.env[`GIT_CONFIG_VALUE_${n + i}`] = value;
  });
  process.env.GIT_CONFIG_COUNT = String(n + 2);
}

// `388`: the set-aside half of the one exempt `docker-merge --set-aside` command. `paths` must be exactly the
// set-aside paths `merge-plan` finds now; they go into the stash named `maestro-merge-<branch>` (git's hooks and
// fsmonitor are already off: `hardenGitForUntrustedMerge`, the pinned run), and an exit hook puts them back whatever
// the merge does. A conflict on that restore keeps the stash, named, and never drops it.
function setAsideForDockerMerge(arg, branch, paths) {
  const top = gitTopLevel(gitTry, projectDir);
  const built = buildMergePlan(arg);
  const planned = built.plan ? built.plan.changes.filter((c) => c.kind === "set-aside").map((c) => c.rel) : [];
  const same = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
  if (!paths.length || !same(paths, planned))
    refuse(
      `the paths given to set aside (${paths.join(", ") || "none"}) are not the ones merge-plan finds now (${planned.join(", ") || "none"})`,
      "Next: run merge-plan again and run the merge command it prints."
    );
  const stash = mergeStashName(branch);
  const listed = gitTry(top, ["stash", "list", "--format=%gd %H %gs", `--grep-reflog=${stash}`]);
  if (!listed.ok)
    refuse(
      `git could not list the stashes (${listed.err.split("\n")[0]})`,
      "Next: tell the user; nothing was set aside."
    );
  const git = `git -C ${shellQuote(top)}`;
  // q060: a refusal that leaves the user's files in a stash names every such entry and the command that restores it.
  // The entries named exactly `stash` (subject "On <branch>: <name>"): --grep-reflog only narrows the list, as it
  // matches a substring, so maestro-merge-task-0010 would count as task-001's.
  const entriesOf = (out) =>
    out
      .split("\n")
      .map((l) => l.split(" "))
      .filter((w) => w[1] && w.slice(2).join(" ").endsWith(`: ${stash}`))
      .map((w) => [w[0], w[1]]);
  const restoreEach = (entries) =>
    `Next: the user restores them, one command per kept entry: ${entries.map((w) => `\`${git} stash apply ${w[1]}\` (${w[0]})`).join(", ")}; they are never dropped. Then run merge-plan again.`;
  const earlier = entriesOf(listed.out);
  if (earlier.length)
    refuse(
      `a stash named ${stash} from an earlier merge is still kept (${earlier.map((w) => w[0]).join(", ")})`,
      restoreEach(earlier)
    );
  const pushed = gitTry(top, ["stash", "push", "-m", stash, "--", ...paths]);
  if (!pushed.ok)
    refuse(
      `setting aside ${paths.join(", ")} in stash ${stash} failed (${pushed.err.split("\n")[0]})`,
      "Next: tell the user; run merge-plan again once the cause is fixed."
    );
  // The stash stack is shared with every worktree and session, and a push with nothing to save exits 0 without an
  // entry, so `refs/stash` may name someone else's stash. Ours is the one entry carrying its name (none did before).
  const made = gitTry(top, ["stash", "list", "--format=%gd %H %gs", `--grep-reflog=${stash}`]);
  // The push exited 0, so git may hold the paths in a stash: every refusal from here names it and its restore command.
  if (!made.ok)
    refuse(
      `setting aside ${paths.join(", ")} in stash ${stash}: git stashed them but could not list the stashes to check the entry (${made.err.split("\n")[0]})`,
      `Next: the user finds the entry named ${stash} with \`${git} stash list --format='%gd %H %gs'\` and restores the files with \`${git} stash apply <its commit>\`; it is never dropped. Then run merge-plan again.`
    );
  const entries = entriesOf(made.out);
  if (!entries.length)
    refuse(
      `setting aside ${paths.join(", ")} made no stash named ${stash} (the paths no longer differ)`,
      "Next: run merge-plan again and run the merge command it prints."
    );
  if (entries.length > 1)
    refuse(
      `setting aside ${paths.join(", ")} made more than one stash named ${stash} (${entries.map((w) => `${w[0]} ${w[1]}`).join(", ")})`,
      restoreEach(entries)
    );
  const sha = entries[0][1];
  say(`set aside ${paths.join(", ")} in stash ${stash}; it is restored after the merge`);
  process.on("exit", () => restoreDockerMergeStash(top, stash, sha));
}

// `388`: put the set-aside stash back (found by its commit, never by position: other sessions share the stack).
function restoreDockerMergeStash(top, stash, sha) {
  const list = gitTry(top, ["stash", "list", "--format=%gd %H"]);
  const ref = list.ok
    ? (list.out
        .split("\n")
        .map((l) => l.trim().split(" "))
        .find((w) => w[1] === sha) || [])[0]
    : undefined;
  const keep = `git keeps them in stash ${stash}${ref ? ` (${ref})` : ""}: see \`git -C ${shellQuote(top)} stash list\`. Name it to the user and stop; never drop it.`;
  if (!ref) {
    process.stdout.write(
      `Maestro tasks: the set-aside changes were NOT restored: ${list.ok ? "no entry in the stash list is" : `git could not list the stashes (${list.err.split("\n")[0]}) to find`} their stash commit ${sha} (${stash}). ` +
        `That commit still holds them: \`git -C ${shellQuote(top)} stash apply ${sha}\` puts them back. Name it to the user and stop; never drop it.\n`
    );
    process.exitCode = 1;
    return;
  }
  const popped = gitTry(top, ["stash", "pop", ref]);
  process.stdout.write(
    popped.ok
      ? `Maestro tasks: restored the set-aside changes from stash ${stash}.\n`
      : `Maestro tasks: restoring the set-aside changes conflicted (${popped.err.split("\n")[0]}). ${keep}\n`
  );
  // The merge landed, but the run is not a success: node exits with the exit code a listener sets.
  if (!popped.ok) process.exitCode = 1;
}

// `288`: the runtime this task's landing is chosen from. The container writes the epic state, the tracker
// and the test record, so none of them decides in its favour: the host launcher's record does, and with
// nothing recorded and no Docker worker named, the task is a host merge, as before; a launch record or its folder that cannot be read refuses ("unreadable").
function mergeRuntimeFor(filename) {
  try {
    return epicLibFor288().mergeRuntimeOf(projectDir, filename);
  } catch (err) {
    return {
      runtime: "unreadable",
      why: `the runtime could not be read (${err.message})`,
    };
  }
}

// `315`: whether the task has a recorded host worker that takes the merge turn. Unreadable reads as false,
// which keeps the host rebase steps the plan printed before.
function hostTaskWorkerFor(filename) {
  try {
    const lib = epicLibFor288();
    return typeof lib.isHostTaskWorker === "function" && lib.isHostTaskWorker(projectDir, filename);
  } catch {
    return false;
  }
}

function showGit(top, ref, rel) {
  const r = gitTry(top, ["show", `${ref}:${rel}`]);
  return r.ok ? r.out : null;
}

// The paths that differ between two commits outside Maestro's bookkeeping (stamp-only skill changes
// included in it), or null when git cannot tell.
function codeMovedBetween(top, from, to, prefix) {
  const lib = epicLibFor288();
  // `314`: the closing `--` keeps a revision that is also a tracked path (`dev` beside `dev/`) unambiguous.
  const diff = gitTry(top, ["diff", "--no-renames", "--name-only", "-z", from, to, "--"]);
  if (!diff.ok) return null;
  return lib.movedOutsideBookkeeping(
    diff.out.split("\0").filter(Boolean),
    (rel) => {
      const before = showGit(top, from, rel);
      const after = showGit(top, to, rel);
      return before !== null && after !== null && lib.isStampOnlyChange(before, after);
    },
    prefix
  );
}

// `288`: what a Docker worker's landing may do, computed from git and the host's own records.
// `284`: the worktree teardown runs in the main checkout after the merge, so the files it may run (a justfile, a
// script) are the branch's when the branch changed them: those need the user's answer too.
function trustPlanFor({ filename, branch, top, prefix, runtime, teardownCommand = null, worktree = null }) {
  const lib = epicLibFor288();
  const branchTip = gitTry(top, ["rev-parse", "--verify", "--quiet", `${branch}^{commit}`]).out;
  // `385`: a stale container's `.tested/` file counts for a Docker task; the one on the branch tip wins.
  const record = lib.readTestRecord(projectDir, filename, branchTip || null);
  const slug = lib.epicSlugForTask(projectDir, filename);
  const pre = prefix ? `${prefix.replace(/\/+$/, "")}/` : "";
  let movedOutside = null;
  if (record && gitTry(top, ["merge-base", "--is-ancestor", record.base, "HEAD"]).ok)
    movedOutside = codeMovedBetween(top, record.base, "HEAD", prefix);
  // What the branch changes against the default branch, read from git and never from the report.
  const mergeBase = gitTry(top, ["merge-base", "HEAD", branch]).out;
  const changed = gitTry(top, ["diff", "--no-renames", "--name-only", "-z", mergeBase, branch, "--"])
    .out.split("\0")
    .filter(Boolean);
  const settingsTexts = [];
  for (const ref of ["HEAD", branch]) {
    const text = showGit(top, ref, `${pre}.claude/settings.json`);
    if (text !== null) settingsTexts.push(text);
  }
  const hooksPath = gitTry(top, ["config", "--local", "--get", "core.hooksPath"]);
  const gitHooksDirs =
    hooksPath.ok && hooksPath.out && !path.isAbsolute(hooksPath.out) ? [path.posix.join(pre, hooksPath.out)] : [];
  const hookFiles = lib.hookFilesFromSettings(settingsTexts).map((f) => pre + f);
  const hostRunPaths = [
    ...new Set([
      ...lib.classifyHostRun(changed, hookFiles, { prefix, gitHooksDirs }),
      ...(teardownCommand
        ? teardownRunFiles(teardownCommand, changed, prefix, { root: projectDir, top, worktree })
        : []),
    ]),
  ];
  return lib.planTrust({
    runtime,
    record,
    branchTip,
    movedOutside,
    hostRunPaths,
    userApproved: hostRunPaths.length ? lib.userApprovedMerge(projectDir, filename, branchTip) : false,
    steps: {
      test: !slug
        ? `this task ran in Docker but is in no epic, so there is nowhere to record its suite run: the user or the manager adds it to an epic (\`maestro-epic.cjs create <epic>\` when there is none, then \`maestro-epic.cjs link <epic> ${filename}\`), gives the worker the merge turn (maestro-epic.cjs merge-turn ${filename} --base <default-branch sha>), the worker gets the commit approval for its branch's current commit, merges that SHA into its branch (never a rebase), runs \`maestro-task-status.cjs tested ${filename} --base <sha>\`, gets the merge approval for the new commit, and then the landing is asked again`
        : `the manager gives the worker the merge turn (maestro-epic.cjs merge-turn ${filename} --base <default-branch sha>), ` +
          "the worker gets the commit approval for its branch's current commit, merges that SHA into its branch (never a rebase), " +
          `runs \`maestro-task-status.cjs tested ${filename} --base <sha>\`, ` +
          "gets the merge approval for the new commit, and then the landing is asked again",
      // Described, not spelled out: the approval guard judges this file's text, and the manager-only
      // subcommand written beside the epic CLI's name makes it refuse every command of this CLI.
      askUser:
        `the user decides: the epic's manager escalates the merge stop of ${filename} at commit ${branchTip} with the reason host-run-change ` +
        '(the escalation command is in the maestro-manager skill\'s references/containerized-worker.md, under "Merging its task"), asks the user the question it prints, then asks for the landing again',
    },
  });
}

// `288`: the worker's own run of the project's full verification, recorded for the landing. Allowed in a
// container, where it needs the merge turn. `298`: a host worker needs no turn: `--base` is the
// default-branch commit its rebase is on. The record is the worker's CLAIM: nothing here is proof. The
// landing uses it to decide git steps (Docker) or to skip a repeat of the same run (host), never the runtime.
function testedCommand(args) {
  const refuseTested = (message) => {
    process.stdout.write(`Maestro tasks: tested REFUSED — ${message}. Nothing was recorded.\n`);
    return 1;
  };
  const baseAt = args.indexOf("--base");
  const baseFlag = baseAt === -1 ? "" : args[baseAt + 1] || "";
  const named =
    args.filter((a, i) => !a.startsWith("--") && (baseAt === -1 || i !== baseAt + 1))[0] || activeTaskFromSession();
  if (!named) return refuseTested("name the task: tested <task.md> --base <sha>");
  // The worker's own checkout (a worktree, which a container sees as its whole project), not the main one.
  const own = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  const top = gitTry(own, ["rev-parse", "--show-toplevel"]);
  let tree = top.ok && top.out ? top.out : own;
  const filename = path.basename(named);
  const lib = epicLibFor288();
  const slug = lib.epicSlugForTask(projectDir, filename);
  // `420`: a task in no epic records its run too, in its own git-ignored file (`recordLoneTestRecord`), which only
  // a merge that runs as a host task reads. A container still refuses: a Docker task in no epic has no merge turn.
  if (!slug && lib.isContainerWorker())
    return refuseTested(
      `"${filename}" belongs to no epic, so there is nowhere to record the run. Ask the user or the manager to add it to an epic (maestro-epic.cjs create <epic> if there is none, then link <epic> ${filename}) and to give you the merge turn`
    );
  // `385`: a container with an old view of the epic's state reads the turn from the host's turn files and
  // records the run as its own `.tested/` file, never in state.json. With no turn file for this task (a
  // host on an older plugin writes none) it still refuses before the suite runs, with the `297` words.
  const stale = slug ? lib.staleEpicStateMessage(projectDir, slug) : null;
  const turn = slug ? lib.mergeTurnOf(projectDir, slug) : null;
  const given = turn && turn.task === filename ? turn.base : "";
  if (stale && !given) return refuseTested(stale.replace(/\.$/, ""));
  const wanted = baseFlag || given;
  const inContainer = lib.isContainerWorker();
  if (!given && inContainer)
    return refuseTested(
      "you do not have the merge turn: the manager gives it with merge-turn and hands you the default-branch commit. Ask the manager first, and do not bring the default branch in until it has"
    );
  if (!wanted)
    return refuseTested("pass --base <sha>: the default-branch commit your branch is rebased on (git merge-base)");
  if (!given) {
    // The session's project folder may be the main checkout: the run is about the task's own branch.
    const branch = worktreeBranchFor(filename);
    const checkout = branch ? worktreeForBranch(branch) : null;
    if (!checkout) return refuseTested(`branch ${branch || "of this task"} is not checked out anywhere`);
    tree = checkout;
  }
  const resolved = gitTry(tree, ["rev-parse", "--verify", "--quiet", `${wanted}^{commit}`]);
  if (!resolved.ok || !resolved.out) return refuseTested(`"${wanted}" is not a commit this worktree can see`);
  const base = resolved.out;
  if (given && !given.startsWith(base) && !base.startsWith(given))
    return refuseTested(`the merge turn handed you ${given}, not ${wanted}`);
  if (!given) {
    const def = defaultBranch(gitTry, projectDir);
    if (!def) return refuseTested(originHeadUnsetMessage(projectDir));
    const onDefault = [`refs/heads/${def}`, `refs/remotes/origin/${def}`].some(
      (ref) => gitTry(tree, ["merge-base", "--is-ancestor", base, ref]).ok
    );
    if (!onDefault) return refuseTested(`${base.slice(0, 12)} is not a commit of the default branch ${def}`);
    if (!gitTry(tree, ["merge-base", "--is-ancestor", base, "HEAD"]).ok)
      return refuseTested(`this branch does not contain ${base.slice(0, 12)}: rebase it first, then run this again`);
  }
  if (!gitTry(tree, ["merge-base", "--is-ancestor", base, "HEAD"]).ok)
    return refuseTested(
      `this branch does not contain the default-branch commit ${base.slice(0, 12)} the manager handed over. Get the commit approval for your branch's current commit, then merge it, never rebase, with exactly this command, alone in the call: ${lib.handedMergeCommand(tree, base)} (on a conflict, resolve it and run git commit under the same approval), then run this again and ask for the merge approval`
    );
  const dirty = gitTry(tree, ["status", "--porcelain", "--untracked-files=no"])
    .out.split("\n")
    .filter((l) => l && !/^.. \.claude\/(maestro-tasks|epics)\//.test(l));
  if (dirty.length)
    return refuseTested(
      `the worktree has uncommitted changes (${dirty[0].slice(3)}): commit them first, so the run is about a commit`
    );
  const commit = gitTry(tree, ["rev-parse", "HEAD"]).out;
  const verify = resolveVerifyCommand(tree);
  if (verify.kind !== "command")
    return refuseTested(
      `no verify_command is set or detected (${formatVerifyResult(verify, null)}), so there is no suite to record`
    );
  process.stdout.write(
    `Maestro tasks: running \`${verify.command}\` (${verify.source}) on ${commit.slice(0, 12)}, which contains ${base.slice(0, 12)}\n`
  );
  const run = spawnSync(process.platform === "win32" ? verify.command : `(${verify.command}) 2>&1`, {
    cwd: tree,
    shell: true,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const code = run.error ? null : run.status;
  const full = `${run.stdout || ""}${run.stderr ? `\n${run.stderr}` : ""}`;
  const logPath = verifyLogPath();
  let logged = true;
  try {
    fs.writeFileSync(logPath, full);
  } catch {
    logged = false;
  }
  const brief = summarizeVerifyOutput(full, code);
  if (brief) process.stdout.write(`${brief}\n`);
  if (logged) process.stdout.write(`Maestro tasks: the full output is in ${logPath}\n`);
  if (gitTry(tree, ["rev-parse", "HEAD"]).out !== commit)
    return refuseTested("HEAD moved while the suite ran, so the run is not about one commit");
  const record = { commit, base, result: code === 0 ? "green" : "red", at: new Date().toISOString() };
  const asFile = slug ? lib.testRecordGoesToFile(projectDir, slug) : false;
  if (slug) lib.recordTestRecord(projectDir, slug, filename, record);
  else lib.recordLoneTestRecord(projectDir, filename, record);
  process.stdout.write(
    `Maestro tasks: ${formatVerifyResult(verify, code)}\n` +
      `Maestro tasks: recorded ${code === 0 ? "GREEN" : "RED"} for ${commit.slice(0, 12)} containing ${base.slice(0, 12)}` +
      (asFile
        ? ` (as .tested/${filename}.json: this container's copy of the epic state is out of date, so it was left alone)`
        : "") +
      (slug ? "" : ` (in ${lib.LONE_TEST_RECORD_REL}/${filename}.json, git-ignored: the task is in no epic)`) +
      ". It is your own claim: " +
      (given
        ? "the host checks it against git and its own records, and runs no project command.\n"
        : "a host worker's merge skips its own run only when the merged code is identical to this commit.\n") +
      (!given
        ? code === 0
          ? "Next: go on with the landing. Any later commit on the branch makes the merge run the verification itself.\n"
          : "Next: fix it on the branch, commit and run this again. Do not land a red suite.\n"
        : code === 0
          ? "Next: ask for the merge approval for this commit. It needs no new commit approval.\n"
          : "Next: this red suite goes to the manager, who routes it (back to you once, a rerun once, otherwise the user). Report it and wait; do not approve anything.\n")
  );
  return code === 0 ? 0 : 1;
}

// `170`: run the project's full verification on the merged result (verify_command in maestro.json,
// else the detected package.json script) and say plainly whether it passed. Never claims a pass it
// did not see: with no command it says the result is UNVERIFIED. Exit code for the CLI: 1 on a failure.
// `212`: the untracked, not ignored files of the checkout (repo paths), as git lists them.
function untrackedFiles(top) {
  const r = gitTry(top, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"]);
  return r.ok ? r.out.split("\0").filter(Boolean) : [];
}

// `212`: a merge git stopped half way (the sandbox denied an unlink) can leave the branch's NEW files
// behind as untracked copies, because git writes them before it fails on the rewrite it cannot do.
// Removes exactly those: untracked now, not before the merge began, a path the branch changes, and
// byte for byte the branch's copy. Anything else is left and named. Returns the text to print, or "".
function removeStrayCopies(top, branch, before, onBranch) {
  if (!onBranch) return "";
  const wrote = (rel) => onBranch.some((file) => rel === file || rel.startsWith(file + "/"));
  const removed = [];
  const kept = [];
  for (const rel of untrackedFiles(top).filter((p) => !before.has(p) && wrote(p))) {
    const theirs = gitTry(top, ["rev-parse", "--verify", "--quiet", branch + ":" + rel]);
    const mine = gitTry(top, ["hash-object", "--", rel]);
    if (!theirs.ok || !mine.ok || theirs.out !== mine.out) {
      kept.push(rel);
      continue;
    }
    try {
      fs.unlinkSync(path.join(top, rel));
      removed.push(rel);
      for (let dir = path.dirname(path.join(top, rel)); dir !== top && dir.startsWith(top); dir = path.dirname(dir))
        fs.rmdirSync(dir);
    } catch {
      // a directory that is not empty (or not ours to remove) stays
    }
  }
  return (
    (removed.length
      ? "The failed merge had written " +
        removed.length +
        " untracked cop" +
        (removed.length === 1 ? "y" : "ies") +
        " of " +
        branch +
        "'s new files; they were removed again:\n" +
        briefly(removed) +
        "\n"
      : "") +
    (kept.length
      ? "note: these untracked file(s) appeared during the failed merge and were NOT removed (they differ from " +
        branch +
        "'s copy):\n" +
        briefly(kept) +
        "\n"
      : "")
  );
}

// `212`: commit the landing record (exactly `rels`) as its own bookkeeping commit; the one line to print, or "".
function commitLandingRecordLine(top, rels, task) {
  return landingRecordLine(commitLandingRecord(gitTry, top, rels, landingRecordSubject(task)));
}

// `212`: `git` with its object writes sent to a scratch directory (its own objects readable through the
// alternates), so `merge-tree` can compute a merge without adding one object to the repository.
function scratchGitFor(top, scratchDir) {
  const objects = gitTry(top, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  return (cwd, args) => {
    try {
      const out = execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          GIT_OBJECT_DIRECTORY: scratchDir,
          ...(objects.ok ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: objects.out } : {}),
        },
        // `289`: a pinned run drops the two variables above (a caller's object folder is never trusted) and
        // takes the scratch folder from this option instead, the repository's objects as a read-only alternate.
        [SCRATCH_OBJECTS]: scratchDir,
      });
      return { ok: true, out: out.trim() };
    } catch (err) {
      return { ok: false, out: String(err.stdout || "").trim(), err: String(err.stderr || err.message || "").trim() };
    }
  };
}

// `212`: the scratch object folder of the merge preview. `289`: in a pinned (sandbox-excluded) run it is made
// in a parent no sandboxed session can write (`makeScratchObjects`), since git reads and writes in it
// unsandboxed; with no such parent the preview is not run (`refused`), never pointed at the repository. An
// unpinned run is no more privileged than the session that starts it, so it keeps the temp folder.
function scratchObjectsFolder() {
  const lib = require("./lib/maestro-skill-availability.cjs");
  // `getconf` by absolute path, only when it is root's (`darwinScratchParents`): nothing an excluded run starts
  // is found through PATH.
  const darwin = lib.darwinScratchParents((file, args) => {
    try {
      return execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return null;
    }
  });
  const checkouts = pinnedRun.pinned ? pinnedRun.checkouts() : lib.verifiedCheckouts(projectDir) || [];
  const made = lib.makeScratchObjects(checkouts, process.env, darwin);
  if (made.dir !== undefined || pinnedRun.pinned) return made;
  return { dir: fs.mkdtempSync(path.join(require("os").tmpdir(), "maestro-plan-")) };
}

// `212`: `merge-plan <task>`: the read-only report of what landing the task needs. Writes nothing in the
// checkout (the one scratch directory it makes under the temp folder is removed again). Exit 0 either way:
// READY or NEEDS is in the first line.
function mergePlanCommand(arg) {
  const built = buildMergePlan(arg);
  process.stdout.write(built.plan ? formatMergePlan(built.plan) : built.text);
  return 0;
}

// `212`: the plan `merge-plan` prints: `{ plan }`, or `{ text }` for a task with no branch. `388`: the exempt
// `docker-merge --set-aside` reads it again, so the paths it sets aside come only from the plan.
function buildMergePlan(arg) {
  const freeform = isFreeformBranch(path.basename(arg));
  const { filename, status } = freeform ? { filename: path.basename(arg), status: "done" } : resolveTaskName(arg);
  const branch = freeform ? filename : worktreeBranchFor(filename);
  const top = gitTopLevel(gitTry, projectDir);
  const blockers = [];
  if (!branch)
    return {
      text:
        "MERGE-PLAN NEEDS task=" +
        filename +
        " branch=none into=unknown\nBLOCKER " +
        filename +
        " has no task number, so it has no task branch\n",
    };
  const trackerRel = trackerRelPath(top, projectDir);
  const settings = readLandingSettings(projectDir);
  const prefix = projectPrefixFor(gitTry, projectDir);
  const never = (rel) => isNeverCommitPath(rel, prefix, settings);
  const handled = (rel) => never(rel) || isAutoCommitPath(rel, prefix, settings);
  const target = checkTargetCheckout(gitTry, projectDir, {
    tolerate: handled,
    bookkeeping: (rel) => isBookkeepingPath(rel, prefix, trackerRel),
  });
  // A dirty tree is what the steps fix; every other refusal of the target is a blocker.
  if (!target.ok && target.kind !== "dirty") blockers.push(target.message);
  if (!branchExists(branch)) blockers.push("branch " + branch + " does not exist");
  else if (!freeform && status !== "done" && !trackerMarksDone(gitTry, top, branch, trackerRel, filename))
    blockers.push('"' + filename + '" is ' + (status ? '"' + status + '"' : "not in the queue") + ', not "done"');
  const backup = trackerBackupPath(top);
  if (backup && fs.existsSync(backup))
    blockers.push("a task-tracker backup from an earlier merge is still at " + backup);
  const wtPath = branchExists(branch) ? worktreeForBranch(branch) : null;
  if (wtPath && path.resolve(wtPath) === path.resolve(projectDir))
    blockers.push("branch " + branch + " is checked out in the main checkout itself");
  else if (wtPath) {
    const dirty = gitTry(wtPath, ["status", "--porcelain"]);
    const lines = dirty.ok ? dirty.out.split("\n").filter((l) => l && !isToleratedWorktreeStatusLine(l)) : [];
    if (lines.length)
      blockers.push(
        "worktree " +
          wtPath +
          " has " +
          lines.length +
          " uncommitted path(s): " +
          briefList(lines.map((l) => l.slice(3).trim()))
      );
    const lost = ignoredOnlyInWorktree(gitTry, top, wtPath);
    if (lost.length)
      blockers.push(
        lost.length +
          " ignored path(s) exist only in the worktree " +
          wtPath +
          "; merge refuses unless it is run with --accept-ignored"
      );
  }
  const scratchMade = scratchObjectsFolder();
  const scratchDir = scratchMade.dir ?? null;
  if (!scratchDir) blockers.push("the merge preview is not run: " + scratchMade.refused);
  const docker = mergeRuntimeFor(filename).runtime === "docker";
  try {
    const plan = planMerge({
      git: gitTry,
      // No scratch folder: a runner that fails, so the preview reports "unknown" and adds no object anywhere.
      scratch: scratchDir ? scratchGitFor(top, scratchDir) : () => ({ ok: false, out: "", err: scratchMade.refused }),
      top,
      branch,
      task: filename,
      trackerRel,
      prefix,
      handled,
      collisions: branchExists(branch) ? collidingUntracked(top, branch).filter((c) => !never(c.rel)) : [],
      worktree: wtPath,
      // `289`: the merge, rebase-start and switch-back steps (the host-only ids) name the installed plugin's
      // copy, pinned to this project, never this writable file: the user joins them into one `!` line.
      command: (sub) => {
        const [id, ...rest] = sub.split(" ");
        return HOST_ONLY_SET.has(id) ? hostStep(id, rest.join(" ")) : selfCommand(sub);
      },
      blockers,
      docker,
      // `315`: a recorded host worker takes the merge turn too, so its conflict prints no rebase step.
      hostWorker: hostTaskWorkerFor(filename),
      // `330`: a Docker worker's merge is the pinned `docker-merge` exclusion, never the host-only `merge`. Run in
      // the manager's sandbox, `merge` cannot read the user's recorded answers under the home folder, so it
      // refused a host-run-change branch the user had approved. Plain when the exclusion is in effect (the
      // manager runs it); else the `!` form, which the user runs.
      dockerMerge: docker ? dockerMergeStep(shellWord(filename)) : undefined,
    });
    return { plan };
  } finally {
    if (scratchDir) fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

// `212`: where the full verification output goes: the project's git-ignored .claude/logs/ when it is
// ignored there, else the temp folder, so a log file never shows up as an untracked change.
function verifyLogPath() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
  const name = "verify-" + stamp + ".log";
  const dir = path.join(projectDir, ".claude", "logs");
  if (gitTry(projectDir, ["check-ignore", "-q", path.join(dir, name)]).ok) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, name);
    } catch {
      // fall through to the temp folder
    }
  }
  return path.join(require("os").tmpdir(), name);
}

function verifyMerged() {
  const verify = resolveVerifyCommand(projectDir);
  if (verify.kind === "command") {
    process.stdout.write(
      `Maestro tasks: verifying the merged result in ${projectDir}: \`${verify.command}\` (${verify.source})\n`
    );
    // `212`: stderr joins stdout so the log reads in order; the full output goes to a file, the summary here.
    const run = spawnSync(process.platform === "win32" ? verify.command : `(${verify.command}) 2>&1`, {
      cwd: projectDir,
      shell: true,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = run.error ? null : run.status;
    const full = `${run.stdout || ""}${run.stderr ? `\n${run.stderr}` : ""}`;
    const logPath = verifyLogPath();
    let logged = true;
    try {
      fs.writeFileSync(logPath, full);
    } catch {
      logged = false;
    }
    const brief = summarizeVerifyOutput(full, code);
    if (brief) process.stdout.write(`${brief}\n`);
    process.stdout.write(
      logged
        ? `Maestro tasks: the full verification output (${full.split("\n").length} lines) is in ${logPath}\n`
        : "Maestro tasks: the full verification output could not be saved; the summary above is all there is.\n"
    );
    process.stdout.write(`Maestro tasks: ${formatVerifyResult(verify, code)}\n`);
    if (code !== 0) {
      // `221`: name the failing file and ask for the small fix in the report, so the manager can apply it on the host.
      const file = failingFileOf(`${run.stdout || ""}\n${run.stderr || ""}`);
      mergeOutcome = { kind: "verify-failed", ...(file ? { file } : {}) };
      process.stdout.write(
        `Maestro tasks: failing file: ${file || "not found in the output above"}. In your report, name the small fix needed (file and change) so the manager can apply it on the host.\n`
      );
    }
    return code === 0 ? 0 : 1;
  }
  process.stdout.write(`Maestro tasks: ${formatVerifyResult(verify, null)}\n`);
  return 0;
}

// ── rebasing a task branch, and recording what landed (`192`) ───────────────

function rebaseRefuse(message) {
  process.stdout.write(`Maestro tasks: rebase REFUSED — ${message}. Nothing was rebased.\n`);
  return 1;
}

// The state directory of a rebase in progress in `checkout`, or null.
function rebaseStateDir(checkout) {
  for (const name of ["rebase-merge", "rebase-apply"]) {
    const r = gitTry(checkout, ["rev-parse", "--git-path", name]);
    if (r.ok && r.out && fs.existsSync(path.resolve(checkout, r.out))) return path.resolve(checkout, r.out);
  }
  return null;
}

// The checkout whose stopped rebase is rebasing `branch` (git shows it as detached meanwhile).
function checkoutRebasing(branch) {
  const r = gitTry(projectDir, ["worktree", "list", "--porcelain"]);
  const checkouts = r.out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
  return (
    checkouts.find((checkout) => {
      const dir = fs.existsSync(checkout) ? rebaseStateDir(checkout) : null;
      if (!dir) return false;
      try {
        return fs.readFileSync(path.join(dir, "head-name"), "utf8").trim() === `refs/heads/${branch}`;
      } catch {
        return false;
      }
    }) || null
  );
}

// `rebase <task>`: rebase the task branch onto the default branch, in the checkout that holds it.
// Conflicts confined to configured generated paths are regenerated and the rebase continues; any
// other conflict leaves it stopped, with the files listed, for the user to decide.
function rebaseTask(arg) {
  const freeform = isFreeformBranch(path.basename(arg));
  const filename = freeform ? path.basename(arg) : resolveTaskName(arg).filename;
  const branch = freeform ? filename : worktreeBranchFor(filename);
  if (!branch) return rebaseRefuse(`"${filename}" has no task number, so it has no task branch`);
  const busy = checkoutRebasing(branch);
  if (busy)
    return rebaseRefuse(
      `a rebase of ${branch} is already stopped in ${busy}: resolve it there (the user decides how), then \`git -C ${shellQuote(busy)} rebase --continue\`, or \`rebase --abort\``
    );
  if (!branchExists(branch)) return rebaseRefuse(`branch ${branch} does not exist`);
  const def = defaultBranch(gitTry, projectDir);
  if (!def) return rebaseRefuse(originHeadUnsetMessage(projectDir));
  const checkout = worktreeForBranch(branch);
  if (!checkout)
    return rebaseRefuse(`branch ${branch} is not checked out anywhere; switch a checkout to it, then ask again`);
  const onto = resolveCommit(gitTry, projectDir, `refs/heads/${def}`) ? def : `origin/${def}`;

  // `402`: a branch that already contains the default branch has nothing to rebase: no git step runs,
  // whatever the checkout holds uncommitted.
  if (rebaseAlreadyContains(gitTry, checkout, branch, onto)) {
    process.stdout.write(
      `Maestro tasks: rebase not needed — ${branch} already contains ${onto}; it is up to date. Nothing was run or changed.\n`
    );
    return 0;
  }
  const top = gitTopLevel(gitTry, checkout);
  const prefix = projectPrefixFor(gitTry, projectDir);
  const settings = readLandingSettings(projectDir);
  // `402`: git rebases only a checkout with no uncommitted tracked change. Never-commit paths step aside
  // below; any other change (Maestro's bookkeeping and the task's own file included) refuses here, before
  // git runs and before anything is set aside. The files are never committed, stashed or discarded.
  const uncommitted = uncommittedTrackedPaths(gitTry, top);
  if (uncommitted === null) return rebaseRefuse(`could not read the uncommitted changes of ${checkout}`);
  const dirtyHeld = uncommitted.filter((rel) => isNeverCommitPath(rel, prefix, settings));
  const blocking = uncommitted.filter((rel) => !dirtyHeld.includes(rel));
  // The command to run again: this one, from the protected copy, never a raw `git rebase` (which git
  // refuses while never-commit files hold changes).
  const rerun = protectedCommand("rebase", shellQuote(filename));
  if (blocking.length) {
    process.stdout.write(uncommittedRefusal(checkout, branch, blocking, `\`${rerun.replace(/^! /, "")}\``));
    return 1;
  }
  // Read before anything is set aside: the snapshot below is taken afterwards, so its `clean` cannot say.
  const hadTrackedChanges = dirtyHeld.length > 0;
  const hostRebase = hadTrackedChanges ? rerun : rawRebaseCommand(checkout, onto);
  // `209`: before anything is touched, check this session can write every file the rebase rewrites.
  // A sandbox that cannot (git then stops halfway, with the worktree switched to the base's files)
  // is told apart here, and the user gets the command to run on the host.
  const writable = checkRebaseWritable(gitTry, checkout, top, branch, onto, hostRebase);
  if (!writable.ok && writable.blocked === null)
    return rebaseRefuse(`could not work out which files rebasing ${branch} onto ${onto} would rewrite`);
  if (!writable.ok) {
    process.stdout.write(
      `Maestro tasks: rebase SANDBOX-BLOCKED — rebasing ${branch} onto ${onto} rewrites ${writable.blocked.length} path(s) this session cannot write (e.g. ${writable.blocked[0]}). ` +
        `Nothing was changed and the rebase was not attempted. Do NOT retry it from this session; ask the user to run:\n  ${writable.command}\n`
    );
    return 1;
  }
  // git rebases only a clean checkout: never-commit changes step aside and come back afterwards.
  const hold = holdPaths(top, dirtyHeld);
  if (!hold.ok) return rebaseRefuse(hold.reason);
  // What git itself overwrites among the files it holds no copy of is saved and named at the end.
  const start = snapshotUserFiles(gitTry, top, prefix, settings.lockFiles);
  // `209`: what a failure that is not a conflict puts back.
  const before = snapshotForRebase(gitTry, top);
  if (!before) {
    process.stdout.write(putHeldBack(hold.held));
    return rebaseRefuse(`could not read the state of ${checkout}`);
  }
  let step = gitTry(checkout, ["rebase", onto]);
  const regenerated = new Set();
  let overwritten = "";
  let unchecked = [];
  const named = new Set(dirtyHeld);
  const overwrittenNotes = () => {
    const byGit = overwrittenByGitSince(gitTry, top, start).filter((rel) => !named.has(rel));
    return (
      overwritten +
      keepEarlierCopies(top, start, byGit, `rebasing ${branch}`) +
      goneUnread(top, start, `rebasing ${branch}`) +
      notChecked(top, unchecked)
    );
  };
  const stopped = (why, files, failed) => {
    if (failed) unchecked = failed.unchecked;
    process.stdout.write(
      `Maestro tasks: rebase STOPPED rebasing ${branch} onto ${onto} — ${why}. The rebase is left in progress in ${checkout}.\n` +
        (files.length ? `Files to resolve:\n${listed(files)}\n` : "") +
        `Show the user these files; resolve them only as they decide, \`git add\` them, then \`git -C ${shellQuote(checkout)} rebase --continue\` ` +
        `(or \`git -C ${shellQuote(checkout)} rebase --abort\` to go back).\n` +
        leftAside(hold.held) +
        (failed && failed.restored.length
          ? `The regenerate command changed these untracked or ignored file(s); they were put back:\n${briefly(failed.restored)}\n`
          : "") +
        (failed && failed.unrestored.length
          ? `note: the regenerate command changed these untracked or ignored file(s) and they could NOT be put back; show the user:\n${briefly(failed.unrestored)}\n`
          : "") +
        keptForUnrestored(top, failed) +
        overwrittenNotes()
    );
    return 1;
  };
  // `209`: a rebase that failed for a reason other than a conflict leaves the worktree as it was found:
  // abort what git left, put the files back if it is no longer clean, and say what happened. "Nothing
  // was rebased" is printed only when the worktree is verified unchanged.
  const failed = (why) => {
    const text = `${step.err}\n${step.out}`;
    const restore = restoreAfterFailedRebase(gitTry, top, before, Boolean(rebaseStateDir(checkout)), hadTrackedChanges);
    const sandboxHint = SANDBOX_DENIAL.test(text)
      ? `This session cannot write some of the files git needed. Do NOT retry it here; ask the user to run:\n  ${hostRebase}\n`
      : "";
    if (restore.restored) {
      process.stdout.write(putHeldBack(hold.held));
      if (!restore.changed) {
        process.stdout.write(`Maestro tasks: rebase REFUSED — ${why}. Nothing was rebased.\n${sandboxHint}`);
      } else {
        process.stdout.write(
          `Maestro tasks: rebase FAILED rebasing ${branch} onto ${onto} — ${why}. Git had already changed ${checkout}; the rebase was aborted and the worktree put back on ${branch} at ${before.head.slice(0, 12)}, clean. ${branch} was not rebased.\n${sandboxHint}` +
            overwrittenNotes()
        );
      }
      return 1;
    }
    // `402`: never a discard command over a checkout that had tracked changes before the command.
    const back = restoreCommand(checkout, before, hadTrackedChanges);
    process.stdout.write(
      `Maestro tasks: rebase FAILED rebasing ${branch} onto ${onto} — ${why}. The worktree ${checkout} could NOT be fully put back; ${branch} was not rebased, but the worktree differs from before the command:\n${listed(restore.remaining)}\n` +
        (back
          ? `Show the user. They restore it with:\n  ${back}\n(then review \`git -C ${shellQuote(checkout)} status\` for untracked files git left behind).\n`
          : `Show the user what differs and where the set-aside copy is (below); the checkout had uncommitted changes before the command, so nothing that discards changes is suggested: the user decides how to put it back.\n`) +
        sandboxHint +
        leftAside(hold.held) +
        overwrittenNotes()
    );
    return 1;
  };
  const firstLineOf = (r) => (r.err || r.out).split("\n")[0] || "";
  if (!step.ok && !rebaseStateDir(checkout))
    return failed(`git could not start it (${firstLineOf(step) || "git refused"})`);
  while (rebaseStateDir(checkout)) {
    const conflicts = conflictedPaths(gitTry, top);
    if (!conflicts.length)
      return failed(`git stopped without a conflicted file (${firstLineOf(step) || "no message"})`);
    const r = regenerateConflicts({ git: gitTry, top, prefix, settings, conflicts, run: runRegenerate, log: say });
    if (!r.ok) {
      const other = r.files.filter((f) => !conflicts.includes(f));
      return stopped(`${r.reason}${other.length ? ` (${other.join(", ")})` : ""}`, conflicts, r);
    }
    for (const f of r.staged) regenerated.add(f);
    for (const f of r.overwritten) named.add(f);
    overwritten += keepEarlierCopies(top, r.userFiles, r.overwritten, "the regenerate command");
    unchecked = r.userFiles.unchecked;
    step = gitTry(checkout, ["-c", "core.editor=true", "rebase", "--continue"]);
    // A commit that only changed generated files can come out empty once they are rebuilt.
    if (
      !step.ok &&
      rebaseStateDir(checkout) &&
      !conflictedPaths(gitTry, top).length &&
      gitTry(checkout, ["diff", "--cached", "--quiet"]).ok
    )
      step = gitTry(checkout, ["rebase", "--skip"]);
  }
  process.stdout.write(
    `Maestro tasks: rebased ${branch} onto ${onto} in ${checkout}` +
      (regenerated.size ? `; regenerated ${[...regenerated].join(", ")}` : "") +
      ". Nothing was pushed.\n" +
      putHeldBack(hold.held) +
      overwrittenNotes()
  );
  return 0;
}

function fail(message) {
  process.stderr.write(`maestro-task-status: ${message}\n`);
  return 1;
}

// `416`: `gap-reports [--drop <path>...]`: the skill-gap reports no live session will deliver to a scribe,
// which outlive the channel cleanup and the 14-day age-out. `--drop` retires the named ones to their
// scope's `.consumed/scribe/` (aged out like any delivered file).
function gapReportsCommand(args) {
  const at = args.indexOf("--drop");
  if (at !== -1) {
    const wanted = args.slice(at + 1).filter((a) => !a.startsWith("--"));
    if (!wanted.length) return fail("gap-reports --drop needs one or more report paths, as gap-reports lists them");
    const dropped = dropGapReports(projectDir, wanted);
    // `418`: by full path. File names such as `reviewer.2.md` repeat across scopes.
    const gone = new Set(dropped.map((d) => path.resolve(d)));
    const left = wanted.filter((p) => !gone.has(path.resolve(p)));
    process.stdout.write(
      `Maestro channels: dropped ${dropped.length} skill-gap report(s)` +
        (left.length ? `; not an unhandled gap report, left alone: ${left.join(", ")}` : "") +
        "\n"
    );
    return left.length ? 1 : 0;
  }
  const reports = orphanGapReports(projectDir);
  if (!reports.length) {
    process.stdout.write("Maestro channels: no unhandled skill-gap report.\n");
    return 0;
  }
  const days = (ms) => Math.floor(ms / 86400000);
  process.stdout.write(
    `Maestro channels: ${reports.length} unhandled skill-gap report(s):\n` +
      reports.map((r) => `  ${r.path} (${r.scope}, ${days(r.ageMs)} day(s) old)\n`).join("") +
      `Hand each to a scribe, then drop it: node ${__filename} gap-reports --drop <path>...\n`
  );
  return 0;
}

// `416`: the one-line gap-report notice, or "".
function gapNoticeLine() {
  try {
    const line = gapReportNotice(projectDir, __filename);
    return line ? `${line}\n` : "";
  } catch {
    return "";
  }
}

// `191`: in a container a stale tracker refuses (assertFreshStatus) instead of answering from old content.
const statusEntry = (filename) => {
  assertFreshStatus(projectDir);
  return readStatus(projectDir)[filename];
};

// `land-result <task> pr-opened <url> --head <sha>`: the writer a landing skill that opens a pull
// request uses. The task stays unmerged and its dependents wait until `mark-merged`.
function landResult(args) {
  const usage = "usage: land-result <filename|NNN> pr-opened <url> --head <sha> [--commit-record]";
  const [task, result, url] = args;
  const head = flagValue("--head");
  if (!task || result !== "pr-opened" || !url) return fail(usage);
  if (!isPullRequestUrl(url)) return fail(`"${url}" is not an http(s) pull request URL; ${usage}`);
  if (!head || !isCommitId(head))
    return fail(`--head needs the PR head's commit id (7 to 40 hex characters); ${usage}`);
  const sha = resolveCommit(gitTry, projectDir, head);
  if (!sha) return fail(`commit ${head} is not in this repository`);
  const { filename } = resolveTaskName(task);
  const entry = statusEntry(filename);
  if (!entry || entry.status !== "done") {
    // A task committed on its own branch is marked done in that branch's tracker only.
    const top = gitTopLevel(gitTry, projectDir);
    const branch = worktreeBranchFor(filename);
    const onBranch =
      branch &&
      branchExists(branch) &&
      trackerMarksDone(gitTry, top, branch, trackerRelPath(top, projectDir), filename);
    if (!onBranch || !markDone(projectDir, filename, { unmerged: true }).marked)
      return fail(
        `"${filename}" is ${entry ? "not done" : "not in the queue"} — land-result only applies to a done task`
      );
  }
  const current = statusEntry(filename);
  if (current.landing && current.landing.result === "merged")
    return fail(`"${filename}" is already recorded as merged; nothing was changed`);
  const { map } = recordLanding(projectDir, filename, { result: "pr-opened", url, head: sha }, { unmerged: true });
  process.stdout.write(
    `Maestro tasks: recorded "${filename}" as pr-opened ${url} (head ${sha.slice(0, 12)}) — ${summary(map)}\n` +
      `  Tasks that depend on it wait until the PR is merged: pull the default branch, then \`mark-merged ${filename}\` ` +
      "(add `--merged-as <sha>` when it landed as a different commit).\n"
  );
  if (process.argv.includes("--commit-record")) process.stdout.write(commitRecord(filename) + "\n");
  return 0;
}

// `193`: `--commit-record` commits the tracker on the local default branch, so the record is in history
// (not a local change) when the user pulls the merged PR, and a pull is never blocked by it. One
// pathspec-limited `chore` commit of exactly the tracker; nothing is pushed, staged files stay staged,
// and nothing is discarded. A failure never undoes the record: it is named, with what to do.
function commitRecord(filename) {
  const top = gitTopLevel(gitTry, projectDir);
  const rel = trackerRelPath(top, projectDir);
  const spec = `:(top,literal)${rel}`;
  const note = (why) =>
    `  The record was NOT committed (${why}). It stays an uncommitted change to ${rel}; a later pull can refuse over it: ` +
    `run \`land-result ${filename} pr-opened <url> --head <sha> --commit-record\` again from the main checkout on the default branch.`;
  const def = defaultBranch(gitTry, top);
  if (!def) return note(originHeadUnsetMessage(top));
  const cur = currentBranch(gitTry, top);
  if (cur !== def) return note(`the main checkout is on ${cur || "a detached HEAD"}, not ${def}`);
  if (!gitTry(top, ["ls-files", "--error-unmatch", "--", spec]).ok) return note(`${rel} is not tracked by git`);
  if (gitTry(top, ["diff", "--quiet", "HEAD", "--", spec]).ok)
    return `  The record is already committed on ${def}; nothing to commit.`;
  const made = gitTry(top, [
    "commit",
    "-m",
    `chore: record the pull request of ${filename}`,
    "-m",
    `Maestro task tracker only (${rel}); not pushed.`,
    "--",
    spec,
  ]);
  if (!made.ok) return note((made.err || made.out || "git refused").trim().split("\n")[0]);
  return `  Committed ${rel} on ${def} (${gitTry(top, ["rev-parse", "--short", "HEAD"]).out.trim()}), not pushed: pulling the merged PR is not blocked by it.`;
}

// `pr-plan` (`193`): what `land-the-task-with-pr` checks before it pushes anything. Prints
// `PR-READY skill=<id> base=<default branch> args=<...>` or the stop that names what is missing.
function prPlan() {
  const { resolveSkillLists } = require("./lib/maestro-skill-lists.cjs");
  const { readSkillSources, whyUnavailable, planPrLanding } = require("./lib/maestro-skill-availability.cjs");
  let config = null;
  try {
    config = JSON.parse(fs.readFileSync(path.join(projectDir, ".claude", "maestro.json"), "utf8"));
  } catch {
    config = null;
  }
  const { prSkill } = resolveSkillLists(config);
  const plan = planPrLanding({
    git: gitTry,
    root: projectDir,
    prSkill,
    unavailable: whyUnavailable(readSkillSources(projectDir), prSkill),
  });
  if (!plan.ok) return fail(`PR-STOPPED (${plan.reason}): ${plan.message}`);
  process.stdout.write(`PR-READY skill=${plan.prSkill} base=${plan.base} args=${plan.args}\n`);
  return 0;
}

// The commit a hand-merged task landed as, when none was named: the branch tip if the default branch
// holds it. Otherwise it cannot be told, and no commit is recorded.
function landedCommit(filename) {
  const branch = worktreeBranchFor(filename);
  const v = branch ? reachableFromDefault(gitTry, projectDir, `refs/heads/${branch}`) : null;
  return v && v.ok ? v.sha : undefined;
}

// `mark-merged <task> [--merged-as <sha>]` (`146`, `192`).
function markMergedCommand(task) {
  const mergedAs = flagValue("--merged-as");
  if (process.argv.includes("--merged-as") && (!mergedAs || !isCommitId(mergedAs)))
    return fail("--merged-as needs the commit id the task landed as (7 to 40 hex characters)");
  const { filename } = resolveTaskName(task);
  // `388`: as for `merge`: only deleting a branch with a config section writes .git/config.
  const lockBranch = worktreeBranchFor(filename);
  if (lockBranch && !workerStillRecorded(filename) && branchHasConfigSection(lockBranch))
    configLockGate("mark-merged", `deleting branch ${lockBranch} and its config section`);
  const entry = statusEntry(filename);
  const landing = entry && entry.status === "done" ? entry.landing : undefined;
  const prOpen = !!landing && landing.result === "pr-opened";
  let sha;
  if (entry && entry.status === "done") {
    if (mergedAs) {
      const v = reachableFromDefault(gitTry, projectDir, mergedAs);
      if (!v.ok) return fail(`mark-merged refused for "${filename}": ${v.message}`);
      sha = v.sha;
    } else if (prOpen) {
      const v = landing.head
        ? reachableFromDefault(gitTry, projectDir, landing.head)
        : { ok: false, message: "the recorded pull request has no head commit" };
      if (!v.ok)
        return fail(
          `mark-merged refused for "${filename}": its pull request ${landing.url} is not on the local default branch — ${v.message}. ` +
            "If the PR landed as a different commit (squash or rebase), pass `--merged-as <sha>`."
        );
      sha = v.sha;
    } else if (!landing || landing.result !== "merged") sha = landedCommit(filename);
  }
  const result = markMerged(projectDir, filename, sha);
  if (!result.done)
    return fail(
      `"${filename}" is ${result.known ? "not done" : "not in the queue"} — mark-merged only applies to a done task`
    );
  // `210`: a task that ran in a worktree leaves it and its branch behind; clean up exactly as `merge` does.
  const notes = [];
  let removed = "";
  const branch = worktreeBranchFor(filename);
  const wtPath = branch ? worktreeForBranch(branch) : null;
  if (branch && (wtPath || branchExists(branch))) {
    // The PR head (or --merged-as) is a different commit than the branch tip when squashed or rebased.
    const tip = gitTry(projectDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    const tipMerged = tip.ok && reachableFromDefault(gitTry, projectDir, tip.out.trim()).ok;
    const { rm } = cleanUpTaskCheckout({
      wtPath,
      branch,
      notes,
      forceBranchHint: !tipMerged && (!!mergedAs || prOpen),
      hostCommands: true,
      keepFor: workerStillRecorded(filename),
      task: filename,
      // `284`: the merge already landed, so this is the default branch's config as it is now, never the task branch's.
      teardownCommand: trustedTeardownCommand(gitTry, projectDir, teardownConfigRef(gitTry, projectDir)),
    });
    if (rm.ok)
      removed = wtPath
        ? `; removed worktree ${wtPath}${tipMerged ? ` and branch ${branch}` : ""}`
        : tipMerged
          ? `; deleted branch ${branch}`
          : "";
  }
  // `212`: the landing record is committed on its own (default branch only), so nothing is left uncommitted.
  const top = gitTopLevel(gitTry, projectDir);
  const def = defaultBranch(gitTry, top);
  const onDefault = !!def && currentBranch(gitTry, top) === def;
  const recorded = onDefault
    ? commitLandingRecordLine(top, [trackerRelPath(top, projectDir)], filename)
    : `the landing record of ${filename} was left uncommitted: the main checkout is not on the default branch`;
  process.stdout.write(
    `Maestro tasks: "${filename}" ${result.cleared || prOpen ? "marked merged" : "was already merged"} — ${summary(result.map)}${removed}\n` +
      (recorded ? `  ${recorded}\n` : "") +
      (notes.length ? `  note: ${notes.join("\n  note: ")}\n` : "")
  );
  return 0;
}

// `170`: this script as a command the user can run from anywhere (absolute paths; the session's cwd
// may be a worktree).
function selfCommand(sub) {
  return `CLAUDE_PROJECT_DIR=${shellQuote(projectDir)} node ${shellQuote(__filename)} ${sub}`;
}

const TASK_OR_FREEFORM_BRANCH = /^(?:task-\d+|freeform-[a-z0-9]{1,8})$/;

// What to do about a refused merge target (`170`).
function targetCheckoutHint(target, planCommand) {
  if (target.kind === "not-default") {
    const committed = TASK_OR_FREEFORM_BRANCH.test(target.branch || "")
      ? `If ${target.branch} holds a task's work, commit it there first (the user approves the commit). `
      : "";
    return (
      `${committed}Then switch the main checkout back to ${target.defaultBranch} (origin/HEAD):\n` +
      `  ${hostStep("switch-back")}\n` +
      `It checks first that every path the switch rewrites is writable, and prints the exact \`!\` command for the user when it is not. Then ask for the merge again.`
    );
  }
  if (target.kind === "dirty") {
    const shown = target.paths.slice(0, 50).map((p) => `  ${p}`);
    if (target.paths.length > shown.length) shown.push(`  ... and ${target.paths.length - shown.length} more`);
    return (
      `${shown.join("\n")}\nThese belong to whoever changed them: nothing is committed, stashed or discarded for you. ` +
      (planCommand
        ? `Run \`${planCommand}\` (read-only): it classifies each change and prints the exact steps, which the land-the-task skill runs after one approval.`
        : "Ask the user before committing, stashing or discarding any of them.")
    );
  }
  if (target.kind === "no-default")
    return "Fix origin/HEAD with `git remote set-head origin --auto` (or `git remote set-head origin <branch>`), then ask again.";
  return "";
}

// `170`: return the main checkout to the default branch, without ever stopping halfway.
//
// Refuses (changing nothing) on a detached HEAD, a merge or rebase in progress, or tracked changes
// outside Maestro's state files (they would ride along onto the default branch). Before switching
// it checks every path the switch rewrites is writable by THIS process: the sandbox mounts some
// paths read-only (.claude/skills, .claude/scripts, settings), and a `git switch` that hits one
// stops partway with HEAD moved and files stale. When any is not writable, or the switch fails
// anyway, it prints the exact `!` command for the user.
function switchBack() {
  const def = defaultBranch(gitTry, projectDir);
  const say = (s) => process.stdout.write(`Maestro tasks: ${s}\n`);
  const no = (s, extra) => {
    say(`switch-back REFUSED — ${s}. Nothing was changed.${extra ? `\n${extra}` : ""}`);
    return 1;
  };
  if (!def) return no(originHeadUnsetMessage(projectDir));
  const cur = currentBranch(gitTry, projectDir);
  if (cur === def) {
    say(`the main checkout (${projectDir}) is already on ${def} (the default branch, origin/HEAD); nothing to do.`);
    return 0;
  }
  if (gitTry(projectDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok)
    return no(`the main checkout (${projectDir}) is in the middle of a merge — finish or abort it first`);
  for (const p of ["rebase-merge", "rebase-apply"]) {
    const r = gitTry(projectDir, ["rev-parse", "--git-path", p]);
    if (r.ok && fs.existsSync(path.resolve(projectDir, r.out)))
      return no(`the main checkout (${projectDir}) is in the middle of a rebase — finish or abort it first`);
  }
  const settings = readLandingSettings(projectDir);
  const prefix = projectPrefixFor(gitTry, projectDir);
  const never = (rel) => isNeverCommitPath(rel, prefix, settings);
  const all = dirtyTrackedPaths(gitTry, projectDir);
  if (all === null) return no(`could not read the status of ${projectDir}`);
  const dirty = all.filter((rel) => !never(rel));
  const held = all.filter(never);
  if (dirty.length)
    return no(
      `the main checkout (${projectDir}) has uncommitted changes to ${dirty.length} tracked path(s) (e.g. ${dirty[0]}) on ${cur || "a detached HEAD"}`,
      `Commit them on ${cur || "a branch"} first (the user approves the commit), or ask the user what to do with them, then run switch-back again.`
    );
  const manual = switchCommandFor(projectDir, def);
  // `173`: repo paths (relative to the git top level), so the write check joins them onto the top
  // level, not onto the project directory, which may sit below it.
  const changed = pathsChangedBetween(gitTry, projectDir, "HEAD", def);
  if (changed === null) return no(`could not compare HEAD with ${def} (origin/HEAD)`);
  const blocked = unwritablePaths(gitTopLevel(gitTry, projectDir), changed);
  if (blocked.length) {
    say(
      `switch-back SANDBOX-BLOCKED — the switch to ${def} (origin/HEAD) rewrites ${blocked.length} path(s) this session cannot write (e.g. ${blocked[0]}). ` +
        `Nothing was changed and the switch was not attempted. Do NOT retry it from this session; ask the user to run:\n  ${manual}`
    );
    return 1;
  }
  const top = gitTopLevel(gitTry, projectDir);
  // Only a path the switch rewrites is moved; git carries any other change across by itself.
  const moved = held.filter((rel) => changed.includes(rel));
  const hold = holdPaths(top, moved);
  if (!hold.ok) return no(hold.reason);
  // `192`: git overwrites an ignored local file without asking; this makes it refuse instead.
  const r = gitTry(projectDir, ["switch", "--no-overwrite-ignore", def]);
  const putMovedBack = () => process.stdout.write(putHeldBack(hold.held));
  if (r.ok) {
    putMovedBack();
    say(`switched the main checkout (${projectDir}) from ${cur || "a detached HEAD"} to ${def} (origin/HEAD).`);
    return 0;
  }
  const reason = (r.err || "").split("\n")[0] || "git refused";
  const now = currentBranch(gitTry, projectDir);
  const after = (dirtyTrackedPaths(gitTry, projectDir) || []).filter((rel) => !never(rel));
  if (now === cur && after.length === 0) {
    putMovedBack();
    // git lists the paths that stop a switch on tab-indented lines.
    const blocking = (r.err || "")
      .split("\n")
      .filter((line) => line.startsWith("\t"))
      .map((line) => line.slice(1));
    say(
      `switch-back FAILED — \`git switch --no-overwrite-ignore ${def}\` (origin/HEAD) refused (${reason}); the main checkout is unchanged on ${cur || "a detached HEAD"}. ` +
        (blocking.length
          ? `These local path(s) are in the way:\n${briefly(blocking)}\nEach must be moved or renamed to a free name, never deleted or overwritten; ask first who answers for it: the epic's manager, or the user when there is none (land-the-task, step 8). Then run switch-back again, or the user runs:\n  ${manual}`
          : `Do NOT retry it from this session; ask the user to run:\n  ${manual}`)
    );
    return 1;
  }
  const untouched = held.filter((rel) => !moved.includes(rel));
  process.stdout.write(leftAside(hold.held));
  say(
    `switch-back STOPPED PARTWAY — \`git switch --no-overwrite-ignore ${def}\` (origin/HEAD) failed (${reason}). HEAD is now ${now || "detached"} and ${after.length} tracked path(s) were left half-switched (e.g. ${after[0] || "?"}). ` +
      `Apart from never-commit paths, the tree had no tracked changes before the switch, so these should be only the failed switch's. Do not commit, merge, discard or switch from this session. Ask the user to look first:\n` +
      `  ! git -C ${shellQuote(projectDir)} status\n` +
      `How to finish the switch to ${def} (origin/HEAD) depends on that list, so the user decides and runs it. No command is offered: forcing a switch discards uncommitted changes and overwrites ignored local files without asking.${untouched.length ? ` No copy was saved of your never-committed ${untouched.join(", ")} (copy them elsewhere first).` : ""}`
  );
  return 1;
}

// Copy every session directory under the worktree's .claude/maestro_sessions/ back into the main
// checkout's, over the pointer-only directory `worktree` left there. The copied session.json loses
// its `worktree` block: that path is about to be removed, and agents are told to work inside it.
// The pointer itself is dropped by `dropPointersTo` once the removal succeeded.
//
// `429`: read no-follow below the worktree and written no-follow below the main checkout. A symlinked file (or
// session folder) in the worktree's state is left out unread (`skipped`); a link at a session folder or a folder
// between it and its root on either side, or at a file written, refuses that session's copy (`refused`, one text
// naming the link per session), and the caller then keeps the worktree. Returns { count, skipped, refused } or
// { error }.
function restoreSessionsFrom(wtPath) {
  const src = path.join(wtPath, ".claude", "maestro_sessions");
  const dest = path.join(projectDir, ".claude", "maestro_sessions");
  const skipped = [];
  const refused = [];
  let count = 0;
  try {
    const entries = readDirNoFollow(wtPath, src);
    if (!entries) return { count, skipped, refused };
    ensureIgnoredFolderNoFollow(projectDir, dest);
    for (const entry of entries) {
      const from = path.join(src, entry.name);
      if (entry.isSymbolicLink()) {
        skipped.push({ path: from, what: "a symlink" });
        continue;
      }
      if (!entry.isDirectory()) continue;
      const to = path.join(dest, entry.name);
      try {
        skipped.push(...copyStateTreeNoFollow(wtPath, from, projectDir, to, new Set([SESSION_STATE_LOCK_NAME])));
        const stateFile = path.join(to, "session.json");
        const state = readStateNoFollow(projectDir, stateFile);
        if (state.worktree && path.resolve(String(state.worktree.path)) === path.resolve(wtPath)) {
          delete state.worktree;
          writeFileNoFollow(projectDir, stateFile, `${JSON.stringify(state, null, 2)}\n`);
        }
        count++;
      } catch (err) {
        if (!isLinkRefusal(err)) throw err;
        refused.push(linkRefusalText(err, src, false));
      }
    }
    return { count, skipped, refused };
  } catch (err) {
    if (isLinkRefusal(err)) return { count, skipped, refused: [...refused, linkRefusalText(err, src, false)] };
    return { error: err.message };
  }
}

// A session whose worktree.json points at a removed worktree would keep redirecting its state there.
function dropPointersTo(wtPath) {
  const root = path.join(projectDir, ".claude", "maestro_sessions");
  let ids = [];
  try {
    ids = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const id of ids) {
    const file = path.join(root, id, SESSION_WORKTREE_NAME);
    try {
      // `429`: no-follow: a linked session folder or pointer is not read, and is left as it is.
      const ptr = JSON.parse(readFileNoFollow(projectDir, file) ?? "null");
      if (ptr && path.resolve(ptr.path) === path.resolve(wtPath)) unlinkNoFollow(projectDir, file);
    } catch {
      // not a pointer we can read — leave it
    }
  }
}

// ── the success-path tracker (`083`) ────────────────────────────────────────
// TaskCreate has repeatedly been unavailable in orchestrator sessions, and Step 3 plus the
// mark-task-done node both assumed it. With no task graph the orchestrator tracked the path from
// memory — and dropped human review or the final `done`. This is the fallback: the planned path
// and its progress live in THIS session's session.json under `plan`, updated through these
// commands, and `done` refuses while any planned step is still pending (so mark-task-done still
// runs only after every prior step, including human review). A session that never recorded a plan
// (TaskCreate worked) is not affected.

function sessionStateFile() {
  const sess = resolveSessionPaths(path.join(projectDir, ".claude"));
  return sess ? sess.state : null;
}

// `451`: {} only when the file is missing. A file that is there but does not parse throws
// `SessionStateUnreadableError` (its message names the file and says nothing in it can be trusted), which ends the
// command non-zero through the top-level catch before anything is written.
function readSessionState(file) {
  return readSessionStrict(file) || {};
}

// `451`: only what changed from `before` (the state as this command read it) to `after` is written, onto a fresh
// read under the session's lock, so a change another command made meanwhile is kept (`writeSessionChange`).
function writeSessionState(file, before, after) {
  writeSessionChange(file, before, after);
}

// A deep copy of a state read, kept as the `before` of `writeSessionState`.
function stateCopy(state) {
  return JSON.parse(JSON.stringify(state));
}

// The recorded plan, or null when there is none (or no resolvable session).
// `348`: the plan itself (build, mark, loop-back reset, `skipped`, the rendered list) is core's `plan.ts`.
function readPlan() {
  const file = sessionStateFile();
  return file ? planOf(readSessionState(file)) : null;
}

function requireSessionFile(what) {
  const file = sessionStateFile();
  if (!file) {
    process.stderr.write(`maestro-task-status: no resolvable session id — cannot ${what}\n`);
    process.exit(1);
  }
  return file;
}

function planCommand(labels) {
  if (!labels.length) {
    process.stderr.write(
      'maestro-task-status: "plan" needs the success-path step labels, in order (e.g. plan "@backend" "human review" "@scribe")\n'
    );
    process.exit(1);
  }
  const markDone = labels.filter(isMarkTaskDoneLabel);
  if (markDone.length) {
    process.stderr.write(
      `maestro-task-status: plan REFUSED — ${markDone.map((l) => `"${l}"`).join(", ")} is not a plan step: ` +
        "mark-task-done is the `done` command itself, which runs after every planned step, so recording it would make " +
        "`done` refuse on its own step. Nothing was recorded. Run `plan` again with the same labels minus that one " +
        "(agent steps and review stops only); keep mark-task-done as the last TaskCreate node only.\n"
    );
    process.exit(1);
  }
  const file = requireSessionFile("record a plan");
  const state = readSessionState(file);
  const before = stateCopy(state);
  const nowIso = new Date().toISOString();
  const workflow = typeof state.workflow === "string" ? state.workflow : null;
  // `359`: a re-record keeps each matching step's status; a stale lib without rerecordPlan builds it fresh.
  const res =
    typeof rerecordPlan === "function"
      ? rerecordPlan(planOf(state), labels, nowIso, workflow)
      : { plan: buildPlan(labels, nowIso, workflow), kept: [], reopened: [] };
  // `361` (F12): a plan recorded fresh numbers its channel rounds above every file already in the
  // scope's lanes, so a later round never lands on an earlier round's name. A re-record keeps its base.
  if (!planOf(state) && typeof highestLaneRound === "function") {
    try {
      const base = highestLaneRound(projectDir, channelScopeOf(projectDir, resolveSessionId()));
      if (base > 0) res.plan = { ...res.plan, round_base: base };
    } catch {
      // Best-effort: no base numbers from round 1, as before.
    }
  }
  state.plan = res.plan;
  writeSessionState(file, before, state);
  const carried = res.kept.length
    ? ` Kept from the earlier plan: ${res.kept.map((l) => `"${l}"`).join(", ")} (finished).`
    : "";
  const reopened = res.reopened.length
    ? ` Reopened (a new step now runs before it): ${res.reopened.map((l) => `"${l}"`).join(", ")}.`
    : "";
  process.stdout.write(
    `Maestro plan: recorded ${labels.length} step(s).${carried}${reopened}\n${renderPlan(state.plan)}\n`
  );
}

// done / skipped: mark the FIRST unfinished step with that label. pending: a loop-back — reset the LAST
// step with that label AND every step after it, except a manager review already done after it (`150`).
function planStepCommand(label, status) {
  if (!label || !isPlanStepStatus(status)) {
    process.stderr.write('maestro-task-status: usage: plan-step "<label>" <done|skipped|pending>\n');
    process.exit(1);
  }
  const file = requireSessionFile("update the plan");
  const state = readSessionState(file);
  const before = stateCopy(state);
  const plan = planOf(state);
  if (!plan) {
    process.stderr.write('maestro-task-status: no plan recorded for this session — run `plan "<step>" ...` first\n');
    process.exit(1);
  }
  const res = setPlanStep(plan, label, status, new Date().toISOString());
  if (!res.ok) {
    process.stderr.write(`maestro-task-status: ${res.error}\n`);
    process.exit(1);
  }
  state.plan = res.plan;
  writeSessionState(file, before, state);
  // `395`: a step the orchestrator finishes itself (a review stop, a skill step) brings no subagent report,
  // so the UserPromptSubmit hook prints nothing after it. Print the next action here, so a `RUN:` line
  // (the cold-review check after the manager review, `346`) reaches the orchestrator. A loop-back
  // (`pending`) is routed by the report that asked for it: nothing printed.
  const next = status === "pending" ? null : printNextAction(file, state).line;
  process.stdout.write(`Maestro plan: "${label}" -> ${status}.\n${renderPlan(res.plan)}\n${next ? `${next}\n` : ""}`);
}

// `348`/`395`: the one next-action computation `next` and `plan-step` share: `nextAction` over the
// project's config, this session's log and channel scope, its state (with any resume deliveries) written
// back. Returns `{ line, state }`.
// `beforeIn`: the state as last read or written, when the caller changed `state` since (`next`'s settled runs).
function printNextAction(file, state, cfgIn, linesIn, beforeIn) {
  const claudeDir = path.join(projectDir, ".claude");
  let cfg = cfgIn;
  if (cfgIn === undefined) {
    const raw = readJsonFile(path.join(claudeDir, "maestro.json"));
    cfg = raw && raw.version === 3 ? raw : null;
  }
  let lines = linesIn;
  if (lines === undefined) {
    const sess = resolveSessionPaths(claudeDir);
    try {
      lines = sess ? readLogLines(sess.log) : [];
    } catch {
      lines = [];
    }
  }
  let scope = null;
  try {
    scope = channelScopeOf(projectDir, resolveSessionId());
  } catch {
    scope = null;
  }
  const before = beforeIn || stateCopy(state);
  const act = nextAction({
    projectDir,
    cfg,
    state,
    lines,
    scope,
    runId: typeof state.run_id === "string" ? state.run_id : null,
    readGlobal: readGlobalHandoff,
  });
  writeSessionState(file, before, act.state);
  return act;
}

function planShowCommand() {
  const plan = readPlan();
  process.stdout.write(
    plan ? `Maestro plan:\n${renderPlan(plan)}\n` : "Maestro plan: none recorded for this session.\n"
  );
}

// `348`: the next action from code. Settles interim stops (as `handoff-issues` does, without clearing
// the issues), then every `handoff` / late-hand-back `interim_settled` log entry since the plan was
// built whose run no hook settled, in log order, then prints the plan and one action line.
function nextCommand() {
  const file = requireSessionFile("compute the next action");
  let state = readSessionState(file);
  // The state as last read or written: the settling below changes `state`, and printNextAction writes the difference.
  let before = stateCopy(state);
  const claudeDir = path.join(projectDir, ".claude");
  const raw = readJsonFile(path.join(claudeDir, "maestro.json"));
  const cfg = raw && raw.version === 3 ? raw : null;
  const nowIso = new Date().toISOString();
  const interims = settleInterims(state, false);
  if (interims.hadPending || interims.settled.issues.length) {
    if (interims.recorded.length) state.handoff_issues = interims.recorded;
    writeSessionState(file, before, state);
    before = stateCopy(state);
    interims.logSettlements();
  }
  const sess = resolveSessionPaths(claudeDir);
  let lines = [];
  try {
    lines = sess ? readLogLines(sess.log) : [];
  } catch {
    lines = [];
  }
  const notes = [];
  const plan = planOf(state);
  if (plan) {
    const since = Date.parse(plan.created_at || plan.updated_at || "") || 0;
    for (const e of lines) {
      if (!e || (e.kind !== "handoff" && e.kind !== "interim_settled")) continue;
      if (e.meeting || e.owner_run || e.interim) continue;
      if (e.kind === "interim_settled" && e.settled_as !== "late_handback") continue;
      const at = Date.parse(e.kind === "interim_settled" ? e.stop_ts || e.ts : e.ts);
      if (!(at >= since)) continue;
      const agentType = e.kind === "handoff" ? e.origin : e.agent;
      if (typeof e.agent_id !== "string" || !e.agent_id || typeof agentType !== "string") continue;
      const runStart = runStartAt(lines, e.agent_id, at);
      const message =
        e.kind === "handoff" && typeof e.output === "string" && e.output
          ? e.output
          : e.label
            ? `HANDOFF: ${e.label}`
            : "";
      let issue = e.handoff_issue && typeof e.handoff_issue === "object" ? e.handoff_issue : null;
      // An issue `handoff-issues` already showed and cleared was handled by the orchestrator: not raised
      // again. With no label left to route, the run is only marked settled.
      if (
        issue &&
        issue.kind !== "near_miss" &&
        !(state.handoff_issues || []).some((x) => x.kind === issue.kind && x.agent_id === e.agent_id)
      ) {
        issue = null;
        if (!e.label) {
          const key = runKey(e.agent_id, runStart);
          if (!(state.settled_runs && state.settled_runs[key]))
            state.settled_runs = { ...(state.settled_runs || {}), [key]: nowIso };
          continue;
        }
      }
      const r = settleHandback({ cfg, state, agentId: e.agent_id, agentType, runStart, message, issue, nowIso });
      if (r.settled) {
        state = r.state;
        if (r.note) notes.push(r.note);
      }
    }
  }
  const act = printNextAction(file, state, cfg, lines, before);
  state = act.state;
  const shown = planOf(state);
  // The open hand-back issues, listed (not cleared: `handoff-issues` clears them once handled).
  const openIssues = Array.isArray(state.handoff_issues) ? state.handoff_issues : [];
  const issueText = openIssues.length
    ? `Maestro handoff issues:\n${openIssues.map((x) => `  - @${x.agent} ${x.kind}: ${x.message}`).join("\n")}\n`
    : "";
  process.stdout.write(
    (notes.length ? `Maestro next: ${notes.join(" ")}\n` : "") +
      issueText +
      (shown ? `Maestro plan:\n${renderPlan(shown)}\n` : "") +
      `${act.line}\n`
  );
}

// `160`: the SubagentStop hook's judgement (`maestro-subagent-log.js`) applied to a hand-back that
// landed after the stop returned: `checkHandoff`, then `checkRoute` against the active workflow, then
// `checkPayload` measured from the agent's first dispatch. Returns the issue, or null when valid.
function judgeLandedHandback(stop, message, transcript, runSince, state) {
  const claudeDir = path.join(projectDir, ".claude");
  const cfg = readJsonFile(path.join(claudeDir, "maestro.json"));
  const sess = resolveSessionPaths(claudeDir);
  let since = null;
  try {
    since = sess ? agentRunStartedAt(readLogLines(sess.log), stop.agent_id) : null;
  } catch {
    since = null;
  }
  const prof = runProfile(transcript, runSince, refusedHandbackIds(state.handback_refusals, stop.agent_id));
  // `348`: the one judge, shared with both hooks.
  return judgeReport({
    message,
    agentType: stop.agent,
    cfg: cfg && cfg.version === 3 ? cfg : null,
    state,
    cwd: stop.cwd || projectDir,
    scope: stop.scope || null,
    since,
    reverifyOnly: prof.resumed && !prof.wroteFiles,
    readGlobal: readGlobalHandoff,
    agentId: stop.agent_id,
  });
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Read-and-clear the handoff problems the SubagentStop hook recorded since the orchestrator last asked.
// `160`/`169`: settle this session's pending interim stops (moved on from, or late hand-backs) into
// `state` (its `pending_interim` is updated in place). Shared by `handoff-issues` and `next` (`348`).
function settleInterims(state, final) {
  const settledAt = new Date().toISOString();
  const settled = settleInterimStops(
    state.pending_interim,
    settledAt,
    (stop) => {
      if (!stop.transcript_path) return null;
      try {
        const text = fs.readFileSync(stop.transcript_path, "utf8");
        const runSince = typeof stop.run_since === "number" ? stop.run_since : null;
        // `275`: a hand-back the gate refused never reached the orchestrator, so it is never the landed one.
        const landed = landedHandback(text, runSince, refusedHandbackIds(state.handback_refusals, stop.agent_id));
        if (!landed) return null;
        return { issue: judgeLandedHandback(stop, landed.message, text, runSince, state), message: landed.message };
      } catch {
        return null;
      }
    },
    final
  );
  // `169`: session state drops a settled marker (and the printed issue below), so the session log
  // gets one durable `interim_settled` line per settlement, appended once the state write that
  // removes the marker has happened (a marker is settled, and recorded, exactly once).
  const logSettlements = () => {
    for (const s of settled.settled) {
      try {
        appendSessionLog(path.join(projectDir, ".claude"), interimSettleEntry(s, settledAt));
      } catch {
        // Best-effort: the printed issue still reaches the orchestrator.
      }
    }
  };
  const stillPending = Object.values(settled.pending);
  const hadPending = state.pending_interim && Object.keys(state.pending_interim).length > 0;
  if (hadPending) {
    if (stillPending.length) state.pending_interim = settled.pending;
    else delete state.pending_interim;
  }
  const recorded = [
    ...(Array.isArray(state.handoff_issues) ? state.handoff_issues : []),
    ...settled.issues.filter(
      (s) => !(state.handoff_issues || []).some((i) => i.kind === "missing" && i.agent_id === s.agent_id)
    ),
  ];
  return { settled, stillPending, hadPending, recorded, logSettlements };
}

function handoffIssuesCommand(final = false) {
  const file = sessionStateFile();
  const state = file ? readSessionState(file) : {};
  const before = stateCopy(state);
  const { stillPending, hadPending, recorded, logSettlements } = settleInterims(state, final);
  // A `missing_payload` whose files are all in their lane now, stamped with THIS run's id, is
  // resolved (a resumed agent's earlier file still exists): reporting it sends the orchestrator after
  // a file that is already there. Same check `maestro-resume-target.cjs` makes (`139`).
  // `160`: a stop with no hand-back was not judged when it happened (it may be mid-run). One that
  // the orchestrator moved on from, or that this command already showed once with no resume since,
  // was a final stop: it becomes a `missing` issue now. The rest stay pending and are noted below.
  // A hand-back that reached the transcript after the stop's bounded wait settles the marker instead,
  // judged like an on-time one: HANDOFF line, route in the active workflow, payload from the whole run.
  const pendingNote = stillPending.length
    ? `Maestro handoffs: ${stillPending.map((p) => p.agent).join(", ")} stopped without a HANDOFF line (not flagged yet: it may be waiting on background work). Resume it if so; if the next handoff check still finds it stopped, it is flagged missing.\n`
    : "";
  let issues = recorded;
  if (recorded.some((i) => i && i.kind === "missing_payload") && typeof state.run_id === "string" && state.run_id) {
    try {
      // `144`: a recorded file names its scope — `.claude/channels/<scope>/<receiver>/…` — and was
      // recorded by this session, so it is this session's scope. A legacy unscoped path matches no
      // scope and is never looked up (it is never delivered either).
      const present = [];
      const lanes = new Map();
      for (const i of recorded) {
        if (!i || i.kind !== "missing_payload") continue;
        for (const f of i.files || []) {
          const m = /^\.claude\/channels\/([^/]+)\/([^/]+)\//.exec(f);
          if (m && isChannelScope(m[1])) lanes.set(`${m[1]}/${m[2]}`, { scope: m[1], receiver: m[2] });
        }
      }
      for (const { scope, receiver } of lanes.values()) {
        present.push(...pendingResumeDeliveries(projectDir, scope, receiver, state.run_id));
        // `223`: a file the orchestrator wrote from the agent's message (104) is unstamped; it still
        // counts as delivered once it is newer than the warning.
        present.push(...fallbackDeliveries(projectDir, scope, receiver));
      }
      // `156`: only a file written after the warning resolves it; an earlier run's file of the
      // same session carries the same run_id and must not.
      // `361` (F8, F9): a file of the sender's recorded round or later, of any number.
      const roundOf = (aid) => (typeof givenRound === "function" ? givenRound(state, aid) : null);
      issues = dropResolvedMissingPayloads(recorded, present, (f) => channelFileMtime(projectDir, f), roundOf);
    } catch {
      issues = recorded;
    }
  }
  if (!issues.length) {
    if (recorded.length || hadPending) {
      // `451`: removes only the issues this command read; one recorded meanwhile stays for the next check.
      delete state.handoff_issues;
      if (file) writeSessionState(file, before, state);
      logSettlements();
    }
    process.stdout.write(`Maestro handoffs: no problems recorded.\n${pendingNote}`);
    return;
  }
  // `087` adds `missing_payload`: the route taken expects a payload the sender never wrote.
  // `108` adds `unrouted`: a condition label the active workflow has no edge for.
  const what = (i) =>
    i.kind === "missing"
      ? "NO HANDOFF line"
      : i.kind === "missing_payload"
        ? `NO PAYLOAD written for HANDOFF: ${i.label}${i.agent_id ? ` (agent_id ${i.agent_id})` : ""}`
        : i.kind === "unrouted"
          ? `NO ROUTE for HANDOFF: ${i.label}${Array.isArray(i.candidates) && i.candidates.length ? ` (could be: ${i.candidates.join("; ")})` : ""}`
          : i.kind === "near_miss"
            ? `routed ${i.label} -> ${i.edge}`
            : i.kind === "blocked"
              ? "BLOCKED on the user (setup or environment; work simply left to do is not blocked: resume the same agent with it)"
              : "verdict FAIL but HANDOFF: success";
  const lines = issues.map(
    (i) => `  - ${i.agent}: ${what(i)}` + `${i.verdict ? ` (verdict ${i.verdict})` : ""}. ${i.message}`
  );
  const wt = state.worktree;
  const inWorktree = wt && typeof wt.path === "string" && wt.path;
  const payloadIssues = issues.filter((i) => i.kind === "missing_payload");
  // `104`: in a worktree run the agent's channel write (a cross-checkout write into the main
  // checkout) is intermittently denied by the auto-mode classifier — not by a Maestro hook, whose
  // guard allows this session's .claude/channels/<scope>/. Resuming the agent to retry the write just meets the same
  // judgement, so the sanctioned path is: the agent returns the payload, the orchestrator writes it.
  // `223`: the quiet, do-not-stop wording is for a Docker worker; a host worktree run prints what it always did.
  const dockerWorker = require("./lib/maestro-epic.cjs").isContainerWorker();
  const worktreeLead = dockerWorker
    ? '\nWorktree run (a Docker worker) — the missing-payload advice above ("resume this agent and ask it to write that file") is replaced by this (do it quietly; do not stop):\n'
    : '\nWorktree run — the missing-payload advice above ("resume this agent and ask it to write that file") is replaced by this:\n';
  const worktreeNote =
    inWorktree && payloadIssues.length
      ? worktreeLead +
        "  - Writing into the main checkout's .claude/channels/<scope>/ from a worktree is intermittently denied by the permission classifier. The sanctioned path is that YOU write the channel file for the agent.\n" +
        "  - Find the payload in the agent's final message (the JSON block it returned). Write its body (no stamp line) with the Write tool to exactly the named file — its .claude/channels/<scope>/<receiver>/ path, scope included — under the MAIN checkout (absolute path)" +
        `${wt.main_root ? ` — ${wt.main_root}/<that path>` : ""}. This is a Maestro-sanctioned write; it needs no user approval, so do not ask the user.\n` +
        "  - If the agent returned no payload, resume it (SendMessage to its agent_id) and ask for the payload JSON in its final message, not for a file write. Never invent or reconstruct one yourself.\n" +
        "  - A file you write is unstamped, so the receiver's SubagentStart only mentions it. Name the file's path in the receiver's dispatch (or SendMessage) prompt and tell it to Read it first.\n"
      : "";
  delete state.handoff_issues;
  if (file) writeSessionState(file, before, state);
  logSettlements();
  process.stdout.write(
    `Maestro handoffs: ${issues.length} problem(s) — route deliberately, never default to success:\n${lines.join("\n")}\n${worktreeNote}${pendingNote}`
  );
}

// `373`: `stop <name> [--full]` prints an orchestrator stop's full instructions the first time this run
// reaches it, then one reminder line (`--full` prints them again). The text and the rule are the
// `maestro-stop-instructions` bundle's (`runStop`); this only reads and writes the session state.
function stopInstructionsCommand(args) {
  const { runStop } = require("./lib/maestro-stop-instructions.cjs");
  const file = sessionStateFile();
  const state = file ? readSessionState(file) : {};
  const before = stateCopy(state);
  const r = runStop({
    projectRoot: projectDir,
    state,
    env: process.env,
    name: args.find((a) => !a.startsWith("--")),
    full: args.includes("--full"),
    nowIso: new Date().toISOString(),
  });
  if (!r.ok) {
    process.stderr.write(`maestro-task-status: ${r.error}\n`);
    process.exit(1);
  }
  if (r.state && file) writeSessionState(file, before, r.state);
  process.stdout.write(r.output);
}

// `374`: `runtime <worker|merge>` prints the orchestrator's rules for this session's runtime
// (`MAESTRO_WORKER_RUNTIME` docker or not), from the same bundle (`runRuntime`). It reads and writes no state.
function runtimeInstructionsCommand(args) {
  const { runRuntime } = require("./lib/maestro-stop-instructions.cjs");
  const r = runRuntime({ env: process.env, part: args.find((a) => !a.startsWith("--")) });
  if (!r.ok) {
    process.stderr.write(`maestro-task-status: ${r.error}\n`);
    process.exit(1);
  }
  process.stdout.write(`${r.output}\n`);
}

// The epic report command `done` prints for a task in an epic ("" for one in no epic). The epic
// bundle is required lazily so a project without it still marks tasks done.
function epicReportCommand(filename, sessionName) {
  try {
    const { reportCommandFor } = require("./lib/maestro-epic.cjs");
    return reportCommandFor(projectDir, filename, sessionName) || "";
  } catch {
    return "";
  }
}

function counts(map) {
  const c = { done: 0, ready: 0, blocked: 0 };
  for (const k of Object.keys(map)) {
    const s = map[k] && map[k].status;
    if (s in c) c[s] += 1;
  }
  return c;
}

function summary(map) {
  const c = counts(map);
  return `${Object.keys(map).length} task(s): ${c.done} done, ${c.ready} ready, ${c.blocked} blocked`;
}

// `191`: git (a merge, a switch) and the tracker restore rewrite status.json without a stamp; `200`: an
// epic's state.json and the task files too. Those
// commands run on the host only, so stamp whatever the file holds when they finish, or a running
// container would see its (stale) view as current, and a new one would refuse a current file.
if (["merge", "switch-back", "rebase", "mark-merged", "land-result"].includes(command)) {
  process.on("exit", () => {
    try {
      if (!containerWorkerReason()) stampSharedFiles(projectDir);
    } catch {
      // best effort
    }
  });
}

// `281`: a task folder whose .git points to a deleted admin directory (a container's `git worktree prune`
// removes siblings' registrations) cannot run git at all. Report it with the recovery commands, never fix it.
function reportBrokenRegistrations() {
  try {
    const main = mainCheckoutRoot(projectDir);
    for (const b of brokenRegistrations(main)) process.stdout.write(formatBrokenRegistration(main, b) + "\n");
  } catch {
    // a report must never stop the command
  }
}

// `282`: a leftover `.git/config.lock` that is a regular, empty, read-only file (a sandbox placeholder: Claude Code's
// Linux sandbox protects `.git/config` that way while a sandboxed command runs, and can leave it on disk) makes every
// git command that writes `.git/config` fail with "could not lock config file". Returns the lock's path, or null for a
// non-empty or writable file, a device such as the /dev/null a sandbox shows, or no file. Never deletes it (a real git
// lock looks the same for a moment).
function configLockPlaceholder() {
  const gitDir = gitTry(projectDir, ["rev-parse", "--git-common-dir"]);
  const dir = gitDir.ok && gitDir.out ? path.resolve(projectDir, gitDir.out) : path.join(projectDir, ".git");
  const lock = path.join(dir, "config.lock");
  let st;
  try {
    st = fs.lstatSync(lock);
  } catch {
    return null;
  }
  return st.isFile() && st.size === 0 && (st.mode & 0o222) === 0 ? lock : null;
}

// `388`: best effort, Linux only: the sandbox (bwrap) processes whose command line names `lock`, as "pid: command".
function sandboxHoldersOf(lock) {
  const found = [];
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
  } catch {
    return found;
  }
  for (const pid of pids) {
    let words;
    try {
      words = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    } catch {
      continue;
    }
    if (!words.length || path.basename(words[0]) !== "bwrap" || !words.includes(lock)) continue;
    const text = words.join(" ");
    found.push(`${pid}: ${text.length > 160 ? `${text.slice(0, 157)}...` : text}`);
    if (found.length >= 5) break;
  }
  return found;
}

// `388`: how long a command that will write `.git/config` waits for the placeholder to go (default 10 s, at most 60 s).
function configLockWaitMs() {
  const raw = Number(process.env.MAESTRO_CONFIG_LOCK_WAIT_MS);
  return Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 60000) : 10000;
}

// `388`: called only where this run is about to write `.git/config` (`why` says which step). Most git steps never
// write it (a merge, a commit, a stash, a worktree add with no upstream to record), so a placeholder only stops the
// runs that would fail on it. It waits a bounded time for the sandboxed command holding it to end, then stops before
// any git step: the running command first, the `rm` last.
function configLockGate(command, why) {
  let lock = configLockPlaceholder();
  if (!lock) return;
  const waitMs = configLockWaitMs();
  const until = Date.now() + waitMs;
  while (lock && Date.now() < until) {
    sleepMs(Math.min(500, Math.max(1, until - Date.now())));
    lock = configLockPlaceholder();
  }
  if (!lock) return;
  const holders = sandboxHoldersOf(lock);
  process.stderr.write(
    `maestro-task-status: ${command} stopped before any git step: ${why} writes .git/config, and ${lock} is an empty, ` +
      `read-only file, most likely a sandbox placeholder (waited ${waitMs < 1000 ? `${waitMs} ms` : `${Math.round(waitMs / 1000)} s`} for it to go).\n` +
      `First: a sandboxed command still running in this project holds it (a manager's inbox watch under Monitor, a long ` +
      `test run): let it end or stop it, then run this again.` +
      (holders.length ? ` Running now:\n${holders.map((h) => `  ${h}`).join("\n")}\n` : "\n") +
      `Nothing was changed and this command did not delete the file.\n` +
      `Last, only if no sandboxed command is running: remove it yourself:\n  ! rm -f ${shellQuote(lock)}\n`
  );
  process.exit(1);
}

// `388`: the git section `branch.<branch>.*` exists, so `git branch -d <branch>` rewrites `.git/config` to drop it.
function branchHasConfigSection(branch) {
  const r = gitTry(projectDir, [
    "config",
    "--get-regexp",
    `^branch\\.${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`,
  ]);
  return r.ok && r.out.trim() !== "";
}

if (!["worker-worktree", "user-settings", "excluded"].includes(command)) bindStartedInWorktree(command); // `204`

try {
  if (command === "sync") {
    const map = sync(projectDir);
    process.stdout.write(`Maestro tasks: synced — ${summary(map)}\n`);
    reportBrokenRegistrations();
    process.exit(0);
  }

  if (command === "done") {
    const target = arg || activeTaskFromSession();
    if (!target) {
      process.stderr.write(
        'maestro-task-status: "done" needs a task filename (e.g. done 002-add-login.md), ' +
          "and no active_task is recorded for this session\n"
      );
      process.exit(1);
    }
    const filename = path.basename(target); // tolerate a path; key on the bare filename
    const plan = readPlan();
    // `348`: a `skipped` step is finished like a done one; `343`: a mark-task-done step never blocks.
    const pending = unfinishedSteps(plan);
    if (pending.length) {
      process.stdout.write(
        `Maestro tasks: done REFUSED — the recorded plan still has ${pending.length} unfinished step(s) ` +
          `(${pending.map((s) => `"${s.label}"`).join(", ")}). Nothing was marked done. Finish them — a human review stops for the user's approval — ` +
          'and mark each one with `plan-step "<label>" done`, then run `done` again.\n'
      );
      process.exit(1);
    }
    // `203`: a workflow agent's stop with no HANDOFF line that was never judged is flagged, not skipped.
    const unflagged = readSessionState(sessionStateFile() || "").pending_interim || {};
    if (Object.keys(unflagged).length) {
      process.stdout.write(
        `Maestro tasks: done REFUSED — ${Object.values(unflagged)
          .map((p) => p.agent)
          .join(", ")} stopped without a HANDOFF line and was not flagged. ` +
          "Run `node .claude/scripts/maestro-task-status.cjs handoff-issues --final`, tell the user which step ended with no HANDOFF, then run `done` again.\n"
      );
      process.exit(1);
    }
    // `135`: a task whose worktree has no installed dependencies cannot have been tested there.
    const doneSession = ownSessionId();
    const doneWorktree = doneSession ? readWorktreePointer(path.join(projectDir, ".claude"), doneSession) : null;
    const doneNotice = doneWorktree ? missingDependenciesNotice(doneWorktree.path) : null;
    if (doneNotice) {
      process.stdout.write(`Maestro tasks: done REFUSED — nothing was marked done. ${doneNotice}`);
      process.exit(1);
    }
    // `146`: a task that ran in a worktree is done but not merged; it stays `unmerged` (and keeps its
    // epic dependents blocked) until `merge` or `mark-merged` clears it.
    const ranInWorktree = !!doneWorktree && !doneWorktree.freeform;
    const { map, marked } = markDone(projectDir, filename, { unmerged: ranInWorktree });
    if (!marked) {
      process.stderr.write(
        `maestro-task-status: no task file "${filename}" under .claude/maestro-tasks/ — nothing marked done\n`
      );
      process.exit(1);
    }
    // Read the claim's session name BEFORE deleting it: it is the report's sender.
    const claimed = readClaimFile(claimPathFor(filename));
    const claimedName = claimed && typeof claimed.session_name === "string" ? claimed.session_name : null;
    deleteClaimIfAny(filename); // `066`: a done task has nothing left for a claim to protect
    process.stdout.write(`Maestro tasks: marked "${filename}" done — ${summary(map)}\n`);
    const inContainer = containerWorkerReason() !== null;
    if (ranInWorktree) {
      // `189`: a containerized worker never merges; the host does.
      const how = inContainer
        ? `once it is approved, the epic manager merges it with its docker-merge exclusion (merge-plan prints the step): ${hostCommand("docker-merge", filename)}`
        : `ask the user for the merge, or run \`mark-merged ${filename}\` after a hand merge`;
      process.stdout.write(
        `  "${filename}" is done but NOT merged: tasks in an epic that depend on it stay blocked until it is merged (${how}).\n`
      );
    }
    // `163`: Step 4 runs before the commit is offered, so this only warns; `merge` is what refuses.
    if (doneWorktree) {
      try {
        // `173`: repo paths, looked up in the main checkout's top level (see `merge`).
        const lost = ignoredOnlyInWorktree(gitTry, gitTopLevel(gitTry, projectDir), doneWorktree.path);
        if (lost.length) process.stdout.write(formatIgnoredNotice(lost, doneWorktree.path));
      } catch {
        // best effort
      }
    }
    // `170`: a task worked on a branch in the MAIN checkout leaves it off the default branch, where a
    // later merge would land in the wrong place. Say so now: commit there, then switch back.
    // `189`: never from a container, whose view of the main checkout can be stale.
    if (!doneWorktree && !inContainer) {
      try {
        const def = defaultBranch(gitTry, projectDir);
        const cur = currentBranch(gitTry, projectDir);
        if (def && cur && cur !== def) {
          process.stdout.write(
            `  The main checkout (${projectDir}) is on ${cur}, not the default branch ${def} (origin/HEAD). Commit the task's work on ${cur} (the user approves the commit), then switch back:\n` +
              `    ${hostStep("switch-back")}\n`
          );
        }
      } catch {
        // best effort
      }
    }
    process.stdout.write(epicReportCommand(filename, claimedName));
    // `416`: outside an epic nothing else finishes the task, so the gap-report notice goes here.
    if (!(map && map[filename] && map[filename].epic)) process.stdout.write(gapNoticeLine());
    process.exit(0);
  }

  if (command === "plan") {
    planCommand(process.argv.slice(3));
    process.exit(0);
  }

  if (command === "plan-step") {
    planStepCommand(process.argv[3], process.argv[4]);
    process.exit(0);
  }

  if (command === "plan-show") {
    planShowCommand();
    process.exit(0);
  }

  if (command === "next") {
    nextCommand();
    process.exit(0);
  }

  if (command === "handoff-issues") {
    // `203`: `--final` after the path's last agent step, where no later check would flag a stop with no HANDOFF.
    handoffIssuesCommand(process.argv.includes("--final"));
    process.exit(0);
  }

  if (command === "stop") {
    stopInstructionsCommand(process.argv.slice(3));
    process.exit(0);
  }

  if (command === "runtime") {
    runtimeInstructionsCommand(process.argv.slice(3));
    process.exit(0);
  }

  if (command === "claim") {
    const target = arg;
    if (!target) {
      process.stderr.write('maestro-task-status: "claim" needs a task filename (e.g. claim 002-add-login.md)\n');
      process.exit(1);
    }
    const sessionId = ownSessionId();
    if (!sessionId) {
      process.stderr.write("maestro-task-status: no resolvable session id — cannot claim\n");
      process.exit(1);
    }
    const filename = path.basename(target);
    // `113`: the session's stored name wins over a passed one; `--name` is only the fallback.
    const sessionName = storedName(path.join(projectDir, ".claude"), sessionId) || flagValue("--name");
    const result = claimTask(filename, sessionId, Date.now(), sessionName);
    if (result.outcome === "claimed") {
      // `147`: a claim sets this session's channel scope (`task-<NNN>`) by recording active_task,
      // retiring the scope it leaves. Best-effort: a failure must not lose the claim.
      try {
        recordActiveTask(projectDir, sessionId, filename);
      } catch {
        // The orchestrator's set-session-workflow --task still records it.
      }
      // `210`: the first claim of an epic's task records the epic's base, even with no boundary skills
      // configured, so a later-configured end list has a real base. Never moves one; best effort.
      try {
        const { epicOfTask, recordEpicBase } = require("./lib/maestro-epic.cjs");
        const slug = epicOfTask(projectDir, filename);
        if (slug) recordEpicBase(projectDir, slug);
      } catch {
        // the end scope then falls back to the tasks' landing commits
      }
      process.stdout.write(
        `Maestro tasks: claimed "${filename}" for session ${sessionId}` +
          (sessionName ? ` (named "${sessionName}")` : " (unnamed)") +
          "\n"
      );
      process.exit(0);
    }
    const holder = result.claim.sessionName
      ? `${result.claim.sessionId}, named "${result.claim.sessionName}"`
      : result.claim.sessionId;
    process.stdout.write(
      `Maestro tasks: "${filename}" is already claimed by an active session (${holder}, since ${result.claim.claimedAt}) — take the next ready task instead: claim another \`ready\` task from .claude/maestro-tasks/status.json and re-run Step 2 from the claim; if every \`ready\` task is claimed, tell the user; never work a claimed or \`blocked\` one\n`
    );
    process.exit(0);
  }

  if (command === "freeform-check") {
    const sessionId = ownSessionId();
    if (!sessionId) {
      process.stderr.write("maestro-task-status: no resolvable session id — cannot check for other sessions\n");
      process.exit(1);
    }
    freeformCheck(sessionId);
    process.exit(0);
  }

  if (command === "worktree") {
    if (!arg) {
      process.stderr.write('maestro-task-status: "worktree" needs a task filename (e.g. worktree 002-add-login.md)\n');
      process.exit(1);
    }
    const sessionId = ownSessionId();
    if (!sessionId) {
      process.stderr.write("maestro-task-status: no resolvable session id — cannot set up a worktree\n");
      process.exit(1);
    }
    setupWorktree(path.basename(arg), sessionId);
    process.exit(0);
  }

  if (command === "worker-worktree") {
    if (!arg) {
      process.stderr.write(
        'maestro-task-status: "worker-worktree" needs a task filename (e.g. worker-worktree 002-add-login.md)\n'
      );
      process.exit(1);
    }
    setupWorkerWorktree(path.basename(arg));
    process.exit(0);
  }

  // `189`: before anything that runs git.
  if ((command === "merge" || command === "switch-back" || command === "rebase") && containerWorkerReason()) {
    process.exit(refuseInContainer(command, arg));
  }

  if (command === "rebase") {
    if (!arg) {
      process.stderr.write(
        'maestro-task-status: "rebase" needs a task filename or number (e.g. rebase 002-add-login.md)\n'
      );
      process.exit(1);
    }
    process.exit(rebaseTask(arg));
  }

  if (command === "land-result") {
    process.exit(landResult(process.argv.slice(3)));
  }

  if (command === "excluded") {
    // `289`: read-only; prints the exact command for a sandbox exclusion (or `merge` or `rebase`, the host merge steps) so skills
    // never hold a machine path. A tampered project copy can only print a command that then runs sandboxed.
    const { EXCLUDED_IDS, HOST_ONLY_IDS } = require("./lib/maestro-skill-availability.cjs");
    const ids = [...EXCLUDED_IDS, ...HOST_ONLY_IDS];
    if (!ids.includes(arg)) {
      process.stderr.write(`maestro-task-status: "excluded" needs one of: ${ids.join(", ")}\n`);
      process.exit(1);
    }
    // Arguments after the id are appended, quoted (a task file name, `--accept-ignored`).
    // `426`: `worktree` and `freeform-check` also carry the asking session's id, so the line acts for it wherever it runs.
    const words = process.argv.slice(4);
    const ownId = resolveSessionId();
    if ((arg === "worktree" || arg === "freeform-check") && ownId && !words.includes("--session"))
      words.push("--session", ownId);
    const extra = words.map((a) => (/^--[a-z-]+$/.test(a) ? a : shellQuote(a))).join(" ");
    process.stdout.write(`${protectedCommand(arg, extra)}\n`);
    process.exit(0);
  }

  if (command === "gap-reports") {
    process.exit(gapReportsCommand(process.argv.slice(3)));
  }

  if (command === "user-settings") {
    // `309`: read-only; maestro-sandbox-allow.cjs reads this rather than keeping a second copy of the rule.
    const { sandboxed, files } = readUserSettings();
    process.stdout.write(
      `${JSON.stringify({
        sandboxed,
        files: files.map(({ file, state }) => ({ file, state })),
        hidden: files.filter((f) => f.state === "hidden").map((f) => f.file),
      })}\n`
    );
    process.exit(0);
  }

  if (command === "pr-plan") {
    process.exit(prPlan());
  }

  // `288`: the worker's own full run, recorded for the landing. Allowed in a container.
  if (command === "tested") {
    process.exit(testedCommand(process.argv.slice(3)));
  }

  if (command === "merge-plan") {
    if (!arg) {
      process.stderr.write(
        'maestro-task-status: "merge-plan" needs a task filename or number (e.g. merge-plan 002-add-login.md)\n'
      );
      process.exit(1);
    }
    process.exit(mergePlanCommand(arg));
  }

  if (command === "merge") {
    if (!arg) {
      process.stderr.write(
        'maestro-task-status: "merge" needs a task filename or number (e.g. merge 002-add-login.md)\n'
      );
      process.exit(1);
    }
    process.on("exit", deliverMergeOutcome);
    process.exit(mergeWorktreeTask(arg) || 0);
  }

  if (command === "switch-back") {
    process.exit(switchBack());
  }

  if (command === "mark-merged") {
    if (!arg) {
      process.stderr.write(
        'maestro-task-status: "mark-merged" needs a task filename or number (e.g. mark-merged 002-add-login.md)\n'
      );
      process.exit(1);
    }
    process.exit(markMergedCommand(arg));
  }

  // `200`: `post-mortem <task> --file <bullets.md>` appends the file's bullets to the task's
  // `## Post-Mortem` section and re-stamps the task file, so a containerized worker's own write does not
  // lock it out of its next command (an `Edit` of the task file in a container is refused until the host syncs).
  if (command === "post-mortem") {
    const argv = process.argv.slice(3);
    const at = argv.indexOf("--file");
    const bodyPath = at === -1 ? "" : argv[at + 1] || "";
    const named = argv.filter((a, i) => !a.startsWith("--") && i !== at + 1)[0] || activeTaskFromSession();
    if (!named || !bodyPath) {
      process.stderr.write("maestro-task-status: usage: post-mortem [<task filename>] --file <bullets.md>\n");
      process.exit(1);
    }
    let bullets;
    try {
      bullets = fs.readFileSync(bodyPath, "utf8");
    } catch (err) {
      process.stderr.write(`maestro-task-status: cannot read ${bodyPath}: ${err.message}\n`);
      process.exit(1);
    }
    const filename = path.basename(named);
    if (!appendPostMortem(projectDir, filename, bullets)) {
      process.stderr.write(`maestro-task-status: no task file ${filename}\n`);
      process.exit(1);
    }
    process.stdout.write(`Maestro tasks: Post-Mortem appended to ${filename}\n`);
    process.exit(0);
  }

  if (command === "release") {
    const target = arg || activeTaskFromSession();
    if (!target) {
      process.stderr.write(
        'maestro-task-status: "release" needs a task filename (e.g. release 002-add-login.md), ' +
          "and no active_task is recorded for this session\n"
      );
      process.exit(1);
    }
    const sessionId = ownSessionId();
    if (!sessionId) {
      process.stderr.write("maestro-task-status: no resolvable session id — cannot release\n");
      process.exit(1);
    }
    const filename = path.basename(target);
    const result = releaseTask(filename, sessionId);
    if (result === "not-owner") {
      process.stderr.write(
        `maestro-task-status: "${filename}" is claimed by a different session — refusing to release it\n`
      );
      process.exit(1);
    }
    process.stdout.write(
      result === "released"
        ? `Maestro tasks: released "${filename}"\n`
        : `Maestro tasks: "${filename}" had no claim — nothing to release\n`
    );
    process.exit(0);
  }

  process.stderr.write(
    "maestro-task-status: unknown command. Usage:\n  maestro-task-status.cjs sync\n  maestro-task-status.cjs done <filename>\n  maestro-task-status.cjs claim <filename>\n  maestro-task-status.cjs release <filename>\n  maestro-task-status.cjs worktree <filename> [--session <id>]\n  maestro-task-status.cjs rebase <filename|NNN>\n  maestro-task-status.cjs merge-plan <filename|NNN>\n  maestro-task-status.cjs merge <filename|NNN>\n  maestro-task-status.cjs tested <filename|NNN> --base <sha>\n  maestro-task-status.cjs land-result <filename|NNN> pr-opened <url> --head <sha> [--commit-record]\n  maestro-task-status.cjs pr-plan\n  maestro-task-status.cjs user-settings\n  maestro-task-status.cjs gap-reports [--drop <path>...]\n  maestro-task-status.cjs mark-merged <filename|NNN> [--merged-as <sha>]\n  maestro-task-status.cjs switch-back\n  maestro-task-status.cjs plan <step>...\n  maestro-task-status.cjs plan-step <step> <done|skipped|pending>\n  maestro-task-status.cjs plan-show\n  maestro-task-status.cjs next\n  maestro-task-status.cjs handoff-issues\n  maestro-task-status.cjs stop <manager-review|human-review|approval|handoff-issues|blocked|question> [--full]\n"
  );
  process.exit(1);
} catch (err) {
  process.stderr.write(`maestro-task-status: ${err.message}\n`);
  process.exit(1);
}
