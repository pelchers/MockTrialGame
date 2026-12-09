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
| SubagentStart and SubagentStop | Record the child agent ID, its parent session and the provider-reported role. A start gives the child its own owner ID so it can claim a card. A stop marks the child ended. |

Claude reads `.claude/settings.json` at launch. On Windows launch Claude from the worktree root as shown in the Claude setup guide. Codex discovers `.codex/hooks.json` from nested directories in trusted project layers. In Codex, review the individual entries in `/hooks` or **Settings > Hooks**, then open a new session. A changed definition may require trust again. The host owns that decision. [Claude setup](../../.claude/docs/agent-workboard.md) · [Codex setup](../../.codex/docs/agent-workboard.md)

The registration uses a temporary Git shell alias to run `python -B scripts/agent-workboard/board.py hook claude` or `hook codex` from the worktree root. Git forwards stdin and exit status. The provider JSON includes `cwd`, `session_id`, and `hook_event_name`. The board uses that working directory to resolve the repository. A detached service does the ingestion. Hooks do not clone repositories or dispatch reviews.

Routine events produce empty stdout. Meaningful prompt or startup context uses a single JSON object, with `hookEventName` set to the input event, for example

```json
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"Agent Workboard is available at the local URL printed here."}}
```

Review adapters must set `AGENT_WORKBOARD_REVIEW=1` in the review subprocess environment. The shared entrypoint checks this before reading stdin, recording presence, or starting a service. Use provider options that disable unrelated hooks when running unattended reviews. Each reviewer handles one requested card and returns its result to the caller. [Claude hook I/O](https://code.claude.com/docs/en/hooks) · [Codex hook I/O and trust](https://developers.openai.com/codex/hooks/)

## Check Codex hook approvals on Windows

From the checkout you want to inspect, run the following in PowerShell. The command asks a fresh Codex host for its inventory and prints the checkout, hook sources, trust states and definition errors.

```powershell
$checkout = git rev-parse --show-toplevel
python -B (Join-Path $checkout 'scripts/agent-workboard/board.py') --root $checkout hook-status
```

If Codex reports changed hooks, open **Review hooks** at startup or enter `/hooks`. Select the event and handler. Review its source and command before accepting it. Repeat the inventory command to verify the saved decision. The host stores approvals on the machine. A component sync carries the definitions for Claude and Codex.

If a trusted Bash hook fails to open a Windows script path, check `Get-Command bash.exe -All`. When the WSL launcher comes first, start the npm Codex CLI from a fresh PowerShell tab with Git for Windows first on that tab’s PATH. The example uses the default Git installation path.

```powershell
$gitBin = Join-Path $env:ProgramFiles 'Git\bin'
if (!(Test-Path -LiteralPath (Join-Path $gitBin 'bash.exe'))) { throw 'Locate the Git for Windows bin directory first.' }
$env:Path = "$gitBin;$env:Path"
(Get-Command bash.exe).Source
codex.cmd --no-daemon -C (Get-Location).Path
```

## Connect another agent terminal

Review adapters and terminal presence have separate integration points. Register a review adapter in the board's local provider settings to make it selectable under **Checking**. To appear under **Sessions**, a terminal or its wrapper can forward its own lifecycle events to the hook entry point. Ollama's model server can serve several requests in one process. A process ID alone cannot identify a user conversation, a child agent or its checkout. [Review adapter setup](PROVIDERS.md)

From the installed checkout, invoke `python -B scripts/agent-workboard/board.py hook PROVIDER` with **one UTF-8 JSON object on stdin** per event. Use a stable provider ID. Supply these fields from the actual terminal event.

| Field | Value |
|---|---|
| `cwd` | Absolute working directory of the event. The entry point resolves it to its Git checkout. |
| `session_id` | Host conversation ID for a primary event. For a child event, supply its parent session ID. |
| `agent_id` | Distinct host child ID for a child event. Omit for a primary event. |
| `hook_event_name` | One of the event names in the lifecycle table above. |
| `agent_type`, `model` | Role and actual runtime model when the terminal supplies them. |
| `tool_name`, `tool_input` | For an edit event, the tool name and its file path or patch. This lets the board associate touched files with a claim. |

On startup and prompt submission, consume `hookSpecificOutput.additionalContext` from stdout when supplied. That is where the board returns the session identity and pending steering. Forward the child's start and end while the parent and child IDs are available. Send `Stop` when a turn idles and `SessionEnd` when the conversation ends. A resumed terminal should use its original ID. If a host exposes only a model API, its review jobs still appear in the card's **Reviews and metrics**. Wiring lifecycle events requires a session-aware caller.

Verify the integration in an isolated checkout. Start a real session, open its child if the host supports children, then inspect **Sessions** for the provider, model, checkout and parent ID. End the child and the parent and check both rows. Open a second independent repository and confirm the first checkout's IDs are absent. CLI claims and checkpoints use the provider-prefixed ID printed at startup.
