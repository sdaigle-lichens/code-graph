// A file write that a killed process cannot leave half done: the bytes go to a temp file beside the target
// and replace it in one rename. The hook stops a child that overruns its time (`skill-refresh.ts`), and the
// files it may be writing then (`<concept>.ast.json`, `<concept>.enriched.json`) are committed or read by
// the next run, so they are either the old file or the whole new one.
//
// Node builtins only: the hook path loads this.

import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TEMP_SUFFIX = ".tmp";

/** Writes `data` to `path` in one rename; the temp name carries the writer's pid (`removeTempFilesOf`). */
export function writeFileAtomic(path: string, data: string): void {
  const temp = `${path}.${process.pid}${TEMP_SUFFIX}`;
  writeFileSync(temp, data, "utf-8");
  try {
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Removes the temp files a process of `pid` left in `dirs` when it was killed between write and rename. */
export function removeTempFilesOf(dirs: string[], pid: number | undefined): void {
  if (!pid) return;
  const ending = `.${pid}${TEMP_SUFFIX}`;
  for (const dir of new Set(dirs)) {
    try {
      for (const name of readdirSync(dir)) if (name.endsWith(ending)) rmSync(join(dir, name), { force: true });
    } catch {
      // the directory is gone or unreadable: nothing to clean
    }
  }
}
