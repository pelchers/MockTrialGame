---
name: stall-watch
description: Start, stop or check the agent stall watch for this session (wakes the main session when background agents stall; stops by itself on DONE or IMPASSE).
invocable: true
---

# /stall-watch: watch the background agent chain for stalls

Runs the `agent-stall-watch` component (skill `agent-stall-watch`, agent
`agent-stall-watch-agent`). The watcher reads this session's agent transcripts, task output files
and scratchpad, and ends with one line: STALL, COST, DONE or IMPASSE.

`$ARGUMENTS` selects the operation (default `status`):

- `/stall-watch start` starts the watcher as a background task. It prints one line when it ends.
- `/stall-watch stop` stops this session's watcher by its pid.
- `/stall-watch status` prints the status table (`--once`): every agent, its state, what it
  waits on, and what the watcher would say now. It changes nothing.
- `/stall-watch check-now` runs the same check and hands it to `agent-stall-watch-agent`, which
  reads the logs of the runs that stuck agents wait on and gives the next step for each.

## Instructions for Claude

1. Invoke the **`agent-stall-watch`** skill and follow it.
2. The session id is the folder above your scratchpad (`...\<session-id>\scratchpad`). Set
   `W=.claude/skills/agent-stall-watch/scripts/stall-watch.mjs` and run from the repo root.
3. **start:** Bash tool with `run_in_background: true`:
   `node "$W" --session <id> --fresh` for a new long session, or without `--fresh` when you
   restart it after handling a STALL. Never use `nohup`, `&` or `Start-Process` for it. An
   `ALREADY` line means one is running; leave it.
4. **stop:** `node "$W" --session <id> --stop`. It prints `STOPPED` or `NOT-RUNNING`.
5. **status:** `node "$W" --session <id> --once` and show the table.
6. **check-now:** run the status, then hand the table and any STALL or IMPASSE line to
   `agent-stall-watch-agent` and relay its next steps.
7. When the watcher's line arrives: on STALL, wake the agent it names with SendMessage giving the
   run's result, then start the watch again without `--fresh`. On DONE or IMPASSE, do not start it
   again; on IMPASSE tell the user in plain words what is stuck and on whom.
8. Never run `rm` or `rmdir`, and never call `python3`.

$ARGUMENTS
