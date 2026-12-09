# Agent Workboard

## Start from a terminal

From the root of an installed checkout, run `python -B scripts/agent-workboard/board.py start` and open the printed localhost URL. In a trusted Claude Code terminal, the project startup hook returns the URL and the session's exact `claude:<id>` owner. **Sessions** shows its checkout. Use `/workboard status` inside Claude or `board.py status` in the matching shell to check readiness.

For a branch preview, give the checkout its own state parent. In its local `.claude/settings.local.json`, add `AGENT_WORKBOARD_HOME` under `env` alongside any existing entries. Use the absolute path to the preview's state parent. Keep this machine-local file out of version control. Open a fresh PowerShell terminal at the installed checkout root.

```powershell
Set-Location -LiteralPath '<pilot checkout>'
claude
```

At the root, Claude can discover the project hook in `.claude/settings.json` and the checkout's state parent in `.claude/settings.local.json`. Inspect the registration with `/hooks` in Claude. The board's `hook-status` action queries Codex.

For Python commands, Codex, or a Claude launch from a **nested directory** in a checkout configured this way, set the same home in that PowerShell process first. Run the last line when launching Claude from the nested directory.

```powershell
$root = (git rev-parse --show-toplevel).Trim()
$localSettings = Get-Content -Raw -LiteralPath (Join-Path $root '.claude/settings.local.json') | ConvertFrom-Json
$env:AGENT_WORKBOARD_HOME = $localSettings.env.AGENT_WORKBOARD_HOME
$board = Join-Path $root 'scripts/agent-workboard/board.py'
python -B $board --root $root status
claude --settings (Join-Path $root '.claude/settings.json')
```

Windows CLI discovery can depend on the launch directory. An explicit project settings file supplies the hook command. The shell variable supplies its state parent. Open a fresh terminal when switching back to the default board.

**Which checkout will handle the work?** The service key combines the state parent with a hash of the Git common directory. Linked worktrees using the same home reconnect to the first running service. Its starting checkout supplies the service code, web UI, ingest sources and default location for browser-created cards. A CLI claim or create records the caller's checkout, which the reviewer uses. On Windows the default parent is `%LOCALAPPDATA%/AgentWorkboard`. To verify a running service, use the `state_dir` from `status` and inspect `root` and `url` in its `endpoint.json` before dispatching. `url` looks up an existing service and reports when it is offline.

A desktop hosting several worktrees can set both `AGENT_WORKBOARD_SCOPED_ROOT` (absolute checkout root) and `AGENT_WORKBOARD_SCOPED_HOME` (absolute state parent) when it launches. Hooks match the resolved Git root of each event, including events from subdirectories. Other worktrees and repositories keep their default routing. An explicit `AGENT_WORKBOARD_HOME` takes precedence across the process.

## Attribution and workflow

The author is the human or agent credited on the card. The human owner is accountable for the outcome. **Claimed by** identifies the session currently doing the work. Add, rename or deactivate people in **Board settings**. Choose a default human owner for new cards, or select one per card. **Edit attribution** can correct an existing card, including an imported card. A Git author identifies the commit author. A historical ADR with an owner field alone has unknown authorship.

| Stage | What moves the card here |
| --- | --- |
| Ready | New card or a released claim. |
| Working | Claim by an agent, an explicit move or imported evidence of work in progress. |
| Ready for check | Work submitted for review, an interrupted or incomplete review, or completion of a focused check. |
| Checking | A confirmed review request enters the queue. The activity view distinguishes queued and running. |
| Changes requested | The review found changes to make. Claim or move the card to Working for the follow-up. |
| Completed | Use **Mark complete**, receive a current passing General result, or import an ADR that records completion. |

The card separately displays its last board review. Open **Reviews and metrics** for the profile, provider, stale status, findings and evidence. A card can be complete with zero board reviews. The completion field uses the recorded completion time or an explicit ADR completion date. **Edit completion date** can fill a historical gap. Archive and unarchive are available on each card and preserve its stage and date. Each column has its own **Show archived** switch. Completed includes archived cards by default.

## Choose the card scope

Open **New card** and choose **Card scope**. Select the ADR by its full session slug, including the owner suffix when present. Two sessions can use the same Phase 1 title. Use the card's exact CLI ID, for example `adr:<session-slug>:phase-1`. Titles use session and phase numbers only where the ADR supplies them. Phases 1, 1A and 1.1 have distinct identities. Named sessions retain their names and gate titles say **Gate**.

