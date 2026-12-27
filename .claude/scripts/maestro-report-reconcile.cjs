#!/usr/bin/env node
// Report copies, from the terminal (`340`): the state half of `/maestro-update`'s reconcile offer. Every verdict,
// diff and write comes out of `lib/maestro-report-reconcile.cjs`, generated from
// `apps/maestro/src/core/report-reconcile.ts`, which asks the same `decideSync` the install's report sync asks.
//
//   node maestro-report-reconcile.cjs [--project <main>] list [--full]
//       JSON {copies:[...]}: one short summary per stale-customized copy (agent, hash, defaultAdvanced, line counts).
//       `--full` prints every text instead (the pre-`344` output, about 16 KB a copy).
//   node maestro-report-reconcile.cjs [--project <main>] show <agent>
//       JSON: that copy's newest default (defaultText), the default it was synced from (baseBody) and the diff.
//   node maestro-report-reconcile.cjs [--project <main>] apply --manifest <manifest.json>
//       applies every approved merge in one run; the manifest is {"merges": [{"agent", "file", "hash"}]}.
//   node maestro-report-reconcile.cjs [--project <main>] apply --agent <agent> --file <merged.md> --expect-hash <sha256>
//       the same for one copy.
//
// `list` and `show` write nothing. `apply` writes only copies the user said yes to, and refuses a copy that changed
// since `list` or is no longer stale-customized. The manifest and the merged files must lie inside the project
// folder (`readProjectTextFile`). Exit 1 on a refusal, always one line of JSON or text: never a stack trace.
//
// `344`: `--project <main>` (absolute, first) is the sandbox exclusion's form, `node <installed plugin>/scripts/
// maestro-report-reconcile.cjs --project <main> *`: the report store under ~/.claude is hidden from a sandboxed
// command. The pinned run moves into the checkout and never reads the cwd, so a `!` shell whose folder was deleted
// still runs it. When the store cannot be opened, the refusal names the exact command to run instead (`run`).

const path = require("path");

let lib = null;
let loadError = null;
try {
  lib = require("./lib/maestro-report-reconcile.cjs");
} catch (err) {
  // A `node` without `node:sqlite`, or a runtime that predates the lib: a real answer, not a stack trace.
  loadError = err && err.message ? err.message : String(err);
}

function oneLine(s) {
  return String(s).replace(/\s+/g, " ").trim();
}

function fail(message) {
  process.stderr.write(`maestro-report-reconcile: ${oneLine(message)}\n`);
  process.exit(1);
}

let sandboxLib = null;
try {
  sandboxLib = require("./lib/maestro-skill-availability.cjs");
} catch {
  sandboxLib = null;
}

const pinnedRun = (() => {
  try {
    if (!sandboxLib) throw new Error("cannot load lib/maestro-skill-availability.cjs");
    return sandboxLib.applyExcludedRun(process, require("child_process"));
  } catch (err) {
    return process.argv[2] === "--project" ? { pinned: true, refused: String(err && err.message) } : { pinned: false };
  }
})();
if (pinnedRun.refused !== undefined) fail(`refused: ${pinnedRun.refused}`);

const projectDir = (() => {
  if (pinnedRun.pinned) return pinnedRun.checkout;
  if (process.env.CLAUDE_PROJECT_DIR) return process.env.CLAUDE_PROJECT_DIR;
  try {
    return process.cwd();
  } catch {
    return fail("the current folder no longer exists; pass --project <absolute project folder> first");
  }
})();

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

function word(s) {
  return sandboxLib ? sandboxLib.shellWord(s) : JSON.stringify(s);
}

/** The exact command that runs `args` through the protected installed copy, or null in that very run. */
function rerun(args) {
  if (pinnedRun.pinned || !sandboxLib) return null;
  try {
    return sandboxLib.protectedCommandWithWhy(projectDir, "report-reconcile", args).text;
  } catch {
    return null;
  }
}

function refuse(refused, run) {
  process.stdout.write(JSON.stringify(run ? { ok: false, refused, run } : { ok: false, refused }) + "\n");
  process.exit(1);
}

function print(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

const USAGE =
  "usage: list [--full] | show <agent> | apply --manifest <manifest.json> | apply --agent <agent> --file <merged.md> --expect-hash <sha256>";

const [command, ...args] = process.argv.slice(2);
if (!lib) fail(`cannot load lib/maestro-report-reconcile.cjs (${loadError})`);

function rerunArgs() {
  if (command === "list") return args.includes("--full") ? "list --full" : "list";
  if (command === "show") return `show ${word(args[0] || "")}`;
  const manifest = flag(args, "--manifest");
  if (manifest) return `apply --manifest ${word(path.resolve(projectDir, manifest))}`;
  const file = flag(args, "--file") || "";
  return `apply --agent ${word(flag(args, "--agent") || "")} --file ${word(path.resolve(projectDir, file))} --expect-hash ${word(
    flag(args, "--expect-hash") || ""
  )}`;
}

function run() {
  if (command === "list") {
    const copies = lib.listReportReconciles(projectDir);
    if (args.includes("--full")) return print({ copies });
    return print({ copies: copies.map(lib.summarizeReportReconcile) });
  }
  if (command === "show") {
    const agent = args[0];
    if (!agent) fail("usage: show <agent>");
    const c = lib.listReportReconciles(projectDir).find((x) => x.agent === agent);
    if (!c) return refuse(`"${agent}" has no stale-customized report copy: run list`);
    return print(lib.reportReconcileDetail(c));
  }
  if (command === "apply") {
    const manifest = flag(args, "--manifest");
    if (manifest) {
      const read = lib.readReconcileManifest(projectDir, manifest);
      if (!read.ok) return refuse(read.refused);
      const result = lib.applyReportReconciles(projectDir, read.merges);
      print(result);
      if (!result.ok) process.exit(1);
      return;
    }
    const agent = flag(args, "--agent");
    const file = flag(args, "--file");
    const expectHash = flag(args, "--expect-hash");
    if (!agent || !file || !expectHash) fail(USAGE);
    const merged = lib.readProjectTextFile(projectDir, file);
    if (!merged.ok) return refuse(merged.refused);
    const result = lib.applyReportReconcile(projectDir, agent, merged.text, expectHash);
    print(result);
    if (!result.ok) process.exit(1);
    return;
  }
  fail(USAGE);
}

try {
  run();
} catch (err) {
  const message = oneLine(err && err.message ? err.message : String(err));
  const store = (err && err.code === "ERR_SQLITE_ERROR") || /sqlite|database/i.test(message);
  if (!store) refuse(message);
  refuse(
    `the global report store ${lib.DEFAULT_REPORT_DEFAULTS_DB_PATH} could not be opened (${message}); a sandboxed command cannot open it`,
    rerun(rerunArgs())
  );
}
