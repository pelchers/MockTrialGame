#!/usr/bin/env python3
"""Intermediary ADR sessions: open one, check it against the standard, count what is left.

An intermediary session sits between two review rounds. It is opened on request, records every
open action sorted by kind in a register, and then carries out, as phases, the part the agent can
do without anyone. The standard is
.claude/skills/intermediary-adr-session/references/standard.md.

    python -B scripts/adr-intermediary/intermediary.py new --after v16 --trigger "..."
    python -B scripts/adr-intermediary/intermediary.py check INTERMEDIARY_AFTER_v16 [--commits]
    python -B scripts/adr-intermediary/intermediary.py status INTERMEDIARY_AFTER_v16 [--markdown]
    python -B scripts/adr-intermediary/intermediary.py list

The board check imports the Agent Workboard's own ingest code, so a session that passes here is
read by the board the same way.
"""

import argparse
import datetime
import inspect
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BOARD = ROOT / "scripts" / "agent-workboard"
TEMPLATES = [ROOT / ".claude/skills/intermediary-adr-session/templates",
             ROOT / ".codex/skills/intermediary-adr-session/templates"]

# prefix, heading, who acts. The order is the order of sections in a register.
CATEGORIES = [
    ("C", "Code the agent can do now", "the agent"),
    ("W", "Code that waits on a call", "the owner decides, the agent builds"),
    ("D", "Calls with nothing to build", "the owner"),
    ("X", "Outside connections", "the owner"),
    ("L", "Legal", "a lawyer"),
    ("S", "Server and deploy steps", "the owner, the agent where marked"),
    ("T", "Testing never run", "by what unlocks it"),
    ("R", "Sign-offs and recordings", "the owner"),
    ("A", "ADR records that disagree with the code", "the agent"),
]
PREFIXES = [c[0] for c in CATEGORIES]
HEADINGS = {c[0]: c[1] for c in CATEGORIES}
WHO = {c[0]: c[2] for c in CATEGORIES}
AGENT_NOW_GROUP = "can run now"
STATES = ("done", "deferred", "dropped", "moved")

SLUG = re.compile(r"INTERMEDIARY_AFTER_([A-Za-z0-9]+)(?:_(\d+))?")
CATEGORY_HEADING = re.compile(r"^## (.+?) \(([A-Z])\)\s*$")
GROUP_HEADING = re.compile(r"^### (.+?)\s*$")
ITEM = re.compile(r"^(\s*)- ([A-Z])(\d+)([a-z]?)\. (.+)$")
TAG = re.compile(r"\[(done|deferred|dropped|moved)(?::\s*([^\]]*))?\]\s*$")
ONE_ID = r"[A-Z]\d+[a-z]?"
LEAD_IDS = re.compile(rf"^((?:{ONE_ID})(?:(?:, | and | to ){ONE_ID})*): ")
CHECKBOX = re.compile(r"^\s*[-*+]\s+\[([ xX])\]\s+(.+)$")
COUNT_ROW = re.compile(r"^\|\s*([A-Z])\. [^|]+\|\s*(\d+)\s*\|\s*(\d+)\s*\|")
PHASE_FILE = re.compile(r"^phase_(\d+[a-z]?)\.md$")


def board_modules():
    """The board's own identity and ingest code, or None when this checkout has no board."""
    if not (BOARD / "ingest.py").is_file():
        return None
    if str(BOARD) not in sys.path:
        sys.path.insert(0, str(BOARD))
    import adr_identity
    import ingest
    return adr_identity, ingest


def adr_args(fn, *args):
    """The board call's arguments: board releases before the ADR workspace setting always read
    `.adr` and take no workspace argument, so it is passed only where the function has one."""
    try:
        takes = "workspace" in inspect.signature(fn).parameters
    except (TypeError, ValueError):
        takes = False
    return (*args, Path(".adr")) if takes else args


