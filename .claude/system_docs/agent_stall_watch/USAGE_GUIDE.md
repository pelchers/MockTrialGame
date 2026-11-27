# Agent Stall Watch: usage guide

## Quick start

You rarely start it by hand. When the user asks for a long autonomous session, the hook adds a
note to the prompt with the command. Run that command with the Bash tool and
`run_in_background: true`:

```bash
node "<repo>/.claude/skills/agent-stall-watch/scripts/stall-watch.mjs" --session <session-id> --fresh
```

The hook fills in the repo path and the session id.

Then launch the agents. The watch stays silent until it has something to say.

To start it by hand, use `/stall-watch start`, or the same command with your own session id. The
session id is the folder above your scratchpad: `...\Temp\claude\<hash>\<session-id>\scratchpad`.

## Reading the line

```text
STALL interrupted agent=a1b2... "fix agent R": stopped 10 days ago at 2026-11-16 02:04Z when a tool call was turned down or Esc was pressed, and it never resumed. It is not marked finished, so it still shows as running; its last call: Bash "rm -f ...". Check whether another agent finished its work; resume it with SendMessage if not, then leave it out with --ignore a1b2...
STALL open-call agent=a1b2... "fix agent FX": Bash call open 20 min since 06:21Z, over the 15 min limit (a held permission prompt or a hang): "rm -rf ..."
STALL waiting agent=a1b2... "tests agent T": idle 10 min, says "Waiting for task b1234abcd (the full Playwright run)."; the task it waits on ended and it has not woken; task b1234abcd ended (exit 1) at 06:33Z, 8 min ago, output C:\...\tasks\b1234abcd.output
STALL waiting agent=a1b2... "lead": idle 40 min, says "Waiting for FA's report."; nothing active for 35 min (newest: agent-....jsonl at 06:06Z); it names no task id; also waiting: a5c6... "fix agent FA"
COST heavy agent=a1b2... "lead L": its last call sent 705k tokens of context, over the 450k limit, and every later call re-reads all of it. It is waiting, so its next wake pays this again. Hand it off to a fresh agent at its next commit or phase end: it writes a handoff file, stops everything it started, and ends. Reported once for this agent.
DONE no open calls, nothing active for 20 min, no agent waiting (2 agent(s) checked, changed since 00:41Z)
IMPASSE repeat agent=a1b2... "fix agent FX": the same open-call stall was reported at 06:41Z and nothing changed: Bash call still open (20 min). Waking it did not help.
IMPASSE user: 1 agent(s) wait on the user and nothing else is running: agent=a1b2... "money agent M" says "Blocked: this needs the user to choose the deposit rule."
ALREADY a stall watcher (pid 42212) is running for session ..., started 06:41Z, last check 06:41Z
```

## What to do with each

**STALL interrupted.** The agent stopped at a turned-down prompt or an Esc and will never go on by
itself, yet Claude Code still lists it as running. Check whether its work was finished by someone
else (the phase review usually says so). If not, resume it with SendMessage and what is left of its
brief. If it was, send it "your work is done; make no tool calls; reply closed". It answers in one
turn and is then marked finished. Then start the watch again, without `--fresh`.

**STALL waiting.** Read the end of the output file the line names (or the run log the agent
named in the scratchpad). Wake the agent with SendMessage: the run ended, its counts or first
error, and what to do next. Then start the watch again, without `--fresh`.

**STALL open-call.** A Bash or PowerShell call open past 10 minutes is past the harness limit, so
it is a held permission prompt or a hang. SendMessage does not reach an agent while its call is
open. Tell the user which agent and which command wait for approval, or stop that agent and redo
its step another way. Then start the watch again.

**COST heavy.** Nothing is stuck, but the agent is expensive to keep: each call re-reads its
whole context. Send it a SendMessage asking it to hand off at its next commit or phase end. It
should write a handoff file, stop everything it started (servers too), and end. Then start a fresh
agent from the handoff. Start the watch again: the same agent is not reported twice. If many
agents pass the limit, check that `autoCompactWindow` is set in `.claude/settings.json` (CDP uses
400000) and that the session was started after it was set.

**COST keepalive.** An agent is held up by a background loop that only sleeps: it waits on a flag
file nobody writes, on a timer, or on nothing. The user sees the agent as running, and reads it as
stalled. Stop the task with `TaskStop <task id>` (the line names it), and tell the agent never to
start one again. A loop that waits on a real run's log is a real wait and is not reported.

**DONE.** Nothing to do. Do not start it again.

**IMPASSE.** Do not start it again. Tell the user in plain words what is stuck, on whom, and since
when. If they want the rest of the chain watched, start it with `--ignore <agent id>`.

## Commands

| Command | What it does |
|---------|--------------|
| `node "$W" --session <id> --fresh` | Start for a new long session (forgets earlier reports and ignores) |
| `node "$W" --session <id>` | Restart after a STALL, so a repeat becomes an IMPASSE |
| `node "$W" --session <id> --once` | Status table and what it would say now; writes nothing |
| `node "$W" --session <id> --once --json` | The same as JSON |
| `node "$W" --session <id> --stop` | Stop this session's watcher by its pid (`STOPPED` or `NOT-RUNNING`) |
| `node "$W" --session <id> --ignore <agent-id>` | Leave an agent out from now on (kept in the state file) |
| `/stall-watch start\|stop\|status\|check-now` | The same through the command; `check-now` adds the agent's explanation |

`W` is `.claude/skills/agent-stall-watch/scripts/stall-watch.mjs` from the repo root.

## Limits

| Flag | Default | Meaning |
|------|---------|---------|
| `--open-minutes` | 15 | A tool call open this long is an open-call stall |
| `--quiet-minutes` | 30 | An idle waiter with nothing moving this long is a waiting stall |
| `--done-minutes` | 15 | Nothing moving this long, nobody waiting, and the watch up this long: DONE |
| `--grace-minutes` | 5 | After a restart, a stall seen before is only an IMPASSE after this long |
| `--wake-minutes` | 3 | How long a waiter has to wake after its task ends |
| `--window-hours` | 6 | Agents changed in this many hours (or since the watch started) are checked |
| `--heavy-k` | 450 | An agent that will call again with over this many thousand tokens of context: COST (0 turns it off) |
| `--interval-ms` | 60000 | Time between checks |

## Briefs for agents

Two rules in every brief that might start a run and wait on it:

1. The run must be the Bash tool's own `run_in_background` task running the command itself.
   Never `nohup`, `&`, `disown`, `Start-Process` or a launcher that exits at once.
2. When you say you are waiting, name the task id: "Waiting for task bnm5j70bk (...)".

## Troubleshooting

| What you see | Why | What to do |
|--------------|-----|------------|
| `ERROR session ... not found` | Wrong id, or another user profile | Use the folder name above your scratchpad, or `--session latest` |
| `ALREADY` but nothing seems to run | A watcher from earlier in this session is alive | `--once` shows its pid and last check; `--stop` ends it |
| A finished agent shows as `idle, waiting` | Its last words read as a wait ("I'll wait for...") | Wake it or restart with `--ignore <id>`; tell it to end with a plain final report |
| DONE never comes | Something keeps writing: an agent, a test log, or a server log not recognized as one | `--once` prints the newest source under `activity:` |
| The hook says nothing on a long-session prompt | A watcher is alive, the prompt did not match, or node is missing | `--once` for the watcher; the matching words are in ARCHITECTURE.md |

## Tests

```bash
node .claude/skills/agent-stall-watch/scripts/stall-watch.test.mjs --root <scratch folder>
```

25 checks, about 40 seconds. Every run makes new folders under the root and leaves them there.
