# Intermediary ADR sessions: architecture

## Files a session owns

```
.adr/orchestration/INTERMEDIARY_AFTER_<round>/README.md, register.md, primary_task_list.md, notes.md
.adr/current/INTERMEDIARY_AFTER_<round>/phase_N.md     open phases
.adr/history/INTERMEDIARY_AFTER_<round>/phase_N.md     done phases
.adr/README.md                                          one row, after the round's row
```

## The script

`scripts/adr-intermediary/intermediary.py`, standard library only, Python 3.12.

- `parse_register` reads the nine `## <heading> (<letter>)` sections, items
  `- <ID>. text`, sub-items, `### group` headings under T, and the end tags
  `[done|deferred|dropped|moved: ...]`.
- `parse_task_list` uses the board's own phase pattern (`adr_identity.PHASE`) and reads the IDs at
  the start of each phase box, expanding `, `, ` and ` and ` to ` ranges.
- `check` combines the register, the task list, the plan files and `board_check`.
- `board_check` imports `scripts/agent-workboard/ingest.py` and calls its `_adr` reader on the
  checkout. Each phase must come out as the card `adr:<slug>:phase-N` with the stage its plan
  implies, plus the `sign-off` card. With `--commits` it runs `ingest.scan`, the board's full
  Git walk, and counts the commits tied to each phase card.
- `new` fills the templates, writes phase 1's plan in `current/`, and inserts the index row.

When the board code is missing from a checkout, the check falls back to a copy of the phase
pattern and skips the board part with a warning. Board releases from before the ADR workspace
setting read `.adr` and take no workspace argument; `adr_args` passes it only where the board's
function has one, so the check works with both.

## How the board sees a session

| ADR source | Board result |
|---|---|
| `## Phase N: name` in the task list | Card `adr:<slug>:phase-N`, titled `<slug words> Phase N: name` |
| `## Sign-off` with a box | Card `adr:<slug>:sign-off` |
| `## Every phase closes with` bullets | Added to every phase card's criteria |
| `Status:` in the plan | Ready, Working or Passed; a date in a done status is the completion date |
| `## Edit scope` in a current plan | The card's owned paths for claims |
| A commit changing exactly one phase's plan or review | Commit evidence on that phase card |
| The slug written in a chat-history entry | Chat evidence on the session's cards |