| Card scope | What to do |
| --- | --- |
| Standalone task | Enter a title, acceptance criteria and owned paths. Leave **Append to ADR session** at **None · board only** for an independent task. Selecting a session appends a portable task entry to its existing `.adr/orchestration/<session>/primary_task_list.md` in the card's checkout. Ingest can recover the same task ID from that entry. |
| Single phase | Select the session and phase, then **Open phase** to use the existing card. For a standalone card that belongs under a phase, open its details and choose **Link to phase**. |
| Phase bundle | Select at least two phases from the same session. **Group phases** on a phase tile also opens this picker. Open a member to claim, review or complete that phase. |
| Whole session | Select the session to group its ADR cards, including phases, gates and checklist tasks across stages and archives. This works for a lane with no numbered phases, such as `PRODUCTION_READINESS`. **Undo group** restores the previous grouping. Each member keeps its own stage, evidence and review history. |

Group and lane reports within an ADR supply evidence on their phase. Claim a specific phase or standalone task for the work. **Owned paths** are repo-relative editable files or directories, one per line. The board checks exact and parent/child path overlaps against other owners' claims. An empty list reserves no paths. Put read-only reference material in the evidence and specify an observable outcome in the acceptance criteria.

## New-card ADRs and model usage

The standalone form initially selects **Card only** unless automatic drafts are enabled in **Board settings**. Choosing a local Markdown draft queues `.adr/workboard/<card-id>.md` in the card's checkout. The service fills it from the brief, author, human owner, owned paths, acceptance criteria and conversation references. **Append to ADR session** separately controls writing the portable entry in the existing plan.

Selecting an **Additional planning agent** launches one provider call and stores a separate `.plan.md` draft. The card shows its state, model when reported, and any blocker. The card actions support starting or retrying a provider planner explicitly. Ingestion, scaffolding, claims, completion, archive, and observing sessions use local code. Provider planning and reviews consume model tokens. A trusted SessionStart hook also supplies a short instruction that can count toward the next model turn's input.

## Live agents

Open **Sessions** or append `?view=sessions` to the service URL. The page shows primary sessions, subagents and their parent IDs, reported model, checkout, last observation and any claimed card. Board-launched reviewer and planner jobs show their queue state and card. The open activity page checks for fresh local thread metadata every five seconds and receives board changes over server-sent events.

Linked worktrees using the same state home share claims through their common Git directory. Separate clones and unrelated repositories get separate boards. Claude and Codex child hooks supply start/stop events. For Codex, a read-only local thread-index fallback also finds recent sessions from before hook approval. Recent activity is a timestamped observation. Quiet or unreported work cannot be identified reliably as an actively running model. Additional providers report board-dispatched jobs automatically; their independently launched terminals need a compatible hook or activity adapter.

Run `python -B scripts/agent-workboard/board.py hook-status` in the affected checkout to query its installed Codex CLI directly. The JSON names the checkout. **Board settings > Check hook status** queries the checkout hosting the service, which can differ when worktrees share a board. Review new and modified hooks individually in the CLI's `/hooks` screen. The diagnostic runs a local inventory query without opening a model turn.

## Partition work on one PC

Give each writer an independently verifiable result and a list of editable paths. The implementation lead owns shared interfaces, integration and the phase close. Use a separate Git worktree for the second writer when both must edit. A new worktree starts from a commit, so uncommitted changes in the other checkout must be taken into account when choosing assignments. Use a read-only cross-check when both assignments need the same files. Hook observations are advisory. Git itself does not enforce board ownership.

Create cards using **New card** with a title, acceptance criteria, owned paths and a path to the originating conversation including its line number. The CLI also accepts a JSON object on standard input via `create`. Its optional `author` field accepts model and provider attribution. From its own worktree a session can run the following commands using the ID printed by its startup hook.

```text
python -B scripts/agent-workboard/board.py claim CARD --owner PROVIDER:SESSION
python -B scripts/agent-workboard/board.py checkpoint CARD --owner PROVIDER:SESSION --note "What passed, where to find evidence, and the next open step"
python -B scripts/agent-workboard/board.py release CARD --owner PROVIDER:SESSION
python -B scripts/agent-workboard/board.py next CARD1,CARD2,CARD3 --owner PROVIDER:SESSION
python -B scripts/agent-workboard/board.py paths CARD --owner PROVIDER:SESSION --path apps/web/src/one --path apps/web/src/two
```

