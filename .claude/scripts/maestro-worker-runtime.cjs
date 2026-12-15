#!/usr/bin/env node
// Containerized Maestro workers (`175`): run an epic's /maestro worker sessions inside a
// per-project Docker container.
// The mechanics live in lib/maestro-worker-runtime.cjs (generated from
// apps/maestro/src/core/worker-runtime.ts); this script owns every process spawn and the output.
// Project root: $CLAUDE_PROJECT_DIR, then the cwd, resolved to the main checkout.
//
//   node maestro-worker-runtime.cjs image [--with-package <name@version>]... [--print-tag]
//       Builds the project's worker image, or reuses it when one with the same tag exists. The tag
//       is a hash of the plugins the project enables (pinned to the versions installed on this
//       host), the npm packages their hooks need, the Claude Code version, the host uid/gid and the
//       project path, so a plugin version bump builds a new image. --print-tag only prints the tag.
//       No secret is read, copied or baked.
//   node maestro-worker-runtime.cjs run --name <worker name> [--model <model>] <.claude/maestro-tasks/NNN-task.md>
//       Starts ONE worker: `docker run -it --rm` with the repo bind-mounted at its real path, the
//       settings/hook paths read-only over it, a hooks-less copy of settings.local.json (`186`: the
//       mounted settings copies also drop the read block, which no override can turn off), the task's
//       sibling worktree mounted at its own path (removed on exit when still empty, `186`), and CLAUDE_CODE_OAUTH_TOKEN read from
//       ~/.config/maestro/worker-token (passed through the environment, never printed or put in
//       argv). Stops with a setup message, before starting anything, when the token file is
//       missing. The herdr socket is never mounted.
//       `177`: with manager_approval true in maestro.json, ~/.config/maestro/approvals is also mounted
//       read-only (and named in MAESTRO_APPROVALS_DIR), so a worker can read approvals, never write one.
//       `194`: also with approvals_in_manager true; ~/.config/maestro/keys is never mounted.
//       `188`: only the worker's transcript directory persists: ~/.cache/maestro/workers/<project>/<worker>
//       on the host (a plain folder, so cleanup needs no docker), mounted at the container's
//       ~/.claude/projects/<project key>. No token, ~/.claude.json, plugin or settings file is written there.
//       `run --resume ...` starts `claude --resume <newest session id in that folder>` instead of a fresh
//       /maestro prompt, so the session keeps its id (its worktree pointer and claim match again); with no
//       kept conversation it stops and says so before starting anything. `finish-worker` removes the folder.
//       `285`: maestro.json's `worker_env_file` (passed as --env-file) and `worker_credentials` (a host folder
//       mounted read-only at /run/maestro-credentials, its `env` map pointing variables into it) are re-read
//       and checked at every launch and resume (`checkWorkerSecrets`); a refusal stops before docker is touched.
//       No value from either is ever printed, logged or put in argv, and neither is an image input.
//       `287`: maestro.json's `worker_services` (compose service names) start, from the MAIN checkout's compose
//       file, as the worker's own compose project (`servicesProjectName`) before docker run, on launch and on
//       resume, and must be healthy first. A generated override removes their published ports and puts them on
//       a maestro-owned network the worker joins, where each answers at its own name (MAESTRO_WORKER_SERVICES
//       lists them). They stop, keeping their data, when the container exits. Compose v2 missing or older than
//       2.24, an unknown service, a service with container_name or one never healthy refuses the launch with a
//       `maestro worker:` line, after stopping what was started. `finish-worker` removes them with their volumes.
//   node maestro-worker-runtime.cjs prune [--dry-run] [--build-cache] [--json]
//       `180`: removes this project's worker images except the current tag, and stopped worker
//       containers. Only an image labelled for this project is removed; an unlabelled one (built before
//       the label) is listed as skipped with its `docker rmi`, in dry-run mode too. Never an image a running container uses, another project's worker image or an
//       image that is not a Maestro worker image. Prints what it removed and the space freed;
//       --dry-run only lists. With no docker, or nothing to remove (host workers), it says so and exits 0.
//       `287`: also removes the compose service projects of workers no longer recorded in an epic (stopping
//       them if they still run); prints nothing more when there are none.
//       `181`: `image` and a real `prune` take a per-project lock (~/.cache/maestro/workers/<project>-<hash8>/.locks, outside the repo
//       and every container mount, inside the sandbox grant install writes; `271`): a second build waits and then reuses the first one's image, a prune and a build
//       wait for each other, and a lock left by a dead process is taken over. `prune --dry-run` takes no lock.
//       `run` records the worker's runtime and approval settings in its epic's worker record before starting.
//       `176`: the image carries every plugin the host session has enabled, user scope included, and
//       `run` checks that (a shell probe in the image) and refuses an image missing one, naming it.
//       `309`: inside the Bash sandbox, while ~/.claude/settings.json is hidden (see
//       `maestro-task-status.cjs user-settings`), `image`, `--print-tag` and `run` refuse with the exact
//       `!` command to run on the host, and `prune` treats the current tag as unknown and removes no image.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, spawn } = require("child_process");
const { mainCheckoutRoot } = require("./lib/maestro-session.cjs");
const rt = require("./lib/maestro-worker-runtime.cjs");

// `287`: the compose project of services this run started and has not stopped yet. Any exit through `fail`
// or `refuseWorker` while it is set stops them first (their data kept), so no failure after the start
// leaves them running; null when the project sets no `worker_services`, so those exits are unchanged.
let heldServicesProject = null;

