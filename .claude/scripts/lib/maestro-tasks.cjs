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
  return files.filter((f) => f.endsWith(".md") && !/\.review(-\d+)?\.md$/.test(f)).sort((a, b) => a.localeCompare(b));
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
    const data = JSON.parse(fs.readFileSync(statusPath(projectDir), "utf8"));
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
  const p = statusPath(projectDir);
  const tmp = `${p}.${process.pid}.tmp`; // per process: two writers never share a temp file
  fs.writeFileSync(tmp, JSON.stringify(ordered, null, 2) + "\n");
  fs.renameSync(tmp, p);
  return ordered;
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
function buildStatusMap(projectDir, doneSet, previous = {}, newlyUnmerged = new Set()) {
  const files = listTaskFiles(projectDir);
  const fileSet = new Set(files);
  const unmerged = unmergedSetFrom(previous, doneSet);
  for (const f of newlyUnmerged) if (doneSet.has(f)) unmerged.add(f);
  const prOpen = prOpenSetFrom(previous);
  const out = {};
  for (const filename of files) {
    let content = "";
    try {
      content = fs.readFileSync(path.join(tasksDir(projectDir), filename), "utf8");
    } catch {
      content = "";
    }
    const blockedBy = parseBlockedBy(content);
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
  const previous = readStatus(projectDir);
  return writeStatus(projectDir, buildStatusMap(projectDir, doneSetFrom(previous), previous));
}

// Mark a single task file done (idempotent), then recompute the cascade and
// persist. Re-syncs from markdown first so the JSON is current even if files
// changed since the last write. `opts.unmerged` (`146`) records that the task ran in a worktree
// whose branch is not merged yet. Returns { map, marked, known }.
function markDone(projectDir, filename, opts = {}) {
  const previous = readStatus(projectDir);
  const doneSet = doneSetFrom(previous);
  const known = listTaskFiles(projectDir).includes(filename);
  if (known) doneSet.add(filename);
  const newly = new Set(known && opts.unmerged ? [filename] : []);
  const map = writeStatus(projectDir, buildStatusMap(projectDir, doneSet, previous, newly));
  return { map, marked: known, known };
}

// `146`: clear a done task's `unmerged` flag (its work is merged) and recompute the cascade, so an
// epic dependent that was waiting on it becomes ready. Returns { map, known, done, cleared }:
// `done` is false for a task that is not done (nothing changes), `cleared` whether a flag was set.
// `192`: `sha` is the commit the task landed as; it replaces the landing result with `merged`.
function markMerged(projectDir, filename, sha) {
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
  buildStatusMap,
  doneSetFrom,
  sync,
  markDone,
  markMerged,
  recordLanding,
};
