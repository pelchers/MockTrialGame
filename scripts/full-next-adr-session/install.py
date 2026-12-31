#!/usr/bin/env python3
"""Safely install the next-full-adr-session convention into SYNC-REPOS targets."""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SYNC_FILE = ROOT / "SYNC-REPOS.md"
INSTRUCTION_MARKER = "next-full-adr-session convention"
MANIFEST_MARKER = "next-full-adr-session sync"
INSTRUCTION_FILES = (
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".codex/AGENTS.md",
    ".codex/CODEX.md",
)
COPY_FILES = (
    "scripts/full-next-adr-session/install.py",
    "scripts/full-next-adr-session/test_install.py",
    ".other-devices/components/next-full-adr-session/README.md",
    ".other-devices/components/next-full-adr-session/convention.md",
    ".claude/skills/next-full-adr-session/SKILL.md",
    ".codex/skills/next-full-adr-session/SKILL.md",
)


class Refusal(Exception):
    pass


def newline_for(data: bytes) -> bytes:
    return b"\r\n" if b"\r\n" in data else b"\n"


def managed_block(data: bytes, marker: str) -> tuple[bytes, int, int] | None:
    newline = newline_for(data)
    lines = data.splitlines(keepends=True)
    begin = f"<!-- BEGIN {marker} -->".encode()
    end = f"<!-- END {marker} -->".encode()
    starts = [i for i, line in enumerate(lines) if line.rstrip(b"\r\n") == begin]
    ends = [i for i, line in enumerate(lines) if line.rstrip(b"\r\n") == end]
    if not starts and not ends:
        return None
    if len(starts) != 1 or len(ends) != 1 or starts[0] >= ends[0]:
        raise Refusal(f"malformed or repeated managed block: {marker}")
    return b"".join(lines[starts[0] : ends[0] + 1]), starts[0], ends[0]


def replace_or_append(data: bytes, source_block: bytes, marker: str) -> tuple[bytes, bool]:
    newline = newline_for(data)
    normalized = source_block.replace(b"\r\n", b"\n").replace(b"\n", newline)
    found = managed_block(data, marker)
    if found:
        old, start, end = found
        if old == normalized:
            return data, False
        lines = data.splitlines(keepends=True)
        result = b"".join(lines[:start]) + normalized + b"".join(lines[end + 1 :])
        return result, result != data
    if data and not data.endswith((b"\n", b"\r")):
        data += newline
    separator = newline * 2 if data and not data.endswith(newline * 2) else b""
    return data + separator + normalized + newline, True


def source_block(path: Path, marker: str) -> bytes:
    data = path.read_bytes()
    found = managed_block(data, marker)
    if not found:
        raise Refusal(f"source is missing managed block {marker}: {path}")
    return found[0]


def listed_targets() -> list[Path]:
    targets: list[Path] = []
    for line in SYNC_FILE.read_text(encoding="utf-8").splitlines():
        if not line.startswith("|") or "|------" in line:
            continue
        cells = [part.strip() for part in line.strip("|").split("|")]
        if len(cells) < 2 or cells[0] in {"Repo", ""}:
            continue
        match = re.fullmatch(r"`([^`]+)`", cells[1])
        if match:
            targets.append(Path(match.group(1)))
    return targets


def plan_target(target: Path) -> tuple[list[tuple[Path, bytes]], list[str]]:
    writes: list[tuple[Path, bytes]] = []
    notes: list[str] = []
    if not target.is_dir():
        return writes, [f"MISSING {target}"]
    blocks = [
        (INSTRUCTION_MARKER, source_block(ROOT / ".claude/CLAUDE.md", INSTRUCTION_MARKER), INSTRUCTION_FILES),
        (MANIFEST_MARKER, source_block(SYNC_FILE, MANIFEST_MARKER), ("SYNC-REPOS.md",)),
    ]
    for marker, src_block, names in blocks:
        for name in names:
            destination = target / name
            if not destination.is_file():
                notes.append(f"SKIP missing instruction file {destination}")
                continue
            updated, changed = replace_or_append(destination.read_bytes(), src_block, marker)
            if changed:
                writes.append((destination, updated))
    for rel in COPY_FILES:
        src = ROOT / rel
        dst = target / rel
        src_bytes = src.read_bytes()
        if dst.exists():
            if not dst.is_file() or dst.read_bytes() != src_bytes:
                raise Refusal(f"destination differs; left unchanged: {dst}")
            continue
        writes.append((dst, src_bytes))
    return writes, notes


def install(target: Path, apply: bool, verify: bool) -> bool:
    try:
        writes, notes = plan_target(target)
    except Refusal as exc:
        print(f"CONFLICT {target}: {exc}")
        return False
    for note in notes:
        print(note)
    for path, data in writes:
        action = "WOULD WRITE" if not apply else "WRITE"
        print(f"{action} {path}")
        if apply:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    if verify:
        try:
            after, _ = plan_target(target)
        except Refusal as exc:
            print(f"VERIFY FAILED {target}: {exc}")
            return False
        if after:
            print(f"VERIFY FAILED {target}: {len(after)} change(s) remain")
            return False
    print(f"{'VERIFIED' if verify else 'PLANNED' if not apply else 'INSTALLED'} {target}: {len(writes)} file(s)")
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--all", action="store_true", help="use every path in SYNC-REPOS.md")
    group.add_argument("--target", type=Path, help="install into one repository or nested template root")
    parser.add_argument("--apply", action="store_true", help="write changes; default only previews")
    parser.add_argument("--verify", action="store_true", help="check that the target already matches")
    args = parser.parse_args(argv)
    if args.apply and args.verify:
        parser.error("choose --apply or --verify")
    targets = listed_targets() if args.all else [args.target]
    failed = False
    for target in targets:
        if not install(target, args.apply, args.verify):
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
