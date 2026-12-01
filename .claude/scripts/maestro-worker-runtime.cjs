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
//   node maestro-worker-runtime.cjs prune [--dry-run]
//       `180`: removes this project's worker images except the current tag, and stopped worker
//       containers. Only an image labelled for this project is removed; an unlabelled one (built before
//       the label) is listed as skipped with its `docker rmi`, in dry-run mode too. Never an image a running container uses, another project's worker image or an
//       image that is not a Maestro worker image. Prints what it removed and the space freed;
//       --dry-run only lists. With no docker, or nothing to remove (host workers), it says so and exits 0.
//       `181`: `image` and a real `prune` take a per-project lock (~/.config/maestro/locks, outside the repo and
//       every container mount): a second build waits and then reuses the first one's image, a prune and a build
//       wait for each other, and a lock left by a dead process is taken over. `prune --dry-run` takes no lock.
//       `run` records the worker's runtime and approval settings in its epic's worker record before starting.
//       `176`: the image carries every plugin the host session has enabled, user scope included, and
//       `run` checks that (a shell probe in the image) and refuses an image missing one, naming it.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { mainCheckoutRoot } = require("./lib/maestro-session.cjs");
const rt = require("./lib/maestro-worker-runtime.cjs");

function fail(message) {
  process.stderr.write(`maestro-worker-runtime: ${message}\n`);
  process.exit(1);
}

