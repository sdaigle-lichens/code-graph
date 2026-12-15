#!/usr/bin/env node
// The sonnet-skills-mcp and sonnet-skills-mcp-thin arms (ticket 107), bench only: a stdio MCP server
// that serves the concept skills of one bench workspace as its files are. The mcp arm's workspace holds
// the full text; the mcp-thin one holds the thin copies, and its server runs with --names-only, so the
// tool description carries no concept description. Read-only; no dependency (newline-delimited
// JSON-RPC 2.0).
// Usage: node bench/mcp-skills.mjs <workspace> [--names-only]   (claudeArgs in lib.mjs builds the --mcp-config)
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { listSkills } from "./strip-concept-skills.mjs";
import { isEntrypoint } from "./hide-concept-skills.mjs";
import { MCP_SERVER, MCP_TOOLS } from "./lib.mjs";
import { THIN_DIR, thinCopies } from "./thin-concept-skills.mjs";

// Claude Code cuts each description of its skill listing here (skillListingMaxDescChars); the tool
// description shows the session no more than the listing would.
export const LISTING_DESCRIPTION_CHARS = 1536;
const PROTOCOL = "2025-06-18";

// The frontmatter `description:` of a SKILL.md: double or single quoted, plain or block, on one line
// or continued on indented lines. Folded to one line.
export function descriptionOf(text) {
  const fm = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  if (!fm) return "";
  const lines = fm[1].split(/\r?\n/);
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i < 0) return "";
  const first = lines[i].slice("description:".length).trim();
  const rest = [];
  for (let j = i + 1; j < lines.length && (/^\s/.test(lines[j]) || !lines[j].trim()); j++) rest.push(lines[j].trim());
  const block = /^[|>][+-]?$/.test(first);
  const v = [...(block ? [] : [first]), ...rest].filter(Boolean).join(" ").trim();
  if (v.startsWith('"'))
    return v
      .slice(1, v.lastIndexOf('"'))
      .replace(/\\(["\\/])/g, "$1")
      .replace(/\\[nt]/g, " ");
  if (v.startsWith("'")) return v.slice(1, v.lastIndexOf("'")).replaceAll("''", "'");
  return v;
}

const subConceptDir = (dir) => join(dir, "sub-concepts");

// The concept skills of a workspace, one entry per skill: { name, dir, root, description, files }.
// `root` marks a skill of the workspace's own .claude/skills (the ones the skill listing shows at
// session start); a nested one whose name is taken is served as `<subdir>:<name>`.
export function loadConcepts(ws) {
  const out = new Map();
  for (const s of listSkills(ws).filter((x) => x.concept)) {
    const rel = s.rel.split(sep).join("/");
    const prefix = rel.split(".claude/skills/")[0].replace(/\/$/, "");
    const name = out.has(s.name) ? `${prefix || basename(s.dir)}:${s.name}` : s.name;
    const sub = subConceptDir(s.dir);
    out.set(name, {
      name,
      dir: s.dir,
      root: !prefix,
      description: descriptionOf(readFileSync(join(s.dir, "SKILL.md"), "utf8")),
      files: existsSync(sub)
        ? readdirSync(sub, { withFileTypes: true })
            .filter((e) => e.isFile() && e.name.endsWith(".md"))
            .map((e) => e.name)
            .sort()
        : [],
    });
  }
  return out;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// `namesOnly`: read_concept's description names the concepts and says nothing about them.
export function toolDefinitions(concepts, { namesOnly = false } = {}) {
  const listed = [...concepts.values()].filter((c) => c.root);
  const str = (description) => ({ type: "string", description });
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const about = [
    "Read one concept skill of this project: its SKILL.md, the documentation of one area of the code (which files to open, how they fit, what to watch for). These skills are not available through the Skill tool here; read them with this tool before working in the area they describe. Call list_concepts for every concept, including those of subprojects, and their sub-concept files.",
    "",
    "Concepts of this project:",
    ...listed.map((c) =>
      namesOnly ? `- ${c.name}` : `- ${c.name}: ${clip(c.description, LISTING_DESCRIPTION_CHARS)}`
    ),
  ].join("\n");
  const [list, read, sub] = MCP_TOOLS;
  return [
    {
      name: list,
      description: "List every concept skill of this project with its description, directory and sub-concept files.",
      inputSchema: object({}),
    },
    { name: read, description: about, inputSchema: object({ name: str("concept name") }) },
    {
      name: sub,
      description: "Read one sub-concept file of a concept skill (the sub-concepts/ files its SKILL.md links to).",
      inputSchema: object({ concept: str("concept name"), file: str("file name, e.g. traps.md") }),
    },
  ];
}

// `path` with symlinks resolved, only when it stays inside `dir`; else null.
function inside(dir, path) {
  try {
    const real = realpathSync(path);
    return real.startsWith(`${realpathSync(dir)}${sep}`) ? real : null;
  } catch {
    return null;
  }
}

const text = (s, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError } : {}) });

