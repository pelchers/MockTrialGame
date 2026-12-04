# Install Agent Workboard in one checkout

The source and destination need Git and Python 3 on PATH as `git` and `python`. From the component source, name the root of an existing destination checkout. A linked worktree is a valid target.

```powershell
python -B scripts/agent-workboard/install.py --target "D:/Work/My Repo" --dry-run
python -B scripts/agent-workboard/install.py --target "D:/Work/My Repo"
```

The installer copies only the files in [manifest.json](manifest.json), appends project hook groups, then runs the destination's `board.py --root PATH start`. The URL appears on stdout. Startup schedules ingestion of the target's existing evidence. Use `status` to check readiness. Add `--no-start` to defer startup and ingestion until the next trusted session or manual start. Previewing makes no changes.

An identical installation is safe to repeat. A different component file, invalid JSON, duplicate key, or conflicting workboard registration stops the preflight. Inspect the named file and reconcile it before retrying. The manifest selects component code and documentation. State, credentials and recordings stay on the originating machine. Keep the manifest-listed files together in each checkout where the component runs.

## Use the board

From any directory inside the installed worktree, these PowerShell commands find the correct checkout, including paths with spaces.

```powershell
$worktree = git rev-parse --show-toplevel
$board = Join-Path $worktree 'scripts/agent-workboard/board.py'
python -B $board --root $worktree start
python -B $board --root $worktree status
python -B $board --root $worktree url
python -B $board --root $worktree ingest
```

Use `card CARD` for evidence, `claim CARD --owner OWNER` to reserve work and `release CARD --owner OWNER` at handoff. Copy the provider-prefixed owner from the session's startup context. Use `checkpoint CARD --owner OWNER --note "Progress and next step"` to save a handoff note. Given an approved list of independent assignments, run `next CARD1,CARD2 --owner OWNER` to claim the first available card.

The default Windows state directory is `%LOCALAPPDATA%/AgentWorkboard/<clone hash>/`. Linked worktrees share this state through their Git common directory. Each event records its active worktree. For foreground diagnostics run `serve` in a terminal.

## Native hooks

| Event | Workboard use |
| --- | --- |
| SessionStart | Start or reconnect, register the session and request ingestion. Startup context can include the board URL and session owner. |
| UserPromptSubmit | Mark activity. Supply extra context only when the user needs it. |
| PostToolUse | Update presence after shell or file-editing tools. For Claude, also hand over a waiting steer for the card it holds, and read the model from the session transcript when the input leaves it out. |
| Stop | Mark the session idle and request a refresh. |
| SessionEnd | Mark the session ended. |
| SubagentStart and SubagentStop | Record the child agent ID, its parent session and the provider-reported role. A stop marks the child ended. |

Claude reads `.claude/settings.json` at launch. On Windows launch Claude from the worktree root as shown in the Claude setup guide. Codex discovers `.codex/hooks.json` from nested directories in trusted project layers. In Codex, review the individual entries in `/hooks` or **Settings > Hooks**, then open a new session. A changed definition may require trust again. The host owns that decision. [Claude setup](../../.claude/docs/agent-workboard.md) · [Codex setup](../../.codex/docs/agent-workboard.md)

The registration uses a temporary Git shell alias to run `python -B scripts/agent-workboard/board.py hook claude` or `hook codex` from the worktree root. Git forwards stdin and exit status. The provider JSON includes `cwd`, `session_id`, and `hook_event_name`. The board uses that working directory to resolve the repository. A detached service does the ingestion. Hooks do not clone repositories or dispatch reviews.

Routine events produce empty stdout. Meaningful prompt or startup context uses a single JSON object, with `hookEventName` set to the input event, for example

```json
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"Agent Workboard is available at the local URL printed here."}}
```

Review adapters must set `AGENT_WORKBOARD_REVIEW=1` in the review subprocess environment. The shared entrypoint checks this before reading stdin, recording presence, or starting a service. Use provider options that disable unrelated hooks when running unattended reviews. Each reviewer handles one requested card and returns its result to the caller. [Claude hook I/O](https://code.claude.com/docs/en/hooks) · [Codex hook I/O and trust](https://developers.openai.com/codex/hooks/)
