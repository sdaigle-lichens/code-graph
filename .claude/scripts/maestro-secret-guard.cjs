#!/usr/bin/env node
// PreToolUse hook (matcher: Read|Edit|MultiEdit|Write|NotebookEdit|Bash|Monitor|REPL). `233`: inside a
// Docker worker the host's secret-file protection (a user-level hook and the sandbox read deny) does
// not exist, and the repository, a project's .env included, is mounted. This refuses a file tool aimed
// at a secret file (.env*, .credentials.json, *.pem, id_rsa*, .npmrc; .env*.example/.sample/.template/
// .dist stay allowed) and a Bash/REPL command that NAMES one, telling the agent to ask the user for the
// variable names. `285`: it also refuses a file tool aimed inside the worker's credentials folder
// (/run/maestro-credentials) and a command that names that folder or MAESTRO_CREDENTIALS_DIR. A command that does not name the file (a test runner or dotenv loading .env itself)
// is never refused: the worker never opens the file. Text that is only stored (a commit message, a PR
// title or body, an epic report through a quoted heredoc) is skipped, see "Stored text" below. It stops accidents, not a determined or
// prompt-injected agent (a name built at run time gets through, a known and accepted risk).
//
// Acts only when MAESTRO_WORKER_RUNTIME=docker; on the host it exits at once. Self-contained: no lib for
// its judgement. Like the other guards it only ever denies, so it is exempt from the plugin-copy stand-down
// (`406`: in a Docker worker too, where a mounted settings file does not prove that Claude Code runs the
// hooks it registers).

const FILE_TOOLS = ["Read", "Edit", "MultiEdit", "Write", "NotebookEdit"];
// `285`: the worker's credentials folder (CONTAINER_CREDENTIALS_DIR in worker-runtime.ts, mounted read-only
// when maestro.json sets worker_credentials) and the variable naming it. The tools its variables point at
// (aws, terraform) read the files themselves; a call that names the folder is refused like a secret file.
const CREDENTIALS_DIR = "/run/maestro-credentials";
const CREDENTIALS_DIR_ENV = "MAESTRO_CREDENTIALS_DIR";

// True for a path inside (or equal to) the credentials folder.
function inCredentialsDir(p) {
  const norm = String(p).replace(/\/+/g, "/").replace(/\/$/, "");
  return norm === CREDENTIALS_DIR || norm.startsWith(`${CREDENTIALS_DIR}/`);
}

// The credentials folder's path or variable, when shell text names either.
function namedCredentialsDir(text) {
  const t = String(text);
  const found = [];
  if (t.replace(/\/+/g, "/").includes(CREDENTIALS_DIR)) found.push(CREDENTIALS_DIR);
  if (t.includes(CREDENTIALS_DIR_ENV)) found.push(CREDENTIALS_DIR_ENV);
  return found;
}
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
const LEAD = "\\s\"'\x60=:/\\\\(,;|&<>";
const TRAIL = "\\s\"'\x60;|&)<>,\\\\";
// 274: a name also counts as a brace-list item (after "{" or ",", before "," or "}"), directly after "@"
// (curl -d @name), and glued to a short option (-Fname: a dash plus letters, digits or underscores at a word start).
const MENTION = new RegExp(
  "(?:(?:^|[" +
    LEAD +
    "])-[A-Za-z0-9_]+|(?:^|[" +
    LEAD +
    "{@]))" +
    "(\\.env(?:\\.[\\w.-]*[\\w-])?|\\.credentials\\.json|[\\w.-]+\\.pem|id_rsa[\\w.-]*|\\.npmrc)" +
    "(?=$|[" +
    TRAIL +
    "}])",
  "gi"
);

function namedSecrets(text) {
  const found = [];
  for (const m of String(text).matchAll(MENTION)) if (isSecretName(m[1])) found.push(m[1]);
  return [...new Set(found)];
}

// ---- Stored text is not judged (task 240) ----------------------------------------------------------
// Text that is only STORED (a commit message, a PR title or body, an epic report) may name a secret file
// without reading it. Same rule as the host guardrails hook (its blankMessages step): the text is
// skipped (blanked) only when it cannot expand (no $ and no backtick) AND it is either the value of a
// flag that takes message text, or a quoted heredoc feeding stdin of a covered command. Everything else
// stays checked: echo, printf, any text with $ or a backtick, a piped or unquoted heredoc, every other
// command. Fail closed: whenever the parse is unsure, the text is simply left in place and judged.

