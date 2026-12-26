// The hook's message: one list by section, and what each source puts in it.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { renderHookMessage } from "./hook-message.js";
import { takeSettingsNotice } from "./hook-notice.js";
import { updateHookMessage, updateItems } from "./update-run.js";

const REPORT = "scribe-output/update-skills-report.md";

describe("renderHookMessage", () => {
  it("is null without items", () => {
    assert.equal(renderHookMessage([]), null);
  });

  it("groups the items by section, what needs the person first, and leaves empty sections out", () => {
    assert.equal(
      renderHookMessage([
        { section: "done", text: "Cleaned up a.", report: REPORT },
        { section: "running", text: "Updating 1 skill: b.", notes: ["A note."], report: "other.md" },
        { section: "needs-you", text: "c is not\n  declared:", command: "/code-graph:add-concept c" },
      ]),
      [
        "code-graph",
        "",
        "Needs you",
        "  • c is not declared:",
        "    → /code-graph:add-concept c",
        "",
        "Running in the background",
        "  • Updating 1 skill: b.",
        "    A note.",
        "",
        "Done",
        "  • Cleaned up a.",
        "",
        `Details: ${REPORT}`,
      ].join("\n")
    );
  });
});

describe("the items of the update trigger", () => {
  const sections = (t: Parameters<typeof updateItems>[0]) => updateItems(t, {}).map((i) => i.section);

  it("names the settings only for the first run", () => {
    const started = { started: true, concepts: ["a", "b"], reportPath: REPORT };
    const later = updateHookMessage(started, {}) ?? "";
    assert.match(later, /Updating 2 skills whose code changed: a, b\./);
    assert.doesNotMatch(later, /tokens|CODE_GRAPH_/);
    const first = updateHookMessage({ ...started, firstRun: true }, {}) ?? "";
    assert.match(first, /use tokens/);
    for (const off of ["CODE_GRAPH_AUTO_UPDATE=0", '"cleanup": false', "CODE_GRAPH_AUTO_COMMIT=0"]) {
      assert.ok(first.includes(off), off);
    }
  });

  it("puts a finished run under Done, and an incomplete one under Needs you", () => {
    const finished = { exitCode: 0, reportPath: REPORT, concepts: ["a"], commit: "abc1234" };
    assert.deepEqual(sections({ started: false, concepts: [], finished: { ...finished, complete: true } }), ["done"]);
    assert.deepEqual(sections({ started: false, concepts: [], finished: { ...finished, complete: false } }), [
      "needs-you",
    ]);
  });

  it("does not call a failed cleanup done", () => {
    const finished = { exitCode: 0, reportPath: REPORT, complete: true, cleanup: "It failed.", cleanupFailed: true };
    assert.deepEqual(sections({ started: false, concepts: [], finished }), ["done", "not-finished"]);
  });

  it("gives each undeclared skill its own command", () => {
    const undeclared = ["x", "y"].map((id) => ({ id, path: `.claude/skills/${id}/SKILL.md` }));
    assert.deepEqual(
      updateItems({ started: false, concepts: [], undeclared }, {}).map((i) => i.command),
      ["/code-graph:add-concept x", "/code-graph:add-concept y"]
    );
  });
});

describe("takeSettingsNotice", () => {
  it("is taken once per project, and not by a stop nobody reads", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-settings-"));
    try {
      assert.equal(takeSettingsNotice(false, dir), false);
      assert.equal(takeSettingsNotice(true, dir), true);
      assert.equal(takeSettingsNotice(true, dir), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
