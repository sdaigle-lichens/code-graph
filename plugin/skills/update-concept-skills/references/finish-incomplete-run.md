# Finishing an earlier incomplete run

For a normal session, never the hook's run. The hook's report ends with "To finish": each unfinished
concept, its staged draft and the commands that finish it. `cg` is the code-graph command as the skill
that sent you here writes it.

- Install a staged draft with `cg refresh-skills --install-staged <concept>`, only when the draft is
  complete, then run the stamp, `extract` and `apply` it names. `--print` shows the paths and commands
  without writing. It installs the whole staged set (SKILL.md and `sub-concepts/*.md`, or sub-concepts
  alone), all of it or none.
- **Exit 9** = the write was refused (the sandbox protects `.claude/skills`) and nothing was written: for
  each staged file it names, Read it and Write its whole content, unchanged, to the target named after it
  (Read the target first), then run the same commands. Do not replay the differences with Edit.
- **Exit 1 with `changed since the draft ... was staged`** (also under `--print`) = that file moved on
  after the draft: do not Write the staged file over it; carry over by hand only what it still lacks, then
  run the stamp, `extract` and `apply` that message names (do not retry `--install-staged`: it refuses
  again).
- **Exit 1 with `the staged set was refused`** = it adds a broken sub-concept link or a file nothing links
  to: fix the staged files, then run `--install-staged` again.
- **A `stale-draft check skipped` line** = nothing could be compared: before installing, check yourself
  that the targets did not move on after the draft.
