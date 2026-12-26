---
name: write-concept-overview
description: "Writes or updates the human overview page of one concept, docs/concepts/<concept>.md: a small diagram, a worked example and plain explanations. Pass the concept name."
disable-model-invocation: true
---

# Write Concept Overview

One page that lets a developer who has never seen a concept explain it back after five minutes. It is
for people: the concept skill stays the agents' source.

**Keep the two apart.** Never link the page from a `SKILL.md`, never add it to a concept's globs, and
never copy its text into a skill. An agent that loads it pays for a simplified picture.

`cg` below is `node "${CLAUDE_PLUGIN_ROOT}/scripts/code-graph.cjs"`.

## User's intention

$ARGUMENTS

(The concept to write or update. If nothing was passed, run step 1, say which concepts have a page and
which pages are out of date, and ask which one.)

## Workflow

### 1. Find the concept and its page

Read `concepts` in `scribe.config.json`. No file, or no concepts → tell the user to run
`create-concept-skills` and stop. A concept that is not declared there → offer `add-concept`, and stop. A
declared concept with no `SKILL.md` can still have a page: work from its globs.

The page is always `docs/concepts/<concept>.md` beside `scribe.config.json` (`web/gantt` →
`docs/concepts/web/gantt.md`). The path is the convention: add no config key.

| Page | Do |
| --- | --- |
| Missing | Create: steps 2 to 6 |
| Exists, with the frontmatter below | Update: step 1b, then only what it calls for |
| Exists without that frontmatter | A person wrote it. Show what you would change and ask before converting it |

### 1b. Update: see what changed

Take `commit` from the frontmatter and every path in the page's `Where each box lives` table, and run this
from the git root (the paths are relative to it):

```bash
git diff --stat <commit> -- <path> <path> ...
```

It includes uncommitted changes. If git does not know the commit (a squash merge or rebase dropped it),
use the page's own last commit, `git log -1 --format=%H -- docs/concepts/<concept>.md`.

- **No change, and the user asked for nothing specific:** say the page is current and stop.
- **Changed:** read each diff and check every sentence, arrow and example step that depends on it. Edit
  only what is now wrong. People may have corrected this page by hand: never regenerate it whole.
- **Changed, but every claim still holds:** update `commit` and `updated` only, and give the reason in
  your report. Do this only after comparing, never to silence the outdated flag.
- **A listed file is gone:** find where its job went before touching the table. The box may be gone too.

### 2. Understand the concept from the code

The concept skill tells you where to look. It is not evidence: it can be out of date, and repeating its
mistake to people makes the mistake look confirmed.

1. Read the `SKILL.md`, and only the sub-concepts the main story needs.
2. With a graph, `cg query concept <concept>` lists the symbols. With none, use the skill's file map and
   the concept's globs.
3. Read the source behind every box, arrow and example step you plan to write. A box may need a file
   outside the concept's globs (a script, a config reader): follow the story, not the globs.

If the code and the skill disagree, write what the code does and name the disagreement in your report.

### 3. Choose the story before the diagram

Pick **one** ordinary use of the concept and follow it from trigger to result. The boxes are the things
that story passes through.

- **5 to 12 boxes.** A box is an idea ("briefing hook", "plan"), not a file or a function. With more than
  12, merge boxes, or tell the user the concept may really be two.
- **The example must include a failure or a detour,** and how the concept recovers. The success path alone
  does not show why the design is the way it is.
- **Use real names** from the project (a real workflow, route or command). If the scenario is invented,
  say so on the page.

### 4. Write the page

Use this structure. The app reads the parts marked **fixed**, so keep them exactly.

````markdown
---
type: concept-overview
concept: <concept>
commit: <full sha of HEAD when the claims were checked>
updated: <YYYY-MM-DD>
---

# <What the concept does, in plain words>

> For humans. A simplified picture: if this page and the code disagree, the code is right.

## The idea

<Three to five sentences. What problem it solves, and how, with no file names.>

## The picture

```mermaid
flowchart TD
  trigger(["You do something"]) --> first["1 · First box<br/>what it does"]
  first -->|what passes between them| second["2 · Second box<br/>what it does"]
```

<One or two sentences: which part of the picture is the heart of it.>

## An example

<The input, then numbered steps. Each names what happens and what the reader would see.>

## Words to know

| Word | Meaning | Example |
| --- | --- | --- |

## Easy to get wrong

- **<The true statement.>** <Why people assume otherwise, or what happens if they do.>

## Where each box lives

| Box | Start reading at |
| --- | --- |
| 1 · First box | `path/from/repo/root.ts`, `another/file.ts` |

## Observations (<YYYY-MM-DD>)

These are opinions and questions to discuss, not part of the explanation above.

- **<What stands out.>** <The fact behind it, then a question.>
````

**Fixed:**

- The four frontmatter keys.
- One `mermaid` block, under `## The picture`.
- The `## Where each box lives` heading and its two columns. The number links a row to its box, so every
  numbered box has exactly one row.
- Paths in that table: in backticks, complete, relative to the git root. No globs and no shortened
  names. A trailing `/` marks a directory.

What to watch for:

- **Write `1 · Name`, never `1. Name`, in a diagram label.** Mermaid can read `1. ` as a Markdown list and
  show an error in place of the box.
- **Quote every label,** and never use `end` as a node id: it is a Mermaid keyword.
- **Every path in the table is watched for changes.** For a data file that changes daily, list the code
  that reads or writes it, or the page is always out of date.
- **Leave out ticket numbers, history and edge cases.** If the story skips something a reader will meet,
  say so in one line ("Left out: ...").
- **Observations are where simplification ideas go,** each resting on something you counted or read. Drop
  the section when nothing stands out. On an update, recheck every item and remove the settled ones.

Aim for a page read in five minutes. Short sentences, and define a term before using it.

### 5. Check it

1. Reread the page as someone who has never opened the project. Any step that needs outside knowledge
   gets a few more words.
2. Every path in the table exists, and every numbered box has its row.
3. Every arrow and example step traces to code you read. Remove what you could not confirm.
4. If the project has a Mermaid renderer, render the diagram. If not, say in your report that it was not
   rendered. Install nothing for it.

### 6. Record the commit

Set `commit` to `git rev-parse HEAD` and `updated` to today. If a listed file has uncommitted changes, say
so in your report: the page will show as out of date once they are committed, until the next update.

Do not commit the page, and run no `extract`, `apply` or `skills stamp`: neither the graph nor the skill
changed.

## Report

- The page's path, and whether it was created, updated or only re-dated (with the reason).
- What you could not confirm, and whether the diagram was rendered.
- Places where the concept skill disagreed with the code. Offer `update-single-concept-skill` for them.
- Ask for a review by someone who knows the concept. The best test is someone who does **not**: after
  reading, can they explain what happens when the example's failure occurs?