def phase_pattern():
    mods = board_modules()
    if mods:
        return mods[0].PHASE
    return re.compile(r"^(phase|gate)[ _-]+(\d+(?:\.\d+)*[a-z]?|[a-z])\b", re.I)


class Report:
    def __init__(self):
        self.errors, self.warnings, self.notes = [], [], []

    def error(self, text):
        self.errors.append(text)

    def warn(self, text):
        self.warnings.append(text)

    def ok(self, text):
        self.notes.append(text)

    def print(self, out=sys.stdout):
        for text in self.notes:
            print(f"ok: {text}", file=out)
        for text in self.warnings:
            print(f"warning: {text}", file=out)
        for text in self.errors:
            print(f"error: {text}", file=out)
        verdict = "fails the standard" if self.errors else "meets the standard"
        print(f"{len(self.errors)} errors, {len(self.warnings)} warnings: {verdict}", file=out)


def read(path):
    return path.read_text(encoding="utf-8-sig") if path.is_file() else ""


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def adr(root):
    return Path(root) / ".adr"


def sessions(root):
    folder = adr(root) / "orchestration"
    return sorted(p.name for p in folder.iterdir() if p.is_dir()) if folder.is_dir() else []


def round_session(root, tag):
    """The session a round tag names: v16 a cycle, S15 numbered session 15, or a unique word."""
    names = [n for n in sessions(root) if not SLUG.fullmatch(n)]
    if re.fullmatch(r"v\d+", tag):
        hits = [n for n in names if "CYCLE" in n.upper() and n.endswith("_" + tag)]
    elif re.fullmatch(r"[Ss]\d+", tag):
        hits = [n for n in names if n.startswith(tag[1:] + "_")]
    else:
        hits = [n for n in names if n == tag] or [n for n in names if tag.casefold() in n.casefold()]
    return hits[0] if len(hits) == 1 else None


# The register

class Item:
    def __init__(self, prefix, number, sub, text, line, group):
        self.prefix, self.number, self.sub = prefix, int(number), sub
        self.ident = f"{prefix}{number}{sub}"
        self.text, self.line, self.group = text, line, group
        self.state, self.reason = "open", ""

    def finish(self):
        if match := TAG.search(self.text):
            self.state, self.reason = match[1], (match[2] or "").strip()

    @property
    def parent(self):
        return f"{self.prefix}{self.number}" if self.sub else None

    @property
    def agent_now(self):
        if self.prefix in ("C", "A"):
            return True
        return self.prefix == "T" and (self.group or "").casefold().startswith(AGENT_NOW_GROUP)


def parse_register(text, report):
    items, order, current, group, last = {}, [], None, None, None
    for n, line in enumerate(text.splitlines(), 1):
        if match := CATEGORY_HEADING.match(line):
            heading, prefix = match.groups()
            if prefix not in HEADINGS:
                report.error(f"register.md:{n}: unknown category letter ({prefix}); "
                             f"the standard has {', '.join(PREFIXES)}")
            elif heading != HEADINGS[prefix]:
                report.error(f"register.md:{n}: the ({prefix}) section is called "
                             f'"{HEADINGS[prefix]}", not "{heading}"')
            current, group, last = prefix, None, None
            order.append(prefix)
            continue
        if line.startswith("## "):
            current, group, last = None, None, None
            continue
        if current and (match := GROUP_HEADING.match(line)):
            group, last = match[1], None
            continue
        if match := ITEM.match(line):
            _, prefix, number, sub, body = match.groups()
            if current is None:
                report.error(f"register.md:{n}: {prefix}{number}{sub} sits outside a category section")
                continue
            if prefix != current:
                report.error(f"register.md:{n}: {prefix}{number}{sub} is in the ({current}) section; "
                             f"items there start with {current}")
            item = Item(prefix, number, sub, body.strip(), n, group)
            if item.ident in items:
                report.error(f"register.md:{n}: {item.ident} is used twice "
                             f"(first at line {items[item.ident].line})")
                continue
            items[item.ident] = item
            last = item
            continue
        if last and line.strip() and line[:1].isspace():
            last.text += " " + line.strip()
        elif not line.strip():
            continue
        else:
            last = None
    for item in items.values():
        item.finish()
    missing = [p for p in PREFIXES if p not in order]
    if missing:
        report.error("register.md: missing sections: " +
                     ", ".join(f"{HEADINGS[p]} ({p})" for p in missing))
    seen = [p for p in order if p in HEADINGS]
    if seen != [p for p in PREFIXES if p in seen]:
        report.error("register.md: sections are out of order; the order is " + ", ".join(PREFIXES))
    for prefix in PREFIXES:
        numbers = sorted({i.number for i in items.values() if i.prefix == prefix})
        if numbers and numbers != list(range(1, len(numbers) + 1)):
            report.warn(f"register.md: {prefix} numbers skip ({', '.join(map(str, numbers))})")
    return items


