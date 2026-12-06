#!/usr/bin/env node
// PreToolUse hook (matcher: Read|Edit|MultiEdit|Write|NotebookEdit|Bash|Monitor|REPL). `233`: inside a
// Docker worker the host's secret-file protection (a user-level hook and the sandbox read deny) does
// not exist, and the repository, a project's .env included, is mounted. This refuses a file tool aimed
// at a secret file (.env*, .credentials.json, *.pem, id_rsa*, .npmrc; .env*.example/.sample/.template/
// .dist stay allowed) and a Bash/REPL command that NAMES one, telling the agent to ask the user for the
// variable names. A command that does not name the file (a test runner or dotenv loading .env itself)
// is never refused: the worker never opens the file. It stops accidents, not a determined or
// prompt-injected agent (a name built at run time gets through, a known and accepted risk).
//
// Acts only when MAESTRO_WORKER_RUNTIME=docker; on the host it exits at once. Self-contained: no lib.
// Like the other guards it only ever denies, so it is exempt from the plugin-copy stand-down.

const FILE_TOOLS = ["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"];
const SHELL_TOOLS = ["Bash", "Monitor", "REPL"];
const EXAMPLE_SUFFIX = /(?:^|\.)(?:example|sample|template|dist)$/i;

// True for the file NAME (a basename, never a path) of a secret file.
function isSecretName(name) {
  const base = String(name).trim();
  if (/^\.env(?:\..+)?$/i.test(base)) return !EXAMPLE_SUFFIX.test(base);
  return (
    /^\.credentials\.json$/i.test(base) || /^.+\.pem$/i.test(base) || /^id_rsa/i.test(base) || /^\.npmrc$/i.test(base)
  );
}

// Secret file names a command or snippet mentions, after a word boundary and before one.
const MENTION =
  /(?:^|[\s"'`=:/\\(,;|&<>])(\.env(?:\.[\w.-]*[\w-])?|\.credentials\.json|[\w.-]+\.pem|id_rsa[\w.-]*|\.npmrc)(?=$|[\s"'`;|&)<>,\\])/gi;

function namedSecrets(text) {
  const found = [];
  for (const m of String(text).matchAll(MENTION)) if (isSecretName(m[1])) found.push(m[1]);
  return [...new Set(found)];
}

function basenameOf(p) {
  return String(p).split(/[\\/]/).pop() || "";
}

function judge(p) {
  const input = p.tool_input || {};
  if (FILE_TOOLS.includes(p.tool_name)) {
    const target = input.file_path ?? input.notebook_path ?? input.path;
    return typeof target === "string" && isSecretName(basenameOf(target)) ? [basenameOf(target)] : [];
  }
  if (SHELL_TOOLS.includes(p.tool_name)) {
    const text = p.tool_name === "REPL" ? input.code : input.command;
    return typeof text === "string" ? namedSecrets(text) : [];
  }
  return [];
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (data += chunk));
    process.stdin.on("end", () => resolve(data));
  });
}

(async () => {
  if ((process.env.MAESTRO_WORKER_RUNTIME || "").trim().toLowerCase() !== "docker") process.exit(0);
  let p = {};
  try {
    p = JSON.parse((await readStdin()) || "{}") || {};
  } catch {
    process.exit(0);
  }
  const names = judge(p);
  if (names.length) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            `Maestro secret-file guard: this call names ${names.join(", ")}, a file that holds secrets. A worker does not read or edit these files, so keys stay out of its context and logs. ` +
            "To learn which variables exist, ask the user for the variable NAMES (never the values), or read the matching .env.example. " +
            "A command that loads the file through its own tooling (a test runner, dotenv) still runs: run it without naming the file.",
        },
      })
    );
  }
  process.exit(0);
})();
