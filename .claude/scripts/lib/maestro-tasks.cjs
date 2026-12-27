// Shared logic for the Maestro task-status tracker (maestro-task-status.cjs) and
// the install pipeline. Plain Node built-ins only — plugins ship without
// node_modules, and this file is copied verbatim into each project's
// .claude/scripts/lib/ so the orchestrator can run it via $CLAUDE_PROJECT_DIR.
//
// The task queue lives as markdown files under .claude/maestro-tasks/NNN-*.md.
// Each file authors its dependencies in a "## Blocked by" section (the ONLY
// place a human/Claude writes deps). Task STATE is never written to markdown —
// it lives solely in .claude/maestro-tasks/status.json, which this module owns:
//
//   {
//     "001-foo.md": { "status": "done",    "blockedBy": [] },
//     "002-bar.md": { "status": "ready",   "blockedBy": ["001-foo.md"] },
//     "004-qux.md": { "status": "blocked", "blockedBy": ["002-bar.md"] }
//   }
//
// `done` is the only decided state. `ready`/`blocked` are always recomputed from
// the dependency graph + the done-set, so the materialized values can't drift:
// a non-done task is `ready` when every blocker is done (or no longer exists),
// otherwise `blocked`. `146`: for a task inside an epic, a done blocker that is
// still `unmerged: true` does not count (it clears via `merge` / `mark-merged`). The cascade is therefore automatic — marking one task
// done re-derives every dependent's state in a single pass.

const fs = require("fs");
const path = require("path");

const TASKS_SUBDIR = path.join(".claude", "maestro-tasks");
const STATUS_FILE = "status.json";

// `074`: the main checkout owning `dir`'s repository — `dir` itself unless it is a LINKED git
// worktree, whose `.git` is a file reading `gitdir: <main>/.git/worktrees/<name>`. Kept in sync with
// mainCheckoutRoot() in apps/maestro/src/core/worktree.ts.
function mainCheckoutRoot(dir) {
  try {
    const gitEntry = path.join(dir, ".git");
    if (!fs.statSync(gitEntry).isFile()) return dir;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(gitEntry, "utf8"));
    if (!m) return dir;
    const gitDir = path.resolve(dir, m[1]);
    if (path.basename(path.dirname(gitDir)) !== "worktrees") return dir;
    const common = path.dirname(path.dirname(gitDir));
    if (path.basename(common) !== ".git") return dir;
    return path.dirname(common);
  } catch {
    return dir;
  }
}

// The queue (status.json, claims/) always lives in the MAIN checkout, even when called from inside a
// session's git worktree, so a close or claim made there is seen by every session (`074`).
function tasksDir(projectDir) {
  return path.join(mainCheckoutRoot(projectDir), TASKS_SUBDIR);
}

function statusPath(projectDir) {
  return path.join(tasksDir(projectDir), STATUS_FILE);
}

// List the task markdown files (NNN-*.md), sorted lexicographically — which is
// also their topological run order because the filenames are zero-padded.
function listTaskFiles(projectDir) {
  let files;
  try {
    files = fs.readdirSync(tasksDir(projectDir));
  } catch {
    return [];
  }
  // `130`: `<task>.review.md` files sit beside the tasks but are not tasks.
  const named = files.filter((f) => f.endsWith(".md") && !/\.review(-\d+)?\.md$/.test(f)).sort((a, b) => a.localeCompare(b));
  return withoutSideFiles(named, (f) => {
    try {
      return fs.readFileSync(path.join(tasksDir(projectDir), f), "utf8");
    } catch {
      return "";
    }
  });
}

