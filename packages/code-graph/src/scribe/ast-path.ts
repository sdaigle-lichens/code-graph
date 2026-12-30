// Where a concept's `.ast.json` is read from and written to. Normally `<configRoot>/scribe-output/`. Inside the
// unattended run's headless session it is the run's staging directory instead: the session extracts to see the
// drift, minutes before anything is committed (and for a run that may commit nothing), and the tracked file in
// the user's checkout must not change for that. The runner extracts each installed concept itself afterwards.
// Layer 1 safe: node builtins and `unattended-guard.ts` only.

import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { UNATTENDED_ROOT_ENV } from "./unattended-guard.js";

/** Set by the runner for its headless session only: the directory its `.ast.json` files go to. */
export const AST_STAGING_ENV = "CODE_GRAPH_AST_STAGING_DIR";

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The staging directory when this process works for an unattended session on `configRoot`, else null. */
function stagingFor(configRoot: string): string | null {
  const dir = process.env[AST_STAGING_ENV];
  const root = process.env[UNATTENDED_ROOT_ENV];
  return dir && root && real(root) === real(configRoot) ? dir : null;
}

function trackedAstPath(configRoot: string, concept: string): string {
  return join(configRoot, "scribe-output", `${concept}.ast.json`);
}

/** What builds a concept's graph where there is no `.ast.json` (a fresh clone or worktree: it is a local cache). */
export const buildSteps = (concept: string): string =>
  `code-graph extract ${concept}, then code-graph apply ${concept}`;

/** Where `extract` writes. */
export function astWritePath(configRoot: string, concept: string): string {
  const dir = stagingFor(configRoot);
  return dir ? join(dir, `${concept}.ast.json`) : trackedAstPath(configRoot, concept);
}

/** What readers read: the session's own extract when it made one, else the checkout's file. */
export function astReadPath(configRoot: string, concept: string): string {
  const written = astWritePath(configRoot, concept);
  return existsSync(written) ? written : trackedAstPath(configRoot, concept);
}
