---
name: concept-skills-layer
description: How the code-graph skills command group (layer 1) stamps versioned concept-skill markers, tracks git freshness, and resolves a concept's SKILL.md. Read before changing packages/code-graph/src/skills.
metadata:
  type: concept-skill
  version: "1.13"
  last-update: 58468718357dc4ae313a01497e9f16fe3a6bb587
---

# Concept skills layer

Layer 1 is the `code-graph skills` command group. It needs no graph, no TypeScript and no node_modules: it works from SKILL.md frontmatter, `scribe.config.json` and git alone.

## Markers

A concept skill is `.claude/skills/<id>/SKILL.md` whose `metadata:` map carries `type: concept-skill`, a `major.minor` version and the `last-update` commit sha. Stamping rewrites those lines in place and keeps the file's line endings and the other keys (`cleaned-size`, `cleaned-sub-size`, see "Skill size").

- **Target lookup** (`findMarkedSkill`, `skills/commands.ts`): `skills stamp` and `skills cleaned` accept the frontmatter `name`, the directory name or the SKILL.md path. Do not call `findConceptSkill` alone there: it misses a directory name that differs from `name`, and the stamp would then reset the version to 1.0.
- **Blocked write** (EROFS/EPERM/EACCES): `skills stamp` exits 9 and prints the lines to set by hand (`planStamp`, `isWriteBlocked`). `--print` prints them on demand.
- **Several targets** (`skills stamp a b c`, `stampBatch`): every target is planned first (any failure exits 1, nothing written), then written in turn. A blocked write does not stop the rest; output is `{ stamped, blocked, failed }` with JSON. Exit 9 if any was blocked, 1 on another write error, 0 with `--print`.
- **Linked worktree** (`MAIN_STAMPS` / `reportNotStamped`, `skills/commands.ts`): in a linked git worktree a skill that already has a `last-update` and the repo-level record are left alone: exit 0, no write, one line `not stamped: ... (linked worktree: the main checkout stamps after the merge; --in-worktree stamps here)`. `--print` on such a skill prints the same. A skill with no stamp yet still gets its initial one. Only the explicit `--in-worktree` flag overrides; the update runner never passes it. The main checkout is unchanged.
- **Refusal (exit 16, `EXIT_STAMP_NO_COMMIT`):** `stampCommit` resolves the commit before planning, in every form. No `--sha` and no readable HEAD (no commit yet, or outside git) → 16. A `--sha` failing `isCommitSha` (hex only, `git cat-file -e <sha>^{commit}`) → 16. Abbreviated hex is accepted; `HEAD~1` and other refs are refused. Exit 16 wins over other stamp errors such as a missing `--bump`. Non-git projects cannot stamp.

## Freshness

`skills status` counts commits and changed files since a skill's `last-update` over the concept's globs.

- Git calls go through `gitRead` (`src/git-run.ts`): `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` are removed, so a git hook cannot point the report at another repository. A 10 s timeout (`GIT_READ_TIMEOUT_MS`) reads as no output.
- An unknown or malformed sha reports `unknownFreshness` (`malformed-sha`, `unknown-commit`) instead of failing.
- No `<concept>.ast.json` (a fresh clone or worktree; `.ast.json` is a local cache, ignored by git) gives `notBuilt: true` and text `graph: not built (run code-graph extract <c>, then apply <c>)`. It is never read as stale; `skills status --json` / `--summary` list it under `concepts[].notBuilt`.
- With a graph store, the report adds per-concept graph freshness. `changed` compares `<concept>.ast.json` with the store, so it moves only after `extract`; `drift --json` is the same. A store written by a newer code-graph exits 3 here (`assertStoreNotNewer`).
- Source edits nobody has extracted are reported separately as `unextracted {changed,new,removed}` **files** (`scribe/unextracted.ts` diffs the globs against `.ast.json` `meta.files`; null when `meta.files` is absent). It must stay layer-1 safe: fs, crypto and minimatch only (`skills/unextracted-imports.test.ts` guards it).

