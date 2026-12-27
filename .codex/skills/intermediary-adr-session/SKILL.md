---
name: intermediary-adr-session
description: Open, run and close an intermediary ADR session, the on-demand session placed after a review round (an evaluate cycle, the full site audit, a hardening walk) that records every open action across the ADR in one register sorted by kind (code now, code after a call, calls, outside connections, legal, deploy, testing, sign-offs, ADR drift) and then carries out the agent's own items as phases. Use when the user asks for a deep status pass, "what's left", "categorize the actions left", or asks to document such a pass as an intermediary ADR, and when working, checking or closing an INTERMEDIARY_AFTER_<round> session.
---

# Intermediary ADR session

The full standard is [references/standard.md](references/standard.md). Read it before opening or
closing a session. This file is the short version.

## Open one

1. Confirm it was asked for. Intermediary sessions are on request, after a review round.
2. Run the status pass: read every session, cycle, terminal session, TODO.md, FEATURE-REVIEW.md,
   the runbooks and the code. Check each open item against later rounds and the code; an item a
   later round answered is not open. Large passes split well across read-only subagents, one per
   group of sessions.
3. `python -B scripts/adr-intermediary/intermediary.py new --after <round> --trigger "<request,
   word for word>" --approver Luke`. It writes the four orchestration files and phase 1's plan
   from `templates/`, and adds the `.adr/README.md` row after the round's row.
4. Write `register.md`: nine sections in the standard's order, one ID per action
   (`- C3. action (source)`), tests grouped by what unlocks them.
5. Plan the later phases in `primary_task_list.md`. Every C and A item and every test under
   "Can run now" goes in a phase box that starts with its ID (`- [ ] C3: ...`), or gets
   `[deferred: why]` or `[dropped: why]` in the register.
6. `intermediary.py status <slug> --markdown` and paste the table into the README.
7. `intermediary.py check <slug>` must report 0 errors. It also runs the board's own ingest code.

## Work it

- Each phase: write `current/<slug>/phase_N.md` (Status `in progress`, an `## Edit scope`),
  claim `adr:<slug>:phase-N` on the board, do the work, tag the register items
  `[done: phase N]`, write the Result, set `Status: done (YYYY-MM-DD)`, move the plan to
  `history/`, tick the boxes, run `check`, commit, checkpoint and release the card.
- Each phase's commit changes that phase's `phase_N.md` and no other phase's plan, with the
  subject `ADR <slug> phase N: <what>`. That is how the board ties the commit to the phase.
  Another session's plans that a phase changes go in their own commits, one plan each.
- Claim the card before its plan says done: the board refuses a claim on a passed card.
- Record or backlog demo clips under `record-feature-demo` for phases that change a screen.

## Close it

The last phase runs the full suites, refreshes the README counts and `.adr/README.md` row,
FEATURE-REVIEW and TODO, and `check <slug> --commits`. Report once to the owner and wait for
`"<slug> complete"`.

## Rules

- Never delete a register item; tag it.
- Plain speech in every file (no dashes as punctuation, no curly quotes, arrows or ellipsis).
- `adr-setup/SKILL.md` belongs to the board release; put pointers in
  `adr-setup/references/conventions.md` instead.
- Templates: `templates/README.md`, `register.md`, `primary_task_list.md`, `notes.md`, `phase.md`.
- Tests for the checker: `python -B -m unittest scripts/adr-intermediary/test_intermediary.py`.
