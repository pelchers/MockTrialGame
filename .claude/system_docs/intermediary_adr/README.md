# Intermediary ADR sessions: component README

An intermediary session sits between two review rounds. It is opened on request when someone
asks where the ADR stands. It records every open action in one register, sorted by who has to
act, and then carries out the agent's own items as ordinary phases. The first one is
`INTERMEDIARY_AFTER_v16`, opened 2026-12-27 after cycle v16.

## Pieces

| Piece | Path | Role |
|---|---|---|
| Standard | `.claude/skills/intermediary-adr-session/references/standard.md` | The rules |
| Skill | `.claude/skills/intermediary-adr-session/SKILL.md` | Open, work and close one |
| Templates | `.claude/skills/intermediary-adr-session/templates/` | The five files `new` writes |
| Agent | `.claude/agents/intermediary-adr-agent/AGENT.md` | Runs the status pass, writes the register |
| Command | `.claude/commands/intermediary-adr.md` | `/intermediary-adr new, check, status, list` |
| Script | `scripts/adr-intermediary/intermediary.py` | Scaffold, checker, counts |
| Tests | `scripts/adr-intermediary/test_intermediary.py` | 29 unit tests; the 2 that need the board's cards skip in a repo without its code |

No hook. A session is opened only on request, so nothing needs to fire on its own.

## Design rules

- The name `INTERMEDIARY_AFTER_<round>` carries the placement and takes no session number.
- The register's nine kinds are fixed, so every pass sorts the same way and counts compare
  across rounds.
- The checker runs the Agent Workboard's own ingest code, so "passes the check" means "the board
  reads it as intended".
- `adr-setup/SKILL.md` is replaced by board releases, so this standard keeps its own skill and
  adr-setup points to it from `references/conventions.md`.
- Register items are never deleted, only tagged.