function parse(args) {
  const positional = [];
  const flags = {};
  const packages = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--print-tag") flags["print-tag"] = true;
    else if (args[i] === "--dry-run") flags["dry-run"] = true;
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

function specFor(root, extraPackages) {
  const { spec, missing } = rt.gatherImageSpec(root, {
    verifyCommand: verifyCommandOf(root),
    home: os.homedir(),
    uid: process.getuid(),
    gid: process.getgid(),
    claudeVersion: claudeVersion(),
    extraPackages,
  });
  if (missing.length)
    fail(`these enabled plugins have no install on this host: ${missing.join(", ")}. Install them with /plugin first.`);
  return spec;
}

// `181`: run `fn` holding the project's worker-image lock (outside the repository and every container
// mount: ~/.config/maestro/locks). Waits for a live holder, takes over one left by a dead process.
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

function dockerAvailable() {
  const r = spawnSync("docker", ["--version"], { stdio: "ignore" });
  return !r.error && r.status === 0;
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

function dockerLines(args) {
  return dockerQuery(args).lines;
}

// The current image tag, or null when it cannot be computed (no claude, a plugin with no install):
// then prune removes no image, since it cannot tell which one is current.
function currentTagOrNull() {
  try {
    const out = capture("claude", ["--version"]);
    const m = out && /(\d+\.\d+\.\d+[^\s]*)/.exec(out);
    if (!m) return null;
    const { spec, missing } = rt.gatherImageSpec(root, {
      verifyCommand: verifyCommandOf(root),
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

// `180`: remove this project's superseded worker images and stopped worker containers. Never an
// image a running container uses, another project's worker image, or a non-worker image. Always exits 0
// when there is nothing to do (no docker, host workers only).
function pruneCommand(dryRun) {
  if (!dockerAvailable()) {
    process.stdout.write("maestro worker prune: nothing needed removing (docker is not available)\n");
    return;
  }
  const listed = dockerLines(["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"]);
  if (listed === null) {
    // The daemon did not answer: nothing was checked, so never claim nothing needed removing. Exit 0.
    process.stdout.write("maestro worker prune: nothing was checked or removed (docker could not be reached)\n");
    return;
  }
  const refs = listed.filter((r) => r.startsWith(rt.WORKER_IMAGE_PREFIX) && !r.endsWith(":<none>"));
  const images = [];
  const queryFailures = [];
  const currentTag = currentTagOrNull();
  let currentUninspected = false;
  for (const ref of refs) {
    const q = dockerQuery([
      "image",
      "inspect",
      "--format",
      // Read the whole Config as json and take Labels in JS: an image built without labels has no Labels
      // key, and any template that names `.Config.Labels` beside other fields errors on it in real docker.
      "{{.Id}}|{{.Size}}|{{json .Config}}",
      ref,
    ]);
    const line = q.lines && q.lines[0];
    // Never dropped silently: a failed or unreadable inspect is named, the image is never removed, exit 1.
    const unreadable = (why) => {
      queryFailures.push(`could not inspect image ${ref}: ${why}`);
      if (ref === currentTag) currentUninspected = true;
    };
    if (!line) {
      unreadable(q.reason || "no output");
      continue;
    }
    const first = line.indexOf("|");
    const second = first < 0 ? -1 : line.indexOf("|", first + 1);
    let config = null;
    if (second > 0) {
      try {
        config = JSON.parse(line.slice(second + 1));
      } catch {
        config = null;
      }
    }
    const id = second > 0 ? line.slice(0, first) : "";
    if (!id || !config || typeof config !== "object" || Array.isArray(config)) {
      unreadable("unreadable inspect output");
      continue;
    }
    const size = line.slice(first + 1, second);
    // A valid Config with no Labels key is an unlabelled image, not an error.
    const labels = config.Labels && typeof config.Labels === "object" ? config.Labels : null;
    const label = labels && typeof labels[rt.PROJECT_LABEL] === "string" ? labels[rt.PROJECT_LABEL] : "";
    images.push({ ref, id, bytes: Number(size) || 0, label: label || null });
  }
  const ps = dockerQuery(["ps", "-a", "--format", "{{.Names}}|{{.Image}}|{{.State}}"]);
  const containers = (ps.lines || []).map((l) => {
    const [name, image, state] = l.split("|");
    return { name, image, running: state === "running" };
  });
  // Without the container list, or without the current image's id (aliases of it could look removable),
  // nothing can be proven safe: plan over no images, so nothing is removed.
  const blind = ps.lines === null || currentUninspected;
  if (ps.lines === null)
    queryFailures.push(`docker ps failed: ${ps.reason}; could not list containers, so no image removed`);
  if (currentUninspected) queryFailures.push("the current image could not be inspected; no image removed");
  const plan = rt.planPrune({
    currentTag,
    projectLabel: rt.projectLabelFor(root),
    images: blind ? [] : images,
    containers: blind ? [] : containers,
  });
  plan.queryFailures = queryFailures;
  if (queryFailures.length) process.exitCode = 1;
  const note =
    currentTag === null && images.length
      ? "no image removed: this project's current image tag could not be computed"
      : undefined;
  if (!dryRun) {
    const failed = [];
    const tryRemove = (kind, name, args) => {
      const r = spawnSync("docker", args, { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
      if (!r.error && r.status === 0) return true;
      const reason = String((r.error && r.error.message) || r.stderr || "")
        .trim()
        .split("\n")[0];
      failed.push({ kind, name, reason });
      return false;
    };
    const goneContainers = plan.removeContainers.filter((c) => tryRemove("container", c.name, ["rm", c.name]));
    const goneImages = plan.removeImages.filter((i) => tryRemove("image", i.ref, ["image", "rm", i.ref]));
    const byId = new Map(goneImages.map((i) => [i.id, i.bytes]));
    plan.removeContainers = goneContainers;
    plan.removeImages = goneImages;
    plan.bytes = [...byId.values()].reduce((n, b) => n + b, 0);
    plan.failed = failed;
    // A removal docker refused is a partial failure: exit 1. No docker and nothing to remove stay 0.
    if (failed.length) process.exitCode = 1;
  }
  process.stdout.write(rt.formatPrune(plan, dryRun, note));
}

const argv = process.argv.slice(2);
const command = argv[0];
const { positional, flags, packages } = parse(argv.slice(1));
const root = mainCheckoutRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());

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
      });
      break;
    }
    case "run": {
      const name = flags.name;
      const taskArg = positional[0];
      if (!name || !taskArg)
        fail("usage: run --name <worker name> [--resume] [--model <model>] <.claude/maestro-tasks/NNN-task.md>");
      // `188`: the worker's kept transcript directory (the only part of ~/.claude that persists) and, for
      // --resume, the session in it. Checked before docker is touched: no transcript means nothing to resume.
      const transcriptDir = rt.workerTranscriptDir(os.homedir(), root, name);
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
      if (flags.resume) {
        try {
          const recorded = require("./lib/maestro-epic.cjs").recordedWorker(root, taskRel);
          if (recorded && recorded.name === name && typeof recorded.code_mode === "boolean")
            codeMode = recorded.code_mode;
        } catch {
          // no record: the project's current setting stands
        }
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
        // `177`, `194`: with manager_approval or approvals_in_manager on, the approvals directory
        // (outside the repo) is mounted read-only, so a worker reads approval records and can never
        // write one. The signing key's directory is never mounted. Both off: no mount.
        let approvals = null;
        let managerApproval = false;
        let approvalsInManager = false;
        try {
          const cfg = JSON.parse(fs.readFileSync(path.join(root, ".claude", "maestro.json"), "utf8"));
          managerApproval = rt.resolveManagerApproval(cfg);
          approvalsInManager = rt.resolveApprovalsInManager(cfg);
          if (managerApproval || approvalsInManager) {
            approvals = rt.approvalsDir(os.homedir());
            fs.mkdirSync(approvals, { recursive: true });
          }
        } catch {
          approvals = null;
          managerApproval = false;
          approvalsInManager = false;
        }
        // `189`: `.git` is mounted read-only, so the directories mounted writable over it must exist on
        // the host first (a repository that never had a worktree has no `.git/worktrees`).
        // `188`: the transcript directory must exist and be ours before docker mounts it (a missing
        // source would be created root-owned).
        fs.mkdirSync(transcriptDir, { recursive: true, mode: 0o700 });
        const gitDir = path.join(root, ".git");
        if (fs.existsSync(gitDir) && fs.statSync(gitDir).isDirectory())
          for (const rel of rt.GIT_REQUIRED_DIRS) fs.mkdirSync(path.join(root, rel), { recursive: true });
        // `191`: a worker cannot move the host's branches other than its own.
        installRefGuardForLaunch(root);
        // `191`: stamp the tracker and epic state as they are now, so the container can tell if the host changes them
        rt.stampSharedFiles(root);
        const mounts = rt.workerMounts({
          defaultBranch: defaultBranchName(root),
          repoRoot: root,
          worktreePath,
          filteredSettingsLocal: filtered,
          filteredSettings,
          exists: (p) => fs.existsSync(p),
          approvalsDir: approvals,
          transcriptDir,
        });
        const args = rt.workerRunArgs({
          tag,
          name,
          taskRel,
          model,
          codeMode,
          repoRoot: root,
          mounts,
          resumeSessionId,
          baseCommit: defaultBranchCommit(root),
          gitIdentity: {
            name: capture("git", ["-C", root, "config", "user.name"]) || undefined,
            email: capture("git", ["-C", root, "config", "user.email"]) || undefined,
          },
        });
        // `181`, `194`: record the worker's runtime and approval settings in its epic's worker record NOW, from
        // the settings in force at this launch. The record is first-write-wins, so the manager's later
        // add-worker keeps it, and a later edit of maestro.json never changes this worker.
        try {
          const epics = require("./lib/maestro-epic.cjs");
          const slug = epics.epicOfTask(root, taskRel);
          if (slug)
            epics.addWorker(root, slug, name, taskRel, undefined, {
              runtime: "docker",
              manager_approval: managerApproval,
              approvals_in_manager: approvalsInManager,
              code_mode: codeMode,
            });
        } catch {
          // best effort: add-worker records the same settings afterwards
        }
        // `186`: closing the pane signals this launcher too. With a listener it outlives docker (which
        // gets the same signal) and still removes the empty mount point.
        for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(signal, () => {});
        const removeEmptyMountPoint = worktreePath ? createMountPoint(worktreePath) : () => {};
        let dockerStatus = null;
        try {
          const r = spawnSync("docker", args, {
            stdio: "inherit",
            env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token.token },
          });
          dockerStatus = r.status;
          process.exitCode = r.status === null ? 1 : r.status;
        } finally {
          removeEmptyMountPoint(dockerStatus);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      break;
    }
    case "prune": {
      // `181`: a real prune waits for a build in progress (and a build waits for it). A dry run removes
      // nothing, so it never waits and never blocks a build.
      if (flags["dry-run"] === true) pruneCommand(true);
      else withWorkerLock("prune", () => pruneCommand(false));
      break;
    }
    default:
      fail(
        "usage: image [--with-package <name@version>]... [--print-tag] | run --name <name> [--resume] [--model <m>] <task.md> | prune [--dry-run]"
      );
  }
} catch (err) {
  fail(err && err.message ? err.message : String(err));
}
