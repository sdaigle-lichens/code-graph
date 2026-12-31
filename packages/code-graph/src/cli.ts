#!/usr/bin/env node
// node:sqlite prints an ExperimentalWarning on first use. The LSP surfaces this
// process's stderr and the plugin skills read it, so the warning is dropped
// before anything can touch the store. Must run before those imports.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name !== "ExperimentalWarning") console.warn(w);
});

import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Command } from "commander";
import {
  batchFailureSummary,
  ExtractorDowngradeError,
  ReportedError,
  resolveConceptArgs,
  runConceptBatch,
} from "./concept-batch.js";
import { dbPathFor, resolveStartDir, tryLoadConfig } from "./config.js";
import { EXIT_AST_WRITTEN_BY_NEWER } from "./scribe/exit-codes.js";
import type { HookItem } from "./scribe/hook-message.js";
import { refuseUnattended, unattendedRefusal } from "./scribe/unattended-guard.js";
import { EXIT_STAMP_NOT_WRITTEN, registerSkillsCommands } from "./skills/commands.js";
import { ensureSqlite, STORE_COMMANDS } from "./sqlite-guard.js";
import { packageRoot, packageVersion } from "./version.js";

// Everything that touches the store (node:sqlite) or the TypeScript compiler (ts-morph) is imported
// lazily, inside the command that needs it. The `skills` group is layer 1 — it runs in repos with
// no graph and no TypeScript, on any supported Node — so loading this file must pull in neither,
// and the bundled plugin script resolves ts-morph from the project only when a graph command asks.
const lazy = {
  db: () => import("./scribe/db.js"),
  bootstrap: () => import("./scribe/bootstrap.js"),
  run: () => import("./query/run.js"),
  search: () => import("./query/search.js"),
  preflight: () => import("./query/preflight.js"),
  gaps: () => import("./query/gaps.js"),
};

/** `search` printed results but the top cluster is weak or un-enriched; the caller should verify (grep, SKILL.md). */
const EXIT_LOW_CONFIDENCE = 7;

/**
 * The build this process runs: version plus the running script's path and mtime (`dist/cli.js` or
 * the plugin bundle), so a gate result can be tied to the code it measured. Uses `process.argv[1]`
 * because `import.meta.url` is empty in the CJS bundle.
 */
function describeBuild(): string {
  const script = process.argv[1];
  if (!script) return `code-graph ${packageVersion()}`;
  try {
    return `code-graph ${packageVersion()}, ${script} built ${statSync(script).mtime.toISOString()}`;
  } catch {
    return `code-graph ${packageVersion()}, ${script}`;
  }
}

/**
 * True (after printing why) when the config declares no concepts: graph commands that iterate
 * concepts then exit 0 without loading typescript, ts-morph or the store. A missing config still
 * exits 5 inside `loadConfig`.
 */
async function skippedForNoConcepts(command: string): Promise<boolean> {
  const { loadConfig } = await import("./config.js");
  if (Object.keys(loadConfig(process.cwd()).concepts).length > 0) return false;
  console.log(`${command}: no concepts configured in scribe.config.json, skipped`);
  return true;
}

const program = new Command();
program.name("code-graph").version(packageVersion());
program.option(
  "--root <dir>",
  "project to act on: --root, then $CLAUDE_PROJECT_DIR (when a scribe.config.json is at or above it), then cwd"
);

// Every command resolves its config, store and git from process.cwd(), so the chosen root is applied
// once, here, before any action runs. `skills` reads $CLAUDE_PROJECT_DIR itself, so --root is mirrored there.
program.hook("preAction", (thisCommand, action) => {
  const root = (thisCommand.opts() as { root?: string }).root;
  refuseUnattended(unattendedRefusal("root", { root }));
  const o = action.opts() as { yes?: boolean; keepEnriched?: boolean; print?: boolean; installStaged?: string };
  const name = action.name() === "prune" && action.parent?.name() === "enrich" ? "enrich prune" : action.name();
  if (name === "enrich prune" || name === "delete-concept") refuseUnattended(unattendedRefusal(name, o));
  if (name === "refresh-skills" && o.installStaged !== undefined) {
    refuseUnattended(unattendedRefusal("install-staged", o));
  }
  try {
    const start = resolveStartDir(root);
    if (start !== process.cwd()) process.chdir(start);
    if (root) process.env.CLAUDE_PROJECT_DIR = start;
  } catch (err) {
    console.error(`error: ${(err as Error).message}`);
    process.exit(1);
  }
});

// The single catch for a Node without node:sqlite: any command that opens the store is checked here,
// before its own lazy imports, so none of their catch blocks turns it into a bare exit 1.
program.hook("preAction", (_program, action) => {
  let top = action;
  while (top.parent && top.parent !== program) top = top.parent;
  if (STORE_COMMANDS.has(top.name())) ensureSqlite();
});

