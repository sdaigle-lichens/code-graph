# Finishing an earlier incomplete run

For a normal session, never the hook's run. The hook's report ends with "To finish": each unfinished
concept, its staged draft and the commands that finish it. `cg` is the code-graph command as the skill
that sent you here writes it.

- Install a staged draft with `cg refresh-skills --install-staged <concept>`, only when the draft is
  complete, then run the stamp, `extract` and `apply` it names. `--print` shows the paths and commands
  without writing.
- **Exit 9** = the write was refused (the sandbox protects `.claude/skills`) and nothing was written: Read
  the staged file it names and Write its whole content, unchanged, to the target it names (Read the target
  first), then run the same commands. Do not replay the differences with Edit.
- **Exit 1 with `changed since the draft ... was staged`** (also under `--print`) = the SKILL.md moved on
  after the draft: do not Write the staged file over it; carry over by hand only what it still lacks, then
  run the stamp, `extract` and `apply` that message names (do not retry `--install-staged`: it refuses
  again).
- **A `stale-draft check skipped` line** = nothing could be compared: before installing, check yourself
  that the SKILL.md did not move on after the draft.