function releaseHeldServices() {
  if (heldServicesProject === null) return;
  const project = heldServicesProject;
  heldServicesProject = null;
  const stopped = rt.stopWorkerServices(dockerSpawn, project);
  process.stderr.write(
    stopped.ok
      ? `maestro worker: stopped the services of ${project} (their data is kept)\n`
      : `maestro worker: could not stop the services of ${project}: ${stopped.reason}\n`
  );
}

function fail(message) {
  if (heldServicesProject !== null) {
    process.stderr.write(`maestro worker: the worker was not started: ${message}\n`);
    releaseHeldServices();
    process.exit(1);
  }
  process.stderr.write(`maestro-worker-runtime: ${message}\n`);
  process.exit(1);
}

// `287`: a launch refused over the worker's compose services, worded as the launcher's other worker lines.
function refuseWorker(message) {
  process.stderr.write(`maestro worker: ${message}\n`);
  releaseHeldServices();
  process.exit(1);
}

function parse(args) {
  const positional = [];
  const flags = {};
  const packages = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--print-tag") flags["print-tag"] = true;
    else if (args[i] === "--dry-run") flags["dry-run"] = true;
    else if (args[i] === "--build-cache") flags["build-cache"] = true;
    else if (args[i] === "--json") flags.json = true;
    else if (args[i] === "--resume") flags.resume = true;
    else if (args[i] === "--with-package" && i + 1 < args.length) packages.push(args[(i += 1)]);
    else if (args[i].startsWith("--") && i + 1 < args.length) flags[args[i].slice(2)] = args[(i += 1)];
    else positional.push(args[i]);
  }
  return { positional, flags, packages };
}

function capture(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  return r.error || r.status !== 0 ? null : String(r.stdout).trim();
}

