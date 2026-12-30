---
name: update-single-concept-skill
description: "Researches and deepens one concept skill. Use when it is thin, an agent reports a gap in it, or the user asks to improve or flesh out a specific concept skill."
---

# Update Single Concept Skill

The deep, narrow pass. `create-concept-skills` writes skeletons and `update-concept-skills` keeps
them true; this is where one concept skill becomes useful.

It is not a licence to read everything. The measure of a good concept skill is how quickly an agent
that loads it can start working and how many traps it walks the agent around — the notes a colleague
would give in five minutes before you touched the code.

Every command is `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" …` (written `cg`). Run `stamp`,
`extract`, `apply` alone in their own Bash call.

## User's intention

$ARGUMENTS

(The concept skill to work on, or a gap report naming it. If nothing was passed, run step 1 and ask
which one.)

## In a linked git worktree

When `git rev-parse --git-dir` and `git rev-parse --git-common-dir` differ, the main checkout stamps after
the merge. This overrides the steps below:

- Fix only skill and sub-concept text that the task made wrong or that a reported gap names: no broad
  research pass, and no review driven by the behind-HEAD status (the main checkout would repeat it).
- Skip `skills stamp`, `extract` and `apply` (steps 7 and 8). `stamp` writes nothing over an existing stamp
  here; `--in-worktree` stamps anyway, only when the user says they work only in worktrees. Read the graph
  only where it is already built; otherwise read the source.
- Exception: a skill created on this branch gets its initial stamp (`--bump initial`).
- Exception: an `enrich only:` gap runs `extract` and `apply`, because it needs a graph, only when
  `git check-ignore -q scribe-output/<concept>.enriched.json` exits 1 (not ignored). Where it is ignored the
  result would vanish with the worktree: enrich nothing and report the gap as not done, to be enriched on
  the main checkout.

## Workflow

### 1. Find it, and read how mature it is

```bash
cg skills list
```

Empty output, `No concept skills found.` or a blocked command is **NO LIST** → tell the user to run
`create-concept-skills`.

| Version | What it means | This pass |
| --- | --- | --- |
| `1.0` | A skeleton. Never researched. | Broad. Establish the mechanism, file map, relationships, first real traps. |
| `1.x` | Reconciled against diffs, never deepened. | Same — a minor bump is not a deep pass. |
| `2.0`+ | Already been through here. | Targeted. Find what is now wrong or missing; do not rewrite what is right. |

On a `2.0`+ skill read the existing file first and treat it as mostly correct: rewriting loses the
traps someone paid for in a debugging session. If a gap report named the skill, the `missing` text is
your starting question.

**An "enrich only" gap skips the deepening.** When every gap passed for this skill has a `missing`
that starts with `enrich only:` (search hits an agent used that had no purpose), the skill text is
not in question: go straight to step 8's **Only a reported gap to close** branch with the named
vertices. No research pass, no SKILL.md or sub-concept edit, no cleanup, no `skills stamp` (the text
did not change, so no major bump) and no `extract`. With no graph there is nothing to enrich: stop. A
graph that is only not built here (no `.ast.json`: a fresh clone or worktree) is built first with
`cg extract <concept>` then `cg apply <concept>` (in a linked worktree, under the rule above).
A mix of "enrich only" and ordinary gaps runs the full pass; the named vertices join step 8's
enrichment.

### 2. Understand the concept, and its neighbours

**With a graph** (the concept is built: `cg status` shows rows, `cg query concept <name>` exits 0):

```bash
cg query concept <name>            # every vertex with purpose, tags, edges — the concept's real shape
cg query impact <symbol> --direction in    # who depends on a load-bearing symbol
cg query cross <name> <neighbour>  # how two concepts really touch
cg search "<what the gap asked>"   # BM25 + expansion across concepts
```

Use the pointers (`@filepath:line`) as your `Read` targets; the graph says *where* and *why*, you
still read the source. Exit 6 (no results) or a concept the graph does not know: fall back to reading.
The graph reflects the last `apply` — verify a stale-looking pointer against the file. Check
`cg skills status --json` for this concept's `unextracted` (`changed`/`new`/`removed` files under its
globs since the last `extract`): when non-zero the graph is behind the source, so run
`cg extract <concept>` then `cg apply <concept>` before trusting the pointers (step 8 runs them again
after the SKILL.md edit).

**Without a graph** (no tsconfig, or never extracted): read the concept's own code through the file
map the skill carries and its globs in `scribe.config.json`, bounded by that map.

Either way, read enough of the **other** concept skills to place this one — what it assumes of them
and they of it. Delegate breadth to subagents; keep the synthesis. Worth writing down: a decision
that looks arbitrary until you know what it prevents, and a failure mode that does not announce
itself. Git history and comments are where those live.

### 3. Deepen the `SKILL.md`

