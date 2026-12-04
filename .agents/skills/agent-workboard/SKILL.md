---
name: agent-workboard
description: Open the local Agent Workboard from Codex, inspect card evidence, refresh ingestion, and claim or release assigned work.
---

Resolve the active worktree with `git rev-parse --show-toplevel`. From that directory run `python -B scripts/agent-workboard/board.py` with an action. With no requested action, run `start` and return the printed URL. Use `status` for readiness and card counts, `url` for an existing endpoint, `ingest` to refresh, and `card CARD` for evidence.

Use the current owner from the startup context for `claim CARD --owner codex:SESSION_ID` and `release CARD --owner codex:SESSION_ID`. Pass IDs as individual arguments. Ask for the owner if the current session identity is unavailable. On conflict, leave the existing claim in place and choose independent work within the assignment.

Save a progress note with `checkpoint CARD --owner codex:SESSION_ID --note "What finished and what remains"`. Given multiple user-approved independent cards, use `next CARD1,CARD2 --owner codex:SESSION_ID` to try them in order and claim an available assignment immediately. Continue with the returned card. An empty result means the listed assignments are unavailable.

Use the exact instruction returned by a claim or delivered by your session hook. Read the card and checkout guidance, apply the chat-history and ADR conventions, and checkpoint the result with evidence. A working agent may receive a revised instruction on its next supported hook. Reviewers and planners receive a frozen prompt and the service records their substantive reply and observed model in the card's project chat record.

Review dispatch requires an explicit user request and a selected card, provider and profile. A reviewer returns findings directly to the caller. See [.codex/docs/agent-workboard.md](../../../.codex/docs/agent-workboard.md).
