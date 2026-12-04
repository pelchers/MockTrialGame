# Agent Workboard in Codex

Open the installed checkout as a trusted project. In the CLI use `/hooks`, or use **Settings > Hooks** in the desktop app. Inspect each workboard entry under the project's `.codex/hooks.json` and trust the entries you approve. Codex skips entries awaiting review. Reopen the session to run the startup hook after trust changes.

Invoke `$agent-workboard` to get the URL, inspect a card, or claim assigned work. For example, ask `$agent-workboard status`. The project also supplies the read-only `workboard_reviewer` custom agent. Board-dispatched reviews use the configured provider adapter.

For installation and manual startup, see the [shared runbook](../../scripts/agent-workboard/HOOKS.md). [Codex hooks](https://developers.openai.com/codex/hooks/) · [Skills](https://developers.openai.com/codex/skills/) · [Custom agents](https://developers.openai.com/codex/subagents/)
