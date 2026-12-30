// What the runner reads from `claude -p --output-format json`. The two fixtures beside this file are real
// captures (`scripts/e2e-update-run.mjs --capture`, task 113): success.json is a session that exited 0,
// logged-out.json one run with no login (exit 1, the text 'Not logged in · Please run /login', empty stderr).
// The samples written in this file by hand are labelled as such: they cover what no capture can give.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseClaudeOutput, usageLine } from "./claude-output.js";
import { claudeNotLoggedIn } from "./update-run.js";

interface Capture {
  exit: number;
  stdout: unknown;
  stderr: string;
}

const capture = (name: string): Capture =>
  JSON.parse(fs.readFileSync(new URL(`./claude-output.${name}.json`, import.meta.url), "utf8")) as Capture;
const stdoutText = (c: Capture): string => JSON.stringify(c.stdout);

const SUCCESS = capture("success");
const LOGGED_OUT = capture("logged-out");

describe("parseClaudeOutput on the real success capture", () => {
  it("gives the session's text", () => {
    assert.equal(parseClaudeOutput(stdoutText(SUCCESS)).text, "OK");
  });

  it("gives the model, the four token counts and the cost, none unavailable", () => {
    const out = parseClaudeOutput(stdoutText(SUCCESS));
    assert.deepEqual(out.usage?.models, ["claude-haiku-5-5"]);
    assert.equal(out.usage?.input, 2);
    assert.equal(out.usage?.output, 4);
    assert.equal(out.usage?.cacheRead, 12514);
    assert.equal(out.usage?.cacheWrite, 20622);
    assert.equal(out.usage?.costUsd, 0.00425174);
    assert.equal(
      usageLine("update session usage", out.usage),
      "- update session usage: model claude-haiku-5-5; tokens: input 2, output 4, cache read 12514, " +
        "cache write 20622; cost $0.0043"
    );
  });
});

describe("parseClaudeOutput on the real logged-out capture", () => {
  it("gives claude's own text, not the JSON", () => {
    assert.equal(parseClaudeOutput(stdoutText(LOGGED_OUT)).text, "Not logged in · Please run /login");
  });
});

describe("a logged-out claude", () => {
  it("is recognised from the real capture's exit code, stdout and stderr", () => {
    assert.equal(
      claudeNotLoggedIn({ code: LOGGED_OUT.exit, stdout: stdoutText(LOGGED_OUT), stderr: LOGGED_OUT.stderr }),
      true
    );
  });

  it("is not recognised in the real success capture", () => {
    assert.equal(claudeNotLoggedIn({ code: SUCCESS.exit, stdout: stdoutText(SUCCESS), stderr: SUCCESS.stderr }), false);
  });
});

describe("hand-written samples (not captures): what the captures cannot give", () => {
  it("plain text is kept as it is, with no figures", () => {
    const out = parseClaudeOutput("done\n");
    assert.equal(out.text, "done");
    assert.equal(out.usage, null);
    assert.equal(
      usageLine("update session usage", out.usage),
      "- update session usage: unavailable (claude gave no token, cost or model figures)"
    );
  });

  it("a result object with no figures says so, never fails", () => {
    const out = parseClaudeOutput(JSON.stringify({ type: "result", subtype: "success", result: "Revised alpha." }));
    assert.equal(out.text, "Revised alpha.");
    assert.match(usageLine("update session usage", out.usage), /: unavailable /);
  });

  it("JSON that is no result is never passed on as the session's text", () => {
    assert.doesNotMatch(parseClaudeOutput('{"something": 1}').text, /something/);
  });

  it("a result line after a warning line is still read", () => {
    const out = parseClaudeOutput(`warning: slow\n${JSON.stringify({ type: "result", result: "ok" })}`);
    assert.equal(out.text, "ok");
  });
});