The frontmatter `description` is as short as possible while it keeps one sentence on what the concept
covers and its "Use when..." trigger words (main modules, user-facing feature), never over **300
characters**. Write it so, and rewrite one that is over 300 (keep the trigger words). Move dropped detail into the body when the body
does not already say it; do not delete it.

- **What this is, and where it lives.** One paragraph, then a file/directory map.
- **How it works.** Mechanism and invariants — the reasoning needed *before* changing anything.
- **Its relationships.** Other concept skills it touches, by name.
- **Things that bite.** The traps; the section that earns the skill its context cost.
- **Sub-concepts.** One line each, linking `sub-concepts/*.md`.

Cut as much as you add; `cleanup-skill` (step 6) holds the rule for how lean.

### 4. Deepen the sub-concepts

Each `sub-concepts/*.md`: the mechanism, its files, its own traps. Add a sub-concept file only for a
part the concept genuinely has.

### 5. Write `agents/` notes — only where they earn their place

```bash
cg skills agents
```

Write `agents/<agent>.md` **only** for agents in that list, **only** where an agent needs something
the shared file shouldn't carry (how the backend agent implements against this concept, how test
tests it, what the reviewer looks for). An empty list means no agent notes. Reference each note from
the `SKILL.md`.

### 6. Clean it up

Run the `cleanup-skill` skill on this concept skill's directory, before stamping, so the recorded
version reflects the file a session will load.

### 7. Stamp it — a major bump

```bash
cg skills stamp <concept-id> --bump major
```

Run `cg skills status <concept-id>` before deciding edit-or-stamp and show the file list. A stamp-only
means reading the SKILL.md sections covering those files and a one-line reason in your report; a blind
stamp (changed files, SKILL.md untouched) prints a warning. Pass `--reviewed` only after that comparison,
never by default.

Alone in its own Bash call. On exit 9 (sandbox blocked the write) the output says `set exactly these
lines in its metadata block:` (unmarked skill: `replace the metadata block (or add it to the
frontmatter) with exactly:`) and the lines; apply them with Edit, then re-run `cg skills status`. If that Edit is
refused too (for example auto mode in a worker session), do not retry it or find another route: put the printed lines
in your report as "stamp left for the lander", and leave step 8 until the stamp is written. The repo-level record is **not** touched: the list did not change, only
one skill's depth.

### 8. Refresh the graph (skip with no tsconfig / no graph)

```bash
cg extract <concept>
cg apply <concept>
```

The new SKILL.md body is ingested as the concept's doc vertex. Then enrich:

- **Skill deepened (this pass rewrote the SKILL.md):** a deepened skill's tags and invariants are
  what enrichment reads, and a concept enriched against the skeleton is the stale one, so offer the
  `scribe` skill's **whole-concept** enrichment (the vertices already enriched plus the core, not
  every vertex; never-enriched non-core vertices stay lazy), then `cg enrich merge` and `cg apply`.
  `--all` is only for a full pass the user explicitly asks for. From a subagent there is no Agent
  tool: enrich **up to 20** of them inline (changed and stale first, then vertices the SKILL.md
  names, then hubs, then the rest) and report the remainder under "left to enrich". When this
  pass's SKILL.md edit grew the core, the report says "core grew from N to M with this run's skill
  edit" (`core.size` before and after).
- **Only a reported gap to close** (no SKILL.md revision needed for the graph; an "enrich only" gap
  lands here directly from step 1): enrich just the vertices the gap names (an "enrich only" gap
  lists them as `<name> (<filepath>)`; pass the names, or a `_key` from `cg query vertex
  <filepath>:<name>` when a name is ambiguous). Decide with `cg enrich targets <concept> --summary --json`, which adds
  whatever else is changed, stale, core or touched since the last apply, with `core.size`,
  `core.leftOut`, `core.thin` and `core.message`; each batch reads full details for its own targets
  only with `cg enrich targets <concept> --json --vertex <key>...`. In the main session, fan the
  targets out in small batches to **Haiku** subagents. In a subagent (no Agent tool): enrich up to
  20 yourself in the same partial format, gap-named vertices first, then the order above, and
  report the rest as a "left to enrich" list (names, filepaths, reasons; they stay targets on the
  next run). Then `cg enrich merge <concept> <partial>` each, spot-check a few against the code
  (re-ask or drop bad ones), then `cg apply <concept>`. The scribe skill's "Incremental path" has
  the detail. A thin core is what this skill exists to fix: this pass is the deepening, so the
  rewritten SKILL.md names more and the whole-concept enrichment above covers the grown core.

In a repo with no tsconfig, stop at the stamp.

## Report

The concept skill, old and new version, and what changed: sections deepened, sub-concept files
added or removed, agent notes written (and the agents deliberately given none). If something belongs
in `docs/` rather than here — a diagram, schema, onboarding walkthrough — say so and offer to move
it; the `scribe` skill carries that rule.
