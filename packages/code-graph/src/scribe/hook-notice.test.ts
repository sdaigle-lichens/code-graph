// The one gate the hook's "a person must act" notices pass (hook-notice.ts): which stops may show them
// (noticesAllowed) and the once-per-HEAD record that makes a shown notice not repeat at the same HEAD. The
// records are real files in a real git repository (a buildBehindProject copy), the HEAD moves with real
// commits, and a suppressed stop is checked to leave no record behind.

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { noticesAllowed, takeRenameNotice, takeUntrackNotice } from "./hook-notice.js";
import { patternsFor, RENAME_NOTICE_FILE, stateIgnorePatterns, UNTRACK_NOTICE_FILE } from "./state-ignore.js";
import { assertDist, buildBehindProject, git, makeBase, writeRel } from "./update-fixture.js";

const SUBAGENT = JSON.stringify({ hook_event_name: "SubagentStop", cwd: "/x" });
const STOP = JSON.stringify({ hook_event_name: "Stop", cwd: "/x" });
const ATTENDED: NodeJS.ProcessEnv = {};

let base: string;
let root: string;
let stateDir: string;

beforeEach(() => {
  assertDist();
  base = makeBase("cg-hook-notice-");
  root = buildBehindProject(base);
  stateDir = path.join(root, "scribe-output");
});
afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const recordOf = (file: string): string | null => {
  try {
    return fs.readFileSync(path.join(stateDir, file), "utf8").trim();
  } catch {
    return null;
  }
};
const head = () => git(root, "rev-parse", "HEAD").trim();
const newHead = (msg: string) => git(root, "commit", "-q", "--allow-empty", "-m", msg);

describe("noticesAllowed: which stops have a person to tell", () => {
  it("an interactive Stop, and a payload that marks nothing, may show notices", () => {
    assert.equal(noticesAllowed(STOP, ATTENDED), true);
    assert.equal(noticesAllowed("", ATTENDED), true, "no payload: nothing marks the session");
    assert.equal(noticesAllowed("{not json", ATTENDED), true);
    assert.equal(noticesAllowed(JSON.stringify({ cwd: "/x", agent_type: "reviewer" }), ATTENDED), true, "--agent");
    assert.equal(noticesAllowed(JSON.stringify({ agent_id: "" }), ATTENDED), true, "an empty agent_id marks nothing");
    assert.equal(noticesAllowed(STOP, { CLAUDE_CODE_ENTRYPOINT: "cli" }), true);
  });

  it("a SubagentStop never may", () => {
    assert.equal(noticesAllowed(SUBAGENT, ATTENDED), false);
  });

  it("a payload inside a subagent (agent_id) never may, whatever its event", () => {
    assert.equal(noticesAllowed(JSON.stringify({ hook_event_name: "Stop", agent_id: "a1" }), ATTENDED), false);
  });

  it("a dontAsk permission mode (a headless run) never may", () => {
    assert.equal(
      noticesAllowed(JSON.stringify({ hook_event_name: "Stop", permission_mode: "dontAsk" }), ATTENDED),
      false
    );
    assert.equal(noticesAllowed(JSON.stringify({ permission_mode: "default" }), ATTENDED), true);
  });

  it("an unattended update run, an unattended session or an Agent SDK entry point never may", () => {
    assert.equal(noticesAllowed(STOP, { CODE_GRAPH_UNATTENDED: "1" }), false);
    assert.equal(noticesAllowed(STOP, { CLAUDE_CODE_SESSION_ATTENDED: "0" }), false);
    assert.equal(noticesAllowed(STOP, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), false);
    assert.equal(noticesAllowed(STOP, { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }), false);
  });
});