def expand(run):
    """C1, C3 and C13a to C13c: the IDs a checkbox names at its start."""
    parts = re.split(r"(, | and | to )", run)
    result, i = [], 0
    while i < len(parts):
        token = parts[i]
        if i + 2 < len(parts) and parts[i + 1] == " to ":
            end = parts[i + 2]
            result.extend(id_range(token, end))
            i += 3
            continue
        if token not in (", ", " and "):
            result.append(token)
        i += 1
    return result


def id_range(start, end):
    a = re.fullmatch(r"([A-Z])(\d+)([a-z]?)", start)
    b = re.fullmatch(r"([A-Z])(\d+)([a-z]?)", end)
    if not a or not b or a[1] != b[1]:
        return [start, end]
    if a[3] and b[3] and a[2] == b[2]:
        return [f"{a[1]}{a[2]}{chr(c)}" for c in range(ord(a[3]), ord(b[3]) + 1)]
    if not a[3] and not b[3]:
        return [f"{a[1]}{n}" for n in range(int(a[2]), int(b[2]) + 1)]
    return [start, end]


# The primary task list

class Phase:
    def __init__(self, number, name, line):
        self.number, self.name, self.line = number, name, line
        self.refs, self.boxes = {}, []


def parse_task_list(text, report):
    pattern = phase_pattern()
    phases, current, closes, sign_off, section = {}, None, False, [], None
    for n, line in enumerate(text.splitlines(), 1):
        if line.startswith("## "):
            title = line[3:].strip()
            section = title.casefold()
            current = None
            if match := pattern.match(title):
                if match[1].lower() != "phase":
                    report.error(f"primary_task_list.md:{n}: use phases, not gates, in an intermediary session")
                number = match[2].lower()
                name = title[match.end():].lstrip(" :.-")
                if number in phases:
                    report.error(f"primary_task_list.md:{n}: phase {number} is declared twice")
                current = phases.setdefault(number, Phase(number, name, n))
            elif section.startswith("every phase closes"):
                closes = True
            continue
        box = CHECKBOX.match(line)
        if not box:
            continue
        ticked, body = box[1].lower() == "x", box[2]
        if section == "sign-off":
            sign_off.append(body)
        if current is None:
            continue
        current.boxes.append(ticked)
        if lead := LEAD_IDS.match(body):
            for ident in expand(lead[1]):
                current.refs.setdefault(ident, []).append((n, ticked))
    return phases, closes, sign_off


def plan_files(root, slug):
    found = {}
    for location in ("current", "history"):
        folder = adr(root) / location / slug
        if not folder.is_dir():
            continue
        for path in sorted(folder.iterdir()):
            if match := PHASE_FILE.match(path.name):
                found.setdefault(match[1].lower(), []).append((location, path))
    return found


def metadata(text, name):
    for line in text.splitlines()[:25]:
        key, sep, value = line.partition(":")
        if sep and key.strip("* ").casefold() == name:
            return value.strip("* `")
    return ""