// The result of one tools/call; null for an unknown tool.
export function callTool(concepts, ws, tool, args = {}) {
  const [list, read, sub] = MCP_TOOLS;
  if (tool === list)
    return text(
      [...concepts.values()]
        .map((c) =>
          [
            `## ${c.name}`,
            c.description,
            `directory: ${c.dir}`,
            `sub-concept files: ${c.files.join(", ") || "none"}`,
          ].join("\n")
        )
        .join("\n\n")
    );
  if (tool !== read && tool !== sub) return null;
  const want = tool === read ? args.name : args.concept;
  const c = concepts.get(String(want ?? ""));
  if (!c) return text(`no such concept: ${String(want)}. Known: ${[...concepts.keys()].join(", ")}`, true);
  const dir = inside(ws, c.dir);
  if (tool === read) {
    const file = dir && inside(dir, join(dir, "SKILL.md"));
    if (!file) return text(`cannot read the SKILL.md of ${c.name}`, true);
    return text(`Base directory for this skill: ${c.dir}\n\n${readFileSync(file, "utf8")}`);
  }
  // Only a bare file name, optionally written as the SKILL.md links it (sub-concepts/<file>).
  const name = String(args.file ?? "").replace(/^(\.\/)?sub-concepts\//, "");
  const subDir = dir && inside(dir, subConceptDir(dir));
  const file = subDir && name === basename(name) && name.endsWith(".md") ? inside(subDir, join(subDir, name)) : null;
  if (!file)
    return text(
      `no such sub-concept file of ${c.name}: ${String(args.file)}. Files: ${c.files.join(", ") || "none"}`,
      true
    );
  return text(readFileSync(file, "utf8"));
}

// What keeps the server from serving the thin copies of a workspace: each file of a stored copy must
// come back from read_concept / read_sub_concept exactly as stored. The runner checks this before a
// mcp-thin run, next to thinProblems (the files on disk).
export function servedThinProblems(ws, thinDir = THIN_DIR) {
  const concepts = loadConcepts(ws);
  const [, read, sub] = MCP_TOOLS;
  const p = [];
  for (const c of thinCopies(thinDir)) {
    for (const [path, stored] of Object.entries(c.files)) {
      const md = path === "SKILL.md";
      const args = md ? { name: c.name } : { concept: c.name, file: path };
      const r = callTool(concepts, ws, md ? read : sub, args);
      const want = md ? `Base directory for this skill: ${concepts.get(c.name)?.dir}\n\n${stored}` : stored;
      if (r.isError || r.content[0].text !== want)
        p.push(`mcp-thin arm: the server does not serve the stored thin copy of ${c.name}/${path}`);
    }
  }
  return p;
}

// The reply to one JSON-RPC message; null for a notification.
export function handle(message, { concepts, ws, namesOnly }) {
  const { id, method, params = {} } = message || {};
  if (id === undefined || id === null) return null;
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, msg) => ({ jsonrpc: "2.0", id, error: { code, message: msg } });
  if (method === "initialize")
    return ok({
      protocolVersion: params.protocolVersion || PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER, version: "0.0.0" },
    });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: toolDefinitions(concepts, { namesOnly }) });
  if (method === "tools/call") {
    const result = callTool(concepts, ws, params.name, params.arguments);
    return result ? ok(result) : fail(-32602, `unknown tool: ${params.name}`);
  }
  return fail(-32601, `method not found: ${method}`);
}

if (isEntrypoint(import.meta.url)) {
  const ws = resolve(process.argv[2] || "");
  const flag = process.argv[3];
  // A mistyped flag must not quietly serve the descriptions.
  if (flag && flag !== "--names-only") {
    console.error(`mcp-skills: unknown option ${flag}`);
    process.exit(1);
  }
  const namesOnly = flag === "--names-only";
  const concepts = process.argv[2] && existsSync(ws) ? loadConcepts(ws) : new Map();
  // Exiting here shows in the run as a missing server, which validity() rejects.
  if (!concepts.size) {
    console.error(`mcp-skills: no concept skill under ${process.argv[2] || "(no workspace given)"}`);
    process.exit(1);
  }
  const send = (x) => x && process.stdout.write(`${JSON.stringify(x)}\n`);
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    try {
      send(handle(message, { concepts, ws, namesOnly }));
    } catch (e) {
      send({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32603, message: e.message } });
    }
  });
}