// `189`: the commit of the default branch (what origin/HEAD points at) on the host, the start point of
// the worker's worktree; undefined when it cannot be determined (the worktree command then refuses or
// warns in the container). Local branch first, else the remote's, as `worktree` itself picks.
function defaultBranchCommit(root) {
  const head = capture("git", ["-C", root, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const name = head && head.replace(/^origin\//, "");
  if (!name) return undefined;
  const commitOf = (ref) => capture("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return commitOf(`refs/heads/${name}`) || commitOf(`refs/remotes/origin/${name}`) || undefined;
}

// `191`: the default branch's name (what origin/HEAD points at), or undefined.
function defaultBranchName(root) {
  const head = capture("git", ["-C", root, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return (head && head.replace(/^origin\//, "")) || undefined;
}

// `191`: put the reference-transaction guard where git reads hooks. It lives in the host repository's own
// hooks directory, which a container mounts read-only. When git reads hooks from elsewhere
// (core.hooksPath) or the project has a hook of its own there, say so and go on: the default branch's ref
// file and packed-refs are still mounted read-only.
function installRefGuardForLaunch(root) {
  const hooks = capture("git", ["-C", root, "rev-parse", "--git-path", "hooks"]);
  const dir = hooks && path.resolve(root, hooks);
  if (!dir || dir !== path.join(root, ".git", "hooks")) {
    process.stderr.write(
      `maestro worker: git reads hooks from ${dir || "an unknown place"}, not ${path.join(root, ".git", "hooks")} (core.hooksPath?), ` +
        `so the worker's branch guard is NOT installed: the container is not stopped from moving branches other than its own ` +
        `(the default branch's ref file and packed-refs are still read-only)\n`
    );
    return;
  }
  const r = rt.installRefGuard(dir);
  if (!r.ok) process.stderr.write(`maestro worker: ${r.message}\n`);
  else if (r.changed) process.stdout.write(`maestro worker: installed the branch guard ${r.path}\n`);
  // `199`: tell the user once that the packed-refs.lock error git prints in the container is harmless.
  process.stdout.write(`${rt.REF_GUARD_LOCK_NOTE}\n`);
}

// The git-tracked files of a directory that is itself a repo root, else null (the caller then
// copies with the exclusion filter alone).
function gitTrackedFiles(dir) {
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  const r = spawnSync("git", ["-C", dir, "ls-files", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (r.error || r.status !== 0) return null;
  return String(r.stdout).split("\0").filter(Boolean);
}

function claudeVersion() {
  const out = capture("claude", ["--version"]);
  const m = out && /(\d+\.\d+\.\d+[^\s]*)/.exec(out);
  if (!m) fail("cannot read the Claude Code version: `claude --version` did not answer");
  return m[1];
}

function requireDocker() {
  const r = spawnSync("docker", ["--version"], { stdio: "ignore" });
  if (r.error || r.status !== 0) fail("docker is not available on this machine's PATH");
}

function imageExists(tag) {
  return spawnSync("docker", ["image", "inspect", tag], { stdio: "ignore" }).status === 0;
}

// `184`: the newest image of THIS project (other than `exceptTag`) that records its tag inputs in a
// label, as { tag, inputs }, or null (no docker answer, none labelled, an older image without the label).
function newestLabelledImage(exceptTag) {
  const listed = dockerQuery(["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]);
  if (!listed.lines) return null;
  let best = null;
  for (const ref of listed.lines) {
    if (ref === exceptTag || !ref.startsWith(rt.WORKER_IMAGE_PREFIX) || ref.endsWith(":<none>")) continue;
    const q = dockerQuery(["image", "inspect", "--format", "{{.Created}}|{{json .Config}}", ref]);
    const line = q.lines && q.lines[0];
    const bar = line ? line.indexOf("|") : -1;
    if (bar < 0) continue;
    let labels = null;
    try {
      const config = JSON.parse(line.slice(bar + 1));
      labels = config && typeof config === "object" ? config.Labels : null;
    } catch {
      continue;
    }
    if (!labels || labels[rt.PROJECT_LABEL] !== rt.projectLabelFor(root)) continue;
    const inputs = rt.parseTagInputsLabel(labels[rt.TAG_INPUTS_LABEL]);
    if (!inputs) continue;
    const created = line.slice(0, bar);
    if (!best || created > best.created) best = { tag: ref, inputs, created };
  }
  return best ? { tag: best.tag, inputs: best.inputs } : null;
}

// `179`: the project's own verify command, so the image can carry what it needs.
function verifyCommandOf(root) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8")).verify_command;
    return typeof v === "string" && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

// `262`: the project's own `worker_image` setting (extra apt packages, a pinned Rust version), as written.
// `286`: `root` is the main checkout, so `gatherImageSpec` reads a `worker_image.dockerfile` fragment from
// there, and a missing or refused fragment makes `specFor` fail before docker is touched.
function workerImageOf(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8")).worker_image;
  } catch {
    return undefined;
  }
}

// `279`: the project's `worker_skip_plugins` (plugin ids the image leaves out), as written. `gatherImageSpec`
// validates it, so a malformed list, or one naming the maestro plugin, fails before docker is touched.
function workerSkipPluginsOf(root) {
  return readMaestroJson(root)?.worker_skip_plugins;
}

// The project's maestro.json, or null when it is missing or not JSON.
function readMaestroJson(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8"));
  } catch {
    return null;
  }
}

// `285`: every worktree git has registered for the repository, so a secrets path inside one is refused.
function registeredWorktrees(root) {
  const out = capture("git", ["-C", root, "worktree", "list", "--porcelain"]);
  if (!out) return [];
  return out
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
}

// `309`: whether the sandbox hides the user settings file whose `enabledPlugins` feed the image tag
// (`~/.claude/settings.json`, read by `gatherImageSpec`). Outside the sandbox it never is. Inside, the
// per-file rule is `maestro-task-status.cjs user-settings`'s (a missing file is absent only when the main
// checkout's local settings let the sandbox read it); when that cannot be asked, the file counts as hidden.
function userSettingsHidden() {
  let sandboxed = false;
  try {
    sandboxed = require("./lib/maestro-skill-availability.cjs").isSandboxed();
  } catch {
    sandboxed = false;
  }
  if (!sandboxed) return false;
  const file = path.join(os.homedir(), ".claude", "settings.json");
  const r = spawnSync(process.execPath, [path.join(__dirname, "maestro-task-status.cjs"), "user-settings"], {
    cwd: root,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    encoding: "utf8",
    timeout: 15000,
  });
  try {
    const out = JSON.parse(String(r.stdout || "").trim());
    if (out && Array.isArray(out.hidden)) return out.hidden.includes(file);
  } catch {
    // unknown: counts as hidden below
  }
  return true;
}

const shellWord = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

// `309`: `image`, `--print-tag` and `run` refuse while that file is hidden, since the tag computed without
// it could name an image missing a user-enabled plugin. The fix is this exact command, run on the host.
function refuseIfUserSettingsHidden() {
  if (!userSettingsHidden()) return;
  const self = ["node", ...process.argv.slice(1)].map(shellWord).join(" ");
  fail(
    `the sandbox hides ${path.join(os.homedir(), ".claude", "settings.json")}, whose enabled plugins go into the worker image, ` +
      `so the image tag cannot be computed here. Run it on the host: ! ${self}` +
      ` (or let the sandbox read your user settings: maestro-sandbox-allow.cjs --apply --user-settings, which makes any env block in them readable to every sandboxed command, host workers included)`
  );
}

function specFor(root, extraPackages) {
  refuseIfUserSettingsHidden();
  let gathered;
  try {
    gathered = rt.gatherImageSpec(root, {
      verifyCommand: verifyCommandOf(root),
      workerImage: workerImageOf(root),
      workerSkipPlugins: workerSkipPluginsOf(root),
      home: os.homedir(),
      uid: process.getuid(),
      gid: process.getgid(),
      claudeVersion: claudeVersion(),
      extraPackages,
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  const { spec, missing } = gathered;
  if (missing.length)
    fail(`these enabled plugins have no install on this host: ${missing.join(", ")}. Install them with /plugin first.`);
  return spec;
}

// `181`: run `fn` holding the project's worker-image lock (outside the repository and every container
// mount: ~/.cache/maestro/workers/<project>-<hash8>/.locks, `271`). Waits for a live holder, takes over one left by a dead process.
function withWorkerLock(kind, fn) {
  const lock = rt.acquireWorkerLock(rt.workerLockDir(os.homedir(), root), {
    kind,
    onWait: (owner) =>
      process.stdout.write(`waiting for ${rt.describeLockHolder(owner)} to finish before the ${kind} starts\n`),
    onRecovered: () => process.stdout.write("recovered a worker image lock left by a process that is gone\n"),
  });
  if (!lock.ok) fail(lock.message);
  // `fail` exits the process, which skips `finally`: the exit hook releases in that case too.
  process.once("exit", lock.release);
  try {
    return fn(lock);
  } finally {
    lock.release();
  }
}

// One mechanism for every docker query: { lines } on success, { lines: null, reason } on failure,
// so a failed query is never mistaken for an empty result.
function dockerQuery(args) {
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error || r.status !== 0) {
    const reason = String((r.error && r.error.message) || r.stderr || `exit ${r.status}`)
      .trim()
      .split("\n")[0];
    return { lines: null, reason };
  }
  return {
    lines: String(r.stdout)
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  };
}

// The current image tag, or null when it cannot be computed (no claude, a plugin with no install):
// then prune removes no image, since it cannot tell which one is current.
function currentTagOrNull() {
  // `309`: a hidden user settings file leaves the current tag unknown, so prune keeps every image.
  if (userSettingsHidden()) {
    process.stderr.write(
      `maestro-worker-runtime: the sandbox hides ${path.join(os.homedir(), ".claude", "settings.json")}, so the current image tag is unknown; no image is removed\n`
    );
    return null;
  }
  try {
    const out = capture("claude", ["--version"]);
    const m = out && /(\d+\.\d+\.\d+[^\s]*)/.exec(out);
    if (!m) return null;
    const { spec, missing } = rt.gatherImageSpec(root, {
      verifyCommand: verifyCommandOf(root),
      workerImage: workerImageOf(root),
      workerSkipPlugins: workerSkipPluginsOf(root),
      home: os.homedir(),
      uid: process.getuid(),
      gid: process.getgid(),
      claudeVersion: m[1],
      extraPackages: [],
    });
    return missing.length ? null : rt.imageTag(spec);
  } catch {
    return null;
  }
}

// `186`: the launcher creates the task worktree's path as the container's mount point; the worker
// runs the worktree command inside the container. Returns the cleanup that removes the directory
// again when it is still empty (rmdir never removes anything with content).
function createMountPoint(dir) {
  const existed = fs.existsSync(dir);
  fs.mkdirSync(dir, { recursive: true });
  return (dockerStatus) => {
    // 125: docker refused to start this container (for example the name is taken), so a directory
    // that was already there may be the mount point of a worker that is still running.
    if (existed && dockerStatus === 125) return;
    try {
      fs.rmdirSync(dir);
    } catch {
      // not empty (the worker's worktree) or already gone
    }
  };
}

// `216`: steps before the worker's claude, each failing soft (the worker then starts as before, able
// to run only targeted checks, and the user is told).
const RUN_DOCKER = (args) => spawnSync("docker", args, { stdio: "inherit" });

// `238`: the pane a launcher records and relays for: --pane, else herdr's own HERDR_PANE_ID.
function epicsLaunchPane(flag) {
  try {
    return require("./lib/maestro-epic.cjs").launchPane(flag, process.env);
  } catch {
    return undefined;
  }
}

function prepareContainerDependencies({
  rt,
  home,
  tag,
  name,
  taskRel,
  root,
  worktreePath,
  mountInput,
  baseCommit,
  modulePoints,
}) {
  const none = {};
  if (!worktreePath || process.env.MAESTRO_WORKER_NO_INSTALL === "1") return none;
  const pm = rt.worktreePackageManager(root);
  const command = rt.installCommandFor(pm);
  if (!command) return none;
  const say = (text) => console.error(`maestro worker: ${text}`);
  const secs = (from, to = Date.now()) => `${((to - from) / 1000).toFixed(1)} s`;
  const t0 = Date.now();
  const prep = RUN_DOCKER(
    rt.workerPrepareArgs({
      tag,
      name,
      filename: path.basename(taskRel),
      repoRoot: root,
      mounts: rt.workerMounts({
        ...mountInput,
        agentFree: true,
        worktreeAdmin: rt.worktreeAdminDir(root, worktreePath),
      }),
      baseCommit,
    })
  );
  if (prep.status !== 0 || !fs.existsSync(`${worktreePath}/package.json`)) {
    say(
      `could not prepare the task worktree before the install (exit ${prep.status}); starting without container-only dependencies, so the worker can run only targeted checks`
    );
    return none;
  }
  const dirs = rt.workspaceModuleDirs(worktreePath);
  const hostDir = rt.workerModulesDir(home, root, name);
  fs.mkdirSync(hostDir, { recursive: true, mode: 0o700 });
  // `282`: the folder names its task, so landing can remove it when no epic record names the worker.
  try {
    rt.recordWorkerModulesTask(hostDir, taskRel);
  } catch {
    // best effort: finish-worker still removes it for a recorded worker
  }
  for (const m of rt.moduleMounts(worktreePath, hostDir, dirs)) {
    fs.mkdirSync(m.source, { recursive: true });
    if (!fs.existsSync(m.target)) {
      fs.mkdirSync(m.target, { recursive: true });
      modulePoints.push(m.target);
    }
  }
  const extra = { modules: { hostDir, dirs }, pnpmStoreVolume: pm === "pnpm" ? rt.pnpmStoreVolumeName(root) : null };
  const t1 = Date.now();
  const install = RUN_DOCKER(
    rt.workerInstallArgs({
      tag,
      name,
      worktreePath,
      mounts: rt.workerMounts({
        ...mountInput,
        ...extra,
        agentFree: true,
        worktreeAdmin: rt.worktreeAdminDir(root, worktreePath),
      }),
      command,
    })
  );
  if (install.status !== 0) {
    say(
      `${command[0]} install failed in the container (exit ${install.status}); the worker starts with whatever was installed and may be unable to run the test suite`
    );
  }
  say(`worktree ready in ${secs(t0, t1)}, dependencies installed in ${secs(t1)} (start total ${secs(t0)})`);
  return extra;
}

// `180`: remove this project's superseded worker images and stopped worker containers. The decisions and
// the docker calls' parsing live in lib/maestro-worker-runtime.cjs (`runPrune`, src/core/worker-prune.ts) with
// the docker runner injected; this file only supplies the spawnSync-backed runner. Exit 0 when there is
// nothing to do (no docker, host workers only); 1 when a docker query or a removal failed.
function dockerSpawn(args) {
  const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return {
    status: r.status,
    stdout: String(r.stdout || ""),
    stderr: String(r.stderr || ""),
    error: r.error ? String(r.error.message) : undefined,
  };
}

// `263`: free space on the host volume that holds Docker's data (the folder Docker Desktop keeps its disk
// image in, else the daemon's root dir, else the home folder); null when nothing can be measured.
function hostFree() {
  const info = dockerQuery(["info", "--format", "{{.DockerRootDir}}"]);
  const rootDir = info.lines && info.lines[0] ? info.lines[0] : null;
  for (const dir of rt.dockerDataDirCandidates(process.platform, os.homedir(), rootDir)) {
    try {
      if (!fs.existsSync(dir)) continue;
      const s = fs.statfsSync(dir);
      return { path: dir, bytes: Number(s.bavail) * Number(s.bsize) };
    } catch {
      // try the next folder
    }
  }
  return null;
}

// `287`: the workers still on record (not finished) in any of this project's epics: their services are kept.
function recordedWorkerNames() {
  const names = [];
  try {
    const epics = require("./lib/maestro-epic.cjs");
    for (const slug of epics.listEpics(root)) {
      const state = epics.readEpicState(root, slug);
      for (const w of (state && state.workers) || []) if (!w.finished_at) names.push(w.name);
    }
  } catch {
    // no epic state: no worker is recorded
  }
  return names;
}

// `--build-cache` also runs `docker builder prune -f` (the cache is shared by every project on the machine);
// `--json` ends the output with one report line the Maestro app reads.
function pruneCommand(dryRun, buildCache, json) {
  const out = rt.runPrune(dockerSpawn, {
    dryRun,
    buildCache,
    hostFree,
    projectLabel: rt.projectLabelFor(root),
    currentTag: currentTagOrNull,
  });
  if (out.exitCode) process.exitCode = out.exitCode;
  process.stdout.write(out.stdout);
  // `287`: the compose services of workers no longer recorded. Prints nothing when there are none, and a
  // failed docker query is reported only when `worker_services` is set, so prune reads as before otherwise.
  const services = rt.pruneWorkerServices(dockerSpawn, {
    mainRoot: root,
    recordedWorkers: recordedWorkerNames(),
    dryRun,
    reportUnreadable: (readMaestroJson(root) || {}).worker_services !== undefined,
  });
  if (services.exitCode) process.exitCode = services.exitCode;
  process.stdout.write(services.stdout);
  if (json) process.stdout.write(`${rt.PRUNE_REPORT_MARKER}${JSON.stringify(out.report)}\n`);
}

const argv = process.argv.slice(2);
const command = argv[0];
const { positional, flags, packages } = parse(argv.slice(1));
const root = mainCheckoutRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());

// `217`: async only so a `run` can watch the worker while docker runs.
(async () => {
  try {
    switch (command) {
      case "image": {
        let spec;
        try {
          spec = specFor(root, packages);
        } catch (err) {
          fail(err.message);
        }
        const tag = rt.imageTag(spec);
        if (flags["print-tag"]) {
          process.stdout.write(`${tag}\n`);
          break;
        }
        requireDocker();
        // `181`: one build or prune of a project's image at a time. The image is looked for AFTER the
        // lock is held, so a second build started at once waits, then finds the first one's image and
        // reuses it instead of building the same tag again.
        let built = false;
        withWorkerLock("build", (lock) => {
          if (imageExists(tag)) {
            process.stdout.write(
              lock.waited
                ? `maestro worker image ${tag} was built by another build of this project while waiting; reusing it\n`
                : `maestro worker image ${tag} is up to date; reusing it\n`
            );
            return;
          }
          const ctx = fs.mkdtempSync(path.join(os.tmpdir(), "maestro-worker-image-"));
          try {
            rt.writeBuildContext(ctx, spec, { trackedFiles: gitTrackedFiles });
            process.stdout.write(`building maestro worker image ${tag}\n`);
            const b = spawnSync(
              "docker",
              [
                "build",
                "-t",
                tag,
                "--label",
                `${rt.PROJECT_LABEL}=${rt.projectLabelFor(root)}`,
                // `184`: the tag inputs, so a later launch can say which of them changed.
                "--label",
                `${rt.TAG_INPUTS_LABEL}=${rt.tagInputsLabelValue(spec)}`,
                ctx,
              ],
              { stdio: "inherit" }
            );
            if (b.status !== 0) fail(`docker build failed (exit ${b.status})`);
          } finally {
            fs.rmSync(ctx, { recursive: true, force: true });
          }
          process.stdout.write(`built ${tag}\n`);
          built = true;
        });
        // `282`: a rebuild leaves the superseded image behind, so the project's own image prune runs now
        // (after the build lock is released: a prune takes the same lock). Its exit status never fails a
        // build that succeeded. The build cache is shared by every project on the machine: not touched.
        if (built) {
          const buildExit = process.exitCode;
          try {
            withWorkerLock("prune", () => pruneCommand(false, false, false));
          } catch (err) {
            process.stdout.write(`maestro worker: could not prune superseded images (${err && err.message})\n`);
          }
          process.exitCode = buildExit;
          process.stdout.write(
            `the Docker build cache is shared by every project on this machine and was not pruned; to clear it: node ${process.argv[1]} prune --build-cache\n`
          );
        }
        break;
      }
      case "run": {
        const name = flags.name;
        const taskArg = positional[0];
        if (!name || !taskArg)
          fail("usage: run --name <worker name> [--resume] [--model <model>] <.claude/maestro-tasks/NNN-task.md>");
        // `188`: the worker's kept transcript directory (the only part of ~/.claude that persists) and, for
        // --resume, the session in it. Checked before docker is touched: no transcript means nothing to resume.
        const home = os.homedir();
        const transcriptDir = rt.workerTranscriptDir(home, root, name);
        let resumeSessionId;
        if (flags.resume) {
          resumeSessionId = rt.resumableSession(transcriptDir) || undefined;
          if (!resumeSessionId)
            fail(
              `no kept conversation for worker "${name}" (looked in ${transcriptDir}): there is nothing to resume. ` +
                `Start it fresh without --resume (it continues in the task's existing worktree when that is free)`
            );
        }
        // The token first: a missing file stops here, before docker is touched.
        const tokenPath = path.join(os.homedir(), rt.WORKER_TOKEN_REL);
        const token = rt.readWorkerToken(tokenPath);
        if (!token.ok) {
          process.stderr.write(`${token.message}\n`);
          process.exit(1);
        }
        const taskRel = path.posix.join(".claude", "maestro-tasks", path.basename(taskArg));
        if (!fs.existsSync(path.join(root, taskRel))) fail(`no such task file: ${taskRel}`);
        // `285`: the project's env file and credentials folder, re-read at every launch and every resume and
        // checked before docker is touched. A refusal names the setting and the reason (a line number, never a
        // value); nothing here prints or logs a value.
        const secrets = rt.checkWorkerSecrets(readMaestroJson(root), {
          repoRoot: root,
          home,
          worktrees: registeredWorktrees(root),
        });
        if (!secrets.ok) fail(secrets.message);
        // `287`: the worker's compose services, re-read at every launch and resume. Absent: nothing changes.
        const workerServices = rt.parseWorkerServices((readMaestroJson(root) || {}).worker_services);
        if (!workerServices.ok) refuseWorker(workerServices.message);
        // `187`: Code Mode, from the project's `worker_code_mode`. A resumed worker keeps the value it was
        // launched with (a Code Mode session cannot be resumed with it off). Code Mode needs a full model
        // id, so an alias is resolved or the launch is refused here, before docker is touched.
        let codeMode = false;
        try {
          codeMode = rt.resolveWorkerCodeMode(
            JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8"))
          );
        } catch {
          codeMode = false;
        }
        // `264`: a resume uses the Code Mode its kept conversation was started with, saved beside it by the
        // fresh launch that began it; older conversations fall back to the epic worker record (first-write-wins,
        // so it can be stale), then to the setting above. The source is said, so a refusal can be traced.
        let codeModeSource = "";
        if (flags.resume) {
          let recordedMode = null;
          try {
            const recorded = require("./lib/maestro-epic.cjs").recordedWorker(root, taskRel);
            if (recorded && recorded.name === name && typeof recorded.code_mode === "boolean")
              recordedMode = recorded.code_mode;
          } catch {
            // no record: the project's current setting stands
          }
          const resumed = rt.resolveResumeCodeMode(rt.readConversationCodeMode(transcriptDir), recordedMode, codeMode);
          codeMode = resumed.codeMode;
          codeModeSource = resumed.source;
          process.stderr.write(`resuming with Code Mode ${codeMode ? "on" : "off"} (from ${codeModeSource})\n`);
        }
        let model = flags.model;
        if (codeMode) {
          const resolved = rt.resolveCodeModeModel(typeof flags.model === "string" ? flags.model : undefined);
          if (!resolved.ok) fail(resolved.message);
          model = resolved.model;
        }
        requireDocker();
        const spec = specFor(root, []);
        const tag = rt.imageTag(spec);
        if (!imageExists(tag)) fail(rt.missingImageMessage(tag, newestLabelledImage(tag), rt.imageTagInputs(spec)));

        // `176`: refuse an image that lacks a plugin the host session has enabled, instead of a worker
        // that stops mid-run on a missing agent. Shell-only: nothing of claude runs.
        const probe = spawnSync("docker", ["run", "--rm", "--entrypoint", "sh", tag, "-c", rt.imagePluginProbe(spec)], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        if (probe.error || probe.status !== 0)
          fail(`cannot check the plugins in image ${tag}: ${String(probe.stderr || probe.error).trim()}`);
        const lacking = rt.parseProbeOutput(String(probe.stdout));
        if (lacking.length) fail(rt.missingPluginMessage(tag, lacking));

        const worktreePath = rt.worktreeMountPath(root, taskRel);
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "maestro-worker-"));
        try {
          let filtered = null;
          const localPath = path.join(root, ".claude", "settings.local.json");
          if (fs.existsSync(localPath)) {
            filtered = path.join(tmp, "settings.local.json");
            try {
              fs.writeFileSync(filtered, rt.filterSettingsLocal(fs.readFileSync(localPath, "utf8")));
            } catch (err) {
              fail(`cannot prepare settings.local.json: ${err.message}`);
            }
          }
          // `186`: a committed read block would win over any override, so such a settings.json is
          // mounted from a copy without it; any other one is mounted as it is.
          let filteredSettings = null;
          const settingsPath = path.join(root, ".claude", "settings.json");
          if (fs.existsSync(settingsPath)) {
            const lifted = rt.liftReadBlock(fs.readFileSync(settingsPath, "utf8"));
            if (lifted) {
              filteredSettings = path.join(tmp, "settings.json");
              fs.writeFileSync(filteredSettings, lifted);
            }
          }
          // `283`: the host user's status line, re-read at every launch and resume.
          const userStatusLine = rt.hostStatusLine({ home, repoRoot: root, worktreePath });
          if (userStatusLine.notice) process.stderr.write(`maestro worker: ${userStatusLine.notice}\n`);
          // `177`, `194`, `237`: the approvals directory (outside the repo) is ALWAYS mounted read-only
          // (created on the host first), so a worker reads approval records and can never write one, and
          // the approval guard sees the protection hold from inside the container. Without the mount the
          // folder is absent and a worker could create it, so the guard would keep its text checks on. The
          // signing key's directory is never mounted.
          let approvals = null;
          let managerApproval = false;
          let approvalsInManager = false;
          try {
            const cfg = JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8"));
            managerApproval = rt.resolveManagerApproval(cfg);
            approvalsInManager = rt.resolveApprovalsInManager(cfg);
          } catch {
            managerApproval = false;
            approvalsInManager = false;
          }
          try {
            approvals = rt.approvalsDir(os.homedir());
            fs.mkdirSync(approvals, { recursive: true });
          } catch {
            approvals = null;
          }
          // `189`: `.git` is mounted read-only, so the directories mounted writable over it must exist on
          // the host first (a repository that never had a worktree has no `.git/worktrees`).
          // `188`: the transcript directory must exist and be ours before docker mounts it (a missing
          // source would be created root-owned).
          fs.mkdirSync(transcriptDir, { recursive: true, mode: 0o700 });
          // `264`: a fresh launch starts a NEW conversation: save its Code Mode beside it for a later resume.
          if (!flags.resume) rt.saveConversationCodeMode(transcriptDir, codeMode);
          // `256`: the main checkout is mounted read-only with these folders writable over it, so each must exist
          // on the host first and be ours (docker would create a missing source root-owned).
          for (const rel of rt.SHARED_WRITABLE_DIRS) fs.mkdirSync(path.join(root, rel), { recursive: true });
          const gitDir = path.join(root, ".git");
          if (fs.existsSync(gitDir) && fs.statSync(gitDir).isDirectory())
            for (const rel of rt.GIT_REQUIRED_DIRS) fs.mkdirSync(path.join(root, rel), { recursive: true });
          // `288`: the host's own record that this task runs in a container, under the user's home where no
          // container reaches. `merge` reads it, not the epic state or the tracker (a worker can write those),
          // to choose the git-only merge. The first write wins, so a later launch cannot turn it into host.
          try {
            const epicLib = require("./lib/maestro-epic.cjs");
            epicLib.writeLaunchRecord(
              epicLib.launchesDir(os.homedir(), process.env),
              epicLib.projectKeyFor(root),
              taskRel,
              "docker"
            );
          } catch (err) {
            fail(
              `could not write the launch record under ~/.config/maestro/launches (${err.message}): the merge could not tell this worker from a host one, so nothing was started`
            );
          }
          // `191`: a worker cannot move the host's branches other than its own.
          installRefGuardForLaunch(root);
          // `191`: stamp the tracker and epic state as they are now, so the container can tell if the host changes them
          rt.stampSharedFiles(root);
          const mountInput = {
            defaultBranch: defaultBranchName(root),
            repoRoot: root,
            worktreePath,
            filteredSettingsLocal: filtered,
            filteredSettings,
            exists: (p) => fs.existsSync(p),
            approvalsDir: approvals,
            transcriptDir,
          };
          const baseCommit = defaultBranchCommit(root);
          // `216`: the worker's own node_modules (Linux) and a shared pnpm store, so the project's full
          // verification runs in the container and the host's node_modules in the worktree stays untouched.
          const modulePoints = [];
          const deps = prepareContainerDependencies({
            rt,
            home,
            tag,
            name,
            taskRel,
            root,
            worktreePath,
            mountInput,
            baseCommit,
            modulePoints,
          });
          // `281`: the agent's container never gets a writable .git/worktrees. When no prepare step made the
          // worktree (no install, or it failed), make it now in an agent-free step; fail loudly if that fails.
          if (worktreePath && !rt.worktreeAdminDir(root, worktreePath)) {
            const made = RUN_DOCKER(
              rt.workerPrepareArgs({
                tag,
                name,
                filename: path.basename(taskRel),
                repoRoot: root,
                mounts: rt.workerMounts({ ...mountInput, agentFree: true, worktreeAdmin: null }),
                baseCommit,
                installFollows: false,
              })
            );
            if (!rt.worktreeAdminDir(root, worktreePath))
              fail(
                `could not create the task worktree ${worktreePath} (exit ${made.status}); the worker was not started, because its container must not get a writable .git/worktrees`
              );
          }
          // `285`: only the agent's container gets the credentials folder and the env file.
          const mounts = rt.workerMounts({
            ...mountInput,
            ...deps,
            worktreeAdmin: rt.worktreeAdminDir(root, worktreePath),
            credentialsDir: secrets.credentials ? secrets.credentials.dir : null,
          });
          // `287`: the worker's services start (or start again, on resume) and are healthy before the worker
          // does. A refusal has already stopped what it started.
          let started = null;
          if (workerServices.services.length) {
            const out = rt.startWorkerServices(dockerSpawn, {
              mainRoot: root,
              workerName: name,
              services: workerServices.services,
              projectLabel: rt.projectLabelFor(root),
              writeOverride: (yaml) => {
                const file = path.join(tmp, "compose.maestro-worker.yaml");
                fs.writeFileSync(file, yaml);
                return file;
              },
            });
            if (!out.ok) refuseWorker(out.message);
            started = out;
            heldServicesProject = out.project;
            process.stderr.write(`${out.note}\n`);
          }
          // `287`: from here to `docker run`, a failure of any step stops the services just started (launch and
          // resume alike) and refuses with a `maestro worker:` line naming the step. Without services a failure
          // is thrown on, as before. `MAESTRO_TEST_FAIL_STEP` (tests only) makes the named step throw.
          let args = null;
          let removeEmptyMountPoint = () => {};
          const failStep = (label) => {
            if (process.env.MAESTRO_TEST_FAIL_STEP === label) throw new Error(`test failure in ${label}`);
          };
          const held = rt.runStepsHoldingServices(dockerSpawn, started ? started.project : null, [
            [
              "the run-args build",
              () => {
                failStep("the run-args build");
                args = rt.workerRunArgs({
                  tag,
                  name,
                  taskRel,
                  model,
                  codeMode,
                  repoRoot: root,
                  mounts,
                  resumeSessionId,
                  baseCommit,
                  statusLine: userStatusLine.statusLine,
                  envFile: secrets.envFile,
                  credentialsEnv: secrets.credentials ? secrets.credentials.env : [],
                  services: started
                    ? { project: started.project, network: started.network, names: started.services }
                    : null,
                  gitIdentity: {
                    name: capture("git", ["-C", root, "config", "user.name"]) || undefined,
                    email: capture("git", ["-C", root, "config", "user.email"]) || undefined,
                  },
                });
              },
            ],
            [
              "the worker record",
              () => {
                failStep("the worker record");
                // `238`: the pane is recorded too, for a resume as for a first launch: from --pane, else herdr's
                // own HERDR_PANE_ID, so a worker relaunched in a new tab is reachable at its new pane.
                // `181`, `194`: record the worker's runtime and approval settings in its epic's worker record
                // NOW, from the settings in force at this launch. The record is first-write-wins, so the
                // manager's later add-worker keeps it, and a later edit of maestro.json never changes this worker.
                try {
                  const epics = require("./lib/maestro-epic.cjs");
                  const slug = epics.epicOfTask(root, taskRel);
                  if (slug)
                    epics.addWorker(root, slug, name, taskRel, epicsLaunchPane(flags.pane), {
                      runtime: "docker",
                      manager_approval: managerApproval,
                      approvals_in_manager: approvalsInManager,
                      code_mode: codeMode,
                    });
                } catch {
                  // best effort: add-worker records the same settings afterwards
                }
              },
            ],
            [
              "the worktree mount point",
              () => {
                failStep("the worktree mount point");
                // `186`: closing the pane signals this launcher too. With a listener it outlives docker (which
                // gets the same signal) and still removes the empty mount point.
                for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => {});
                removeEmptyMountPoint = worktreePath ? createMountPoint(worktreePath) : () => {};
              },
            ],
          ]);
          if (!held.ok) {
            heldServicesProject = null; // already stopped
            refuseWorker(held.message);
          }
          let dockerStatus = null;
          // `217`: the worker's state, relayed to herdr (a no-op outside a herdr pane or without herdr). A stale
          // file from an earlier run of this worker is removed first.
          const stateFile = path.join(transcriptDir, rt.HERDR_STATE_FILE_NAME);
          // The relay is best effort: nothing in it may fail the launch or skip the cleanup below.
          let relay = { stop() {} };
          try {
            fs.rmSync(stateFile, { force: true });
          } catch {
            // an unremovable stale file is ignored
          }
          try {
            relay = rt.startHerdrRelay({
              env: process.env,
              pane: epicsLaunchPane(flags.pane),
              stateFile,
              source: `maestro-worker-${name}`,
              resumeCommand: ["node", process.argv[1], "run", "--resume", "--name", name, taskRel],
              run: (herdrArgs) => spawnSync("herdr", herdrArgs, { stdio: "ignore", timeout: 5000 }),
            });
          } catch {
            // no relay, the launch is unchanged
          }
          try {
            dockerStatus = await new Promise((resolve) => {
              const child = spawn("docker", args, {
                stdio: "inherit",
                env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token.token },
              });
              child.on("error", () => resolve(null));
              child.on("close", (code) => resolve(code));
            });
            process.exitCode = dockerStatus === null ? 1 : dockerStatus;
          } finally {
            try {
              relay.stop();
            } catch {
              // best effort
            }
            removeEmptyMountPoint(dockerStatus);
            // `287`: the worker is gone, its services stop; their containers and volumes stay for a resume.
            if (started && heldServicesProject !== null) {
              heldServicesProject = null;
              const stopped = rt.stopWorkerServices(dockerSpawn, started.project);
              process.stderr.write(
                stopped.ok
                  ? `maestro worker: stopped the services ${started.services.join(", ")} (their data is kept for a resume)\n`
                  : `maestro worker: could not stop the services of ${started.project}: ${stopped.reason}\n`
              );
            }
            if (flags.resume && dockerStatus !== 0)
              process.stderr.write(
                `resume failed: if Claude refused over Code Mode, this launch used Code Mode ${codeMode ? "on" : "off"} from ${codeModeSource}\n`
              );
            // `216`: the empty node_modules folders made as mount points go again, so the host sees no
            // empty node_modules where it never installed (rmdir never removes anything with content).
            for (const p of modulePoints.reverse()) {
              try {
                fs.rmdirSync(p);
              } catch {
                // not empty (a host install) or already gone
              }
            }
          }
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
        break;
      }
      case "prune": {
        // `181`: a real prune waits for a build in progress (and a build waits for it). A dry run removes
        // nothing, so it never waits and never blocks a build.
        const buildCache = flags["build-cache"] === true;
        const json = flags.json === true;
        if (flags["dry-run"] === true) pruneCommand(true, buildCache, json);
        else withWorkerLock("prune", () => pruneCommand(false, buildCache, json));
        break;
      }
      default:
        fail(
          "usage: image [--with-package <name@version>]... [--print-tag] | run --name <name> [--resume] [--model <m>] <task.md> | prune [--dry-run] [--build-cache] [--json]"
        );
    }
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
  }
})();
