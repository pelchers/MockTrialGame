---
name: agent-workboard
description: Operate the local Agent Workboard for Claude Code. Use when asked about board status, task evidence, or claiming and releasing assigned work.
user-invocable: false
---

Resolve the installed worktree root with `git rev-parse --show-toplevel`. Launch Claude there to discover the project hook and checkout-local `.claude/settings.local.json`. For a single-checkout terminal, `AGENT_WORKBOARD_HOME` selects its state parent. When one Codex Desktop process uses several checkouts, its launcher can set `AGENT_WORKBOARD_SCOPED_ROOT` and `AGENT_WORKBOARD_SCOPED_HOME` to isolate one exact worktree. An explicit `AGENT_WORKBOARD_HOME` takes precedence. To launch Claude from a nested directory on Windows, set that home in PowerShell and pass the root project settings via `claude --settings`. [Terminal quickstart](../../../scripts/agent-workboard/README.md#start-from-a-terminal)

From the worktree root, run `python -B scripts/agent-workboard/board.py` with the requested action. Use `url` to find the running service, `status` for readiness and its state directory, `ingest` to refresh, or `card CARD` for evidence. When asked to open the board, use `start` and return its printed URL. Before dispatching branch work, check `root` in the state directory's `endpoint.json`. The service's starting checkout supplies ingest and browser defaults. A CLI claim records the claimant's checkout.

Identify a phase by its exact ADR session slug and phase ID, including any suffix. Two sessions can share a Phase 1 description. Use only session and phase numbers supplied by the ADR. **Single phase** opens the existing phase. **Phase bundle** groups selected phases in that session. **Whole session** includes gates and checklist tasks and works for phase-less lanes such as `PRODUCTION_READINESS`. Claim and review the specific member. **Standalone task** creates an independent card. **Append to ADR session** writes a portable task entry into the existing plan. **Link to phase** sets a parent. Give writers repo-relative owned paths and keep read-only references in evidence. [Card scope guide](../../../scripts/agent-workboard/README.md#choose-the-card-scope)

For assigned work, run `claim CARD --owner claude:SESSION_ID` using the exact owner from the startup context. A conflict means another session owns the task. Use `release CARD --owner claude:SESSION_ID` when handing it back. Pass card IDs and owners as individual arguments. Ask for the owner if the current session identity is unavailable.

Record progress with `checkpoint CARD --owner claude:SESSION_ID --note "What finished and what remains"`. When the user has approved several independent assignments, use `next CARD1,CARD2 --owner claude:SESSION_ID` to try them in order. Continue with the returned card. An empty result means the listed assignments are unavailable.

Use the exact instruction returned by a claim or delivered by your session hook. Read the card and checkout guidance, apply the chat-history and ADR conventions, and checkpoint the result with evidence. A working agent may receive a revised instruction on its next supported hook. When a CLI checkpoint returns an instructions array, apply those instructions to that card and record your result. After a connection loss, read the latest steering on the card before continuing. Reviewers and planners receive a frozen prompt and the service records their substantive reply and observed model in the card's project chat record.

Hooks track presence. Review dispatch requires an explicit user request and a selected card, provider and profile. During a review, return evidence to the caller and leave dispatch to the caller. See [.claude/docs/agent-workboard.md](../../docs/agent-workboard.md).
