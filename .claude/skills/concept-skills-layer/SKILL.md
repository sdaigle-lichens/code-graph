---
name: concept-skills-layer
description: How the code-graph skills command group (layer 1) stamps versioned concept-skill markers, tracks git freshness, and resolves a concept's SKILL.md. Read before changing packages/code-graph/src/skills.
metadata:
  type: concept-skill
  version: "1.8"
  last-update: 80fac0caa46dbcb99ba5c9d9c168a5f533930d2f
---

# Concept skills layer

Layer 1 of code-graph is the `code-graph skills` command group. It needs no graph, no TypeScript
and no node_modules: it works from SKILL.md frontmatter, `scribe.config.json` and git alone.

## Markers

A concept skill is an ordinary `.claude/skills/<id>/SKILL.md` whose `metadata:` map carries
`type: concept-skill`, a `major.minor` version and the `last-update` commit sha. Stamping rewrites
those lines in place and preserves the file's own line endings. When the write is blocked (EROFS/EPERM/EACCES) `skills stamp`
exits 9 and prints the lines to set by hand (`planStamp`, `isWriteBlocked`); `--print` does that on demand.

`skills stamp a b c` (`stampBatch` in `skills/commands.ts`) plans every target first
(`planSkillStamp`; any failure exits 1 with nothing written), then writes each in turn. A blocked write
does not stop the rest: all blocked skills' lines come back together (text: one header; `--json`:
`{ stamped, blocked, failed }`). Exit 9 when any was blocked, 1 on another write error, 0 with `--print`.
One target keeps the single-skill output shape.

**Refusal (exit 16, `EXIT_STAMP_NO_COMMIT`).** `stampCommit` (`skills/commands.ts`) resolves the commit before anything
is planned, in every stamp form (one, several, repo-level, `--print`). No `--sha` and HEAD unreadable (no commit yet, or
outside git) exits 16; so does a `--sha` that `isCommitSha` rejects (`SHA_RE` hex only, `git cat-file -e <sha>^{commit}`).
Abbreviated hex is accepted; `HEAD~1` and other refs are refused. Nothing is written. The check runs first, so exit 16 wins
over other stamp errors (e.g. a missing `--bump`). Non-git projects cannot stamp.

## Freshness

`skills status` counts commits and changed files since a skill's `last-update` over the concept's
globs. Its git calls go through `gitRead` (`src/git-run.ts`): the environment without `GIT_DIR`, `GIT_WORK_TREE` and
`GIT_INDEX_FILE` (a git hook cannot redirect the report to another repository), and a 10 s timeout (`GIT_READ_TIMEOUT_MS`); a
timeout or missing git reads as no output. An unknown or malformed sha reports unknown freshness instead of failing. When a graph
store exists the report also carries per-concept graph freshness: changed and stale vertex counts
and whether the concept was extracted and enriched. `changed` compares `<concept>.ast.json` with the
store, so it reflects source edits only after `extract`; same for `drift --json`. A store written by a newer
code-graph exits 3 here (`assertStoreNotNewer`), the one store error it does not swallow. Source edits nobody
has extracted are counted separately as `unextracted {changed,new,removed}` **files**
(`concepts[].unextracted` in `skills status`, `unextracted` in `drift --json`; text `unextracted: N
changed, N new, N removed file(s)`): `scribe/unextracted.ts` rescans the globs and diffs against
`.ast.json` `meta.files`. Null for an ast.json without `meta.files` (written before 0.3.17). It must
stay layer-1 safe (fs/crypto/minimatch only; `skills/unextracted-imports.test.ts` guards it). A malformed or
unknown sha sets `unknownFreshness` (reasons `malformed-sha`, `unknown-commit`).

**Bad stamps (`skills check`).** `checkConceptSkills` lists `badStamps: [{ concept, path, reason }]` for each marked skill
(a docs-only skill by id) and for the repo-level record (`concept: null`, `path` the file holding it). `reason` is
`empty` (blank `last-update`) or `unresolvable` (malformed, or unknown to git), from `stampProblem` (`skills/report.ts`).
Any entry makes `ok` false (`--strict` exits 1). Text: `bad-stamp <concept|(repo-level)>: <path>: ...`. Nothing is listed
outside git, and in a repo with no commits every stamp is bad.

