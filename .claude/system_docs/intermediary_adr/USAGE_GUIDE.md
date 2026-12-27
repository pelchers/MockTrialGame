# Intermediary ADR sessions: usage

## Open one after a review round

```
python -B scripts/adr-intermediary/intermediary.py new --after v16 --approver Luke \
  --trigger "the request, word for word"
```

Round tags: `v16` (a cycle), `S15` (a numbered session), `AUDIT`, `READINESS`, or any word that
names one session folder. A second session after the same round gets `_2`.

Then write `register.md` (or have the `intermediary-adr-agent` write it), plan the phases in
`primary_task_list.md`, and paste the counts:

```
python -B scripts/adr-intermediary/intermediary.py status INTERMEDIARY_AFTER_v16 --markdown
```

## Check it

```
python -B scripts/adr-intermediary/intermediary.py check INTERMEDIARY_AFTER_v16
python -B scripts/adr-intermediary/intermediary.py check INTERMEDIARY_AFTER_v16 --commits
```

The check fails on: a wrong name or placement, a missing file or section, a duplicate or
misfiled ID, an agent item no phase names and no tag excuses, a phase box naming an unknown ID,
README counts that differ from the register, a plan whose folder and status disagree, a done
status without a date, and any phase the board would not show as a card at the right stage.
`--commits` also reads the whole Git history the way the board does and warns about a done phase
with no commit tied to it.

## See what is left

```
python -B scripts/adr-intermediary/intermediary.py status INTERMEDIARY_AFTER_v16
python -B scripts/adr-intermediary/intermediary.py list
```

## On the board

Each phase is the card `adr:INTERMEDIARY_AFTER_v16:phase-N`:

```
python -B scripts/agent-workboard/board.py ingest
python -B scripts/agent-workboard/board.py claim adr:INTERMEDIARY_AFTER_v16:phase-2 --owner claude:<session>
python -B scripts/agent-workboard/board.py checkpoint adr:INTERMEDIARY_AFTER_v16:phase-2 --owner claude:<session> --note "..."
python -B scripts/agent-workboard/board.py release adr:INTERMEDIARY_AFTER_v16:phase-2 --owner claude:<session>
```

## Carry open items into the next one

```
python -B scripts/adr-intermediary/intermediary.py new --after v17 --carry INTERMEDIARY_AFTER_v16 \
  --approver Luke --trigger "..."
```

Open items are copied with new IDs and a note naming their old ID. Re-check each against the code
before the new register is final.
