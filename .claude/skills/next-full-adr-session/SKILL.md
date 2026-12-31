---
name: next-full-adr-session
description: Use when the user says “next” or “proceed to next” without naming a phase or task. Continue the next full ADR session through its planned scope and closeout.
---

# Next Full ADR Session

## Choose the scope

1. Read `.adr/README.md` and choose the next session in its stated order. Do not choose the next phase of the current session unless the user asked for a phase.
2. Read that session's `primary_task_list.md`, PRD, technical requirements, notes, and current phase plan. Record the full session name in the reply before doing substantial work.
3. Check the Workboard card, owner, latest checkpoint, provider session, and task output. If another agent is active, do not edit its files or replace its card owner. Take only independent work the board permits and coordinate with that owner.
4. If a card owner looks stale, inspect the provider transcript and live process/task state. A tab or database row alone is not proof of activity or completion. Reclaim only after the old run is confirmed unavailable or finished and its remaining work is understood.

## Finish the session

- Carry out the entire planned session: every phase, required tests and walks, fixes, rechecks, review, index and checklist updates, archive moves, demo records, and handoff.
- Keep each result tied to its actual source tree, command, test count, and evidence. Preserve known failures and skips; do not relabel them as passes.
- Finish independent work when one item is blocked. Record the exact blocker and owner. Do not claim the session is complete while required work remains.
- Do not tick a user sign-off or production-readiness approval unless the user gave the required words. A human, hardware, external-account, or service gate stays open until its evidence exists.
- Close completed child agents through their provider after reviewing and recording their results. Leave an agent open only for a named active correction or review.
- Before closeout, compare the task list with the plan and evidence, verify the phase files are in the right `current` or `history` folder, and update the board and handoff.

## Report

Name the full ADR session. State what changed, what was checked and the observed results, and which gates remain with their owner. Do not report one phase as the requested “next” session.
