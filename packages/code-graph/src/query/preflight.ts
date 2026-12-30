import type { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { resolveDbPath } from "../scribe/db.js";
import { openStoreOrExit } from "../scribe/bootstrap.js";
import { buildSteps } from "../scribe/ast-path.js";
import { tryLoadConfig, type ScribeConfig } from "../config.js";

// Exit 3 means "this store was written by a newer code-graph" (`openStoreOrExit`, which reads the
// stored version before anything writes it).

export function loadConfigOrExit(): ScribeConfig {
  const config = tryLoadConfig(process.cwd());
  if (!config) {
    console.error(`no scribe.config.json found above ${process.cwd()}`);
    process.exit(5);
  }
  return config;
}

export function storeExists(config: ScribeConfig): boolean {
  return existsSync(resolveDbPath(config));
}

/** `quietWhenEmpty`: for a caller that reports a missing graph itself, on its own single line. */
export async function preflight({ quietWhenEmpty = false } = {}): Promise<{ config: ScribeConfig; db: DatabaseSync }> {
  const config = loadConfigOrExit();
  const dbPath = resolveDbPath(config);
  const db = openStoreOrExit(dbPath);
  if (!quietWhenEmpty) noteNotBuilt(config, db);
  return { config, db };
}

/** An empty store (a fresh clone or worktree) answers every query with nothing: say that it is not built. */
function noteNotBuilt(config: ScribeConfig, db: DatabaseSync): void {
  if (Object.keys(config.concepts).length === 0) return;
  const holds = db.prepare("SELECT EXISTS(SELECT 1 FROM vertices) OR EXISTS(SELECT 1 FROM docs) AS any_row").get();
  if ((holds as { any_row: number }).any_row) return;
  // stderr: `--json` keeps stdout parseable.
  console.error(`the graph is not built (the store is empty): run ${buildSteps("<concept>")}, for each concept`);
}
