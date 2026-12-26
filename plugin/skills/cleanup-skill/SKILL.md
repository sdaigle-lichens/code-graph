---
name: cleanup-skill
description: "Trims a skill to what a session needs: cuts bloat and repetition, splits growing content into sub-concepts/ or references/. Pass the skill's directory. Use after writing or deepening a skill, or when a SKILL.md is long, repetitive or asked to be cleaned up."
---

# Cleanup Skill

A skill's body is prompt context: every agent and subagent that loads it pays for its text again, so
its cost multiplies with subagent runs. So a concept skill is as lean and short as possible without
losing the content or understanding an agent needs. Its only reader is a Claude Code agent: judge it
on token efficiency and agent readability, not human readability. The same goes for any other skill.

## Input

`$ARGUMENTS` is the skill's directory path. If it's missing, ask the caller (or the user) which skill.

**Unattended mode**: the arguments say `unattended`. The directory is a copy of a concept skill that
the code-graph Stop hook found too long; a runner checks your result, installs it and commits it.

- Ask nothing. Edit only files under that directory. Run no code-graph command and commit nothing.
- Steps 1 to 4 apply, as an explainer skill. Read the project's code to check what you cut or reword.
- Keep the frontmatter `name` and the whole `metadata:` block exactly as they are.
- To remove a sub-concept file, write it empty (you cannot delete). Drop its link as well.
- Link every sub-concept file from the `SKILL.md`, and link no file that does not exist.
- The runner refuses a copy that lost more than 70% of its size. Cut what repeats; do not summarise.
- A skill that is long because the concept is big stays long: leave it and say so in the report.

## 1. Which kind of skill this is

Check the `SKILL.md` frontmatter for a `metadata.type` marking it as a project-internal explainer
(e.g. `type: concept-skill`), or an existing `sub-concepts/` directory beside it. If either is
present, it's an **explainer skill** and split content goes to `sub-concepts/*.md`. If neither is, it's a **normal
(published) skill** and split content goes to `references/*.md`.

## 2. Cut bloat and repetition

Read the whole `SKILL.md`, and every file it already links to (`sub-concepts/*.md`,
`references/*.md`, `agents/*.md`) — a repeated idea often lives across files, not just within one.

Remove:

- Two sections saying the same thing in different words. Keep the sharper one.
- A sentence that only restates the frontmatter `description` or an earlier heading.
- A frontmatter `description` past one or two sentences: it loads into every session, so keep what
  the skill covers plus "Use when…" with its trigger words, and move the rest into the body.
- **Concept skills only** (`metadata.type: concept-skill`, or the SKILL.md of a concept in
  `scribe.config.json`, stamped or not): cut the `description` as short as possible while it keeps one
  sentence on what the concept covers and its "Use when..." trigger words. **300 characters** is a hard
  ceiling. Move dropped detail into the body when the body does not already say it; do not delete it.
  Other skills have no character limit.
- Narrative and history.
- What the code, a file name or a plain grep already shows — a file map plus one clause beats a
  paragraph walking through it.
- Illustrative examples that add no rule. Keep an exact command, and keep the example that shows a
  trap.
- A caveat, trap, or step that is speculative rather than something that actually happened or that
  you can point to in the code.

Reword wherever fewer tokens say the same thing. Keep every trap, invariant, and hard-won detail — a
warning said three ways is waste, but a warning said once is the reason the skill exists.

## 3. Split what's outgrowing the top-level file

A section is a candidate to move out when it:

- Describes one coherent sub-part with its own mechanism, files, and traps that the top-level file
  doesn't need in order to make its own case — one line and a link is enough there.
- Or, for a normal skill, covers a specific case, a variant path, or an edge case that most
  invocations of the skill never hit.

**Explainer skill** → extract to `sub-concepts/<name>.md`; replace the section in `SKILL.md` with one
line and a link.

**Normal skill** → extract to `references/<name>.md`; replace the section with a pointer that names
the case it covers ("for `<case>`, see `references/<name>.md`"), not a bare link — the reader of a
published skill doesn't open every reference by default, so the trigger to open it has to be in the
main file.

Never split into a sub-concept or reference only to shorten the file. Splitting a section that isn't
a genuine sub-part or edge case — or whose extracted file would be thinner than the link replacing
it — costs the agent two loads for content that fit in one. Inline it instead.

## 4. Re-read what's left

Read the trimmed `SKILL.md` as the agent that will load it cold would: does it still open with what
this is and when it applies? Does every remaining section earn its place? A section that now reads
thin is the point of this pass; a section that now reads incomplete means you cut something that
should have stayed — put it back.

## 5. Record the size (concept skills, not in unattended mode)

For a skill marked `type: concept-skill`, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs" skills cleaned <skill>
```

It writes the size after this cleanup into the skill's `metadata:`, so the Stop hook knows when the
skill has grown enough to need another one. Version and last-update stay as they are. Exit 9 means the
file could not be written: set the printed lines by hand.

## Report

What shrank, what moved to `sub-concepts/` or `references/` and why, and anything you deliberately
left alone because splitting it would have cost more than it saved.