def expected_stage(location, status):
    status = status.casefold()
    if status.startswith(("done", "complete", "closed", "passed")):
        return "Passed"
    if status.startswith(("in progress", "active", "working", "blocked", "partial")):
        return "Working"
    if status.startswith(("planned", "not started", "pending", "ready", "draft")):
        return "Ready"
    return None


# The checks

def check(root, slug, commits=False, board=True):
    report = Report()
    root = Path(root)
    match = SLUG.fullmatch(slug)
    if not match:
        report.error(f"{slug}: the name must be INTERMEDIARY_AFTER_<round>, with _2, _3 for more "
                     "after the same round")
        return report, {}
    tag = match[1]
    folder = adr(root) / "orchestration" / slug
    if not folder.is_dir():
        report.error(f"{folder.relative_to(root).as_posix()} does not exist")
        return report, {}
    for name in ("README.md", "primary_task_list.md", "register.md", "notes.md"):
        if not (folder / name).is_file():
            report.error(f"orchestration/{slug}/{name} is missing")

    # Placement
    after = round_session(root, tag)
    readme = read(folder / "README.md")
    placed = metadata(readme, "placed after")
    if not after:
        report.error(f"no single session matches the round tag {tag}")
    elif placed.split()[0:1] != [after]:
        report.error(f"README.md must say 'Placed after: {after}' (it says '{placed}')")
    else:
        report.ok(f"placed after {after}")
    if not metadata(readme, "trigger"):
        report.error("README.md has no 'Trigger:' line quoting the request that opened the session")

    # Register
    items = parse_register(read(folder / "register.md"), report)
    report.ok(f"register: {len(items)} items")

    # README counts, when the table is there
    table = {m[1]: (int(m[2]), int(m[3])) for line in readme.splitlines() if (m := COUNT_ROW.match(line))}
    if table:
        counts = tally(items)
        for prefix, (total, open_) in table.items():
            have = counts.get(prefix, {"total": 0, "open": 0})
            if (total, open_) != (have["total"], have["open"]):
                report.error(f"README.md counts {prefix} as {total} items, {open_} open; the register "
                             f"has {have['total']}, {have['open']} open (run status --markdown)")

    # Task list
    phases, closes, sign_off = parse_task_list(read(folder / "primary_task_list.md"), report)
    if "1" not in phases:
        report.error("primary_task_list.md has no '## Phase 1: The register'")
    if not closes:
        report.error("primary_task_list.md has no '## Every phase closes with' section")
    phrase = f'"{slug} complete"'
    if not any(phrase in line for line in sign_off):
        report.error(f"primary_task_list.md needs a '## Sign-off' box with the phrase {phrase}")

    referenced = {}
    for phase in phases.values():
        for ident, places in phase.refs.items():
            referenced.setdefault(ident, []).append(phase.number)
            if ident not in items:
                report.error(f"primary_task_list.md:{places[0][0]}: phase {phase.number} names {ident}, "
                             "which is not in the register")

    for item in items.values():
        if item.state == "done":
            number = re.search(r"phase (\d+[a-z]?)", item.reason or "")
            if number and number[1] not in phases:
                report.error(f"register.md:{item.line}: {item.ident} is done in phase {number[1]}, "
                             "which the task list does not have")
        if not item.agent_now or item.state != "open":
            continue
        covered = item.ident in referenced or (item.parent and item.parent in referenced)
        children = [i for i in items.values() if i.parent == item.ident]
        if not covered and children:
            covered = all(c.ident in referenced or c.state != "open" for c in children)
        if not covered:
            report.error(f"register.md:{item.line}: {item.ident} is the agent's to do now, but no phase "
                         "names it and it is not tagged [deferred: why] or [dropped: why]")

    for phase in phases.values():
        for ident, places in phase.refs.items():
            item = items.get(ident)
            if item and all(t for _, t in places) and item.state == "open" and item.agent_now:
                report.warn(f"{ident} is ticked in phase {phase.number} but the register still shows it "
                            f"open; tag it [done: phase {phase.number}]")

    # Phase plans
    plans = plan_files(root, slug)
    stages = {}
    for number, phase in phases.items():
        found = plans.get(number, [])
        if not found:
            report.warn(f"phase {number} has no phase_{number}.md yet (write it in current/ before "
                        "starting the phase)")
            continue
        if len(found) > 1:
            report.error(f"phase_{number}.md is in both current/ and history/; the board takes current/")
        location, path = found[0] if len(found) == 1 else [f for f in found if f[0] == "current"][0]
        text = read(path)
        status = metadata(text, "status")
        if metadata(text, "session") != slug:
            report.error(f"{location}/{slug}/{path.name}: 'Session: {slug}' is missing")
        stage = expected_stage(location, status)
        if stage is None:
            report.error(f"{location}/{slug}/{path.name}: Status must be planned, in progress or "
                         f"done (YYYY-MM-DD), not '{status}'")
            continue
        if location == "history" and stage != "Passed":
            report.error(f"history/{slug}/{path.name} is archived but its status is '{status}'")
        if location == "current" and stage == "Passed":
            report.error(f"current/{slug}/{path.name} says done; move it to history/")
        if stage == "Passed" and not re.search(r"\d{4}-\d{2}-\d{2}", status):
            report.error(f"{location}/{slug}/{path.name}: a done status needs its date, "
                         "'done (YYYY-MM-DD)'")
        if location == "current" and not re.search(r"(?mi)^## (edit scope|editable paths)\s*$", text):
            report.warn(f"current/{slug}/{path.name} has no '## Edit scope'; a board claim will not "
                        "own any paths")
        stages[number] = stage
    for number, found in plans.items():
        if number not in phases:
            report.error(f"{found[0][0]}/{slug}/phase_{number}.md has no '## Phase {number}' heading in "
                         "the task list")

    result = dict(items=items, phases=phases, stages=stages)
    if board:
        board_check(root, slug, phases, stages, report, commits)
    return report, result


