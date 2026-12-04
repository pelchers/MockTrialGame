# Agent Workboard in Claude Code

Start Claude in the installed checkout and accept the workspace trust prompt if you trust the project. Use `/hooks` to inspect the command registered in project settings. Start a fresh session after installing so Claude loads the settings and runs the first ingest.

On Windows, Claude Code 2.1.334 looks for project hook settings in its launch directory. From a nested PowerShell prompt, launch at the worktree root to load the project settings with the normal trust flow.

```powershell
Push-Location -LiteralPath (git rev-parse --show-toplevel)
try { claude } finally { Pop-Location }
```

To keep the nested directory as Claude's working directory, explicitly select the reviewed project settings when you launch.

```powershell
claude --settings (Join-Path (git rev-parse --show-toplevel) '.claude/settings.json')
```

Use `/workboard` for the local URL, `/workboard status` for readiness, and `/workboard card ID` for the card's evidence. The `workboard-reviewer` agent is available for an explicitly requested read-only inspection. The board's provider adapters handle reviews dispatched from the board.

For installation, hook inputs, and the CLI fallback, see the [shared runbook](../../scripts/agent-workboard/HOOKS.md). [Claude Code hooks](https://code.claude.com/docs/en/hooks)