A claim fails with "Another assignment owns overlapping files" when a claimed card already owns one of the paths or a folder above them. To free it, narrow the wider card: open it and choose **Edit owned paths**, or have its owner run `paths`. The board accepts the new list only if it overlaps no other claimed card. The owner and the board operator can change a card's paths; another session cannot.

Give `next` only the approved alternatives for that agent. It tries available cards in order, skips conflicting claims, and returns promptly if none is available. For recovery, open the card, inspect the saved checkpoint and file evidence, then release or reassign using the board. A quiet terminal keeps its claim. A restart marks an interrupted provider review on its card and lets the queue continue.

## Read a card

Select its title. Expand **Chat** for the conversation segment, **Files** for owned or touched paths, **Commits** for history, and **Remote and push** for locally observable remote evidence. Source notes explain inferred matches. Committed file previews use the recorded Git object. Historic ADR completions reflect their source checklists or status. Open **Reviews and metrics** for the separate evidence that a provider actually checked the card. Historical records may have gaps and the importer caps large reference lists. Use the displayed hash or path to inspect the full Git record.

Drop a card on **Checking** or use the card's review action. Choose the provider and review profile, then confirm. The default General review checks the ADR closeout methodology. Inspect each expected result, observed result and evidence reference. A focused pass stays scoped to that review. You can explicitly archive a card and later restore it with its history. Installation, ingest, session presence, board refresh and ordinary movement run locally without model calls. Opening a review sends selected evidence to the chosen provider through the installed CLI.

## Steer a card

Drag a card or open **Move**. Read the destination, recipient and instruction, optionally enter steering and confirm. Closing the dialog discards the draft. **Checking** defaults to General and the configured reviewer. Board settings lets you choose the default. Automatic selection prefers available Codex, then the first available adapter. An unavailable explicitly configured default requires a choice.

For **Working**, select an observed session in this checkout or leave the card available for a claimant. **Steer worker** replaces an outstanding instruction on that card. The CLI returns the instruction on claim. The assigned worker can collect a pending steer on a supported hook or its next CLI checkpoint in the claimed checkout. A Claude session also receives it after its next shell or file-editing tool call, so a steer reaches a Claude agent in the middle of a long turn. The receipt records when the service returned the text. If the process is idle or the connection drops, reopen **Steering and delivery** or use `board.py card CARD` to read the saved text. Moving to **Ready for check** records a handoff. Confirming **Start check** queues a reviewer. A provider input is fixed once confirmed.

Open **Steering and delivery** for the instruction, recipient, timestamps, model, outcome and conversation location. The **View exact provider input** button shows the locally retained JSON including the evidence available at launch. **Launcher requested** records an attempt. **Provider replied** records a valid response. Model usage depends on the selected action. Local moves, preview, presence and journal writes use zero model calls.

The service writes one Markdown exchange per activation into the checkout's `.chat-history/workboard/` directory. The reference bank links it. The CDP chat viewer reads these records live and the session splitter includes them in the daily history. Scoped worker checkpoints, operator steering and provider replies retain separate attribution. When a child session misses the hook, its next CLI checkpoint in the claimed checkout also returns pending instructions for that specific card. The delivery record identifies which path returned the prompt. A history write failure appears on the card and blocks a paid launch. Retrying with the same request ID returns its original job. Inspect an interrupted or blocked run and confirm a fresh request to try the provider again.

## Use VS Code Live Server

The service URL works directly. For VS Code Live Server, start **Go Live** from the repository root and run `python -B scripts/agent-workboard/board.py pair http://127.0.0.1:5500`. Use the actual Live Server origin if its port differs. Open the printed link. If your static root is the component's web directory, open its index page and enter the service URL under **Connection settings**. Pairing grants that origin read and write access and takes effect immediately. The browser receives revision events and reloads its snapshot on reconnect.

## Operations

Run `ingest` for an immediate backfill and `card CARD` to print the evidence. The service also refreshes after session hooks and checks for changes every 90 seconds. Each independent clone has its own local database. Linked worktrees on this PC share the queue when they use the same state home. A CLI claim records the worktree whose files the reviewer must inspect. Keep the service's starting checkout available. Automatic host-to-host replication and external publication are outside this one-PC component.

Run `stop` to stop the service. To back up, stop it and copy the state directory shown by `status` before starting it again. Keep this local data with the originating project. To disable automatic startup, remove just the workboard registrations from the two provider hook manifests and stop the service. Reinstalling restores the registrations.

- [Installation, startup hooks and trust](HOOKS.md)
- [Reviewer setup, profiles and evidence](PROVIDERS.md)
- [Service and data flow](ARCHITECTURE.md)