**Long descriptions (`skills check`).** `checkConceptSkills` also lists `longDescriptions: [{ concept, path, length }]` for each
frontmatter `description` over `MAX_DESCRIPTION_LENGTH` (300) characters (code points, not UTF-16 units; exactly 300 passes).
Measured: every marked skill (under its concept key, a docs-only skill under its id) and each concept's declared SKILL.md with no
marker (the `unmarked` list, one entry per concept declaring it). An unmarked skill no concept declares is not measured. A warning
only: it never makes `ok` false, so `--strict` still passes. Text: `long-description <concept>: <path>: ...`.
Read it with `frontmatterDescription` (`skills/frontmatter.ts`: block scalars, wrapped values, quotes, escapes, trailing
comments), never `parseFrontmatter`, which reads one line and would under-measure a block or wrapped value.

`conceptsBehindHead` (`scribe/update-run.ts`) counts a marked skill whose `last-update` is empty or `unknownFreshness` as
behind, but only where HEAD resolves: outside git, with an unborn HEAD, or with no marked skill it starts nothing.

**The count (task 095, 0.3.63).** `conceptWindow(projectRoot, sha, globs, skillPath)` (`skills/report.ts`) splits the commits
in `<sha>..HEAD` that touched the globs into counted and covered. A commit is covered when its own SKILL.md change is a real
update (`isRealUpdate`: the SKILL.md blobs differ after `stripMarkerLines`, which drops the `metadata.version` and
`metadata.last-update` lines; a delete is never real, an add may be a pure move). Covered commits are left out of `commits`,
`files` and `filesChangedCounts`; `gitWindow` wraps `conceptWindow`, and `filesCovered` lists the changed files touched only by
covered commits. Merge commits: `mergeOwnFiles` (`git show --cc`) skips a merge with no change of its own under the globs;
`mergeUpdatedSkill` decides whether it is covered. A local install (`trackedByGit` false) counts every commit. Every consumer
(`skills status`, the hook's trigger, `conceptsBehindHead`) reads this one count.

Untracked SKILL.md (local install, task 092): `conceptSkillsStatus` sets `skillUntracked: true` on a concept row (and on a
repo-level skill) when `trackedByGit` (`skills/report.ts`, `git ls-files --error-unmatch`) says git does not track the SKILL.md.
The commit window over the globs is unaffected. The blind-stamp check and the stamp-without-session check need the SKILL.md's
own history, so they are skipped; the text view prints `UNTRACKED_NOTE` (`skills/commands.ts`) under the row, and `skills stamp`
prints the same note on stderr unless `--reviewed`. Never read that row as stale or fresh.

## Install mode (local install, task 092)

| File | Role |
| --- | --- |
| `src/install-mode.ts` | the recorded mode (`local` or `shared`) in `<git common dir>/code-graph-install.json` (`readInstallMode`, `writeInstallMode`, missing = shared); the `.git/info/exclude` block between `EXCLUDE_BEGIN` and `EXCLUDE_END` (`addExcludePatterns`, `readExcludeBlock`, `removeExcludeBlock`, `anchorPrefix`); Node builtins only |
| `src/skills/local-install.ts` | `localExcludePatterns` (config, store and output state, `*.ast.json`, `*.enriched.json`, every concept skill directory and declared SKILL.md) and `refreshLocalExclude` (idempotent; no-op when shared) |
| `skills/commands.ts` | `skills install-mode [local\|shared]` and `skills local-exclude [--show\|--remove]`; `stampBatch` and `stamp` call `refreshLocalExclude` after a write |

A local install is recorded there, not in `scribe.config.json`. The runner and the hook read the same record, so
`ensureStateIgnore` and `snapshotBeforeRun` (scribe-pipeline) follow it without a flag.

`skills status <skill>` (resolved like `stamp`) shows one concept with per-file commit counts
(`filesChangedCounts`, from one `git log --name-only` pass in `gitWindow`) and the unchanged mapped files
(`filesUnchanged`, `mappedFiles`). `filesChangedCounts` counts only counted commits; the text view prints each file only covered commits touched as `covered  <file>  (changed with the SKILL.md)`. Those lists are git state since the stamp; the text view adds an
`unextracted (working tree vs last extract)` section from `unextracted.files` (changed/new/removed, cap 10) and
drops those paths from the `unchanged` list (JSON `filesUnchanged` stays raw). `skills stamp <skill>` runs `blindStampWarning` first: mapped files changed
since the previous `last-update`, SKILL.md unchanged in that window and in the working tree. It warns on stderr
(`warning` in the JSON), still writes, never refuses, and rides along with exit 9; `--reviewed` suppresses it.
Skipped for unstamped, glob-less or unknown/malformed-sha skills.

`selfStampable(projectRoot, concepts)` (`skills/report.ts`) is the update runner's pre-check, the opposite of
`blindStampWarning`: a concept qualifies when it is behind HEAD, every commit since its `last-update` that touched
a mapped file made a real update of its SKILL.md (beyond the stamp lines), and the mapped files have no uncommitted change.
`selfStampable` only checks the concepts it is given; `runUpdate` passes the named concepts, else those behind HEAD. Because
covered commits are not counted, a concept with no counted commit is not behind (`commits: 0`). `runUpdate` stamps those
itself (no `claude -p` session) and reports them under "Stamped without a session"; anything undecidable is left out.

`behindOnlyBySubject(projectRoot, concepts, prefixes: string[])` (`skills/report.ts`) returns the concepts whose every counted commit since `last-update` has a subject starting with one of `prefixes`. `conceptsBehindHead` (`scribe/update-run.ts`) drops those for the runner's `[COMMIT_SUBJECT, REFRESH_SUBJECT]` prefixes (the run's commit and the hook's `.ast.json` commit), so neither starts the next run. `skills status` still counts those commits.

`globPathspecs(globs)` (`skills/report.ts`) turns a concept's globs into git `:(glob)` pathspecs. It is the one way a
changed file is matched to a concept through git: `gitWindow` (and `conceptWindow`, so `behindOnlyBySubject`), `mappedFiles`,
`selfStampable` and `snapshotBeforeRefresh` (`scribe/update-commit.ts`) all use it.

`skills status --summary` (implies JSON) is the compact form the update flows read: `summarizeStatus`
in `skills/report.ts` keeps only `head`, `list {v, at, commits}` and per concept `id, v, at, commits,
files, graph? {vertices, enriched, changed, stale}`; `commits: null` = window not countable.

## Skill resolution

A concept's SKILL.md is its explicit `skill` path (taken as declared, even if missing), else the
marked skill whose id or directory name equals the concept key, else `skillsDir/<concept>/SKILL.md`
(`resolveConceptSkillPath`). `tsconfig` is optional.

## Project root

Every command acts on one project, chosen once by `chooseStartDir` (`skills/state.ts`): global
`--root <dir>` (empty or not a directory exits 1), then `$CLAUDE_PROJECT_DIR` (a stale or missing value
is ignored), then the cwd. Exception (task 088, 0.3.56): a cwd inside a linked git worktree that is a different checkout of the
same repository as the env dir wins over the env dir (`inOtherLinkedWorktree`: same `git-common-dir`, different top; a worker's env
is the main checkout). `--root` still comes first. Graph and skills commands share this through `chooseStartDir`.
`resolveProjectRoot(root, env, mode)` walks up from there to the nearest
`scribe.config.json`. Mode `read` (default) uses the env dir only when a config sits at or above it;
mode `create` (`skills stamp`, `agents-set`, which may write the first config) uses it even with none,
so a first write lands at the project root. The graph commands share the rule through `resolveStartDir`
(`config.ts`). The global `preAction` hook in `cli.ts` chdirs to the chosen start, so relative path
arguments resolve against the project root. Trap: code that reads `process.cwd()` before that hook runs
(module load) sees the invoking directory, not the project.

## Docs-only concepts

A concept with no tsconfig, or whose globs name no TypeScript files, extracts to zero vertices
plus its skill block. Applying it stores the doc row so the SKILL.md body is searchable. Detection is `isDocsOnly` in
`scribe/ast-output.ts`, checked before `extract.ts` loads so ts-morph is never needed.
