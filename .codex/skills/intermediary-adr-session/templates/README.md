# {{SLUG}}

Placed after: {{ROUND}}
Trigger: "{{TRIGGER}}" ({{DATE}})
Status: phase 1 in progress, opened {{DATE}}
Next round: not opened

An intermediary session sits between two review rounds. It was opened on request to say what is
still open across the whole ADR, sorted by kind, and then to do the part the agent can do without
anyone. The standard is `.claude/skills/intermediary-adr-session/references/standard.md`.

## What is left

Counts come from `python -B scripts/adr-intermediary/intermediary.py status {{SLUG}} --markdown`.

| Kind | Items | Open | Who |
|---|---|---|---|

## Files

- `register.md`: every open action, one ID each, with its source
- `primary_task_list.md`: the phases that carry out the agent's own items
- `notes.md`: decisions and questions
- Phase plans: `.adr/current/{{SLUG}}/phase_N.md`, moved to `.adr/history/{{SLUG}}/` when done
