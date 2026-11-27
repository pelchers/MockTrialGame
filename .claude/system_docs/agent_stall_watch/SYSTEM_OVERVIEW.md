# Agent Stall Watch: system overview

The full reference for why the watch works the way it does. Read this before changing a rule.

## Requirement

The user, 2026-11-26: "the check you run should start automatically on long autonomous run
session request then stop once the agents are done or reach an impasse so that the checker
doesnt keep going unnecessarily. make it a full component using component creation convention
please."

So: it starts by itself (the hook), it reports a stall so the main session can wake the stuck
agent, and it stops by itself (DONE, IMPASSE).

## Decisions

| Decision | Why |
|----------|-----|
| One node script, no dependencies | Works in every synced repo with no install; Node is on PATH on every machine here. |
| One line on exit, run with `run_in_background` | The harness turns a background task's end into one notice; that is the only way to wake an idle main session. |
| Open-call limit 15 min | The Bash tool's foreground limit is 10 min, so a call open past 15 is a held prompt or a hang, never a slow command. |
| Agent and Task calls are not open calls | A foreground subagent call stays open for as long as the subagent works; the subagent's own transcript is checked instead. |
| Waiting words must be first person or open a sentence | The first live run flagged two finished agents whose reports said "this check waits on P-21". |
| A named task that ended plus 3 min = stall | Notices normally wake an idle agent within seconds; 3 minutes leaves room without waiting long. |
| Quiet 30 min = stall even with no task id | FA's 4-hour wait named no task. With the server rule below, that case reports 30 minutes after the run's log stopped. |
| Dev-server logs do not count as activity | The API and worker log a health check every two minutes all day. Counting them would block DONE and the quiet rule forever. A server is recognized from the first 4 KB of its log. |
| The main session transcript counts for DONE only | A main session still planning or launching agents should keep the watch alive; a main session chatting with the user about other things should not hide a stuck agent. |
| DONE also needs the watch up for 15 min | A watch started just before the agents are launched must not end at once. |
| Stall key = agent + open call id, or agent + time of its last words | A woken agent writes new lines and gets a new key. The same key after a restart means waking did not help: IMPASSE. |
| 5 min grace before a repeat is an IMPASSE | The woken agent needs a moment to start its turn before the watch looks again. |
| `--fresh` on the hook's command, not on restarts | A new long session should not inherit old reports; a restart after a STALL must remember them. |
| Alive = pid answers and heartbeat is recent | Windows reuses pids; a pid alone could make a dead watcher look alive and silence the hook. |
| Hook prints plain text on stdout | Claude Code adds a UserPromptSubmit hook's stdout to the model's context on exit 0; exit 0 always, so a failure never blocks a prompt. |
| Hook ignores task notifications | Background agents reporting back can also fire UserPromptSubmit; their text is not a user request. |

## Changes from the brief

- **Activity leaves out dev-server logs.** The brief counted every task output and scratchpad
  file. On this machine the dev API and worker write logs all day, so DONE would never have come.
- **A no-reply stall.** An agent whose last line is a tool result with nothing after it for 15
  minutes is also reported as `STALL open-call` (a hung model call or a stopped agent).
- **Interrupted agents, at any age (2026-11-26).** The 6-hour window hid f3's fix agent R for 10
  days: it was interrupted at a turned-down `rm` prompt on Nov 16, never resumed, and still showed
  as running because its meta file was never marked finished. The watch now also checks any older
  agent whose meta lacks `"finished": true`, and a last line `[Request interrupted by user ...]` is
  reported at once as `STALL interrupted`, with the agent's last call.
- **A cost check (2026-11-27).** The user asked whether agents left alive in the footer burn
  tokens. Measured: an idle agent makes no calls, but each wake re-reads its whole context, and on
  Opus 5.5 agents grew to 570k to 967k before compacting. The watch now prints each agent's context
  size and reports `COST heavy` once per agent when one that will call again passes 450k. It never
  escalates to IMPASSE. CDP also sets `autoCompactWindow` to 400000, which a replay of 8,827 real
  calls put at about 43% less usage. A 1-hour subagent cache was measured at only 3% and left off.
- **A lead whose agents all finished (2026-11-27).** After keep-alives were banned, the phase 8
  lead started background agents and ended its turn with nothing of its own running. Its agents'
  results went to the main session, not to the lead, so it never woke: it sat "waiting on FX8C2,
  FX8A2, FX8A3 and P8V4" for up to 74 minutes after they finished. The watch caught it only through
  the 30-minute quiet rule, because other agents were busy. Now an idle agent whose last words name
  agents (by the first word of their descriptions) is reported at once when every one of them has
  finished. Foreground Agent calls don't help: from a background agent, Claude Code still starts
  them in the background. So a lead keeps its turn open with bounded foreground waits (at most 9
  minutes per call) that watch its agents' reports, and returns when one finishes.
- **Keep-alive loops (2026-11-27).** The user still saw a general-purpose agent in the terminal
  after the cost fixes. Claude Code listed the phase 7 lead as completed, but it owned a background
  task `until [ -f flag ] || [ $SECONDS -ge $end ]; do sleep 60; done` started at 08:13Z "while
  phase 7 agents run". Nothing wrote the flag, so the task held the lead in the terminal for hours.
  The watch now reads each agent's whole transcript (once, then only what was added) for
  background runs, and reports `COST keepalive` for a still-running loop that tests only flag
  files, a timer or nothing. Checked on the real 3.9 MB lead transcript (it names that task) and on
  all 700 background commands agents ran that day (it flags only that one).
- **A run named by one agent but owned by another (2026-11-27).** A lead wrote "P7E3 is waiting
  on its e2e run (task b...)" and also named its own keep-alive task, so it read as waiting. When
  P7E3's run ended, the watch flagged the lead, though P7E3 was already working on the result. A
  `STALL waiting` for an ended run is now skipped when another agent started that run (its
  transcript holds "Command running in background with ID: <id>") and is working again or wrote
  after the run ended.
- **"Blocked" is read as a status only** (`Blocked:`, `**BLOCKED**`, `blocked on ...`), because the
  app's own words include "blocked moves stay blocked".
- **`--fresh`, `--ignore`, `--grace-minutes`, `--wake-minutes`, `--done-minutes`,
  `--window-hours`, `--max-loops` and `--json`** were added for the cases above and the tests.

## Facts it depends on

- Transcript lines: `type` `assistant` or `user`; assistant `message.content` holds `text` and
  `tool_use {id, name, input}` blocks, `message.stop_reason` is `end_turn` or `tool_use`; user lines
  hold `tool_result {tool_use_id}`. Each content block is its own line, sharing `message.id`.
- Agent meta: `agent-<id>.meta.json` with `description` and `spawnDepth`. Its `finished` flag is
  not used: agents that end a turn are marked finished and are still woken later by messages.
- Task output ends with `[exited with code N]` or `[killed]` when the task is over.
- Hook stdin has `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `hook_event_name` and,
  for UserPromptSubmit, `prompt` (Claude Code hooks docs, checked 2026-11-26).

## Known limits

- An agent whose last words mention waiting in passing ("while I was waiting for the run I...")
  can read as waiting; the cost is one STALL and a wake that the agent answers with a final word.
- An agent the main session stopped on purpose can show as a stall until it is `--ignore`d.
- It reads only this session. Agents of another session or another repo are not seen.

## Not synced

The state file and test fixtures live in each session's scratchpad and never leave it.
