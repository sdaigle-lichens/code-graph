# Launch failed f001: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md

- Task: 115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md
- Worker: task-115
- Reason: setup
- Written: 2026-12-31T13:24:16.179Z

The launcher refused to start worker "task-115" before its container started; nothing ran. It printed:

could not create the task worktree /Users/samuel-d/Documents/gits/code-graph-task-115 (exit 0); the worker was not started, because its container must not get a writable .git/worktrees

Recovery:
1. fix the cause the message above names
2. clear the unclaimed worker record: node .claude/scripts/maestro-epic.cjs remove-worker task:115 "task-115"
3. relaunch: node .claude/scripts/maestro-worker-runtime.cjs run --name 'task-115' --model 'sonnet' '.claude/maestro-tasks/115-keep-the-terminal-s-herdr-variables-out-of-the-unattended-skills-update.md'
4. acknowledge this entry: node .claude/scripts/maestro-epic.cjs ack task:115 f001
