# Next Full ADR Session

This component makes an unqualified “next” request mean the next complete ADR session, not the next phase. It carries the same rule into Claude and Codex's project instructions and gives the orchestration skills the steps for starting and closing the session.

## Files

- `.claude/skills/next-full-adr-session/SKILL.md`
- `.codex/skills/next-full-adr-session/SKILL.md`
- `CLAUDE.md`, `.claude/CLAUDE.md`, `.codex/AGENTS.md`, and `.codex/CODEX.md`: managed instruction block
- `SYNC-REPOS.md`: managed component registration block
- `scripts/full-next-adr-session/install.py`: safe installer and verifier

The installer appends or updates only the marked blocks. It refuses to replace a changed component file. It reads destinations from `SYNC-REPOS.md`; it does not guess repository paths.

## Install and verify

Run from the source repository:

```powershell
python -B scripts/full-next-adr-session/install.py --all
python -B scripts/full-next-adr-session/install.py --all --apply
python -B scripts/full-next-adr-session/install.py --all --verify
python -B scripts/full-next-adr-session/test_install.py
```

The first command previews changes. `--apply` writes the managed files. `--verify` checks that every existing listed target matches the source. Missing targets are reported and do not stop other targets.