program
  .command("status")
  .description("show graph store status for the current project")
  .action(async () => {
    const ok = (label: string) => console.log(`  [\u2713] ${label}`);
    const fail = (label: string) => console.log(`  [\u2717] ${label}`);

    const config = tryLoadConfig(process.cwd());
    if (!config) {
      fail("scribe.config.json not found in CWD ancestry");
      return;
    }
    ok(`scribe.config.json found (project: ${config.project})`);

    const { astReadPath, buildSteps } = await import("./scribe/ast-path.js");
    const notBuilt = Object.keys(config.concepts).filter((c) => !existsSync(astReadPath(config.configRoot, c)));
    if (notBuilt.length > 0) fail(`graph not built for ${notBuilt.join(", ")} \u2014 run ${buildSteps("<concept>")}`);

    const { resolveDbPath } = await lazy.db();
    const { openStoreOrExit } = await lazy.bootstrap();
    const dbPath = resolveDbPath(config);
    let bytes: number | null = null;
    try {
      bytes = statSync(dbPath).size;
    } catch {}
    if (bytes === null) {
      fail(`store ${dbPath} missing \u2014 run \`code-graph bootstrap\``);
      return;
    }
    ok(`store ${dbPath} (${(bytes / 1024).toFixed(0)} KiB)`);

    try {
      // A newer store exits 3 here with the upgrade message; this line only reports a readable one.
      const store = openStoreOrExit(dbPath);

      const version = (store.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
      ok(`schema v${version}`);

      const integrity = (store.prepare("PRAGMA integrity_check").get() as Record<string, string>).integrity_check;
      integrity === "ok" ? ok("integrity_check ok") : fail(`integrity_check: ${integrity}`);

      const count = (table: string) => (store.prepare(`SELECT count(*) AS c FROM ${table}`).get() as { c: number }).c;
      for (const table of ["vertices", "edges", "docs", "concepts"]) {
        const n = count(table);
        n > 0 ? ok(`${table}: ${n}`) : fail(`${table}: empty`);
      }

      // A stale index is the one failure mode the wholesale rebuild can leave
      // behind, and it is invisible from query results alone.
      const indexed = count("search_fts");
      // archived vertices are not indexed (FTS_FORMAT 3)
      const live = (
        store.prepare("SELECT count(*) AS c FROM vertices WHERE coalesce(status, 'live') = 'live'").get() as {
          c: number;
        }
      ).c;
      const expected = live + count("docs");
      indexed === expected
        ? ok(`search index: ${indexed} rows`)
        : fail(`search index has ${indexed} rows, expected ${expected} \u2014 run \`code-graph reindex\``);
    } catch (err) {
      console.error("error reading store:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("bootstrap")
  .description("create the graph store for the current project")
  .action(async () => {
    const config = tryLoadConfig(process.cwd());
    if (!config) {
      console.error(`no scribe.config.json found above ${process.cwd()}`);
      process.exit(5);
    }
    const { resolveDbPath } = await lazy.db();
    const { openStoreOrExit } = await lazy.bootstrap();
    const dbPath = resolveDbPath(config);
    try {
      openStoreOrExit(dbPath);
      console.log(`store ready: ${dbPath}`);
    } catch (err) {
      console.error("bootstrap failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("reindex")
  .description("rebuild the full-text search index from the stored graph")
  .action(async () => {
    const config = tryLoadConfig(process.cwd());
    if (!config) {
      console.error(`no scribe.config.json found above ${process.cwd()}`);
      process.exit(5);
    }
    const { resolveDbPath } = await lazy.db();
    const { openStoreOrExit, rebuildSearchIndex } = await lazy.bootstrap();
    try {
      const store = openStoreOrExit(resolveDbPath(config));
      rebuildSearchIndex(store);
      const n = (store.prepare("SELECT count(*) AS c FROM search_fts").get() as { c: number }).c;
      console.log(`search index rebuilt: ${n} rows`);
    } catch (err) {
      console.error("reindex failed:", (err as Error).message);
      process.exit(1);
    }
  });

/**
 * Shared driver of `extract` / `apply` / `drift`. One named concept (no `--all`) runs exactly as the
 * single-concept command always has: the first failure exits 1. Several names or `--all` run each
 * concept in turn, a failure does not stop the rest, and the batch exits 1 when any failed. `--json`
 * (drift) gathers every concept's report into one `{ concepts, failed }` line.
 */
async function runForConcepts(
  command: string,
  named: string[] | undefined,
  opts: { all?: boolean; json?: boolean },
  one: (concept: string, batch: { collect: boolean }) => Promise<unknown>
): Promise<void> {
  const list = named ?? [];
  try {
    if (await skippedForNoConcepts(command)) return;
    if (list.length === 1 && !opts.all) {
      await one(list[0], { collect: false });
      return;
    }
    const { loadConfig } = await import("./config.js");
    const concepts = resolveConceptArgs(Object.keys(loadConfig(process.cwd()).concepts), list, opts.all ?? false);
    if (concepts.length === 1) {
      await one(concepts[0], { collect: false });
      return;
    }
    const reports: unknown[] = [];
    let downgraded = false;
    const failed = await runConceptBatch(command, concepts, async (concept) => {
      try {
        const report = await one(concept, { collect: opts.json === true });
        if (report !== undefined) reports.push(report);
      } catch (err) {
        if (err instanceof ExtractorDowngradeError) downgraded = true;
        throw err;
      }
    });
    if (opts.json) console.log(JSON.stringify({ concepts: reports, failed }));
    if (failed.length > 0) {
      console.error(batchFailureSummary(command, failed, concepts.length));
      process.exit(downgraded ? EXIT_AST_WRITTEN_BY_NEWER : 1);
    }
  } catch (err) {
    // Already printed (missing ast.json, unknown concept, ...): exit 1 without repeating it.
    if (!(err instanceof ReportedError)) console.error(`${command} failed:`, (err as Error).message);
    process.exit(err instanceof ExtractorDowngradeError ? EXIT_AST_WRITTEN_BY_NEWER : 1);
  }
}

program
  .command("extract [concepts...]")
  .description("extract AST for one or more concepts (or --all); a batch goes on past a failing concept")
  .option("--all", "every concept in scribe.config.json, in config order")
  .action(async (concepts: string[] | undefined, opts: { all?: boolean }) => {
    const batch = (concepts?.length ?? 0) > 1 || opts.all === true;
    await runForConcepts("extract", concepts, opts, async (concept) => {
      // In a batch, the per-concept stderr summary ("N vertices, ...") is prefixed with its concept.
      if (batch) process.stderr.write(`${concept}: `);
      // A docs-only concept needs no TypeScript compiler, so it must not load ts-morph.
      const { loadConfig } = await import("./config.js");
      const { isDocsOnly, extractDocsOnly } = await import("./scribe/ast-output.js");
      const config = loadConfig(process.cwd());
      if (config.concepts[concept] && isDocsOnly(config, concept)) {
        await extractDocsOnly(config, concept);
        return;
      }
      const { extract } = await import("./scribe/extract.js");
      await extract(concept);
    });
  });

program
  .command("apply [concepts...]")
  .description("apply enriched doc to graph, for one or more concepts (or --all)")
  .option("--all", "every concept in scribe.config.json, in config order")
  .option("--dry-run")
  .option("--approve-drift")
  .option("--json", "with --dry-run: emit the drift as JSON (names and files)")
  .option(
    "--defer-renames",
    "non-interactive: never prompt; a concept with rename candidates is left unwritten and the command exits 10"
  )
  .option(
    "--approve-unambiguous-renames",
    "non-interactive: approve every unambiguous rename candidate (re-keying its enrichment); an ambiguous " +
      "one is left unapplied, its enriched entry kept as an orphan and recorded in " +
      "scribe-output/ambiguous-renames.json; the concept is applied, exit 0"
  )
  .action(
    async (
      concepts: string[] | undefined,
      opts: {
        all?: boolean;
        dryRun?: boolean;
        approveDrift?: boolean;
        json?: boolean;
        deferRenames?: boolean;
        approveUnambiguousRenames?: boolean;
      }
    ) => {
      if (opts.json && !opts.dryRun) {
        console.error("apply failed: --json needs --dry-run");
        process.exit(1);
      }
      if (opts.deferRenames && opts.approveDrift) {
        console.error("apply failed: --defer-renames and --approve-drift are mutually exclusive");
        process.exit(1);
      }
      if (opts.approveUnambiguousRenames && (opts.approveDrift || opts.deferRenames || opts.dryRun)) {
        console.error(
          "apply failed: --approve-unambiguous-renames cannot be combined with --approve-drift, --defer-renames or --dry-run"
        );
        process.exit(1);
      }
      let first = true;
      await runForConcepts("apply", concepts, opts, async (concept, { collect }) => {
        // Blank line between concepts' text reports in a batch.
        if (!first && !opts.json) console.log("");
        first = false;
        const { apply } = await import("./scribe/apply.js");
        return apply(concept, {
          dryRun: opts.dryRun ?? false,
          approveDrift: opts.approveDrift ?? false,
          json: opts.json ?? false,
          deferRenames: opts.deferRenames ?? false,
          approveUnambiguousRenames: opts.approveUnambiguousRenames ?? false,
          collect,
        });
      });
    }
  );

// Not in STORE_COMMANDS: as the plugin's Stop/SubagentStop hook it must be a silent no-op on a Node
// without node:sqlite (refreshSkipReason checks it) rather than exit 8.
program
  .command("refresh-skills")
  .description(
    "extract + apply every concept whose SKILL.md changed since its last apply; renames are deferred, never decided"
  )
  .option(
    "--hook",
    "Claude Code hook mode: read the hook payload on stdin, refresh, start an unattended update-concept-skills " +
      "run when concept skills are behind HEAD (neither while another worktree's branch is unmerged), " +
      "print only a systemMessage JSON, exit 0"
  )
  .option("--json", "print the report as JSON")
  .option(
    "--claim-update",
    "claim the update-concept-skills run for this session (shares the hook's lock and interval); exit 14 when not claimed"
  )
  .option("--finish-update", "mark the claimed update-concept-skills run finished")
  .option(
    "--install-staged <concept>",
    "install a concept's staged set (SKILL.md and sub-concepts/*.md); exit 9 when a write is refused, with how to install it by hand"
  )
  .option("--print", "with --install-staged: print the paths and the follow-up commands, write nothing (exit 0)")
  .option("--run-update <token>", "internal: the detached runner the hook starts (holds the lock with <token>)")
  .option("--cleanup-only", "internal: with --run-update, only clean up the concept skill furthest over its size limit")
  .option("--concepts <list>", "with --claim-update / --run-update: comma-separated concepts the run covers")
  .option(
    "--update-interval <minutes>",
    "minimum minutes between update runs (default 240 for a hook-started run, 60 for --claim-update)",
    Number
  )
  .action(
    async (opts: {
      hook?: boolean;
      json?: boolean;
      claimUpdate?: boolean;
      finishUpdate?: boolean;
      runUpdate?: string;
      cleanupOnly?: boolean;
      installStaged?: string;
      print?: boolean;
      concepts?: string;
      updateInterval?: number;
    }) => {
      const {
        refreshSkills,
        refreshItems,
        hookMessage,
        gateRenameNotice,
        hookCwd,
        inLinkedWorktree,
        readHookStdin,
        EXIT_RENAMES_DEFERRED,
      } = await import("./scribe/skill-refresh.js");
      const concepts = (opts.concepts ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      if (opts.print && opts.installStaged === undefined) {
        console.error("refresh-skills failed: --print needs --install-staged <concept>");
        process.exit(1);
      }
      if (opts.installStaged !== undefined) {
        if (opts.hook || opts.json || opts.claimUpdate || opts.finishUpdate || opts.runUpdate) {
          console.error("refresh-skills failed: --install-staged takes only --print");
          process.exit(1);
        }
        const config = tryLoadConfig(process.cwd());
        if (!config) {
          console.error("refresh-skills failed: no scribe.config.json");
          process.exit(5);
        }
        const { installStagedDraft, stagingDirFor } = await import("./scribe/update-staging.js");
        const { unattendedCommand } = await import("./scribe/update-run.js");
        const dbPath = dbPathFor(config);
        try {
          const result = await installStagedDraft({
            config,
            stagingDir: stagingDirFor(dirname(dbPath)),
            id: opts.installStaged,
            command: unattendedCommand(process.argv[1] ?? "", { cwd: config.configRoot }),
            graph: existsSync(dbPath),
            print: opts.print ?? false,
          });
          console.log(result.lines.join("\n"));
          if (result.status === "refused") process.exitCode = EXIT_STAMP_NOT_WRITTEN;
        } catch (err) {
          console.error("refresh-skills failed:", (err as Error).message);
          process.exit(1);
        }
        return;
      }
      if (opts.runUpdate) {
        const { runUpdate, withoutHerdrEnv } = await import("./scribe/update-run.js");
        const { runCleanupOnly } = await import("./scribe/cleanup-run.js");
        // Every `claude -p` session of this run is built from this env: no HERDR_* (process.env is left alone).
        const env = withoutHerdrEnv(process.env);
        try {
          const code = opts.cleanupOnly
            ? await runCleanupOnly(process.cwd(), opts.runUpdate, { env })
            : await runUpdate(process.cwd(), opts.runUpdate, concepts, { env });
          if (code !== 0) process.exitCode = 1;
        } catch (err) {
          // runUpdate ends its own failures INCOMPLETE; this is the last net for a detached runner.
          process.stderr.write(`code-graph refresh-skills --run-update: INCOMPLETE; ${(err as Error).message}\n`);
          process.exitCode = 1;
        }
        return;
      }
      if (opts.claimUpdate || opts.finishUpdate) {
        const { claimUpdateRun, finishSessionRun, intervalMs, updateStateDir } = await import("./scribe/update-run.js");
        const { EXIT_UPDATE_NOT_CLAIMED } = await import("./scribe/exit-codes.js");
        const stateDir = updateStateDir(process.cwd());
        if (!stateDir) {
          console.error("refresh-skills failed: no scribe.config.json");
          process.exit(5);
        }
        if (opts.finishUpdate) {
          const done = finishSessionRun(process.cwd());
          if (opts.json)
            console.log(JSON.stringify({ finished: done.finished, pendingRenames: done.pending, note: done.note }));
          else {
            console.log(done.finished ? "update run finished" : "no unfinished session run");
            if (done.note) console.log(done.note);
            if (done.pending.length > 0) console.log(["", ...done.pending].join("\n"));
          }
          return;
        }
        const claim = claimUpdateRun(stateDir, {
          by: "session",
          concepts,
          now: Date.now(),
          interval: intervalMs(opts.updateInterval, process.env, "session"),
          keepLock: false,
        });
        if (opts.json) {
          console.log(JSON.stringify(claim.claimed ? { claimed: true } : { claimed: false, reason: claim.reason }));
        } else if (claim.claimed) {
          console.log(`update run claimed${concepts.length ? ` for ${concepts.join(", ")}` : ""}`);
        } else {
          console.log(`update run not claimed: ${claim.reason}`);
        }
        if (!claim.claimed) process.exitCode = EXIT_UPDATE_NOT_CLAIMED;
        return;
      }
      if (opts.hook) {
        // A hook never fails the stop: every outcome, errors included, is a message or silence.
        const stdin = readHookStdin();
        const cwd = hookCwd(stdin);
        // A session in a linked worktree: its own scribe step owns that branch's concept skills and main
        // catches up after the merge. No refresh, no update run, no output, nothing written anywhere.
        if (inLinkedWorktree(cwd)) return;
        // Task worktrees with unmerged branches: a run here would collide with their merge. Say so, write nothing.
        const { renderHookMessage } = await import("./scribe/hook-message.js");
        const { pausedItems } = await import("./scribe/worktree-pause.js");
        const paused = renderHookMessage(pausedItems(cwd));
        if (paused) {
          console.log(JSON.stringify({ systemMessage: paused }));
          return;
        }
        const { noticesAllowed } = await import("./scribe/hook-notice.js");
        const allowed = noticesAllowed(stdin);
        const items: HookItem[] = [];
        const { commitRefresh, HOOK_BUDGET_MS, HOOK_REFRESH_RESERVE_MS, refreshCommitItems, snapshotBeforeRefresh } =
          await import("./scribe/update-commit.js");
        let before: Awaited<ReturnType<typeof snapshotBeforeRefresh>> = null;
        const committed: HookItem[] = [];
        try {
          // The commit is made under the refresh lock and before the trigger: the refresh's .ast.json files are
          // committed whether or not an update starts, and no run or other refresh writes them meanwhile.
          const report = await refreshSkills(
            cwd,
            process.argv[1],
            "hook refresh",
            {
              before: async (config, ids) => {
                before = await snapshotBeforeRefresh(config, ids, process.env);
              },
              after: async (results) => {
                if (!before) return;
                const refreshed = results.filter((r) => r.status === "refreshed").map((r) => r.concept);
                const timeLeftMs = HOOK_BUDGET_MS - process.uptime() * 1000;
                committed.push(
                  ...refreshCommitItems(await commitRefresh({ before, refreshed, env: process.env, timeLeftMs }))
                );
              },
            },
            {
              // The whole hook ends within HOOK_BUDGET_MS of this process's start; the commit step keeps its share.
              deadlineMs: Date.now() + HOOK_BUDGET_MS - process.uptime() * 1000,
              reserveMs: HOOK_REFRESH_RESERVE_MS,
            }
          );
          items.push(...refreshItems(gateRenameNotice(report, cwd, allowed)));
        } catch (err) {
          items.push({ section: "needs-you", text: `The graph refresh failed: ${(err as Error).message}` });
        }
        items.push(...committed);
        // After the refresh, so the lock it took is released; the trigger never blocks the stop.
        try {
          const { maybeStartUpdate, updateItems } = await import("./scribe/update-run.js");
          const trigger = await maybeStartUpdate(cwd, {
            intervalMinutes: opts.updateInterval,
            noticesAllowed: allowed,
          });
          items.push(...updateItems(trigger));
        } catch (err) {
          items.push({ section: "needs-you", text: `The skill update could not start: ${(err as Error).message}` });
        }
        const message = renderHookMessage(items);
        if (message) console.log(JSON.stringify({ systemMessage: message }));
        return;
      }
      try {
        const report = await refreshSkills(process.cwd());
        if (opts.json) console.log(JSON.stringify(report));
        else if (report.skipped) console.log(`refresh-skills: skipped (${report.skipped})`);
        else if (report.changed.length === 0) console.log("refresh-skills: no SKILL.md changed since the last apply");
        else console.log(hookMessage(report) ?? "refresh-skills: nothing to report");
        if (report.results.some((r) => r.status === "failed")) process.exitCode = 1;
        else if (report.results.some((r) => r.status === "deferred")) process.exitCode = EXIT_RENAMES_DEFERRED;
      } catch (err) {
        if ((err as Error).name === "NewerStoreError") {
          console.error((err as Error).message);
          process.exit(3);
        }
        console.error("refresh-skills failed:", (err as Error).message);
        process.exit(1);
      }
    }
  );

const enrich = program.command("enrich").description("incremental enrichment: list targets, merge partial results");

enrich
  .command("targets [concept]")
  .description(
    "list vertices that need enrichment: changed, stale, and never-enriched ones that are core or new/changed since the previous apply; with --summary and no concept, the per-concept counts and total across every concept, flagging never-applied ones"
  )
  .option("--vertex <name...>", "list just these vertices (name or _key), with full details")
  .option("--all", "list every never-enriched vertex, not only core and touched ones (whole-concept enrichment)")
  .option("--summary", "counts per reason, the core block and one short line per target (no edge arrays)")
  .option("--core", "no-op: core-first is the default (kept for older skills)")
  .option("--json", "output JSON")
  .action(
    async (
      concept: string | undefined,
      opts: { vertex?: string[]; json?: boolean; core?: boolean; all?: boolean; summary?: boolean }
    ) => {
      try {
        if (concept === undefined && (!opts.summary || opts.vertex?.length)) {
          console.error(
            "enrich targets failed: name a concept, or pass --summary (without --vertex) for every concept"
          );
          process.exit(1);
        }
        if (await skippedForNoConcepts("enrich targets")) return;
        if (concept === undefined) {
          const { enrichTargetsRollup } = await import("./scribe/enrich.js");
          enrichTargetsRollup({ json: opts.json ?? false, all: opts.all ?? false });
          return;
        }
        const { enrichTargets } = await import("./scribe/enrich.js");
        enrichTargets(concept, {
          vertices: opts.vertex ?? [],
          json: opts.json ?? false,
          all: opts.all ?? false,
          summary: opts.summary ?? false,
          core: opts.core ?? false,
        });
      } catch (err) {
        console.error("enrich targets failed:", (err as Error).message);
        process.exit(1);
      }
    }
  );

enrich
  .command("merge <concept> <partial>")
  .description("merge a partial enrichment into <concept>.enriched.json (upsert by _key), then run apply")
  .action(async (concept: string, partial: string) => {
    try {
      if (await skippedForNoConcepts("enrich merge")) return;
      const { enrichMerge } = await import("./scribe/enrich.js");
      enrichMerge(concept, partial);
    } catch (err) {
      console.error("enrich merge failed:", (err as Error).message);
      process.exit(1);
    }
  });

enrich
  .command("prune <concept>")
  .description(
    "list the orphaned entries in <concept>.enriched.json (key not in ast.json) that apply cannot remap; dry run unless --yes"
  )
  .option("--yes", "drop them from <concept>.enriched.json (default: only list)")
  .option("--json", "output JSON")
  .action(async (concept: string, opts: { yes?: boolean; json?: boolean }) => {
    try {
      if (await skippedForNoConcepts("enrich prune")) return;
      const { enrichPrune } = await import("./scribe/enrich.js");
      enrichPrune(concept, { yes: opts.yes ?? false, json: opts.json ?? false });
    } catch (err) {
      console.error("enrich prune failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("drift [concepts...]")
  .description("show drift for one or more concepts, or --all (alias for apply --dry-run)")
  .option("--all", "every concept in scribe.config.json, in config order")
  .option("--json", "emit the drift as JSON (names and files); several concepts: one { concepts, failed } object")
  .action(async (concepts: string[] | undefined, opts: { all?: boolean; json?: boolean }) => {
    let first = true;
    await runForConcepts("drift", concepts, opts, async (concept, { collect }) => {
      if (!first && !opts.json) console.log("");
      first = false;
      const { apply } = await import("./scribe/apply.js");
      return apply(concept, { dryRun: true, approveDrift: false, json: opts.json ?? false, collect });
    });
  });

program
  .command("search <query>")
  .description("natural language search over graph")
  .option("--max-tokens <n>", "max tokens", "3000")
  .option("--json", "output JSON")
  .option("--full-skill", "include full skill body in output (default: skill name only)")
  .action(async (query: string, opts: { maxTokens?: string; json?: boolean; fullSkill?: boolean }) => {
    const { search, applyTokenBudget, budgetSearchJson, SearchNoResultsError } = await lazy.search();
    const { preflight } = await lazy.preflight();
    const {
      classifyStrength,
      computeGapReport,
      compactGaps,
      buildSuccessNote,
      formatGapDiagnostic,
      uncoveredSourceFiles,
    } = await lazy.gaps();
    try {
      const maxTokens = parseInt(opts.maxTokens ?? "3000", 10);
      const json = opts.json ?? false;
      const skillMode = opts.fullSkill ? "full" : "names";
      const result = await search(query, { maxTokens, json, skillMode });
      const strength = classifyStrength(result);

      if (json) {
        // Always include strength and gaps; trim the rest to --max-tokens (the eval harness calls search() directly).
        const { db, config } = await preflight();
        const gaps = compactGaps(await computeGapReport(db, config));
        const low = result.confidence?.low === true;
        const extra = {
          strength,
          gaps,
          low_confidence: low,
          ...(low ? { low_confidence_reason: result.confidence?.reason } : {}),
        };
        console.log(JSON.stringify(budgetSearchJson(result, extra, maxTokens), null, 2));
        if (low) process.exitCode = EXIT_LOW_CONFIDENCE;
        return;
      }

      let md = applyTokenBudget(result, maxTokens, { skillMode });
      // Lazy: only pay for the gap computation when results are thin.
      if (strength === "thin") {
        const { db, config } = await preflight();
        const report = await computeGapReport(db, config);
        const note = buildSuccessNote(report);
        if (note) md += `\n\n${note}`;
      }
      console.log(md);
      if (result.confidence?.low) process.exitCode = EXIT_LOW_CONFIDENCE;
    } catch (err) {
      if (err instanceof SearchNoResultsError) {
        // Whiff: surface what's missing before falling back. Best-effort.
        try {
          const { db, config } = await preflight();
          const report = await computeGapReport(db, config);
          const uncovered = uncoveredSourceFiles(config);
          if (report.fixable.length || report.unenrichable.length || uncovered.length) {
            console.log(formatGapDiagnostic(report, uncovered));
          }
        } catch {
          // diagnostic is additive; never let it mask the underlying whiff
        }
        console.error(err.message);
        process.exit(6);
      }
      console.error("search failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("eval")
  .description("run layer-A eval harness against eval/tasks.json")
  .option("--tasks <path>", "path to tasks.json")
  .option(
    "--store <mode>",
    "stripped (default): measure a temp copy with purposes/tags removed, so the verdict ignores local enrichment; as-is: measure the store untouched",
    "stripped"
  )
  .action(async (opts: { tasks?: string; store: string }) => {
    const { isEvalStoreMode } = await import("./eval/store.js");
    if (!isEvalStoreMode(opts.store)) {
      console.error(`--store must be "stripped" or "as-is", got "${opts.store}"`);
      process.exit(1);
    }
    const { existsSync } = await import("node:fs");
    const { runEval } = await import("./eval/harness.js");
    const config = tryLoadConfig(process.cwd());

    let tasksPath = opts.tasks;
    const pkgRoot = packageRoot();
    if (!tasksPath) {
      const configRootTasks = config ? join(config.configRoot, "eval", "tasks.json") : null;
      const pkgTasks = pkgRoot ? join(pkgRoot, "eval", "tasks.json") : null;
      if (configRootTasks && existsSync(configRootTasks)) {
        tasksPath = configRootTasks;
      } else if (pkgTasks && existsSync(pkgTasks)) {
        tasksPath = pkgTasks;
      } else {
        console.error("no eval/tasks.json found; pass --tasks <path>");
        process.exit(1);
      }
    }

    const outputDir = join(config?.configRoot ?? pkgRoot ?? process.cwd(), "eval");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(outputDir, { recursive: true });

    console.log(`running eval from ${tasksPath}`);
    console.log(`build: ${describeBuild()}`);
    const run = await runEval(tasksPath, outputDir, { store: opts.store });
    const verdict = run.regressions.length === 0 ? "green" : "REGRESSIONS";
    console.log(`\n${verdict}: ${run.passed}/${run.total} passed, ${run.skipped} skipped`);
    console.log(run.store);
    if (run.regressions.length > 0) {
      console.log("failed:", run.regressions.join(", "));
      process.exit(1);
    }
  });

const query = program.command("query").description("graph query subcommands");

query
  .command("concept <name>")
  .description("query a concept subgraph")
  .option("--max-tokens <n>", "max tokens", "3000")
  .option("--json", "output JSON")
  .option("--no-skill", "omit skill context")
  .action(async (name: string, opts: { maxTokens?: string; json?: boolean; skill?: boolean }) => {
    try {
      const { runConcept } = await lazy.run();
      await runConcept(name, {
        maxTokens: parseInt(opts.maxTokens ?? "3000", 10),
        json: opts.json ?? false,
        skill: opts.skill !== false,
      });
    } catch (err) {
      console.error("query concept failed:", (err as Error).message);
      process.exit(1);
    }
  });

query
  .command("impact <symbol>")
  .description("query impact of a symbol")
  .option("--direction <dir>", "in|out|both", "both")
  .option("--max <n>", "max results", "20")
  .option("--max-tokens <n>", "max tokens", "3000")
  .option("--json", "output JSON")
  .action(async (symbol: string, opts: { direction?: string; max?: string; maxTokens?: string; json?: boolean }) => {
    const dir = (opts.direction ?? "both") as "in" | "out" | "both";
    try {
      const { runImpact } = await lazy.run();
      await runImpact(symbol, {
        direction: dir,
        max: parseInt(opts.max ?? "20", 10),
        maxTokens: parseInt(opts.maxTokens ?? "3000", 10),
        json: opts.json ?? false,
      });
    } catch (err) {
      console.error("query impact failed:", (err as Error).message);
      process.exit(1);
    }
  });

query
  .command("cross <conceptA> <conceptB>")
  .description("query cross-concept relationships")
  .option("--max-tokens <n>", "max tokens", "3000")
  .option("--json", "output JSON")
  .action(async (conceptA: string, conceptB: string, opts: { maxTokens?: string; json?: boolean }) => {
    try {
      const { runCross } = await lazy.run();
      await runCross(conceptA, conceptB, {
        maxTokens: parseInt(opts.maxTokens ?? "3000", 10),
        json: opts.json ?? false,
      });
    } catch (err) {
      console.error("query cross failed:", (err as Error).message);
      process.exit(1);
    }
  });

query
  .command("vertex <location>")
  .description("query vertex by filepath:line, name, concept::name, or filepath:name")
  .option("--max-tokens <n>", "max tokens", "3000")
  .option("--json", "output JSON")
  .action(async (location: string, opts: { maxTokens?: string; json?: boolean }) => {
    try {
      const { runVertex } = await lazy.run();
      await runVertex(location, {
        maxTokens: parseInt(opts.maxTokens ?? "3000", 10),
        json: opts.json ?? false,
      });
    } catch (err) {
      console.error("query vertex failed:", (err as Error).message);
      process.exit(1);
    }
  });

query
  .command("file <filepath>")
  .description("query all live vertices in a file with their immediate edges")
  .option("--max-tokens <n>", "max tokens", "5000")
  .option("--json", "output JSON")
  .action(async (filepath: string, opts: { maxTokens?: string; json?: boolean }) => {
    try {
      const { runFile } = await lazy.run();
      await runFile(filepath, {
        maxTokens: parseInt(opts.maxTokens ?? "5000", 10),
        json: opts.json ?? false,
      });
    } catch (err) {
      console.error("query file failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("catalog")
  .description("repo-wide ts-morph digest: units, exports, import adjacency, fan-in/out")
  .option("--json", "output JSON (required for machine consumption)")
  .option("--tsconfig <path>", "path to tsconfig (auto-detected if omitted)")
  .option("--hub-min-fan-in <n>", "fan-in threshold for hub detection", "5")
  .action(async (opts: { json?: boolean; tsconfig?: string; hubMinFanIn?: string }) => {
    if (!opts.json) {
      console.error("error: --json is required (catalog output is always JSON)");
      process.exit(1);
    }
    const { runCatalog, resolveTsconfig } = await import("./catalog/catalog.js");
    const cwd = process.cwd();
    const tsconfig = resolveTsconfig(cwd, opts.tsconfig);
    if (!tsconfig) {
      console.error("error: no tsconfig found in CWD — pass --tsconfig <path>");
      process.exit(1);
    }
    try {
      const result = await runCatalog({
        root: cwd,
        tsconfig,
        hubMinFanIn: parseInt(opts.hubMinFanIn ?? "5", 10),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error("catalog failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("scout [scope-file]")
  .description(
    "prepare the refactor scout: split a scope file (one file per line, relative to the git root) into Haiku session prompts with a metrics primer; calls no model. With --proposals, read the sessions' PROPOSALS: sections from the given answers file (else stdin) and print one block with git-root-relative paths"
  )
  .option("--json", "output the plan as JSON")
  .option(
    "--proposals",
    "read the sessions' returned PROPOSALS: sections from the file argument (the plan's answers: path; stdin without one) and print one normalised block"
  )
  .action(async (fileArg: string | undefined, opts: { json?: boolean; proposals?: boolean }) => {
    if (opts.proposals) {
      if (opts.json) {
        console.error("scout --proposals takes no --json");
        process.exit(1);
      }
      const { assembleProposals, formatProposals, readStdin, readAnswersFile, EXIT_SCOUT_NO_PROPOSALS } =
        await import("./scout/proposals.js");
      const { loadConfigOrExit } = await import("./query/preflight.js");
      const { findRepoRoot } = await import("./scout/scope.js");
      const configRoot = loadConfigOrExit().configRoot;
      let text: string;
      if (fileArg === undefined) text = readStdin();
      else {
        const read = readAnswersFile(fileArg);
        if (read.error !== null) {
          console.error(`refactor-scout: cannot read the answers file ${fileArg}: ${read.error}`);
          process.exit(1);
        }
        text = read.text;
      }
      const result = assembleProposals(text, { repoRoot: findRepoRoot(configRoot), configRoot });
      if (!result.answered) {
        console.error("refactor-scout: no PROPOSALS: section on stdin, so no session answered and nothing to print");
        process.exit(EXIT_SCOUT_NO_PROPOSALS);
      }
      console.log(formatProposals(result));
      return;
    }
    if (fileArg === undefined) {
      console.error("scout: a <scope-file> is required (or --proposals)");
      process.exit(1);
    }
    const { planScout, formatPlan, ScoutStop } = await import("./scout/run.js");
    try {
      const plan = await planScout(fileArg);
      console.log(opts.json ? JSON.stringify(plan, null, 2) : formatPlan(plan));
    } catch (err) {
      if (err instanceof ScoutStop) {
        console.error(err.message);
        process.exit(err.exitCode);
      }
      console.error("scout failed:", (err as Error).message);
      process.exit(1);
    }
  });

program
  .command("delete-concept <name>")
  .description("archive a concept: marks vertices/edges archived, removes from config + artifacts")
  .option("--yes", "skip interactive confirmation")
  .option(
    "--keep-enriched",
    "move scribe-output/<name>.enriched.json to scribe-output/deleted/ instead of deleting it (it is unrecoverable)"
  )
  .action(async (name: string, opts: { yes?: boolean; keepEnriched?: boolean }) => {
    const { deleteConcept } = await import("./scribe/delete-concept.js");
    await deleteConcept(name, { yes: opts.yes ?? false, keepEnriched: opts.keepEnriched ?? false });
  });

program
  .command("git <subcommand> [args...]")
  .description(
    "read-only git diff|log|show for the unattended update run: refuses --output (it writes a file), " +
      "then runs git with the arguments as given (put --root before git)"
  )
  .allowUnknownOption()
  .allowExcessArguments()
  .helpOption(false)
  .action(async (subcommand: string, args: string[]) => {
    const { runReadOnlyGit } = await import("./scribe/read-only-git.js");
    process.exitCode = runReadOnlyGit(subcommand, args ?? [], process.cwd());
  });

const deps = program.command("deps").description("manage the plugin-owned ts-morph install used by graph commands");

deps
  .command("install")
  .description("install pinned ts-morph into the plugin deps directory (downloads from the npm registry)")
  .action(async () => {
    const { depsInstall } = await import("./deps.js");
    process.exitCode = depsInstall();
  });

deps
  .command("status")
  .description("show where ts-morph resolves from: plugin deps directory, then the project")
  .action(async () => {
    const { depsStatus } = await import("./deps.js");
    depsStatus();
  });

registerSkillsCommands(program);

program.parseAsync().catch((err: Error) => {
  // The bundled plugin script resolves ts-morph from the plugin deps directory, then the project;
  // when neither has it the error lands here, and that message (naming `deps install`) is the diagnosis.
  console.error(`code-graph: ${err?.message ?? err}`);
  process.exit(1);
});