def board_check(root, slug, phases, stages, report, commits):
    mods = board_modules()
    if not mods:
        report.warn("no board code in scripts/agent-workboard; the board check was skipped")
        return
    _, ingest = mods
    cards, _ = ingest._adr(*adr_args(ingest._adr, Path(root).resolve(), {}))
    ours = {key: card for (feature, key), card in cards.items() if feature == slug}
    for number in phases:
        card = ours.get(f"phase-{number}")
        if not card:
            report.error(f"the board makes no card for phase {number}")
            continue
        stage = card.row["stage"]
        if number in stages and stage != stages[number]:
            report.error(f"the board shows phase {number} as {stage}; its plan says {stages[number]}")
    if "sign-off" not in ours:
        report.error("the board makes no sign-off card")
    report.ok(f"board: {len(ours)} cards, " +
              ", ".join(f"adr:{slug}:{k}" for k in sorted(ours, key=natural)))
    if commits:
        tally_commits(root, slug, phases, stages, report, ingest)


def tally_commits(root, slug, phases, stages, report, ingest):
    found, loose = {}, []
    prefix, subject = f"adr:{slug}:phase-", f"ADR {slug} phase"
    # Count against what is committed. While a file is uncommitted and a current plan names it,
    # the board also ties older commits that changed it to that plan's card; that view moves with
    # the working tree, so it is left out here.
    changes, ingest._changes = ingest._changes, lambda _root: {}
    try:
        cards = list(ingest.scan(*adr_args(ingest.scan, Path(root).resolve())))
    finally:
        ingest._changes = changes
    for card in cards:
        if card["id"].startswith(prefix):
            found[card["id"][len(prefix):]] = sum(1 for r in card["refs"] if r["kind"] == "commit")
        elif card["id"].startswith("commit:") and card["title"].startswith(subject):
            loose.append(card)
    for card in loose:
        report.warn(f"commit {card['id'][7:19]} ('{card['title'][:60]}') is on no card: it changed more "
                    "than one card's ADR files. Commit each card's files on their own")
    for number in phases:
        count = found.get(number, 0)
        if stages.get(number) == "Passed" and not count:
            report.warn(f"the board ties no commit to phase {number}; its commit must change "
                        f"phase_{number}.md and no other phase's plan")
        else:
            report.ok(f"phase {number}: {count} commits on the board")


