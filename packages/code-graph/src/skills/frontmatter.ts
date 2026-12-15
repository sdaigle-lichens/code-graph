// Minimal YAML frontmatter readers for SKILL.md files.
//
// Ported from maestro's `@repo/claude-fs` (`utils/frontmatter.ts`) and kept behaviourally
// identical, so a skill maestro's concept-skills plugin stamped reads the same here. Inlined rather
// than depended on: code-graph ships without maestro anywhere in sight.

/**
 * The top-level scalar keys of the leading `---` block.
 *
 * It has no notion of depth — it splits every line on its first `:` — so a nested block does not
 * fail, it FLATTENS: `metadata:` with indented children yields an empty `metadata` plus each child
 * as a top-level key. Anything that wants a nested value must use `parseFrontmatterMetadata`,
 * which can tell `metadata.version` from a top-level `version`.
 */
export function parseFrontmatter(content: string): Record<string, string> {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const result: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    if (!key) continue;
    result[key] = line
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return result;
}

function unquote(s: string): string {
  return s.trim().replace(/^["']|["']$/g, "");
}

/** `>` and `|`, with the optional chomping and indentation indicators and a trailing comment. */
const BLOCK_SCALAR_RE = /^([>|])[+-]?\d*[+-]?(\s+#.*)?$/;

/** YAML line folding: a line break reads as one space, a blank line as a newline. */
function fold(lines: string[]): string {
  let out = "";
  let breaks = 0;
  for (const line of lines) {
    if (!line) breaks++;
    else {
      out += out ? "\n".repeat(breaks) || " " : "";
      out += line;
      breaks = 0;
    }
  }
  return out;
}

/** A whole quoted scalar, optionally followed by a `# comment`; group 1 is the text between the quotes. */
const DOUBLE_QUOTED_RE = /^"((?:[^"\\]|\\[\s\S])*)"(?:\s+#[\s\S]*)?$/;
const SINGLE_QUOTED_RE = /^'((?:[^']|'')*)'(?:\s+#[\s\S]*)?$/;

/** The YAML double-quoted escapes read here: `\n`, `\t`, `\"`, `\\` and `\uXXXX`. Any other stays as written. */
function unescapeDoubleQuoted(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (escape, code: string) => {
    if (code.length > 1) return String.fromCharCode(parseInt(code.slice(1), 16));
    if (code === "n") return "\n";
    if (code === "t") return "\t";
    return code === '"' || code === "\\" ? code : escape;
  });
}

/**
 * The top-level `description` as a YAML reader sees it, which `parseFrontmatter` does not give: that
 * one reads a single line, so a `>` / `|` block or a wrapped value would measure as a few characters.
 * Covers plain, quoted and block scalars; `""` when there is no description.
 */
export function frontmatterDescription(content: string): string {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return "";
  const lines = match[1].split(/\r?\n/);

  const start = lines.findIndex((l) => /^description\s*:/.test(l));
  if (start === -1) return "";
  const first = lines[start].slice(lines[start].indexOf(":") + 1).trim();
  const rest: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !/^\s/.test(line)) break; // dedented: the value ended
    rest.push(line);
  }

  const block = BLOCK_SCALAR_RE.exec(first);
  if (block) {
    const indent = Math.min(...rest.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
    const body = rest.map((l) => l.slice(indent).trimEnd());
    return (block[1] === "|" ? body.join("\n") : fold(body)).trim();
  }

  const value = fold([first, ...rest.map((l) => l.trim())]).trim();
  const double = DOUBLE_QUOTED_RE.exec(value);
  if (double) return unescapeDoubleQuoted(double[1]);
  const single = SINGLE_QUOTED_RE.exec(value);
  if (single) return single[1].replace(/''/g, "'");
  return value.replace(/\s+#.*$/, "");
}

/**
 * The scalar entries of the frontmatter's `metadata:` map — the Agent Skills spec's home for
 * third-party key-value data, and one of the six fields that survive a claude.ai upload or
 * `package_skill.py` packaging (an invented top-level key is a hard error there).
 *
 * Handles the block form (a bare `metadata:` followed by indented `key: value` lines) and the
 * inline flow form (`metadata: { key: value, ... }`). Reads a flat map only.
 */
export function parseFrontmatterMetadata(content: string): Record<string, string> {
  const match = content.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match) return {};
  const lines = match[1].split(/\r?\n/);

  const start = lines.findIndex((l) => /^metadata\s*:/.test(l));
  if (start === -1) return {};

  const inline = lines[start].slice(lines[start].indexOf(":") + 1).trim();
  if (inline.startsWith("{")) {
    const body = inline.replace(/^\{/, "").replace(/\}$/, "");
    const out: Record<string, string> = {};
    for (const pair of body.split(",")) {
      const i = pair.indexOf(":");
      if (i === -1) continue;
      const key = unquote(pair.slice(0, i));
      if (key) out[key] = unquote(pair.slice(i + 1));
    }
    return out;
  }
  // A non-empty, non-`{` value is a scalar — the field is then not a map, which Claude Code drops.
  if (inline) return {};

  const out: Record<string, string> = {};
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) break; // dedented: the map ended
    const i = line.indexOf(":");
    if (i === -1) continue;
    const key = line.slice(0, i).trim();
    if (key) out[key] = unquote(line.slice(i + 1));
  }
  return out;
}
