---
name: agent-workboard
description: Operate the local Agent Workboard for Claude Code. Use when asked about board status, task evidence, or claiming and releasing assigned work.
user-invocable: false
---

From the active Git worktree root run `python -B scripts/agent-workboard/board.py` with the requested action. Use `start` to open the board and return its printed URL. Use `status`, `url`, `ingest`, or `card CARD` for inspection or refresh.

For assigned work, run `claim CARD --owner claude:SESSION_ID` using the exact owner from the startup context. A conflict means another session owns the task. Use `release CARD --owner claude:SESSION_ID` when handing it back. Pass card IDs and owners as individual arguments. Ask for the owner if the current session identity is unavailable.

Record progress with `checkpoint CARD --owner claude:SESSION_ID --note "What finished and what remains"`. When the user has approved several independent assignments, use `next CARD1,CARD2 --owner claude:SESSION_ID` to try them in order. Continue with the returned card. An empty result means the listed assignments are unavailable.

Use the exact instruction returned by a claim or delivered by your session hook. Read the card and checkout guidance, apply the chat-history and ADR conventions, and checkpoint the result with evidence. A working agent may receive a revised instruction on its next supported hook. Reviewers and planners receive a frozen prompt and the service records their substantive reply and observed model in the card's project chat record.

Hooks track presence. Review dispatch requires an explicit user request and a selected card, provider and profile. During a review, return evidence to the caller and leave dispatch to the caller. See [.claude/docs/agent-workboard.md](../../docs/agent-workboard.md).