def natural(value):
    return [int(p) if p.isdigit() else p for p in re.split(r"(\d+)", value)]


# Counting

def tally(items):
    counts = {}
    for item in items.values():
        if item.sub:
            continue
        row = counts.setdefault(item.prefix, {"total": 0, "open": 0, **{s: 0 for s in STATES}})
        row["total"] += 1
        state = item.state
        children = [i for i in items.values() if i.parent == item.ident]
        if state == "open" and children and all(c.state != "open" for c in children):
            state = "done"
        row["open" if state == "open" else state] += 1
    return counts


def status(root, slug, markdown=False):
    report = Report()
    folder = adr(root) / "orchestration" / slug
    items = parse_register(read(folder / "register.md"), report)
    counts = tally(items)
    if markdown:
        print("| Kind | Items | Open | Who |")
        print("|---|---|---|---|")
        for prefix in PREFIXES:
            row = counts.get(prefix, {"total": 0, "open": 0})
            print(f"| {prefix}. {HEADINGS[prefix]} | {row['total']} | {row['open']} | {WHO[prefix]} |")
        return 0
    print(f"{slug}: {len(items)} register lines")
    for prefix in PREFIXES:
        row = counts.get(prefix, {"total": 0, "open": 0, **{s: 0 for s in STATES}})
        extra = ", ".join(f"{row[s]} {s}" for s in STATES if row.get(s))
        print(f"  {prefix}  {HEADINGS[prefix]}: {row['total']} items, {row['open']} open"
              + (f" ({extra})" if extra else ""))
    left = [i for i in items.values() if i.agent_now and i.state == "open" and not
            any(c.parent == i.ident for c in items.values())]
    print(f"The agent's own items still open: {len(left)}")
    for item in left:
        print(f"  {item.ident}. {TAG.sub('', item.text).strip()[:90]}")
    phases, _, _ = parse_task_list(read(folder / "primary_task_list.md"), report)
    for number, phase in sorted(phases.items(), key=lambda kv: natural(kv[0])):
        done = sum(phase.boxes)
        print(f"  Phase {number}: {phase.name} ({done} of {len(phase.boxes)} boxes ticked)")
    return 0


def list_sessions(root):
    rows = [n for n in sessions(root) if SLUG.fullmatch(n)]
    if not rows:
        print("No intermediary sessions yet.")
    for slug in sorted(rows, key=natural):
        readme = read(adr(root) / "orchestration" / slug / "README.md")
        placed = metadata(readme, "placed after") or "?"
        state = metadata(readme, "status") or "?"
        items = parse_register(read(adr(root) / "orchestration" / slug / "register.md"), Report())
        open_ = sum(1 for i in items.values() if i.state == "open" and not i.sub)
        print(f"{slug}: after {placed}; {open_} open; {state}")
    return 0


# Opening a session

def template(name):
    for folder in TEMPLATES:
        if (folder / name).is_file():
            return read(folder / name)
    raise FileNotFoundError(f"template {name} not found in the intermediary-adr-session skill")


def fill(text, values):
    for key, value in values.items():
        text = text.replace("{{" + key + "}}", value)
    return text


def carried(root, source):
    """Open items of an earlier register, as text for the new one, grouped by category."""
    items = parse_register(read(adr(root) / "orchestration" / source / "register.md"), Report())
    groups = {}
    for item in items.values():
        if item.state == "open" and not item.sub:
            groups.setdefault(item.prefix, []).append(item)
    return groups