const UNSAFE_PREFIX = /[\x60]|\$[({'"]/;
const OPERATORS = "|;&<>()\n";
const GIT_START = "git(?:[ \\t]+-C[ \\t]+[\\w./~-]+)?[ \\t]+";
const MESSAGE_FLAGS = ["--title", "-t", "--body", "-b", "--notes", "-n", "--description", "-d", "--message", "-m"];

// True when the text before a command has no open quote and nothing that could hide one (a command
// substitution, a backtick, an ANSI-C quote). Only then is a quote after it really a quote.
function quotesBalanced(s) {
  // A backslash-newline joins two lines into one statement, so a line start is not a statement start.
  if (UNSAFE_PREFIX.test(s) || s.includes("\\\n")) return false;
  let q = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") {
      if (c === "'") q = "";
    } else if (c === "\\") i++;
    else if (q === '"') {
      if (c === '"') q = "";
    } else if (c === "'" || c === '"') q = c;
  }
  return q === "";
}

// Splits the words of one simple command starting at "from". A word is a list of segments: bare text,
// single-quoted or double-quoted interiors, each as a [s, e) range. Stops at an unquoted operator, and at
// a quote it cannot close (that word and everything after it stay unjudged).
function lexWords(t, from) {
  const words = [];
  let i = from;
  for (;;) {
    for (;;) {
      if (t[i] === " " || t[i] === "\t") i++;
      else if (t[i] === "\\" && t[i + 1] === "\n") i += 2;
      else break;
    }
    if (i >= t.length || OPERATORS.includes(t[i])) return words;
    const segs = [];
    let bareStart = i;
    while (i < t.length) {
      const c = t[i];
      if (c === " " || c === "\t" || OPERATORS.includes(c)) break;
      if (c === "\\") {
        if (t[i + 1] === "\n") break;
        i += 2;
        continue;
      }
      if (c === "'" || c === '"') {
        if (i > bareStart) segs.push({ k: "b", s: bareStart, e: i });
        let j = i + 1;
        while (j < t.length && t[j] !== c) j += c === '"' && t[j] === "\\" ? 2 : 1;
        if (j >= t.length) return words;
        segs.push({ k: c === "'" ? "s" : "d", s: i + 1, e: j });
        i = j + 1;
        bareStart = i;
        continue;
      }
      i++;
    }
    if (i > bareStart) segs.push({ k: "b", s: bareStart, e: Math.min(i, t.length) });
    words.push(segs);
  }
}

// ALLOWLIST (fail closed): a word is plain only when it is bare literal text the shell leaves as written:
// letters, digits and _ . / = : , + % @ -, nothing that expands, splits, quotes or globs. A bare -- (end of
// options) is not plain either. Every word of a covered command before and among its message flags must be
// plain, or the blanking stops there and the rest of the command stays judged.
const PLAIN_WORD = /^[\w./=:,+%@-]+$/;
function isPlain(w) {
  return PLAIN_WORD.test(w) && w !== "--";
}

function blankRange(t, s, e) {
  return t.slice(0, s) + t.slice(s, e).replace(/[^\n]/g, " ") + t.slice(e);
}

// Blanks the quoted value of each message flag of the command that starts at "from". A value holding $ or
// a backtick is never blanked. Stops (keeps the rest judged) at the first word that is not plain literal text,
// outside the quoted value of a message flag.
function blankFlagValues(t, from, flags, gitCluster) {
  const words = lexWords(t, from);
  const plainWord = (segs) => segs.every((g) => g.k === "b") && isPlain(segs.map((g) => t.slice(g.s, g.e)).join(""));
  for (let n = 0; n < words.length; n++) {
    const segs = words[n];
    let key = segs[0].k === "b" ? t.slice(segs[0].s, segs[0].e) : "";
    if (key.startsWith("--") && key.endsWith("=")) key = key.slice(0, -1);
    // A cluster counts only when every letter before m takes no value (-F, -C, -t and the like take a file
    // or a name, so -Fm is not a message flag).
    if (!(flags.includes(key) && isPlain(key)) && !(gitCluster && /^-[asnvqe]*m$/.test(key))) {
      if (!plainWord(segs)) break;
      continue;
    }
    let value;
    if (segs.length > 1) value = segs.slice(1);
    else if (n + 1 < words.length) value = words[++n];
    else break;
    if (value.some((g) => g.k === "b" && !isPlain(t.slice(g.s, g.e)))) break;
    if (value.map((g) => t.slice(g.s, g.e)).join("") === "--") break;
    if (value.every((g) => g.k === "b") && isPlain(value.map((g) => t.slice(g.s, g.e)).join(""))) continue;
    if (/[\x60$]/.test(value.map((g) => t.slice(g.s, g.e)).join(""))) continue;
    for (const g of value) if (g.k !== "b") t = blankRange(t, g.s, g.e);
  }
  return t;
}

function blankMessages(text) {
  let t = text;
  const re = new RegExp(
    "(?:^|[;&|\\n])[ \\t]*((?:" +
      GIT_START +
      "(?:commit|tag|merge|stash|notes)|gh|glab|(?:node[ \\t]+)?[\\w./~-]*maestro-epic\\.cjs[ \\t]+note)(?=[ \\t\\n]))",
    "gm"
  );
  let m;
  while ((m = re.exec(t))) {
    const start = m.index + m[0].length - m[1].length;
    if ("&|".includes(m[0][0]) && /[<>]/.test(t[m.index - 1] || "")) continue;
    if (!quotesBalanced(t.slice(0, start))) continue;
    const cmd = m[1];
    if (cmd.startsWith("git")) t = blankFlagValues(t, start, ["-m", "--message"], true);
    else if (cmd.startsWith("gh") || cmd.startsWith("glab")) t = blankFlagValues(t, start, MESSAGE_FLAGS, false);
    else t = blankFlagValues(t, start, ["--subject"], false);
  }
  return t;
}

const COVERED_HEREDOC_CMD = new RegExp(
  "^[ \\t]*(?:" + GIT_START + "commit|gh|glab|(?:node[ \\t]+)?[\\w./~-]*maestro-epic\\.cjs[ \\t]+(?:report|note))[ \\t]"
);
const STDIN_FILE_FLAG = /[ \t](?:--file|--body-file|-F)(?:[ \t]+|=)-(?=[ \t]|$)/;

// Blanks the body of a quoted heredoc (<<'TAG') that is the stdin of a covered command, alone on its line.
function blankHeredocs(text) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const bare = line.replace(/<<</g, "");
    const opCount = (bare.match(/<</g) || []).length;
    if (!opCount) continue;
    const ops = [...bare.matchAll(/<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2/g)];
    if (ops.length !== opCount) break;
    const single = /<<(-?)[ \t]*(['"])([A-Za-z_][\w-]*)\2[ \t]*$/.exec(line);
    const head = single ? line.slice(0, single.index) : "";
    const covered =
      single &&
      ops.length === 1 &&
      COVERED_HEREDOC_CMD.test(head) &&
      STDIN_FILE_FLAG.test(head + " ") &&
      !/[|;&<>()$\\\x60]/.test(head) &&
      head
        .trim()
        .split(/[ \t]+/)
        .every(isPlain) &&
      quotesBalanced(head) &&
      quotesBalanced(lines.slice(0, i).join("\n"));
    let k = i;
    for (const op of ops) {
      const strip = op[1] === "-" ? (s) => s.replace(/^\t+/, "") : (s) => s;
      let end = k + 1;
      while (end < lines.length && strip(lines[end]) !== op[3]) end++;
      if (end >= lines.length) return lines.join("\n");
      if (covered && !/[$\x60]/.test(lines.slice(k + 1, end).join("\n"))) {
        for (let b = k + 1; b < end; b++) lines[b] = lines[b].replace(/[^\n]/g, " ");
      }
      k = end;
    }
    i = k;
  }
  return lines.join("\n");
}

// Shell text with the stored-only parts blanked, ready for namedSecrets.
function blankStored(text) {
  return blankMessages(blankHeredocs(String(text)));
}

function basenameOf(p) {
  return String(p).split(/[\\/]/).pop() || "";
}

function judge(p) {
  const input = p.tool_input || {};
  if (FILE_TOOLS.includes(p.tool_name)) {
    const target = input.file_path ?? input.notebook_path ?? input.path;
    if (typeof target === "string" && inCredentialsDir(target)) return [CREDENTIALS_DIR];
    return typeof target === "string" && isSecretName(basenameOf(target)) ? [basenameOf(target)] : [];
  }
  if (SHELL_TOOLS.includes(p.tool_name)) {
    const text = p.tool_name === "REPL" ? input.code : input.command;
    if (typeof text !== "string") return [];
    const judged = blankStored(text);
    return [...namedCredentialsDir(judged), ...namedSecrets(judged)];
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
  const folder = names.filter((n) => n === CREDENTIALS_DIR || n === CREDENTIALS_DIR_ENV);
  if (folder.length) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            `Maestro secret-file guard: this call names ${folder.join(", ")}, the worker's credentials folder. A worker does not read, list or copy these files, so keys stay out of its context and logs. ` +
            "Run the tool that needs them (aws, terraform) without naming the folder: the variables set for this worker already point it at its files.",
        },
      })
    );
  } else if (names.length) {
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
