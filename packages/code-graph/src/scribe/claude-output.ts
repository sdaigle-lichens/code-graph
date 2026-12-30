// What `claude -p --output-format json` prints for a headless session: one `result` object with the
// session's last text and its token, cost and model figures. The runner reads both from it, so a report
// shows readable text and never the JSON. The field names are those of the Agent SDK's result message
// (`result`, `errors`, `total_cost_usd`, `modelUsage`, `usage`); every one is read as optional, and
// whatever is missing is reported as unavailable, never as a failure of the run. No imports.

export interface ClaudeUsage {
  /** Model names; empty when the output named none. */
  models: string[];
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  costUsd: number | null;
}

export interface ClaudeOutput {
  /** What the session said; "" when it printed nothing. */
  text: string;
  /** Null when the output held no figure at all. */
  usage: ClaudeUsage | null;
}

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v);

const asNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The last `result` object of a parsed value (the object itself, or an array of messages). */
function resultIn(value: unknown): Fields | null {
  const all = Array.isArray(value) ? value : [value];
  return all.filter((v): v is Fields => isFields(v) && v.type === "result").at(-1) ?? null;
}

/** The `result` object of `stdout`: the whole of it, or the last line that is one (after a warning, say). */
function findResult(stdout: string): Fields | null {
  const whole = resultIn(parseJson(stdout));
  if (whole) return whole;
  for (const line of stdout.split("\n").reverse()) {
    const hit = resultIn(parseJson(line.trim()));
    if (hit) return hit;
  }
  return null;
}

/** The sum of the values that are numbers; null when none is. */
function total(values: unknown[]): number | null {
  const numbers = values.map(asNumber).filter((n): n is number => n !== null);
  return numbers.length > 0 ? numbers.reduce((a, b) => a + b, 0) : null;
}

/**
 * `modelUsage` counts every model call of the session, subagents included, so it is preferred; `usage`
 * (the main loop only, no model name) is the fallback.
 */
function usageOf(result: Fields): ClaudeUsage | null {
  const byModel = isFields(result.modelUsage) ? result.modelUsage : {};
  const models = Object.keys(byModel);
  const per = Object.values(byModel).filter(isFields);
  const main = isFields(result.usage) ? result.usage : {};
  const pick = (modelKey: string, mainKey: string) => total(per.map((m) => m[modelKey])) ?? asNumber(main[mainKey]);
  const usage: ClaudeUsage = {
    models,
    input: pick("inputTokens", "input_tokens"),
    output: pick("outputTokens", "output_tokens"),
    cacheRead: pick("cacheReadInputTokens", "cache_read_input_tokens"),
    cacheWrite: pick("cacheCreationInputTokens", "cache_creation_input_tokens"),
    costUsd: asNumber(result.total_cost_usd) ?? total(per.map((m) => m.costUSD)),
  };
  const figures = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite, usage.costUsd];
  return models.length > 0 || figures.some((n) => n !== null) ? usage : null;
}

function textOf(result: Fields): string {
  if (typeof result.result === "string" && result.result.trim()) return result.result.trim();
  const errors = Array.isArray(result.errors) ? result.errors.filter((e) => typeof e === "string") : [];
  if (errors.length > 0) return errors.join("\n");
  const how = typeof result.subtype === "string" ? ` (claude ended with ${result.subtype})` : "";
  return `(no session report${how})`;
}

/** Reads a session's stdout. Plain text is kept as it is; JSON without a result is never passed on. */
export function parseClaudeOutput(stdout: string): ClaudeOutput {
  const trimmed = stdout.trim();
  const result = findResult(trimmed);
  if (result) return { text: textOf(result), usage: usageOf(result) };
  if (/^(\{\s*"|\[\s*\{)/.test(trimmed)) {
    return { text: "(claude's output could not be read as a session result)", usage: null };
  }
  return { text: trimmed, usage: null };
}

/** The report line with a session's tokens, cost and model. `label` names the session. */
export function usageLine(label: string, usage: ClaudeUsage | null): string {
  if (!usage) return `- ${label}: unavailable (claude gave no token, cost or model figures)`;
  const count = (n: number | null) => (n === null ? "unavailable" : String(n));
  const model = usage.models.length > 0 ? usage.models.join(", ") : "unavailable";
  const cost = usage.costUsd === null ? "unavailable" : `$${usage.costUsd.toFixed(4)}`;
  return (
    `- ${label}: model ${model}; tokens: input ${count(usage.input)}, output ${count(usage.output)}, ` +
    `cache read ${count(usage.cacheRead)}, cache write ${count(usage.cacheWrite)}; cost ${cost}`
  );
}