describe("takeRenameNotice: once per HEAD, behind the gate", () => {
  it("a suppressed stop is not told and records nothing, so the next stop that can answer is told", () => {
    assert.equal(takeRenameNotice(false, root, stateDir), false);
    assert.equal(recordOf(RENAME_NOTICE_FILE), null, "no record written by a suppressed stop");
    assert.equal(takeRenameNotice(true, root, stateDir), true, "the first attended stop is still told");
  });

  it("shows at the first attended stop of a HEAD, then not again at that HEAD", () => {
    assert.equal(takeRenameNotice(true, root, stateDir), true);
    assert.equal(recordOf(RENAME_NOTICE_FILE), head(), "the HEAD is recorded");
    assert.equal(takeRenameNotice(true, root, stateDir), false);
    assert.equal(takeRenameNotice(true, root, stateDir), false);
  });

  it("shows again at a new HEAD", () => {
    assert.equal(takeRenameNotice(true, root, stateDir), true);
    const first = head();
    newHead("second");
    assert.notEqual(head(), first);
    assert.equal(takeRenameNotice(true, root, stateDir), true, "a new HEAD is told again");
    assert.equal(takeRenameNotice(true, root, stateDir), false);
  });

  it("a SubagentStop-style suppression at a new HEAD does not use up that HEAD's notice", () => {
    assert.equal(takeRenameNotice(true, root, stateDir), true);
    newHead("third");
    assert.equal(takeRenameNotice(false, root, stateDir), false);
    assert.notEqual(recordOf(RENAME_NOTICE_FILE), head(), "the suppressed stop did not record the new HEAD");
    assert.equal(takeRenameNotice(true, root, stateDir), true);
  });

  it("outside git the HEAD is `unborn`: told once, then not", () => {
    const plain = path.join(base, "plain");
    fs.mkdirSync(path.join(plain, "scribe-output"), { recursive: true });
    const dir = path.join(plain, "scribe-output");
    assert.equal(takeRenameNotice(true, plain, dir), true);
    assert.equal(fs.readFileSync(path.join(dir, RENAME_NOTICE_FILE), "utf8").trim(), "unborn");
    assert.equal(takeRenameNotice(true, plain, dir), false);
  });

  it("when the record cannot be written the notice is not shown (it would repeat at every stop)", () => {
    writeRel(base, "blocker", "a file, not a directory");
    assert.equal(takeRenameNotice(true, root, path.join(base, "blocker", "state")), false);
  });
});

describe("the rename record is never committed", () => {
  it("it is in both state ignore lists and written into the ignore file beside it", () => {
    assert.equal(takeRenameNotice(true, root, stateDir), true);
    assert.ok(stateIgnorePatterns().includes(`/${RENAME_NOTICE_FILE}`), "the default state list");
    assert.ok(
      patternsFor(root).includes(`/${RENAME_NOTICE_FILE}`),
      "the root list (a project with scribe.config.json)"
    );
    assert.match(
      fs.readFileSync(path.join(stateDir, ".gitignore"), "utf8"),
      new RegExp(`^/${RENAME_NOTICE_FILE.replace(/\./g, "\\.")}$`, "m")
    );
  });
});

describe("takeUntrackNotice: the same gate as the rename question", () => {
  /** A state file git tracks (force-added past scribe-output's ignore). */
  function trackState(): void {
    writeRel(root, "scribe-output/.update-skills.json", "{}\n");
    git(root, "add", "-f", "scribe-output/.update-skills.json");
    git(root, "commit", "-q", "-m", "track a state file");
  }

  it("a suppressed stop shows no command and records nothing", () => {
    trackState();
    assert.equal(takeUntrackNotice(false, root, stateDir, [stateDir]), null);
    assert.equal(recordOf(UNTRACK_NOTICE_FILE), null);
    const cmd = takeUntrackNotice(true, root, stateDir, [stateDir]);
    assert.match(
      cmd ?? "",
      /^git rm --cached .*\.update-skills\.json .*\.ast\.json && git commit -m 'stop tracking code-graph state files'$/
    );
  });

  it("an attended stop shows it once per HEAD, and again at a new HEAD", () => {
    trackState();
    assert.notEqual(takeUntrackNotice(true, root, stateDir, [stateDir]), null);
    assert.equal(takeUntrackNotice(true, root, stateDir, [stateDir]), null, "same HEAD: not again");
    newHead("next");
    assert.notEqual(takeUntrackNotice(true, root, stateDir, [stateDir]), null, "new HEAD: shown again");
  });

  it("nothing tracked: no command, no record", () => {
    git(root, "rm", "-q", "--cached", "scribe-output/alpha.ast.json", "scribe-output/beta.ast.json");
    git(root, "commit", "-q", "-m", "untrack the .ast.json files");
    assert.equal(takeUntrackNotice(true, root, stateDir, [stateDir]), null);
    assert.equal(recordOf(UNTRACK_NOTICE_FILE), null);
  });
});
