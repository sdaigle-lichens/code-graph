// The one git runner (Node builtins only, so the hook path stays graph-free): every synchronous git
// call (install mode, state-ignore, the skills status report, worktree hold-back) and the update
// commit's async spawn take their environment from `gitEnv`, so an inherited GIT_DIR / GIT_WORK_TREE /
// GIT_INDEX_FILE (a git hook running us) never redirects `git -C <cwd>` to another repository.

import { execFileSync } from "node:child_process";

/** Default timeout of a synchronous git read. */
export const GIT_READ_TIMEOUT_MS = 10_000;

/** `env` without the variables that point git at a repository, work tree or index. */
export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete out[k];
  return out;
}

/** `git -C <cwd> <args>`'s stdout, or null when git fails, is absent or exceeds the timeout. */
export function gitRead(cwd: string, args: string[], timeout: number = GIT_READ_TIMEOUT_MS): string | null {
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      env: gitEnv(),
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
      timeout,
    });
  } catch {
    return null;
  }
}
