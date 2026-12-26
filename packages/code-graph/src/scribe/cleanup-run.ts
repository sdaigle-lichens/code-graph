// The detached runner for a stop where no concept is behind HEAD but a concept skill is due for a cleanup
// (`refresh-skills --run-update <token> --cleanup-only`): the update run's cleanup step on its own, under the
// same lock, state file, interval and report.
//
// No store, ts-morph or typescript here, as in update-run.ts.

import { basename, dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { dbPathFor, tryLoadConfig } from "../config.js";
import { adoptLock, LOCK_FILE, releaseLock } from "./skill-refresh.js";
import { ensureStateIgnore } from "./state-ignore.js";
import type { CleanupResult } from "./update-cleanup.js";
import {
  AUTO_UPDATE_ENV,
  AUTO_UPDATE_OFF_HINT,
  type ClaudeRun,
  CLEANUP_OFF_HINT,
  cleanupStep,
  finishUpdateRun,
  refusedText,
  startHeartbeat,
  undeclaredReportLines,
  UPDATE_REPORT_FILE,
  updateModelLabel,
} from "./update-run.js";
import type { CliRun } from "./update-staging.js";

/** Cleans up the one skill furthest over its limit. Returns the session's exit code (null: none was started). */
export async function runCleanupOnly(
  root: string,
  lockToken: string,
  o: { claude?: ClaudeRun; env?: NodeJS.ProcessEnv; cliScript?: string; cli?: CliRun } = {}
): Promise<number | null> {
  const config = tryLoadConfig(root);
  const stateDir = config ? dirname(dbPathFor(config)) : join(root, "scribe-output");
  const lockPath = join(stateDir, LOCK_FILE);
  const env = o.env ?? process.env;
  let result: CleanupResult = { status: "none", summary: "", lines: [], exitCode: null };
  let failure: string | undefined;
  adoptLock(lockPath, lockToken);
  const stopHeartbeat = startHeartbeat(lockPath, lockToken);
  try {
    ensureStateIgnore(stateDir, config ? basename(dbPathFor(config)) : undefined);
    result = await cleanupStep({
      root,
      stateDir,
      env,
      cliScript: o.cliScript ?? process.argv[1] ?? "",
      claude: o.claude,
      cli: o.cli,
    });
    const body =
      result.status === "not-logged-in"
        ? [`- skipped: claude is not logged in; log in, or set ${AUTO_UPDATE_ENV}=0`]
        : result.lines.length > 0
          ? result.lines
          : ["- nothing was due any more"];
    const lines = [
      `# Skill cleanup (unattended)`,
      ``,
      `- started by: the code-graph Stop/SubagentStop hook; no concept was behind HEAD`,
      `- finished: ${new Date().toISOString()}`,
      `- model: ${updateModelLabel(env)}`,
      `- turn off: ${CLEANUP_OFF_HINT}; ${AUTO_UPDATE_OFF_HINT}`,
      ...(await undeclaredReportLines(root)),
      ``,
      ...body,
    ];
    writeFileSync(join(stateDir, UPDATE_REPORT_FILE), lines.join("\n") + "\n");
  } catch (err) {
    failure = refusedText(err, stateDir);
  } finally {
    stopHeartbeat();
    const skipped = result.status === "not-logged-in" ? ("not-logged-in" as const) : undefined;
    try {
      finishUpdateRun(
        stateDir,
        result.exitCode,
        Date.now(),
        skipped ? undefined : result.status !== "failed" && !failure,
        failure,
        result.commit,
        skipped,
        result
      );
    } catch (err) {
      failure ??= refusedText(err, stateDir);
    }
    if (failure) process.stderr.write(`code-graph refresh-skills --cleanup-only: ${failure}\n`);
    try {
      releaseLock(lockPath, lockToken);
    } catch {
      // a lock in a read-only directory cannot be removed; it goes stale by itself
    }
  }
  return result.exitCode;
}
