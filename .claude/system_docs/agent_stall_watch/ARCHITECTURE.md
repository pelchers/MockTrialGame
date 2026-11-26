# Agent Stall Watch: architecture

## Where it reads

```
~/.claude/projects/<project>/
  <session-id>.jsonl                     main session transcript (change time only, for DONE)
  <session-id>/subagents/
    agent-<id>.jsonl                     one transcript per agent, nested agents included
    agent-<id>.meta.json                 description, spawnDepth
<os temp>/claude/<hash>/<session-id>/
  tasks/<task-id>.output                 background task output; ends "[exited with code N]"
  tasks/a<16 hex>.output                 hard links to agent transcripts (skipped)
  scratchpad/                            run logs agents write; top level and one folder down
  scratchpad/agent-stall-watch.state.json   the only file the watch writes
```

`--session <id>` finds the project folder by looking for `<id>.jsonl` or `<id>/` under each
folder of `~/.claude/projects`, and the temp folder by looking for `<id>/` under each folder of
`<os temp>/claude`. `--session latest` takes the newest transcript of the project named after the
current folder.

## Reading a transcript

Transcripts run to 20 MB and more, so it reads the last 1 MB and grows the read (8 MB, then 64 MB)
only when that holds no assistant line. Parsed results are cached by size and change time. Only
`type: "assistant"` and `type: "user"` lines count; attachments, api-request lines and hook lines
are skipped. Queued notices can be written to the transcript late with their original time, so
the order of lines, not their timestamps, decides what came last.

```mermaid
stateDiagram-v2
  [*] --> working: last line is a user line (tool result or message)
  [*] --> open_call: last assistant message has a tool_use with no tool_result
  [*] --> subagent: the only open call is Agent or Task (a foreground subagent)
  [*] --> idle: last assistant message ended the turn
  open_call --> STALL_open_call: open over --open-minutes
  working --> STALL_open_call: no new line for --open-minutes (no reply)
  idle --> waiting: last words say it waits, or name a running task
  waiting --> STALL_waiting: named task ended over --wake-minutes ago
  waiting --> STALL_waiting: nothing active for --quiet-minutes
  waiting --> waits_on_user: last words say it needs the user
```

A message's content blocks are written as separate lines with the same `message.id`; all lines of
the last assistant message are read together. A last message whose `stop_reason` is `tool_use`
with no tool_use line yet is still being written and counts as working.

## Last words

The text of the agent's last message. When it is over 700 characters, the first 400 and the last
700 are checked.

- **Waiting** (first person or opening a sentence): "Waiting for/on/until", "I'm waiting on",
  "I'll wait", "standing by", "I'll report/continue/check ... when/once/after", "when the run ends
  I'll". Third person ("this check waits on P-21") does not count, since final reports say that
  about checklist items. A negation in the 40 characters before ("nothing is waiting on anyone",
  "I didn't wait for") cancels the match.
- **Waits on the user:** "needs the user", "waiting on/for the user", "blocked on/by the user",
  "requires/pending/until/ask the user", "needs the user's ...", and a `Blocked:` or `**BLOCKED**`
  status. A bare "for the user" does not count.
- **Task ids:** `\bb[a-z0-9]{8}\b`, kept only when `tasks/<id>.output` exists (or the id has a
  digit). An idle agent whose words name a task that is still running counts as waiting.

## Activity

The newest change time across the in-window agent transcripts, the task output files and the
scratchpad files. Files are sorted newest first and the first one that is not a dev-server log
wins. A file is a dev-server log when its first 4 KB matches a server pattern (`"msg":"...listening"`,
`listening on`, `Local: http://`, `ready in 300 ms`, `$ node --watch`, `"queues":[`, HTTP access
lines, `Serving HTTP on`) or its name has `server` in it, and does not match a test-run pattern
(`Running 5 tests using`, `Took the e2e lock`, `vitest`, `RUN v3`, `playwright test`, `3 passed`).

`quiet` (for STALL waiting) uses that activity. `doneQuiet` (for DONE and IMPASSE user) also takes
the main session transcript, so a main session that is still planning or launching agents keeps
the watch alive.

## Deciding

```mermaid
flowchart TD
  E[evaluate every agent] --> S{any stall?}
  S -->|yes, not reported before| ST[print STALL, record key, exit]
  S -->|only ones reported before| G{watch up over --grace-minutes?}
  G -->|no| L[keep watching]
  G -->|yes| IR[print IMPASSE repeat, exit]
  S -->|no| B{any agent working or in a call?}
  B -->|yes| L
  B -->|no| Q{doneQuiet and uptime over --done-minutes?}
  Q -->|no| L
  Q -->|yes| W{waiting agents?}
  W -->|all wait on the user| IU[print IMPASSE user, exit]
  W -->|some wait on other things| L
  W -->|none| D[print DONE, exit]
```

Stall keys: `open:<agent>:<tool_use id>`, `silent:<agent>:<last line time>`,
`wait:<agent>:<last assistant time>`. A woken agent writes new lines, so its key changes; a key
that is still there after the grace time means waking did not help. Among new stalls the order
is open call, waiting on an ended task, no reply, waiting with nothing moving; then the deepest
agent (`spawnDepth`), then the one stuck longest.

## State file

```json
{
  "version": 1, "session": "<id>", "pid": 42212, "startedAt": 0, "heartbeatAt": 0,
  "intervalMs": 60000,
  "reported": { "<key>": { "count": 1, "firstAt": 0, "lastAt": 0, "word": "STALL", "line": "..." } },
  "ignore": ["<agent id prefix>"],
  "last": { "word": "STALL", "line": "...", "at": 0 },
  "lastCheck": { "at": 0, "agents": 8, "busy": 3, "waiting": 0, "why": "3 agent(s) working" }
}
```

A watcher is alive when `process.kill(pid, 0)` succeeds and `heartbeatAt` is within 3 intervals
plus 2 minutes. A start that finds a live watcher prints `ALREADY`. A running watcher that finds
another live pid in the file (it was asleep and a new one started) prints `ALREADY ... took over`
and exits without writing. On its verdict it clears `pid` and writes the report.

## The hook

`agent-stall-watch-detect.sh` runs `node stall-watch.mjs --hook`, which reads the hook JSON from
stdin (`session_id`, `prompt`, `scratchpad_dir`). It stays silent when the prompt is a task
notification or an agent message, when the prompt does not match, or when a watcher for the
session is alive. A match is any of:

- `long` followed within three words by an "autonomous" word (`long autonomous`, `long, fully
  autonomous`)
- `long` followed within two words by `agentic`
- `long` then `running` then `session`, with one wrong letter allowed in each
- an "autonomous" word followed within three words by `session`, `run` or `mode`
- `agentic` next to an "autonomous" word, either order

An "autonomous" word starts with `a`, is 8 to 14 letters, and is within two edits (swapped
neighbours count as one) of `autonomous` or `autonomously`. `anonymous`, `autonomy` and a few
other real words are excluded. The node part exits on its own after 900 ms; measured runs of the
whole hook take 110 to 180 ms.
