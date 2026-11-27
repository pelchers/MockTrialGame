# Agent Stall Watch: component README

System documentation for the agent stall watch: a background checker that wakes the main
session when a long autonomous session's agent chain stalls, and stops by itself when the agents
are done or stuck for good.

## Purpose

In a long autonomous session the main session hands work to background agents, and they hand
work to their own agents. The main session only acts when a notice arrives, so one agent waiting
on something that never sends a notice holds up the whole chain. The watch reads the session's
transcripts, task output files and scratchpad once a minute and ends with one line (STALL, COST, DONE
or IMPASSE), which arrives in the main session as one notice.

## Problem it solves

- 2026-11-26: fix agent FA started a Playwright run through a launcher that exited at once. The
  background task ended at once, so the real run's end produced no notice. FA waited, the lead
  waited on FA, the main session waited on the lead, for 4 hours, until the user noticed.
- Earlier: agents sat for up to 43 hours on a Bash call that a built-in safety check held for the
  user's approval.

## When to use

- The user asks for a long autonomous (or agentic) session. The hook asks the main session to
  start the watch; nobody has to remember.
- A STALL line arrives: wake the agent it names, then restart the watch.
- Someone asks whether the agents are stuck: `/stall-watch status`.

## Architecture

```mermaid
flowchart LR
  U[User prompt] --> H[UserPromptSubmit hook<br/>agent-stall-watch-detect.sh]
  H -->|long autonomous session and no live watcher| M[Main session]
  M -->|Bash run_in_background| W[stall-watch.mjs loop]
  W -->|reads| T[agent transcripts<br/>subagents/agent-id.jsonl]
  W -->|reads| K[task output files<br/>tasks/id.output]
  W -->|reads| S[scratchpad files]
  W <-->|pid, heartbeat, reports| F[state file in scratchpad]
  W -->|one line: STALL, COST, DONE, IMPASSE| M
  M -->|SendMessage with the run's result| A[stuck agent]
  M -->|after a STALL| W
```

## Pieces

| Piece | Path | Role |
|-------|------|------|
| Skill | `.claude/skills/agent-stall-watch/SKILL.md` | How the main session starts, reads and answers the watch |
| Script | `.claude/skills/agent-stall-watch/scripts/stall-watch.mjs` | Watch loop, `--once`, `--stop`, `--hook`; Node built-ins only |
| Tests | `.claude/skills/agent-stall-watch/scripts/stall-watch.test.mjs` | Fake sessions with set change times; watcher and hook cases |
| Hook | `.claude/hooks/scripts/agent-stall-watch-detect.sh` | UserPromptSubmit; registered in `.claude/settings.json` |
| Agent | `.claude/agents/agent-stall-watch-agent/AGENT.md` | Runs `--once` and explains each stall with the next step |
| Command | `.claude/commands/stall-watch.md` | `/stall-watch start\|stop\|status\|check-now` |

## Agent & Skill Locations

| Component | Claude Path | Codex Path |
|-----------|-------------|------------|
| Skill | `.claude/skills/agent-stall-watch/` | `.codex/skills/agent-stall-watch/` |
| Agent | `.claude/agents/agent-stall-watch-agent/AGENT.md` | `.codex/agents/agent-stall-watch-agent/AGENT.md` |
| Command | `.claude/commands/stall-watch.md` | `.codex/commands/stall-watch.md` |
| Hook | `.claude/hooks/scripts/agent-stall-watch-detect.sh` | `.codex/hooks/scripts/agent-stall-watch-detect.sh` |
| Docs | `.claude/system_docs/agent_stall_watch/` | `.codex/system_docs/agent_stall_watch/` |

## Design invariants

- **One line, one notice.** The watcher prints nothing until it ends, then one line that starts
  with the word saying what happened.
- **Starts by itself, stops by itself.** The hook asks for a start on a long autonomous session
  request. DONE and IMPASSE end the watch and the main session does not restart it.
- **Read only, except its state file.** It never writes transcripts or task files and never
  deletes anything.
- **No dependencies.** Node built-ins; no install step, so it works in any synced repo.
- **The hook never blocks.** It gives up in under a second and always exits 0.

## Integration with other systems

- **Background tasks and SendMessage (harness):** the watch relies on the harness's own
  `run_in_background` notice. The skill's brief rules (run the command itself, name the task id)
  make the waits it watches visible.
- **plain-speech-convention:** the IMPASSE report to the user follows it.
- **Dev Server Persistence (CLAUDE.md):** dev-server logs are left out of activity so they do not
  keep the watch alive.

See `USAGE_GUIDE.md` for day-to-day use, `ARCHITECTURE.md` for how it decides, and
`SYSTEM_OVERVIEW.md` for the design decisions.