def new(root, after, trigger, today=None, carry=None, owner="Claude", approver="the owner"):
    root = Path(root)
    target = round_session(root, after)
    if not target:
        raise SystemExit(f"No single session matches the round tag {after}.")
    slug, k = f"INTERMEDIARY_AFTER_{after}", 1
    while (adr(root) / "orchestration" / slug).exists():
        k += 1
        slug = f"INTERMEDIARY_AFTER_{after}_{k}"
    today = today or datetime.date.today().isoformat()
    values = dict(SLUG=slug, ROUND=target, TAG=after, DATE=today, TRIGGER=trigger, OWNER=owner,
                  APPROVER=approver)
    folder = adr(root) / "orchestration" / slug
    register = fill(template("register.md"), values)
    if carry:
        groups = carried(root, carry)
        for prefix, items in groups.items():
            lines = [f"- {prefix}{n}. {TAG.sub('', i.text).strip()} (carried from {carry} {i.ident})"
                     for n, i in enumerate(items, 1)]
            register = register.replace(f"<!-- {prefix} items -->", "\n".join(lines))
    register = re.sub(r"<!-- [A-Z] items -->", "None yet.", register)
    write(folder / "README.md", fill(template("README.md"), values))
    write(folder / "primary_task_list.md", fill(template("primary_task_list.md"), values))
    write(folder / "register.md", register)
    write(folder / "notes.md", fill(template("notes.md"), values))
    write(adr(root) / "current" / slug / "phase_1.md",
          fill(template("phase.md"), dict(values, N="1", NAME="The register", STATUS="in progress")))
    (adr(root) / "history" / slug).mkdir(parents=True, exist_ok=True)
    index_row(root, slug, target, today, trigger)
    print(f"Opened {slug}, placed after {target}.")
    print(f"Next: write orchestration/{slug}/register.md, then run check {slug}.")
    return slug


def index_row(root, slug, target, today, trigger):
    """Put the session's row in .adr/README.md straight after its round (and earlier intermediaries)."""
    path = adr(root) / "README.md"
    lines = read(path).splitlines()
    marker = f"| `{target}` |"
    at = next((i for i, line in enumerate(lines) if marker in line), None)
    if at is None:
        print(f"Add a row for {slug} to .adr/README.md by hand; no row names {target}.")
        return
    while at + 1 < len(lines) and "| `INTERMEDIARY_AFTER_" in lines[at + 1]:
        at += 1
    row = (f"| - | `{slug}` | Intermediary session after `{target}`: every open action sorted by kind, "
           f"then the agent's own items | opened {today} on request | phase 1 in progress |")
    lines.insert(at + 1, row)
    write(path, "\n".join(lines) + "\n")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", default=str(ROOT))
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("new", help="open an intermediary session after a review round")
    p.add_argument("--after", required=True, help="round tag: v16, S15, AUDIT, READINESS")
    p.add_argument("--trigger", required=True, help="the request that opened it, word for word")
    p.add_argument("--today")
    p.add_argument("--carry", help="copy the open items of an earlier intermediary session")
    p.add_argument("--approver", default="the owner", help="who signs the session off")
    p = sub.add_parser("check", help="check a session against the standard and the board")
    p.add_argument("slug")
    p.add_argument("--commits", action="store_true", help="also count the commits the board ties to "
                   "each phase (reads the whole Git history)")
    p.add_argument("--no-board", action="store_true")
    p = sub.add_parser("status", help="what is left, by kind")
    p.add_argument("slug")
    p.add_argument("--markdown", action="store_true", help="print the README counts table")
    sub.add_parser("list", help="every intermediary session and where it sits")
    args = parser.parse_args(argv)
    root = Path(args.root)
    if args.command == "new":
        new(root, args.after, args.trigger, args.today, args.carry, approver=args.approver)
        return 0
    if args.command == "check":
        report, _ = check(root, args.slug, commits=args.commits, board=not args.no_board)
        report.print()
        return 1 if report.errors else 0
    if args.command == "status":
        return status(root, args.slug, args.markdown)
    return list_sessions(root)


if __name__ == "__main__":
    sys.exit(main())
