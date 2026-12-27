# Intermediary ADR sessions: system overview

## Where it fits

```mermaid
flowchart LR
    R["A review round, for example cycle v16"] --> Q["Owner asks: what is left?"]
    Q --> I["INTERMEDIARY_AFTER_v16"]
    I --> REG["register.md: every open action, nine kinds"]
    REG --> P["Phases: the agent's own items"]
    REG --> O["Owner items stay open with their owner"]
    P --> B["Agent Workboard cards adr:<slug>:phase-N"]
    O --> N["The next cycle or intermediary session"]
```

## Related components

- `adr-setup`: the ADR layout and phase lifecycle this builds on. Its SKILL.md is installed by
  the board release; the pointer to this standard is in `adr-setup/references/conventions.md`.
- `agent-workboard`: reads the session; the checker runs its ingest code.
- `record-feature-demo`: demo clips for phases that change a screen.
- `plain-speech-convention`: every file the session writes.
- `cycle-back`: for a single parked thread. An intermediary session is for the whole ADR.
