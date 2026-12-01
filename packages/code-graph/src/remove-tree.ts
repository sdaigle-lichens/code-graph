// Recursive removal that reports the entry it could not remove, on every platform.
//
// `rmSync(dir, { recursive: true })` reports a child it cannot remove differently by platform: Linux throws the
// child's own errno (EACCES), while macOS swallows it and throws ENOTEMPTY for the parent. A caller that
// decides "the filesystem refused this" from the errno (`isWriteBlocked`) then misses the refusal on macOS.
// So when the recursive call reports ENOTEMPTY, retry entry by entry: the unlink or rmdir that is refused
// throws its own errno, and that one is what the caller sees.

import { readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export function removeTree(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw err;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) removeTree(path);
      else unlinkSync(path);
    }
    rmdirSync(dir);
  }
}