**Bad stamps (`skills check`).** `badStamps: [{ concept, path, reason }]` lists each marked skill (a docs-only skill by id) and the repo-level record (`concept: null`). `reason` is `empty` (blank `last-update`) or `unresolvable` (malformed, or unknown to git; `stampProblem`). Any entry makes `ok` false; `--strict` exits 1. Outside git nothing is listed; in a repo with no commits every stamp is bad.

**Long descriptions (`skills check`).** `longDescriptions: [{ concept, path, length }]` lists each frontmatter `description` over `MAX_DESCRIPTION_LENGTH` (300) code points; exactly 300 passes. It covers every marked skill and each concept's declared SKILL.md with no marker (`unmarked`). A warning only: `ok` stays true. Read the value with `frontmatterDescription` (`skills/frontmatter.ts`), never `parseFrontmatter`, which reads one line and under-measures block or wrapped values.

**Behind HEAD.** `conceptsBehindHead` (`scribe/update-run.ts`) counts a marked skill with an empty or unknown `last-update` as behind, but only where HEAD resolves (outside git, an unborn HEAD, or no marked skill → nothing is behind). Every consumer reads the commit count from `conceptWindow` below.

**The counted window (`conceptWindow`, `skills/report.ts`).** It splits the commits in `<sha>..HEAD` that touched the globs into counted and covered. A commit is covered when its own skill change is a real update: a SKILL.md change where `isRealUpdate` compares the SKILL.md after `stripMarkerLines` drops the `metadata:` lines `version`, `last-update`, `cleaned-size` and `cleaned-sub-size` (a new machine-written key must be added there), or any change to one of the concept's `sub-concepts/*.md` files (not a stamp: it has no marker lines). A delete is never real; an add may be a pure move. Covered commits are left out of `commits`, `files` and `filesChangedCounts`; `filesCovered` lists files touched only by covered commits. Merges: `mergeOwnFiles` (`git show --cc`) skips a merge with no change of its own under the globs, and `mergeUpdatedSkill` decides coverage. A local install (`trackedByGit` false) counts every commit.

**Untracked SKILL.md (local install).** `skillUntracked: true` marks a row whose SKILL.md git does not track (`git ls-files --error-unmatch`). The window is unaffected, but the blind-stamp and stamp-without-session checks need the SKILL.md's history and are skipped. The text view prints `UNTRACKED_NOTE`; `skills stamp` prints it on stderr unless `--reviewed`. Never read such a row as stale or fresh.

## Skill size (`skills/skill-size.ts`)

Decides when a concept skill is due for a cleanup. The unattended cleanup that acts on it belongs to `scribe-pipeline`.

- `oversizedParts` checks two parts apart, so moving text to `sub-concepts/` does not look like removing it. The SKILL.md body (no frontmatter): never cleaned → over 20 KB; cleaned before → at least 25% bigger than its recorded size, and at least 10 KB. All `sub-concepts/*.md` together: cap 60 KB, floor half the cap, same growth rule.
- Limits come from `skills.cleanup` in `scribe.config.json` (`max_kb`, `min_kb`, `growth_percent`, `sub_concepts_max_kb`); a value that is not a positive number is ignored, `false` turns the rule off (`readCleanupLimits` returns null).
- `skills cleaned <skill>` records the current sizes as `cleaned-size` and `cleaned-sub-size` (`planCleanedSize`), leaving version and `last-update` alone; exit 9 on a blocked write. It uses `planMetadata`, which, unlike `planStamp`, never creates a `metadata:` block.
- `skills check` lists `oversized: [{ concept, path, parts }]` for every marked skill; a warning, `ok` stays true. `oversizedConceptSkills` (what the hook reads) covers declared concepts only, skips a path mismatch, and sorts the one furthest over its limit first.
- `undeclaredSkills`: marked skills no concept declares (`docsOnly` in `check`). No unattended run updates or cleans them.

## Install mode (local install)

