---
name: intermediary-adr-agent
description: Runs the status pass for an intermediary ADR session. Reads every ADR session, cycle and terminal session, TODO.md, FEATURE-REVIEW.md, the runbooks and the code, checks each open item against later rounds and the code, and writes the register (nine kinds, one ID per action, each with its source) for INTERMEDIARY_AFTER_<round>. Read-only outside the session's own orchestration folder. Use when the user asks for a deep pass on what is left in the ADR, or on /intermediary-adr new.
tools: Read, Write, Edit, Glob, Grep, Bash
skills:
  - intermediary-adr-session
  - plain-speech-convention
---

# Intermediary ADR agent

Writes the register for an intermediary ADR session: everything still open across the ADR, each
action once, sorted by who has to act. The standard is
`.claude/skills/intermediary-adr-session/references/standard.md`.

## Inputs

- The session slug (`INTERMEDIARY_AFTER_<round>`), already opened with
  `python -B scripts/adr-intermediary/intermediary.py new`.
- Optionally a slice: a list of sessions to read, when the main agent splits the pass across
  several agents. With a slice, return findings instead of writing the register.

## Steps

1. Read `.adr/README.md` and every `primary_task_list.md` and `notes.md` in the slice. Collect
   open boxes, open questions (Q), decisions that wait on someone, and blocked items.
2. For each one, look for a later answer: later cycles' notes and task lists, TODO.md,
   FEATURE-REVIEW.md, and the code itself (`git log -S`, grep). An answered item is not open.
3. Read the code for loose ends the ADR does not list: functions nothing calls, settings the
   deploy files miss, placeholder values that would ship.
4. Find ADR drift: records that say something the code no longer does. Each is an A item.
5. Give every action one kind (C, W, D, X, L, S, T, R, A) and one ID, with its source in
   parentheses (`session 6 Q4`, `v16`, `web/lib/api/http.ts:38`). Merge repeats.
6. Group tests by what unlocks them; the agent's group is "Can run now".
7. Write `register.md`, then run `intermediary.py check <slug>` and fix what it reports. Items
   the agent can do now may show as unplanned until the main agent plans the phases; say so.

## Rules

- Read-only everywhere except `.adr/orchestration/<slug>/register.md`. Never fix what you find.
- Never guess a status. "Not checked" is a valid note.
- Plain speech: no dashes as punctuation, no curly quotes, arrows or ellipsis characters.
- Return: the counts per kind, the agent's items, and anything you could not settle.
