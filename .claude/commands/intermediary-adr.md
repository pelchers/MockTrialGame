---
name: intermediary-adr
description: Open, check, count or list intermediary ADR sessions, the on-demand sessions placed after a review round that sort every open action by kind and then do the agent's own items.
invocable: true
---

# /intermediary-adr

Runs the `intermediary-adr-session` skill. `$ARGUMENTS` picks the operation:

- `/intermediary-adr new <round> "<request>"`: run the status pass and open
  `INTERMEDIARY_AFTER_<round>` (round `v16`, `S15`, `AUDIT`, `READINESS`). Hand the pass to the
  `intermediary-adr-agent`, then plan the phases.
- `/intermediary-adr check <slug>`: check the session against the standard and the board.
- `/intermediary-adr status <slug>`: what is left, by kind, and the agent's open items.
- `/intermediary-adr list`: every intermediary session and where it sits.

## Instructions for Claude

1. Invoke the `intermediary-adr-session` skill and follow it.
2. The script is `python -B scripts/adr-intermediary/intermediary.py` with `new`, `check`,
   `status` and `list`. Show its output as it is.
3. `new` writes files and the `.adr/README.md` row; `check`, `status` and `list` only read.
4. A session is opened on request only. Never open one on your own.
