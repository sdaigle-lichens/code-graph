// removeTree: a tree is removed, and a child the filesystem refuses surfaces its own errno (EACCES), on
// macOS too, where a plain recursive rmSync reports the parent's ENOTEMPTY instead.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeTree } from "./remove-tree.js";

let tmp = "";

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cg-remove-tree-")));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("removeTree", () => {
  it("removes a nested tree and is a no-op for a missing one", () => {
    const dir = path.join(tmp, "plain");
    fs.mkdirSync(path.join(dir, "a", "b"), { recursive: true });
    fs.writeFileSync(path.join(dir, "a", "b", "f.md"), "x\n");
    fs.writeFileSync(path.join(dir, "top.md"), "y\n");
    removeTree(dir);
    assert.equal(fs.existsSync(dir), false);
    assert.doesNotThrow(() => removeTree(dir));
  });

  // Root ignores file modes, so a read-only child is only refused for an ordinary user.
  const notRoot = typeof process.getuid === "function" && process.getuid() !== 0;
  it(
    "a child that cannot be unlinked is reported with its own errno, not the parent's ENOTEMPTY",
    { skip: !notRoot && "runs as root" },
    () => {
      const dir = path.join(tmp, "locked");
      const old = path.join(dir, "old");
      fs.mkdirSync(old, { recursive: true });
      fs.writeFileSync(path.join(old, "stale.md"), "old\n");
      fs.chmodSync(old, 0o555);
      try {
        assert.throws(
          () => removeTree(dir),
          (err: NodeJS.ErrnoException) => err.code === "EACCES" && err.message.includes("stale.md")
        );
      } finally {
        fs.chmodSync(old, 0o755);
      }
    }
  );
});
