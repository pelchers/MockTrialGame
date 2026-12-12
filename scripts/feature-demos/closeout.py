"""Provider PostToolUse/SessionStart adapter for role-based recording handoffs."""
import argparse
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

TASK = re.compile(r"(?im)^\s*[-*]\s+\[([ xX])\]\s+(.+)")
HEADING = re.compile(r"(?im)^##\s+(Phase\s+\d+\w*)\b([^\n]*)")
DONE = re.compile(r"(?im)^(?:>\s*)?(?:\*\*)?Status(?:\*\*)?:\s*(?:\*\*)?(?:complete[d]?|done)\b")
CARD = re.compile(r"\b(?:task-[0-9a-f]{8,}|adr:[\w@.:-]+)")


def markers(root):
    phases = set()
    folder = root / ".adr" / "orchestration"
    for path in folder.rglob("primary_task_list.md"):
        if path.resolve() != path or path.stat().st_size > 4_000_000:
            continue
        body = path.read_text(encoding="utf-8-sig", errors="replace")
        feature = path.parent.relative_to(folder).as_posix()
        if DONE.search("\n".join(body.splitlines()[:24])):
            phases.add(feature)
        for section in HEADING.finditer(body):
            rest = body[section.end():]
            tasks = TASK.findall(re.split(r"(?m)^## ", rest, maxsplit=1)[0])
            reviewed = any(mark.lower() == "x" and re.search(r"phase review written", label, re.I)
                           for mark, label in tasks)
            if reviewed or tasks and all(mark.lower() == "x" for mark, _ in tasks):
                phases.add(feature + " / " + section[1])
    return phases


def notify(event, message):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": message}}))


def changed_phases(root):
    git = subprocess.run(["git", "rev-parse", "--absolute-git-dir"], cwd=root,
                         capture_output=True, text=True, check=True)
    db = sqlite3.connect(Path(git.stdout.strip()) / "feature-demo-closeout.sqlite", timeout=3)
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY, phases TEXT NOT NULL)")
            prior = db.execute("SELECT phases FROM state WHERE id=1").fetchone()
            current = markers(root)
            db.execute("INSERT OR REPLACE INTO state VALUES(1,?)", (json.dumps(sorted(current)),))
            return sorted(current - set(json.loads(prior[0]))) if prior else []
    finally:
        db.close()


def run(root, event, payload):
    if event not in ("PostToolUse", "SessionStart"):
        return
    tool = payload.get("tool_input", {})
    text = tool if isinstance(tool, str) else json.dumps(tool, ensure_ascii=False)
    cmd = tool.get("command", tool.get("cmd", "")) if isinstance(tool, dict) else ""
    response = payload.get("tool_response") or {}
    if isinstance(response, dict) and (response.get("is_error") or response.get("exit_code") not in (None, 0)):
        return
    targets = []
    if event == "SessionStart" or "primary_task_list.md" in text or re.search(r"git\s+(?:pull|merge|switch|checkout)\b", cmd):
        targets = changed_phases(root)
    if ("board.py" in cmd and re.search(r"\bcheckpoint\b", cmd)
            and re.search(r"\b(verified|passed|complete[d]?|closeout)\b", cmd, re.I)):
        match = CARD.search(cmd)
        if match:
            targets.append(match[0])
    if targets:
        notify(event, "Feature closeout for " + ", ".join(targets) +
               ". For each distinct tested user-facing change, use the record-feature-demo skill. "
               "Check existing role and story coverage, record the setup, action and verified result, "
               "then publish with the exact Workboard card ID before closing it. For backend-only work, "
               "record the service evidence on the card.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    try:
        payload = json.load(sys.stdin)
        run(args.root.resolve(), payload.get("hook_event_name"), payload)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError, sqlite3.Error) as exc:
        print("Feature demo closeout could not check the checkout: " + str(exc), file=sys.stderr)