// `196`: a worker's side file (`195-verify-timings.md`) is named like a task. Task numbers are unique,
// so when several files share a number only the one(s) with a `## Acceptance criteria` section are
// tasks (the first by name when none has it); the others are side files and never become entries.
// Twin of `withoutSideFiles` in apps/maestro/src/core/tasks.ts.
function withoutSideFiles(sorted, read) {
  const byNumber = new Map();
  for (const f of sorted) {
    const m = /^(\d+)-/.exec(f);
    if (m) byNumber.set(m[1], [...(byNumber.get(m[1]) || []), f]);
  }
  const drop = new Set();
  for (const group of byNumber.values()) {
    if (group.length < 2) continue;
    const tasks = group.filter((f) => /^##\s+Acceptance criteria/im.test(read(f)));
    const keep = new Set(tasks.length ? tasks : [group[0]]);
    for (const f of group) if (!keep.has(f)) drop.add(f);
  }
  return sorted.filter((f) => !drop.has(f));
}

// Pull the sibling filenames referenced in a file's "## Blocked by" section.
// The skill writes them as backtick-wrapped names (e.g. `002-other-slice.md`);
// "None" / empty → []. Kept byte-for-byte in sync with the app's parser in
// apps/ai-tools-manager/src/utils/maestro-tasks.ts.
// The section cut is the app's `sectionOf` (apps/maestro/src/core/tasks.ts): the heading line up
// to the next `## ` heading or the end of the file.
function sectionOf(content, headingPattern) {
  const start = content.search(headingPattern);
  if (start === -1) return null;
  const rest = content.slice(start);
  const nextHeading = rest.slice(1).search(/^##\s/m);
  return nextHeading === -1 ? rest : rest.slice(0, nextHeading + 1);
}

function parseBlockedBy(content) {
  const body = sectionOf(content, /^##\s+Blocked by\s*$/m);
  if (body === null) return [];
  const refs = body.match(/`(\d{3}-[\w-]+\.md)`/g) || [];
  return Array.from(new Set(refs.map((r) => r.replace(/`/g, ""))));
}

function readStatus(projectDir) {
  try {
    return statusMapOf(fs.readFileSync(statusPath(projectDir), "utf8"));
  } catch {
    return {};
  }
}

// The tracker's text as a status map; anything unparseable is an empty tracker, as readStatus reads it.
// Twin of statusMapOf in apps/maestro/src/core/tasks.ts.
function statusMapOf(text) {
  if (text === null) return {};
  try {
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function writeStatus(projectDir, statusMap) {
  const dir = tasksDir(projectDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  // Emit keys in sorted order so the committed file has stable, reviewable diffs.
  const ordered = {};
  for (const k of Object.keys(statusMap).sort((a, b) => a.localeCompare(b))) {
    ordered[k] = statusMap[k];
  }
  // `191`: stamped, so a container can tell its view of the file is stale
  writeStamped(statusPath(projectDir), JSON.stringify(ordered, null, 2) + "\n");
  if (!inContainerWorker()) stampTaskBodies(projectDir); // `200`: hand edits are current in the stamp list
  return ordered;
}

// `191`: stale shared files in a container. Twin of apps/maestro/src/core/shared-stamp.ts; the stamp
// name must stay identical (test/core/shared-stamp-191.test.ts compares them). A file the host
// rewrites by rename can stay at its old content inside a running Docker container; every writer
// leaves a stamp named after the content it wrote in `.stamps/`, and a container refuses to rewrite a
// file whose content matches no stamp. `391`: each stamp carries a copy of the text it names (empty
// before), which readCurrentShared reads in place of a stale view, only when it hashes to the stamp's name.
const STAMP_DIR = ".stamps";

function stampName(file, text) {
  return `${path.basename(file)}.${require("crypto").createHash("sha256").update(text).digest("hex").slice(0, 20)}`;
}

function stampsOf(file) {
  const prefix = `${path.basename(file)}.`;
  try {
    return fs.readdirSync(path.join(path.dirname(file), STAMP_DIR)).filter((n) => n.startsWith(prefix));
  } catch {
    return [];
  }
}

function isFreshShared(file) {
  const stamps = stampsOf(file);
  if (stamps.length === 0) return true;
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return true;
  }
  return stamps.includes(stampName(file, text));
}

// `387`: the writes themselves are not twinned. A container can write the tracker's and an epic's folder, so
// the stamp folder, its `.gitignore`, each stamp and the file's rename go through the no-follow acts of
// shared-stamp.ts (bundled in maestro-session.cjs, which installs beside this file): one implementation, so the
// sandbox-excluded docker-merge's tracker writes refuse a planted link exactly as the app's do. A missing or
// broken bundle throws, never falls back to a write by path.
function sharedStamp() {
  return require("./maestro-session.cjs");
}

function writeStamped(file, text) {
  sharedStamp().writeStamped(file, text);
}

function stampExisting(file) {
  sharedStamp().stampExisting(file);
}

// `391`: the text `file` holds as the host last wrote it (null when absent): the file itself on the host or on a
// fresh view; in a container whose view is stale, the copy its one stamp carries, checked against the stamp's
// name; with no valid copy, the stale refusal. One implementation, shared-stamp.ts's readCurrentShared (bundled
// in maestro-session.cjs); a bundle without it keeps the 191 refusal.
function readCurrentShared(file, what) {
  const lib = sharedStamp();
  if (typeof lib.readCurrentShared === "function") return lib.readCurrentShared(file, what, inContainerWorker());
  assertFreshShared(file, what);
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

// `200`: the task files (`NNN-*.md` with an `## Acceptance criteria` section; review files and a
// worker's side files are not tasks and are never stamped). Twin of taskBodyFiles in shared-stamp.ts.
function taskBodyFiles(tasksDirPath) {
  let names;
  try {
    names = fs.readdirSync(tasksDirPath);
  } catch {
    return [];
  }
  return names
    .filter((n) => /^\d+-.+\.md$/.test(n) && !/\.review(-\d+)?\.md$/.test(n))
    .sort((a, b) => a.localeCompare(b))
    .filter((n) => {
      try {
        return /^##\s+Acceptance criteria/im.test(fs.readFileSync(path.join(tasksDirPath, n), "utf8"));
      } catch {
        return false;
      }
    })
    .map((n) => path.join(tasksDirPath, n));
}

// `200`: a task file is edited by hand (a manager's `## Manager direction`) as often as by a writer,
// so the host stamps every task body whenever it writes the tracker, when a git command finishes and
// when a container is launched. Host only: a container never stamps.
function stampTaskBodies(projectDir) {
  for (const f of taskBodyFiles(tasksDir(projectDir))) stampExisting(f);
}

// `200`: stamps the tracker, every task body and every epic's state.json as they are now. Twin of
// stampSharedFiles in shared-stamp.ts. Called after a host git command (merge, switch-back, rebase),
// which rewrites status.json and an epic's state.json without a stamp.
function stampSharedFiles(projectDir) {
  stampExisting(statusPath(projectDir));
  stampTaskBodies(projectDir);
  const epics = path.join(mainCheckoutRoot(projectDir), ".claude", "epics");
  let slugs = [];
  try {
    slugs = fs.readdirSync(epics);
  } catch {
    // no epics folder
  }
  for (const e of slugs) stampExisting(path.join(epics, e, "state.json"));
}

function inContainerWorker() {
  return String(process.env.MAESTRO_WORKER_RUNTIME || "").trim().toLowerCase() === "docker";
}

function staleSharedMessage(file, what) {
  return (
    `${what} (${file}) is out of date in this container: the host changed it after this container started, ` +
    "and the container still shows the old content. Nothing was written, so the host's version is safe. " +
    "Stop this worker and start it again with --resume (a new container sees the current file), " +
    "or ask the epic manager to run the command on the host."
  );
}

// Throws the refusal when this is a container worker and `file` is stale.
function assertFreshShared(file, what) {
  if (inContainerWorker() && !isFreshShared(file)) throw new Error(staleSharedMessage(file, what));
}

// A container must see the current tracker AND task files. The tracker is checked by stamp; a task
// file cannot be, so its `## Blocked by` is compared with the tracker's entry: a disagreement means
// the container's copy is stale (or the file was edited since the host's last sync), and rewriting
// the tracker from it would record the wrong dependencies.
// `221`: with `only` (a task filename) just that task's body is checked: marking one task done must
// not be blocked by another task the host edited meanwhile, since markDone then carries every other
// task's blockers from the tracker instead of re-reading its file.
function assertFreshStatus(projectDir, only) {
  if (!inContainerWorker()) return;
  assertFreshShared(statusPath(projectDir), "the task tracker (status.json)");
  // `200`: any task body that differs from what the host last stamped, not only its `## Blocked by`
  const bodies = taskBodyFiles(tasksDir(projectDir)).filter((f) => !only || path.basename(f) === only);
  for (const f of bodies) assertFreshShared(f, `the task file ${path.basename(f)}`);
  assertSameBlockers(projectDir, readStatus(projectDir), only, null);
}

// The blockers half of assertFreshStatus: a task file whose `## Blocked by` differs from the tracker's entry
// refuses. `read(filename)` gives a body's text (`391`: the current view's), null to read the file.
function assertSameBlockers(projectDir, previous, only, read) {
  for (const filename of listTaskFiles(projectDir)) {
    if (only && filename !== only) continue;
    const entry = previous[filename];
    if (!entry || !Array.isArray(entry.blockedBy)) continue;
    let content = read ? read(filename) : null;
    if (content === null) {
      try {
        content = fs.readFileSync(path.join(tasksDir(projectDir), filename), "utf8");
      } catch {
        continue;
      }
    }
    const now = parseBlockedBy(content).slice().sort().join(",");
    if (now !== entry.blockedBy.slice().sort().join(",")) {
      throw new Error(
        `${filename} lists different blockers than the host's tracker (status.json), so this container's copy of the task file is out of date ` +
          "or it was edited after the host's last sync. Nothing was written. " +
          "Run `maestro-task-status.cjs sync` on the host, then stop this worker and start it again with --resume."
      );
    }
  }
}

// `391`: the tracker and the task file `only` as the host last wrote them, for `markDone`. On the host: the
// tracker as read, and no body override. In a container: each through readCurrentShared, so a view the host
// made stale by renaming status.json (another task's write) or this task file (a manager answer, a direction)
// reads the copy the stamp carries instead of refusing; no valid copy still refuses, and so does a body whose
// `## Blocked by` differs from the tracker's entry. Other task files are never read in a container (markDone
// carries their blockers from the tracker).
function currentTaskView(projectDir, only) {
  if (!inContainerWorker()) return { status: readStatus(projectDir), readBody: null };
  const status = statusMapOf(readCurrentShared(statusPath(projectDir), "the task tracker (status.json)"));
  const bodies = new Map();
  for (const f of taskBodyFiles(tasksDir(projectDir))) {
    const name = path.basename(f);
    if (name === only) bodies.set(name, readCurrentShared(f, `the task file ${name}`));
  }
  const readBody = (name) => (bodies.has(name) ? bodies.get(name) : null);
  assertSameBlockers(projectDir, status, only, readBody);
  return { status, readBody };
}

// `200`: appends `text` (bullets) to a task file's `## Post-Mortem` section, creating the section when
// absent, and re-stamps the file it wrote, so a container's own Maestro write never locks it out of its
// next command. Any other edit made in a container stays refused until the host syncs. A stale view is
// refused first (assertFreshStatus). Returns false for an unknown task. Twin of appendPostMortem in tasks.ts.
function appendPostMortem(projectDir, filename, text) {
  assertFreshStatus(projectDir);
  if (!listTaskFiles(projectDir).includes(filename)) return false;
  const file = path.join(tasksDir(projectDir), filename);
  const content = fs.readFileSync(file, "utf8");
  const bullets = String(text).trim();
  const section = sectionOf(content, /^##\s+Post-Mortem\s*$/m);
  let next;
  if (section === null) {
    next = `${content.replace(/\s*$/, "\n")}\n## Post-Mortem\n\n${bullets}\n`;
  } else {
    const at = content.indexOf(section);
    const after = content.slice(at + section.length);
    next = `${content.slice(0, at)}${section.replace(/\s*$/, "\n")}${bullets}\n${after ? `\n${after}` : ""}`;
  }
  writeStamped(file, next);
  return true;
}

// `146`: whether every blocker of a task is satisfied. A blocker is satisfied when its file is gone
// or it is done; inside an epic (`epic` set) it must also be merged, because the dependent starts
// from a base that needs the blocker's code. Tasks outside an epic keep the plain done-or-gone
// rule, except (`192`) that a blocker whose pull request is still open never counts, in an epic or
// not. Kept in sync with blockersSatisfied() in apps/maestro/src/core/tasks.ts.
function blockersSatisfied(blockedBy, epic, doneSet, fileSet, unmerged, prOpen) {
  return blockedBy.every(
    (b) => !fileSet.has(b) || (doneSet.has(b) && !prOpen.has(b) && !(epic && unmerged.has(b)))
  );
}

// `192`: the tasks whose landing result is an open pull request.
function prOpenSetFrom(statusMap) {
  return new Set(
    Object.keys(statusMap).filter(
      (k) => statusMap[k] && statusMap[k].landing && statusMap[k].landing.result === "pr-opened"
    )
  );
}

// `146`: the done tasks whose entry says `unmerged: true` (absent = merged, so legacy entries
// need no migration).
function unmergedSetFrom(statusMap, doneSet) {
  return new Set(
    Object.keys(statusMap).filter((k) => doneSet.has(k) && statusMap[k] && statusMap[k].unmerged === true)
  );
}

// Recompute the full status map from the current task files + an authoritative
// done-set. This is the single source of cascade logic:
//   - markdown "## Blocked by" gives each file's blockedBy (authored input),
//   - a task is `done` iff it's in `doneSet`,
//   - a non-done task is `ready` iff every blocker is done OR no longer exists
//     (a deleted/renamed blocker can't perpetually freeze its dependents),
//     otherwise `blocked`.
// Entries for files that no longer exist are dropped. New files appear as
// ready/blocked. Pure single pass — readiness depends only on the done-set.
// `391`: `readBody(filename)`, when given, is a body's current text (null: read the file).
function buildStatusMap(projectDir, doneSet, previous = {}, newlyUnmerged = new Set(), only = null, readBody = null) {
  const files = listTaskFiles(projectDir);
  const fileSet = new Set(files);
  const unmerged = unmergedSetFrom(previous, doneSet);
  for (const f of newlyUnmerged) if (doneSet.has(f)) unmerged.add(f);
  const prOpen = prOpenSetFrom(previous);
  const out = {};
  for (const filename of files) {
    let content = "";
    const carried = only && filename !== only && previous[filename] && Array.isArray(previous[filename].blockedBy);
    if (!carried) {
      const current = readBody ? readBody(filename) : null;
      if (current !== null) content = current;
      else {
        try {
          content = fs.readFileSync(path.join(tasksDir(projectDir), filename), "utf8");
        } catch {
          content = "";
        }
      }
    }
    const blockedBy = carried ? previous[filename].blockedBy : parseBlockedBy(content);
    const epic = previous[filename] && previous[filename].epic;
    let status;
    if (doneSet.has(filename)) {
      status = "done";
    } else {
      status = blockersSatisfied(blockedBy, epic, doneSet, fileSet, unmerged, prOpen) ? "ready" : "blocked";
    }
    out[filename] = { status, blockedBy };
    // `084`: the tracker owns `epic` (the markdown never does), so a rebuild keeps what was linked.
    if (epic) out[filename].epic = epic;
    // `146`: a done task stays unmerged until `merge` / `mark-merged` clears it.
    if (doneSet.has(filename) && unmerged.has(filename)) out[filename].unmerged = true;
    // `192`: the landing result is the task-status command's; a rebuild only carries it.
    const landing = previous[filename] && previous[filename].landing;
    if (landing) out[filename].landing = landing;
  }
  return out;
}

// The set of filenames currently marked done, read from the existing status.json.
function doneSetFrom(statusMap) {
  return new Set(Object.keys(statusMap).filter((k) => statusMap[k] && statusMap[k].status === "done"));
}

// Reconcile status.json with the task files on disk: add new files, drop
// missing ones, refresh every blockedBy from the markdown, preserve `done`, and
// recompute all ready/blocked. Returns the written map.
function sync(projectDir) {
  assertFreshStatus(projectDir);
  const previous = readStatus(projectDir);
  return writeStatus(projectDir, buildStatusMap(projectDir, doneSetFrom(previous), previous));
}

// Mark a single task file done (idempotent), then recompute the cascade and
// persist. Re-syncs from markdown first so the JSON is current even if files
// changed since the last write. `opts.unmerged` (`146`) records that the task ran in a worktree
// whose branch is not merged yet. Returns { map, marked, known }.
// `391`: a container reads the tracker and this task's file as the host last wrote them (currentTaskView), so a
// running worker's done no longer refuses after the host rewrote either.
function markDone(projectDir, filename, opts = {}) {
  const { status: previous, readBody } = currentTaskView(projectDir, filename);
  const doneSet = doneSetFrom(previous);
  const known = listTaskFiles(projectDir).includes(filename);
  if (known) doneSet.add(filename);
  const newly = new Set(known && opts.unmerged ? [filename] : []);
  const map = writeStatus(
    projectDir,
    buildStatusMap(projectDir, doneSet, previous, newly, inContainerWorker() ? filename : null, readBody)
  );
  return { map, marked: known, known };
}

// `146`: clear a done task's `unmerged` flag (its work is merged) and recompute the cascade, so an
// epic dependent that was waiting on it becomes ready. Returns { map, known, done, cleared }:
// `done` is false for a task that is not done (nothing changes), `cleared` whether a flag was set.
// `192`: `sha` is the commit the task landed as; it replaces the landing result with `merged`.
function markMerged(projectDir, filename, sha) {
  assertFreshStatus(projectDir);
  const previous = readStatus(projectDir);
  const known = listTaskFiles(projectDir).includes(filename);
  const done = known && !!previous[filename] && previous[filename].status === "done";
  if (!done) return { map: previous, known, done: false, cleared: false };
  const cleared = previous[filename].unmerged === true;
  const next = Object.assign({}, previous, { [filename]: Object.assign({}, previous[filename]) });
  delete next[filename].unmerged;
  // A repeated mark-merged with nothing new to say leaves the record (and the tracker file) alone.
  const old = next[filename].landing;
  if (!old || old.result !== "merged" || (sha && old.sha !== sha)) {
    next[filename].landing = Object.assign(
      { result: "merged" },
      sha ? { sha } : {},
      { at: new Date().toISOString() }
    );
  }
  const map = writeStatus(projectDir, buildStatusMap(projectDir, doneSetFrom(next), next));
  return { map, known, done: true, cleared };
}

// `192`: write a task's landing result and recompute the cascade. `unmerged` marks a done task whose
// work is not on the default branch yet. Returns { map, known }; an unknown task changes nothing.
function recordLanding(projectDir, filename, record, opts = {}) {
  assertFreshStatus(projectDir);
  const previous = readStatus(projectDir);
  if (!listTaskFiles(projectDir).includes(filename) || !previous[filename]) {
    return { map: previous, known: false };
  }
  const entry = Object.assign({}, previous[filename], {
    landing: Object.assign({}, record, { at: new Date().toISOString() }),
  });
  if (opts.unmerged) entry.unmerged = true;
  const next = Object.assign({}, previous, { [filename]: entry });
  const map = writeStatus(projectDir, buildStatusMap(projectDir, doneSetFrom(next), next));
  return { map, known: true };
}

module.exports = {
  TASKS_SUBDIR,
  STATUS_FILE,
  tasksDir,
  mainCheckoutRoot,
  statusPath,
  listTaskFiles,
  parseBlockedBy,
  readStatus,
  writeStatus,
  assertFreshStatus,
  assertFreshShared,
  stampName,
  stampExisting,
  stampTaskBodies,
  stampSharedFiles,
  taskBodyFiles,
  writeStamped,
  isFreshShared,
  readCurrentShared,
  buildStatusMap,
  doneSetFrom,
  sync,
  markDone,
  markMerged,
  recordLanding,
  appendPostMortem,
};
