// What the runner reads from `claude -p --output-format json`. The objects below are NOT captured from a
// real claude: their field names are those of the Agent SDK's result message, unverified. Replace them
// with the output of `scripts/e2e-update-run.mjs --capture <dir>`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseClaudeOutput, usageLine } from "./claude-output.js";
import { claudeNotLoggedIn } from "./update-run.js";

const SUCCESS = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Revised alpha.",
  total_cost_usd: 0.0123,
  usage: { input_tokens: 1, output_tokens: 2 },
  modelUsage: {
    "model-a": { inputTokens: 10, outputTokens: 20, cacheReadInputTokens: 30, cacheCreationInputTokens: 40 },
  },
});
const LOGGED_OUT = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: true,
  result: "Not logged in · Please run /login",
});

describe("parseClaudeOutput", () => {
  it("gives the session's text and its tokens, cost and model", () => {
    const out = parseClaudeOutput(SUCCESS);
    assert.equal(out.text, "Revised alpha.");
    assert.equal(
      usageLine("update session usage", out.usage),
      "- update session usage: model model-a; tokens: input 10, output 20, cache read 30, cache write 40; cost $0.0123"
    );
  });

  it("says when the figures are missing, and keeps plain text", () => {
    const out = parseClaudeOutput("done\n");
    assert.equal(out.text, "done");
    assert.match(usageLine("update session usage", out.usage), /: unavailable /);
  });

  it("never passes raw JSON on as the session's text", () => {
    assert.doesNotMatch(parseClaudeOutput('{"something": 1}').text, /something/);
  });

  it("a logged-out claude is still detected in the JSON output", () => {
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: LOGGED_OUT, stderr: "" }), true);
    assert.equal(claudeNotLoggedIn({ code: 1, stdout: SUCCESS, stderr: "" }), false);
  });
});