| File | Role |
| --- | --- |
| `src/install-mode.ts` | recorded mode (`local` or `shared`) in `<git common dir>/code-graph-install.json` (missing = shared); the `.git/info/exclude` block between `EXCLUDE_BEGIN` and `EXCLUDE_END`; Node builtins only |
| `src/skills/local-install.ts` | `localExcludePatterns` (config, store, output, `*.ast.json`, `*.enriched.json`, each concept skill directory and declared SKILL.md); `refreshLocalExclude` is a no-op when shared |
| `skills/commands.ts` | `skills install-mode [local\|shared]`, `skills local-exclude [--show\|--remove]`; `stampBatch` and `stamp` call `refreshLocalExclude` after a write |

The mode lives in that record, not in `scribe.config.json`. The runner and the hook read the same record, so `ensureStateIgnore` and `snapshotBeforeRun` (scribe-pipeline) follow it without a flag.

## Status views

- `skills status <skill>` (resolved like `stamp`): per-file commit counts (`filesChangedCounts`, one `git log --name-only` pass in `gitWindow`) and unchanged mapped files (`filesUnchanged`, `mappedFiles`). The text view prints covered files as `covered  <file>  (changed with the SKILL.md)` and an `unextracted (working tree vs last extract)` section (cap 10), dropping those paths from `unchanged`. JSON `filesUnchanged` stays raw.
- `skills status --summary` (implies JSON) is the compact form the update flows read: `summarizeStatus` keeps `head`, `list {v, at, commits}` and per concept `id, v, at, commits, files, graph?`. `commits: null` means the window is not countable.
- **Blind stamp warning.** `skills stamp <skill>` runs `blindStampWarning` first: mapped files changed since the previous `last-update` while the skill's text (SKILL.md and `sub-concepts/*.md`) did not, in that window or in the working tree. It warns on stderr (`warning` in JSON), still writes, never refuses, and rides with exit 9. `--reviewed` suppresses it. Skipped for unstamped, glob-less or malformed-sha skills.
- **`selfStampable(projectRoot, concepts)`** (the opposite check): a concept qualifies when it is behind HEAD, every commit touching a mapped file in the window was a covered one (a real update of its SKILL.md or `sub-concepts/*.md`), and the mapped files have no uncommitted change. Undecidable concepts are left out. The update runner stamps qualifying concepts itself, with no `claude -p` session.
- **`behindOnlyBySubject(projectRoot, concepts, prefixes)`** returns concepts whose every counted commit has a subject starting with one of `prefixes`. `conceptsBehindHead` drops those for the runner's own commit prefixes (update, re-extract, cleanup), so the run's own commits do not start the next run. `skills status` still counts them.
- **`globPathspecs(globs)`** turns globs into git `:(glob)` pathspecs. Every git-side match of files to a concept goes through it: `gitWindow`, `conceptWindow`, `mappedFiles`, `selfStampable`, `snapshotBeforeRefresh`.

## Skill resolution

`resolveConceptSkillPath`: the explicit `skill` path (taken as declared, even if missing); else the marked skill whose id or directory name equals the concept key; else `skillsDir/<concept>/SKILL.md`. `tsconfig` is optional.

## Project root

`chooseStartDir` (`skills/state.ts`) picks the project once: `--root <dir>` (empty or not a directory exits 1), then `$CLAUDE_PROJECT_DIR` (a stale or missing value is ignored), then the cwd. Exception: a cwd inside a linked worktree that is another checkout of the same repository (same `git-common-dir`, different top) wins over the env dir (`inOtherLinkedWorktree`). `--root` still comes first.

`resolveProjectRoot(root, env, mode)` walks up to the nearest `scribe.config.json`. Mode `read` (default) uses the env dir only when a config sits at or above it. Mode `create` (`skills stamp`, `agents-set`) uses it even with none, so a first write lands at the project root. The graph commands share this rule through `resolveStartDir` (`config.ts`).

**Trap:** the global `preAction` hook in `cli.ts` chdirs to the chosen start. Code that reads `process.cwd()` at module load runs before that hook and sees the invoking directory, not the project.

## Docs-only concepts

A concept with no tsconfig, or whose globs match no TypeScript file, extracts to zero vertices plus its skill block. Applying it stores the doc row, so the SKILL.md body is searchable. `isDocsOnly` (`scribe/ast-output.ts`) decides this before `extract.ts` loads, so ts-morph is never needed.
